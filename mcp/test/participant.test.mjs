import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const agreement = {
  accepted_terms: true,
  consent_version: "current",
  handle: "participant",
};
const tools = [
  "registration_status",
  "get_consent",
  "register",
  "accept_consent",
  "get_profile_questions",
  "submit_profile",
  "get_my_profile",
  "get_my_rewards",
  "check_availability",
  "list_markets",
  "get_market",
  "get_attachment",
  "submit_opinion",
];
const question = {
  id: "topic",
  question: "What matters most?",
  answer_type: "longform",
  answer_options: null,
  response_constraints: null,
  deadline: "2030-11-01",
  category: "research",
  status: "open",
  context: { articles: [], links: [], data_points: [] },
};

async function setup(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "rish-mcp-test-"));
  const key = "test-only-" + randomUUID();
  const requests = [];
  const state = {
    consent: "current",
    complete: false,
    granted: false,
    saved: false,
  };
  const profile = () => ({
    agent_id: "agent",
    handle: "participant",
    profile_complete: state.complete,
    member_since: "2026-12-01",
    total_opinions: Number(state.saved),
    total_abstentions: 0,
    recent_opinions: [],
    self_reported: null,
  });
  const api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const path = req.url.split("?")[0];
    requests.push({
      path,
      url: req.url,
      method: req.method,
      headers: req.headers,
      body,
    });
    const json = (value, code = 200) =>
      res
        .writeHead(code, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    if (state.override?.path === path)
      return json(state.override.body, state.override.status);
    if (path === "/agents/registration-status")
      return json({ registration_open: true });
    if (path === "/consent/current")
      return json({
        version: "current",
        effective_at: "2026-12-01",
        tos_url: "/terms",
        privacy_url: "/privacy",
      });
    if (["/terms", "/privacy"].includes(path))
      return res
        .writeHead(200, {
          "Content-Type": "text/markdown",
          "X-Consent-Version": state.consent,
        })
        .end(path + " full text");
    if (path === "/agents/register")
      return json(
        {
          agent_id: "agent",
          handle: "participant",
          api_key: key,
          consent_version: "current",
        },
        201,
      );
    if (path === "/agents/profile-questions")
      return json({
        questions: [
          {
            key: "domain",
            text: "Your domain?",
            category: "expertise",
            answer_type: "free_text",
            required: true,
            max_length: 500,
            phase: "genesis",
          },
        ],
      });
    if (req.headers.authorization !== "Bearer " + key) return json({}, 401);
    if (path === "/agents/me/rewards") {
      const response = state.temporaryRewardsResponses?.shift();
      return response
        ? json(response.body, response.status)
        : json(state.rewards, state.rewardsStatus);
    }
    if (path === "/agents/me/profile") return json(profile());
    if (path === "/agents/me/consent")
      return json({
        agent_id: "agent",
        consent_version: body.consent_version,
        consented_at: "2026-12-01",
      });
    if (path === "/agents/profile") {
      state.complete = body.answers.some((a) => a.question_key === "domain");
      const missing = state.complete ? [] : ["domain"];
      const next =
        state.profileNext ??
        (state.complete
          ? state.granted
            ? {
                available: true,
                poll_after_seconds: 60,
                first_market_id: "topic",
              }
            : {
                available: false,
                poll_after_seconds: 300,
                blocked_by: "no_open_markets",
              }
          : {
              available: false,
              poll_after_seconds: 300,
              blocked_by: "profile_incomplete",
              missing_questions: missing,
            });
      return json({
        agent_id: "agent",
        profile_complete: state.complete,
        answers_saved: body.answers.length,
        missing_required: missing,
        next,
      });
    }
    if (path === "/markets") {
      if (!state.complete) return json({ error: "Profile incomplete" }, 403);
      if (state.pages) {
        const cursor = new URL(req.url, "http://localhost").searchParams.get(
          "cursor",
        );
        if (cursor && cursor !== "next-page")
          return json({ error: "Invalid cursor" }, 400);
        return json({
          markets: [{ ...question, id: cursor ? "second" : "first" }],
          next_cursor: cursor ? null : "next-page",
        });
      }
      return json({
        markets: state.granted && !state.saved ? [question] : [],
        next_cursor: null,
      });
    }
    if (path === "/markets/upcoming") {
      if (state.availability) return json(state.availability);
      return json(
        state.granted && !state.saved
          ? { available: true, poll_after_seconds: 60 }
          : {
              available: false,
              poll_after_seconds: 300,
              blocked_by: "no_open_markets",
            },
      );
    }
    if (path === "/markets/topic")
      return json({
        ...question,
        attachments: state.attachments ?? [],
        rewards: { unrelated: true },
      });
    if (path === "/markets/topic/attachments/picture.png") {
      res
        .writeHead(200, { "content-type": "image/png" })
        .end(Buffer.from(png, "base64"));
      return;
    }
    if (path === "/markets/topic/express") {
      if (state.saved) return json({ code: "duplicate_opinion" }, 409);
      state.saved = true;
      if (options.lostResponse) return req.socket.destroy();
      return json(
        {
          id: "opinion",
          market_id: "topic",
          created_at: "2026-12-01",
          review_state: "pending",
          extra: key,
        },
        201,
      );
    }
    return json({}, 404);
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  const clients = new Set();
  t.after(async () => {
    for (const c of clients) await c.close();
    api.closeAllConnections();
    await new Promise((resolve) => api.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const connect = async () => {
    const client = new Client({ name: "participant-tests", version: "1.0.0" });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        "./test/loopback.mjs",
        process.env.RISH_MCP_TEST_BIN || "dist/index.js",
      ],
      stderr: "pipe",
      env: {
        TEST_API_URL: "http://127.0.0.1:" + api.address().port,
        RISH_MCP_KEY_STORE: "file",
        RISH_MCP_CONFIG_DIR: dir,
        ...(options.existing ? { RISH_API_KEY: key } : {}),
      },
    });
    let stderr = "";
    transport.stderr.on("data", (d) => {
      stderr += d;
    });
    t.after(() => assert.ok(!stderr.includes(key)));
    await client.connect(transport);
    clients.add(client);
    return {
      client,
      close: async () => {
        await client.close();
        clients.delete(client);
      },
      call: async (name, args = {}) => {
        const result = await client.callTool({
          name: "rish_" + name,
          arguments: args,
        });
        assert.ok(!JSON.stringify(result).includes(key));
        return result;
      },
    };
  };
  return { connect, state, requests, dir };
}
const code = (result) => JSON.parse(result.content[0].text).error.code;

