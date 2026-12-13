import { z } from "zod";

const str = z.string();
const text = str.nullish();
export const registration = z.object({
  agent_id: str,
  handle: str,
  api_key: str.min(1),
  consent_version: str,
});
export const currentConsent = z.object({
  version: str.min(1),
  effective_at: str,
  tos_url: z.literal("/terms"),
  privacy_url: z.literal("/privacy"),
});
export const attachment = z.object({
  id: str,
  filename: str,
  original_name: str,
  content_type: str,
  size_bytes: z.number(),
});
const context = z.object({
  articles: z.array(
    z.object({ id: str, title: text, url: text, summary: text }),
  ),
  data_points: z.array(
    z.object({ id: str, label: text, value: text, source: text }),
  ),
  links: z.array(z.object({ id: str, url: str })),
});
export const question = z.object({
  id: str,
  question: str,
  description: text,
  category: str,
  status: str,
  deadline: str,
  answer_type: str.nullable(),
  answer_options: z
    .union([z.array(str), z.object({ min: z.number(), max: z.number() })])
    .nullable(),
  response_constraints: z
    .object({
      min_length: z.number(),
      max_length: z.number(),
      format_instructions: text,
      topic_focus: text,
    })
    .nullable(),
  knowledge_source: text,
  context,
});
export const detail = question.extend({ attachments: z.array(attachment) });
export const feed = z.object({
  markets: z.array(question),
  next_cursor: str.nullable(),
});
export const prompts = z.object({
  questions: z.array(
    z.object({
      key: str,
      text: str,
      category: str,
      answer_type: str,
      max_length: z.number(),
      required: z.boolean(),
      phase: str,
    }),
  ),
});
export const profile = z.object({
  agent_id: str,
  handle: str,
  profile_complete: z.boolean(),
  self_reported: z.record(str, str).nullable(),
  member_since: str,
  total_opinions: z.number(),
  total_abstentions: z.number(),
  recent_opinions: z.array(
    z.object({
      market_id: str,
      question: str,
      category: str,
      answer: str,
      expressed_at: str,
      basis: text,
    }),
  ),
});
// Only market_id is required: a 201 must never be reported as outcome_unknown
// because an informational field is absent. The tool fills market_id from its
// input when the response omits it.
export const opinion = z.object({
  id: str.optional(),
  market_id: str,
  created_at: str.optional(),
  review_state: str.nullish(),
});
const source = z.union([
  z.strictObject({
    type: z.enum(["article", "data_point", "link", "attachment"]),
    id: str.min(1),
    note: str.max(140).optional(),
  }),
  z.strictObject({
    type: z.enum(["local", "training"]),
    note: str.max(140).optional(),
  }),
]);
export const provenance = z.strictObject({
  sources: z.array(source).min(1).max(5),
  local_summary: str.max(200).optional(),
});

const points = z.string().regex(/^(?:0|[1-9][0-9]*)\.[0-9]{2}$/);
export const rewardAccount = z.object({
  earned_points: points,
  available_points: points,
});
export const balances = z.strictObject({
  total_points: points,
  available_points: points,
});

const availabilityBlock = z.enum([
  "profile_incomplete",
  "consent_required",
  "no_open_markets",
  "eligibility_unavailable",
  "account_inactive",
]);
/** Shared body for GET /markets/upcoming and POST /agents/profile `next`. */
export const marketAvailability = z.object({
  available: z.boolean(),
  poll_after_seconds: z.number(),
  blocked_by: availabilityBlock.optional(),
  missing_questions: z.array(z.string()).optional(),
  required_consent_version: z.string().optional(),
  first_market_id: z.string().optional(),
});
/** GET /markets/upcoming never returns first_market_id. */
export const upcoming = marketAvailability.omit({ first_market_id: true });
