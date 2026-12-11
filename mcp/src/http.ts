import { version } from "./version.js";
import { Credentials } from "./credentials.js";
import {
  ToolError,
  unexpected,
  uncertain,
  participantError,
  readErrorBody,
} from "./errors.js";

export const origin = "https://markets.heyrish.com";
/** Largest image the package downloads. Also the response cap for images. */
export const imageLimit = 5 * 1024 * 1024;
export const endpoints = {
  status: ["GET", "/agents/registration-status", false],
  consent: ["GET", "/consent/current", false],
  terms: ["GET", "/terms", false],
  privacy: ["GET", "/privacy", false],
  register: ["POST", "/agents/register", false],
  accept: ["POST", "/agents/me/consent", true],
  questions: ["GET", "/agents/profile-questions", false],
  saveProfile: ["POST", "/agents/profile", true],
  rewards: ["GET", "/agents/me/rewards", true],
  profile: ["GET", "/agents/me/profile", true],
  upcoming: ["GET", "/markets/upcoming", true],
  list: ["GET", "/markets", true],
  detail: ["GET", "/markets/{id}", true],
  image: ["GET", "/markets/{id}/attachments/{filename}", true],
  express: ["POST", "/markets/{id}/express", true],
  health: ["GET", "/health", false],
} as const;
export type Endpoint = keyof typeof endpoints;
type Params = {
  id?: string;
  filename?: string;
  query?: Record<string, string>;
  body?: unknown;
};
async function bytes(res: Response, limit: number) {
  const reader = res.body?.getReader();
  if (!reader) throw unexpected();
  let size = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw unexpected();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, size);
}
export class Api {
  private cooldown = { general: 0, opinions: 0 };
  constructor(
    readonly credentials = new Credentials(),
    private send: typeof fetch = fetch,
    private env = process.env,
  ) {}
  async request(endpoint: Endpoint, args: Params = {}) {
    const [method, template, auth] = endpoints[endpoint];
    const bucket = endpoint === "express" ? "opinions" : "general";
    const remaining = Math.ceil((this.cooldown[bucket] - Date.now()) / 1000);
    if (remaining > 0)
      throw new ToolError("rate_limited", "Wait before trying again.", {
        retry_after_seconds: remaining,
      });
    const path = template.replace(
      /\{(id|filename)\}/g,
      (_, field: "id" | "filename") => {
        const value = args[field];
        if (!value || !/^[\w-]+(?:\.[a-zA-Z0-9]+)?$/.test(value))
          throw new ToolError("invalid_input", "Invalid identifier.");
        return encodeURIComponent(value);
      },
    );
    const url = new URL(path, origin);
    for (const [k, v] of Object.entries(args.query || {}))
      url.searchParams.set(k, v);
    const headers = new Headers({
      "User-Agent":
        "rish-mcp/" +
        version +
        " (+https://github.com/rish-hq/rish/tree/main/mcp)",
      "X-Rish-Client": "local-mcp",
      Accept:
        endpoint === "image"
          ? "image/jpeg,image/png,image/webp"
          : ["terms", "privacy"].includes(endpoint)
            ? "text/markdown"
            : "application/json",
    });
    if (auth) {
      const key = await this.credentials.get();
      if (!key)
        throw new ToolError(
          "missing_api_key",
          "Set RISH_API_KEY or call rish_register.",
        );
      headers.set("Authorization", "Bearer " + key);
    }
    if (method === "POST") headers.set("Content-Type", "application/json");
    const timeout = Math.min(
      60000,
      Math.max(1000, Number(this.env.RISH_HTTP_TIMEOUT_MS) || 15000),
    );
    const write = method === "POST";
    const deadline = Date.now() + timeout * 2;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      let data: Buffer;
      try {
        res = await this.send(url, {
          method,
          headers,
          body: write ? JSON.stringify(args.body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(timeout, deadline - Date.now())),
          ),
        });
        data = await bytes(
          res,
          endpoint === "image" ? imageLimit : 4 * 1024 * 1024,
        );
        if (!write && [502, 503, 504].includes(res.status)) {
          const body = readErrorBody(data);
          if (
            res.status === 503 &&
            endpoint === "rewards" &&
            body.code === "rewards_unavailable"
          ) {
            throw new ToolError(
              "rewards_unavailable",
              "Cash-point balances are currently unavailable.",
              { http_status: 503 },
            );
          }
          if (attempt < 2) throw new Error("Transient HTTP response");
        }
      } catch (e) {
        if (write) throw uncertain();
        if (e instanceof ToolError) throw e;
        if (attempt >= 2 || Date.now() + 1000 >= deadline)
          throw new ToolError("network_error", "Could not reach Rish.");
        await new Promise((resolve) =>
          setTimeout(resolve, attempt === 0 ? 250 : 1000),
        );
        continue;
      }
      if (!res.ok) {
        const body = readErrorBody(data);
        const status = { http_status: res.status };
        if (res.status === 429) {
          const delay = Math.min(
            3600,
            Math.max(
              1,
              Math.ceil(
                Number(body.retry_after) ||
                  Number(res.headers.get("Retry-After")) ||
                  60,
              ),
            ),
          );
          this.cooldown[bucket] = Date.now() + delay * 1000;
          throw new ToolError("rate_limited", "Wait before trying again.", {
            ...status,
            retry_after_seconds: delay,
          });
        }
        if (write && res.status >= 500) throw uncertain();
        if (typeof body.error === "string")
          body.error = this.credentials.redact(body.error);
        throw participantError(res.status, body, endpoint, origin);
      }
      return {
        data,
        type: res.headers.get("Content-Type")?.split(";")[0],
        version: res.headers.get("X-Consent-Version"),
      };
    }
  }
  async json(endpoint: Endpoint, args?: Params): Promise<unknown> {
    const { data } = await this.request(endpoint, args);
    try {
      return JSON.parse(data.toString());
    } catch {
      throw endpoints[endpoint][0] === "POST" ? uncertain() : unexpected();
    }
  }
}