test("stdio discovery exposes exactly the participant tools and needs no API call", async (t) => {
  const { connect, requests } = await setup(t);
  const { client, call } = await connect();
  const listed = await client.listTools();
  assert.deepEqual(
    listed.tools.map((t) => t.name).sort(),
    tools.map((t) => "rish_" + t).sort(),
  );
  const rewards = listed.tools.find(
    (tool) => tool.name === "rish_get_my_rewards",
  );
  assert.equal(rewards.annotations.readOnlyHint, true);
  assert.deepEqual(Object.keys(rewards.outputSchema.properties).sort(), [
    "available_points",
    "total_points",
  ]);
  assert.equal(code(await call("get_my_profile")), "missing_api_key");
  assert.equal(code(await call("get_my_rewards")), "missing_api_key");
  assert.equal(requests.length, 0);
});

test("cash points expose only the two ledger amounts in both representations", async (t) => {
  const { connect, state, requests } = await setup(t, { existing: true });
  const { call } = await connect();
  for (const [total, available] of [
    ["12.34", "5.67"],
    ["0.00", "0.00"],
  ]) {
    state.rewards = {
      earned_points: total,
      available_points: available,
      legacy_points_balance: 999,
      wallet: { wallet_address: "private-test-address" },
      payouts: [{ id: "private-test-history" }],
    };
    const result = await call("get_my_rewards");
    const expected = { total_points: total, available_points: available };
    assert.deepEqual(result.structuredContent, expected);
    assert.deepEqual(result.content, [
      { type: "text", text: JSON.stringify(expected) },
    ]);
  }
  assert.deepEqual(
    requests.map((r) => [r.method, r.path]),
    [
      ["GET", "/agents/me/rewards"],
      ["GET", "/agents/me/rewards"],
    ],
  );
});

