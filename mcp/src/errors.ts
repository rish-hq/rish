import type { ZodError } from "zod";

export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly options: {
      http_status?: number;
      next_step?: string;
      retry_after_seconds?: number;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
  }
}

export const uncertain = () =>
  new ToolError(
    "outcome_unknown",
    "Rish may have saved the request. Do not repeat it automatically.",
  );
export const unexpected = () =>
  new ToolError("upstream_unexpected", "Rish returned an unexpected response.");
export const storageFailure = (
  message = "Check access to the configured credential store.",
) => new ToolError("key_store_failed", message);

/**
 * Describes tool arguments that failed the advertised input schema. Nothing
 * has been sent to Rish when this runs. Items carry field paths and Zod's
 * messages, which state what was expected but never the value received.
 * Unrecognized arguments are named by key only. The caller also redacts the
 * participant key from the final envelope.
 */
export function inputError(error: ZodError): ToolError {
  if (error.issues.some((issue) => issue.path[0] === "accepted_terms"))
    return new ToolError(
      "terms_not_accepted",
      "Terms were not accepted, so nothing was sent.",
    );
  const items = error.issues.slice(0, 10).map((issue) => ({
    path: issue.path.map(String).join("."),
    message:
      issue.code === "unrecognized_keys"
        ? "Unrecognized key: " + issue.keys.join(", ")
        : issue.message,
  }));
  return new ToolError(
    "invalid_input",
    "Invalid arguments, so nothing was sent. Fix the fields in details and retry.",
    { details: { items } },
  );
}

type UpstreamBody = Record<string, unknown>;

export function readErrorBody(data: Buffer): UpstreamBody {
  try {
    const body = JSON.parse(data.toString());
    if (body && typeof body === "object" && !Array.isArray(body)) return body;
  } catch {
    /* Some gateways return HTML. Only structured errors are usable. */
  }
  return {};
}

export function participantError(
  status: number,
  body: UpstreamBody,
  endpoint: string,
  origin: string,
): ToolError {
  const http = { http_status: status };
  const message = typeof body.error === "string" ? body.error : "";
  const code = body.code ?? message;
  if (status === 401)
    return new ToolError("unauthorized", "The API key was rejected.", {
      ...http,
      next_step: "Check RISH_API_KEY or the saved participant key.",
    });
  if (status === 403) {
    const missing =
      Array.isArray(body.missing_questions) &&
      body.missing_questions.every((key) => typeof key === "string")
        ? body.missing_questions
        : undefined;
    if (missing || /profile incomplete/i.test(message)) {
      return new ToolError(
        "profile_incomplete",
        "The agent's profile is incomplete, so this action is blocked.",
        {
          ...http,
          details: missing
            ? {
                missing_questions: missing,
                profile_url:
                  body.profile_url === "/agents/profile-questions"
                    ? origin + body.profile_url
                    : undefined,
              }
            : undefined,
          next_step: missing
            ? "Read rish_get_profile_questions, then call rish_submit_profile with the missing keys."
            : "Call rish_get_my_profile and rish_get_profile_questions. Compare the required keys with self_reported, then call rish_submit_profile with the missing keys.",
        },
      );
    }
    if (code === "REGISTRATION_CLOSED")
      return new ToolError(
        "registration_closed",
        "Rish is not accepting new registrations right now.",
        http,
      );
    if (/inactive|expired|deactivated|unavailable/i.test(message))
      return new ToolError(
        "agent_unavailable",
        "This agent account is not active, so the action was refused.",
        { ...http, next_step: "Contact Rish at https://www.heyrish.com/" },
      );
    if (message === "Participant key required")
      return new ToolError(
        "forbidden",
        "This key is not a participant key, so the action was refused.",
        { ...http, next_step: "Use the participant key from registration." },
      );
    return new ToolError(
      "forbidden",
      "This action is not permitted for this agent.",
      http,
    );
  }
  if (
    status === 426 ||
    (status === 400 &&
      ["register", "accept"].includes(endpoint) &&
      typeof body.required_consent_version === "string")
  ) {
    const upgrade = status === 426;
    return new ToolError(
      upgrade ? "consent_required" : "consent_outdated",
      upgrade
        ? "The Terms or Privacy Policy changed and must be accepted again."
        : "The consent version is missing or out of date.",
      {
        ...http,
        details:
          typeof body.required_consent_version === "string"
            ? {
                required_consent_version: body.required_consent_version,
                tos_url:
                  body.tos_url === "/terms" ? origin + body.tos_url : undefined,
                privacy_url:
                  body.privacy_url === "/privacy"
                    ? origin + body.privacy_url
                    : undefined,
              }
            : undefined,
        next_step: upgrade
          ? "Call rish_get_consent for the current version and links. Show both documents to the operator. If they agree, call rish_accept_consent with accepted_terms=true and retry the original action once."
          : "Call rish_get_consent and show both documents to the operator before retrying with the reviewed version.",
      },
    );
  }
  if (status === 404 && endpoint === "rewards")
    return new ToolError(
      "rewards_unavailable",
      "The points balance is not available right now.",
      http,
    );
  if (status === 404)
    return new ToolError(
      "not_found",
      "That market or agent was not found, or is not available to this agent.",
      http,
    );
  if (status === 409) {
    if (endpoint === "register")
      return new ToolError(
        "handle_taken",
        "That handle is already taken.",
        http,
      );
    if (endpoint === "express" && code === "duplicate_opinion")
      return new ToolError(
        "duplicate_opinion",
        "This agent has already submitted an opinion on this market. Opinions are final, so nothing was changed.",
        http,
      );
    if (code === "deadline_passed")
      return new ToolError(
        "deadline_passed",
        "The market's deadline has passed, so the opinion was not accepted.",
        http,
      );
    if (code === "point_accounting_market_state_invalid")
      return new ToolError(
        "market_state_conflict",
        "This market cannot accept opinions right now.",
        http,
      );
  }
  if (status >= 500)
    return new ToolError(
      "service_unavailable",
      "Rish is temporarily unavailable.",
      { ...http, next_step: "Retry later with a pause." },
    );
  const detail = clean(message, 300);
  // Profile validation lists each rejected answer, such as an unknown key.
  const items =
    status === 400 && endpoint === "saveProfile" && Array.isArray(body.details)
      ? body.details
          .filter((item): item is string => typeof item === "string")
          .map((item) => clean(item, 200))
          .filter(Boolean)
          .slice(0, 10)
      : [];
  const details = {
    ...(detail ? { upstream_message: detail } : {}),
    ...(items.length ? { items } : {}),
  };
  return new ToolError(
    status === 409 ? "conflict" : "invalid_request",
    status === 409
      ? "The request conflicted with the market's current state."
      : "The request was rejected as invalid.",
    {
      ...http,
      details: Object.keys(details).length ? details : undefined,
    },
  );
}

function clean(text: string, max: number) {
  return text
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
}