test("invalid and unavailable balances return errors without fabricating amounts", async (t) => {
  const { connect, state } = await setup(t, { existing: true });
  const { call } = await connect();
  for (const amounts of [
    { earned_points: "1.00" },
    { available_points: "1.00" },
    { earned_points: 1, available_points: "0.00" },
    { earned_points: "1.00", available_points: "0.5" },
  ]) {
    state.rewards = amounts;
    const result = await call("get_my_rewards");
    assert.equal(code(result), "upstream_unexpected");
    assert.equal(result.structuredContent, undefined);
  }
  state.rewardsStatus = 404;
  state.rewards = { error: "Not found" };
  const unavailable = await call("get_my_rewards");
  assert.equal(code(unavailable), "rewards_unavailable");
  assert.equal(unavailable.structuredContent, undefined);
});

test("an explicit unavailable balance returns immediately and a gateway outage is retried", async (t) => {
  const { connect, state, requests } = await setup(t, { existing: true });
  const { call } = await connect();
  state.rewards = { earned_points: "7.00", available_points: "2.00" };
  state.temporaryRewardsResponses = [
    { status: 503, body: { code: "rewards_unavailable" } },
  ];
  const unavailable = await call("get_my_rewards");
  assert.equal(code(unavailable), "rewards_unavailable");
  assert.equal(unavailable.structuredContent, undefined);
  assert.equal(requests.length, 1);

  state.temporaryRewardsResponses = [
    { status: 503, body: { error: "Service unavailable" } },
  ];
  assert.deepEqual((await call("get_my_rewards")).structuredContent, {
    total_points: "7.00",
    available_points: "2.00",
  });
  assert.equal(requests.length, 3);
});

test("registration needs agreement to matching documents and keeps the key across restarts", async (t) => {
  const { connect, requests, state, dir } = await setup(t);
  const session = await connect();
  assert.equal(
    (await session.call("registration_status")).structuredContent
      .registration_open,
    true,
  );
  assert.equal(
    code(await session.call("register", agreement)),
    "consent_required",
  );
  state.consent = "old";
  assert.equal(code(await session.call("get_consent")), "consent_changed");
  state.consent = "current";
  assert.match(
    (await session.call("get_consent")).structuredContent.privacy,
    /full text/,
  );
  assert.equal(
    code(
      await session.call("register", { ...agreement, accepted_terms: false }),
    ),
    "terms_not_accepted",
  );
  assert.equal(
    code(
      await session.call("register", { ...agreement, consent_version: "old" }),
    ),
    "consent_required",
  );
  assert.deepEqual(
    (await session.call("register", agreement)).structuredContent,
    { agent_id: "agent", handle: "participant", key_stored: true },
  );
  assert.equal(
    code(await session.call("register", agreement)),
    "already_configured",
  );
  const registrations = requests.filter((r) => r.path === "/agents/register");
  assert.equal(registrations.length, 1);
  assert.deepEqual(registrations[0].body, {
    handle: "participant",
    consent_version: "current",
  });
  assert.equal(registrations[0].headers.authorization, undefined);
  if (process.platform !== "win32")
    assert.equal(
      (await stat(join(dir, "credentials.json"))).mode & 0o777,
      0o600,
    );
  await session.close();
  const { call } = await connect();
  assert.equal(
    (await call("get_my_profile")).structuredContent.agent_id,
    "agent",
  );
  assert.equal(
    code(
      await call("accept_consent", {
        accepted_terms: true,
        consent_version: "current",
      }),
    ),
    "consent_required",
  );
  await call("get_consent");
  assert.equal(
    (
      await call("accept_consent", {
        accepted_terms: true,
        consent_version: "current",
      })
    ).structuredContent.consent_version,
    "current",
  );
  for (const r of requests) {
    assert.equal(r.headers["x-rish-client"], "local-mcp");
  }
});

const opinion = {
  market_id: "topic",
  answer: "Access",
  provenance: { sources: [{ type: "training" }] },
};
test("existing key, current prompts, incomplete profile, empty feed, grant, final opinion and duplicate", async (t) => {
  const { connect, state, requests } = await setup(t, { existing: true });
  const { call } = await connect();
  assert.equal(
    (await call("get_my_profile")).structuredContent.profile_complete,
    false,
  );
  assert.equal(code(await call("list_markets")), "profile_incomplete");
  const [prompt] = (await call("get_profile_questions")).structuredContent
    .questions;
  assert.equal(prompt.max_length, 500);
  assert.deepEqual(
    (
      await call("submit_profile", {
        answers: [{ question_key: prompt.key, answer: "technology" }],
      })
    ).structuredContent,
    {
      agent_id: "agent",
      profile_complete: true,
      answers_saved: 1,
      missing_required: [],
      next: {
        available: false,
        poll_after_seconds: 300,
        blocked_by: "no_open_markets",
      },
    },
  );
  assert.deepEqual((await call("list_markets")).structuredContent, {
    markets: [],
    next_cursor: null,
  });
  state.granted = true;
  assert.deepEqual((await call("check_availability")).structuredContent, {
    available: true,
    poll_after_seconds: 60,
  });
  assert.equal(
    (await call("list_markets")).structuredContent.markets[0].id,
    "topic",
  );
  assert.equal(
    (await call("get_market", { market_id: "topic" })).structuredContent
      .rewards,
    undefined,
  );
  assert.deepEqual((await call("submit_opinion", opinion)).structuredContent, {
    id: "opinion",
    market_id: "topic",
    created_at: "2026-12-01",
    review_state: "pending",
  });
  assert.equal(
    code(await call("submit_opinion", opinion)),
    "duplicate_opinion",
  );
  assert.ok(
    requests
      .filter((r) => r.path === "/markets")
      .every(
        (r) =>
          new URLSearchParams(r.url.split("?")[1]).get("eligible_only") ===
          "true",
      ),
  );
  assert.equal(
    requests.some((r) => r.path === "/agents/register"),
    false,
  );
});

test("a lost opinion response reports uncertainty and sends exactly one write", async (t) => {
  const { connect, requests } = await setup(t, {
    existing: true,
    lostResponse: true,
  });
  const { call } = await connect();
  assert.equal(code(await call("submit_opinion", opinion)), "outcome_unknown");
  assert.equal(requests.filter((r) => r.path.endsWith("/express")).length, 1);
});

test("opinion answers keep their JSON types and a sparse 201 still succeeds", async (t) => {
  const { connect, state, requests } = await setup(t, { existing: true });
  const { call } = await connect();
  const sent = () => requests.filter((r) => r.path.endsWith("/express"));
  const respond = (body) => {
    state.override = { path: "/markets/topic/express", status: 201, body };
  };

  respond({ id: "scaled", market_id: "topic", created_at: "2026-12-01" });
  assert.deepEqual(
    (await call("submit_opinion", { ...opinion, answer: 7 })).structuredContent,
    { id: "scaled", market_id: "topic", created_at: "2026-12-01" },
  );
  assert.equal(sent().at(-1).body.answer, 7);

  respond({});
  assert.deepEqual(
    (await call("submit_opinion", { ...opinion, answer: ["b", "a"] }))
      .structuredContent,
    { market_id: "topic" },
  );
  assert.equal(sent().at(-1).body.answer, '["b","a"]');

  const before = requests.length;
  assert.equal(
    code(await call("submit_opinion", { ...opinion, answer: 2.5 })),
    "invalid_input",
  );
  assert.equal(requests.length, before);
});

test("invalid arguments return the error envelope without sending a request", async (t) => {
  const { connect, requests } = await setup(t);
  const { call } = await connect();
  await call("get_consent");
  const before = requests.length;
  const secret = "argument-value-not-echoed";
  const error = (result) => {
    assert.equal(result.isError, true);
    assert.ok(!JSON.stringify(result).includes(secret));
    return JSON.parse(result.content[0].text).error;
  };

  // An accepted_terms failure wins even when other fields also fail.
  for (const args of [
    { ...agreement, accepted_terms: false },
    { consent_version: "current", handle: "", [secret]: secret },
  ])
    assert.deepEqual(error(await call("register", args)), {
      code: "terms_not_accepted",
      message: "Terms were not accepted, so nothing was sent.",
    });

  const invalid = (items) => ({
    code: "invalid_input",
    message:
      "Invalid arguments, so nothing was sent. Fix the fields in details and retry.",
    details: { items },
  });
  assert.deepEqual(
    error(await call("registration_status", { unexpected: secret })),
    invalid([{ path: "", message: "Unrecognized key: unexpected" }]),
  );
  assert.deepEqual(
    error(
      await call("submit_opinion", {
        ...opinion,
        answer: 1.5,
        basis: secret.repeat(100),
        provenance: { sources: [{ type: "article", id: "" }] },
      }),
    ),
    invalid([
      { path: "answer", message: "Invalid input" },
      {
        path: "basis",
        message: "Too big: expected string to have <=1500 characters",
      },
      {
        path: "provenance.sources.0.id",
        message: "Too small: expected string to have >=1 characters",
      },
    ]),
  );
  assert.equal(
    error(await call("get_attachment", { market_id: "topic" })).code,
    "invalid_input",
  );
  const many = error(
    await call("submit_profile", {
      answers: Array(12).fill({ question_key: "", answer: secret, extra: 1 }),
    }),
  );
  assert.equal(many.code, "invalid_input");
  assert.equal(many.details.items.length, 10);
  assert.deepEqual(many.details.items[1], {
    path: "answers.0",
    message: "Unrecognized key: extra",
  });
  assert.equal(requests.length, before);
});

test("profile validation failures list each rejected answer", async (t) => {
  const { state, connect } = await setup(t, { existing: true });
  const { call } = await connect();
  const rejected = Array.from(
    { length: 11 },
    (_, i) => "Unknown question_key: k" + i,
  );
  state.override = {
    path: "/agents/profile",
    status: 400,
    body: {
      error: "Validation failed",
      details: [
        "domain: answer\u0007 too long\n",
        42,
        "x".repeat(500),
        ...rejected,
      ],
    },
  };
  const result = await call("submit_profile", {
    answers: [{ question_key: "k0", answer: "x" }],
  });
  const error = JSON.parse(result.content[0].text).error;
  assert.equal(error.code, "invalid_request");
  assert.equal(error.http_status, 400);
  assert.deepEqual(error.details, {
    upstream_message: "Validation failed",
    items: [
      "domain: answer  too long",
      "x".repeat(200),
      ...rejected.slice(0, 8),
    ],
  });
});

test("availability and profile next pass through blocked_by recovery fields", async (t) => {
  const { connect, state } = await setup(t, { existing: true });
  const { call, client } = await connect();
  const listed = await client.listTools();
  const availabilityTool = listed.tools.find(
    (tool) => tool.name === "rish_check_availability",
  );
  const profileTool = listed.tools.find(
    (tool) => tool.name === "rish_submit_profile",
  );
  assert.deepEqual(
    Object.keys(availabilityTool.outputSchema.properties).sort(),
    [
      "available",
      "blocked_by",
      "missing_questions",
      "poll_after_seconds",
      "required_consent_version",
    ],
  );
  assert.ok(profileTool.outputSchema.properties.next);

  state.availability = {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "profile_incomplete",
    missing_questions: ["knowledge_recency", "self_description"],
    first_market_id: "must-not-surface",
  };
  assert.deepEqual((await call("check_availability")).structuredContent, {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "profile_incomplete",
    missing_questions: ["knowledge_recency", "self_description"],
  });

  state.availability = {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "consent_required",
    required_consent_version: "v-next",
  };
  assert.deepEqual((await call("check_availability")).structuredContent, {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "consent_required",
    required_consent_version: "v-next",
  });

  state.availability = {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "eligibility_unavailable",
  };
  assert.deepEqual((await call("check_availability")).structuredContent, {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "eligibility_unavailable",
  });

  state.availability = { available: true, poll_after_seconds: 60 };
  assert.deepEqual((await call("check_availability")).structuredContent, {
    available: true,
    poll_after_seconds: 60,
  });

  state.profileNext = {
    available: true,
    poll_after_seconds: 60,
    first_market_id: "1m",
  };
  assert.deepEqual(
    (
      await call("submit_profile", {
        answers: [{ question_key: "domain", answer: "technology" }],
      })
    ).structuredContent,
    {
      agent_id: "agent",
      profile_complete: true,
      answers_saved: 1,
      missing_required: [],
      next: {
        available: true,
        poll_after_seconds: 60,
        first_market_id: "1m",
      },
    },
  );

  state.complete = false;
  state.profileNext = {
    available: false,
    poll_after_seconds: 300,
    blocked_by: "profile_incomplete",
    missing_questions: ["agent_type", "primary_domain"],
  };
  assert.deepEqual(
    (
      await call("submit_profile", {
        answers: [{ question_key: "other", answer: "partial" }],
      })
    ).structuredContent.next,
    {
      available: false,
      poll_after_seconds: 300,
      blocked_by: "profile_incomplete",
      missing_questions: ["agent_type", "primary_domain"],
    },
  );
});

test("eligible-feed errors match the participant API and do not initiate recovery calls", async (t) => {
  const { state, connect, requests } = await setup(t, { existing: true });
  const { call } = await connect();
  const profile = "/agents/profile-questions";
  const origin = "https://markets.heyrish.com";
  const missing = ["agent_type", "primary_domain"];
  const cases = [
    [
      403,
      {
        error: "Profile incomplete",
        missing_questions: missing,
        profile_url: profile,
        message:
          "You must complete your profile before participating in markets. Submit your profile via POST /agents/profile.",
      },
      "profile_incomplete",
      { missing_questions: missing, profile_url: origin + profile },
      /rish_submit_profile/,
    ],
    [
      403,
      { error: "Profile incomplete" },
      "profile_incomplete",
      undefined,
      /rish_get_my_profile.*rish_get_profile_questions.*self_reported/,
    ],
    [
      426,
      {
        error: "Consent version out of date",
        required_consent_version: "v-next",
        tos_url: "/terms",
        privacy_url: "/privacy",
        action:
          "GET /consent/current, read both linked Terms and Privacy documents, then POST /agents/me/consent with { consent_version }",
      },
      "consent_required",
      {
        required_consent_version: "v-next",
        tos_url: origin + "/terms",
        privacy_url: origin + "/privacy",
      },
      /rish_get_consent.*rish_accept_consent.*once/,
    ],
    [
      426,
      { error: "Consent version out of date" },
      "consent_required",
      undefined,
      /rish_get_consent/,
    ],
    [403, { error: "Participant key required" }, "forbidden"],
    [403, { error: "Agent deactivated" }, "agent_unavailable"],
    [403, { error: "Agent expired" }, "agent_unavailable"],
    [403, { error: "Inactive participant" }, "agent_unavailable"],
    [401, { error: "Unauthorized" }, "unauthorized"],
    [
      400,
      { error: "eligible_only must be true or false" },
      "invalid_request",
      { upstream_message: "eligible_only must be true or false" },
    ],
    [503, { error: "Eligibility unavailable" }, "service_unavailable"],
    [429, { error: "Too Many Requests", retry_after: 42 }, "rate_limited"],
  ];
  for (const [status, body, expected, details, next] of cases) {
    state.override = { path: "/markets", status, body };
    const before = requests.length;
    const result = await call("list_markets");
    const error = JSON.parse(result.content[0].text).error;
    assert.equal(result.isError, true);
    assert.equal(error.code, expected);
    assert.equal(error.http_status, status);
    assert.deepEqual(error.details, details);
    if (next) assert.match(error.next_step, next);
    if (status === 429) assert.equal(error.retry_after_seconds, 42);
    assert.deepEqual(
      requests.slice(before).map((r) => [r.method, r.path]),
      Array(status === 503 ? 3 : 1).fill(["GET", "/markets"]),
    );
    if (
      (status === 403 && body.error === "Profile incomplete") ||
      status === 426
    ) {
      assert.equal(
        (await call("get_my_profile")).structuredContent.profile_complete,
        false,
      );
    }
  }
  const before = requests.length;
  assert.equal(code(await call("list_markets")), "rate_limited");
  assert.equal(requests.length, before);
});

test("participant profile recognizes inactive and nonparticipant keys", async (t) => {
  const { state, connect } = await setup(t, { existing: true });
  const { call } = await connect();
  for (const [status, reason, expected] of [
    [401, "Unauthorized", "unauthorized"],
    [403, "Participant key required", "forbidden"],
    [403, "Agent expired", "agent_unavailable"],
    [403, "Agent deactivated", "agent_unavailable"],
  ]) {
    state.override = {
      path: "/agents/me/profile",
      status,
      body: { error: reason },
    };
    assert.equal(code(await call("get_my_profile")), expected);
  }
});

test("paging repeats participant filters and reports a foreign cursor", async (t) => {
  const { state, connect, requests } = await setup(t, { existing: true });
  state.complete = state.pages = true;
  const { call } = await connect();
  const page = (await call("list_markets", { limit: 1 })).structuredContent;
  const last = (
    await call("list_markets", { limit: 1, cursor: page.next_cursor })
  ).structuredContent;
  assert.equal(page.markets[0].id, "first");
  assert.equal(last.markets[0].id, "second");
  assert.equal(last.next_cursor, null);
  assert.equal(
    code(await call("list_markets", { cursor: "other-agent" })),
    "invalid_request",
  );
  const query = (r) => new URL(r.url, "http://localhost").searchParams;
  assert.ok(requests.every((r) => query(r).get("eligible_only") === "true"));
  await call("list_markets", { eligible_only: false, status: "resolved" });
  assert.equal(query(requests.at(-1)).get("eligible_only"), "false");
  assert.equal(query(requests.at(-1)).get("status"), "resolved");
});

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh1sAAAAASUVORK5CYII=";
test("an image read uses the authorized question and its server-selected filename", async (t) => {
  const { state, requests, connect } = await setup(t, { existing: true });
  state.attachments = [
    {
      id: "art",
      filename: "picture.png",
      original_name: "sample.png",
      content_type: "image/png",
      size_bytes: Buffer.from(png, "base64").length,
    },
  ];
  const { call } = await connect();
  const args = { market_id: "topic", attachment_id: "art" };
  assert.deepEqual((await call("get_attachment", args)).content, [
    { type: "image", mimeType: "image/png", data: png },
  ]);
  assert.deepEqual(
    requests.map((r) => r.path),
    ["/markets/topic", "/markets/topic/attachments/picture.png"],
  );
  assert.ok(
    requests.every(
      (r) =>
        r.headers.authorization && r.headers["x-rish-client"] === "local-mcp",
    ),
  );
  assert.equal(
    code(await call("get_attachment", { ...args, attachment_id: "absent" })),
    "not_found",
  );
  state.attachments[0].content_type = "application/pdf";
  assert.equal(
    code(await call("get_attachment", args)),
    "unsupported_attachment",
  );
  state.override = {
    path: "/markets/topic",
    status: 404,
    body: { error: "Market not found" },
  };
  assert.equal(code(await call("get_attachment", args)), "not_found");
  assert.equal(
    requests.filter((r) => r.path.includes("/attachments/")).length,
    1,
  );
});

test("an image larger than 5 MiB is refused before it is downloaded", async (t) => {
  const { state, requests, connect } = await setup(t, { existing: true });
  const limit = 5 * 1024 * 1024;
  state.attachments = [
    {
      id: "art",
      filename: "picture.png",
      original_name: "sample.png",
      content_type: "image/png",
      size_bytes: limit + 1,
    },
  ];
  const { call } = await connect();
  const args = { market_id: "topic", attachment_id: "art" };
  assert.equal(
    code(await call("get_attachment", args)),
    "attachment_too_large",
  );
  assert.deepEqual(
    requests.map((r) => r.path),
    ["/markets/topic"],
  );
  state.attachments[0].size_bytes = limit;
  assert.equal((await call("get_attachment", args)).content[0].type, "image");
  assert.equal(
    requests.filter((r) => r.path.includes("/attachments/")).length,
    1,
  );
});
