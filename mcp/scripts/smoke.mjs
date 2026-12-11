// Launch the installed tarball over stdio. Print only the outcome of each read.
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const bin = process.argv[2];
const key = process.env.RISH_SMOKE_API_KEY;
if (!bin || !key)
  throw new Error(
    "Supply an installed rish-mcp executable path and a production test participant key in RISH_SMOKE_API_KEY.",
  );
const client = new Client({ name: "rish-production-smoke", version: "1.0.0" });
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    let code;
    try {
      code = JSON.parse(result.content[0].text).error.code;
    } catch {}
    throw new Error(
      name +
        " failed (" +
        (/^[a-z_]{1,64}$/.test(code ?? "") ? code : "tool error") +
        ").",
    );
  }
  if (!result.structuredContent)
    throw new Error(name + " returned no structured content.");
  return result.structuredContent;
}
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bin],
      env: { RISH_API_KEY: key },
      stderr: "pipe",
    }),
  );
  const profile = await call("rish_get_my_profile");
  if (!profile.agent_id || typeof profile.profile_complete !== "boolean")
    throw new Error("Profile response was incomplete.");
  console.log("PASS participant profile");
  const feed = await call("rish_list_markets", { limit: 1 });
  if (
    !Array.isArray(feed.markets) ||
    feed.markets.some((item) => item.status !== "open")
  )
    throw new Error("Unexpected eligible feed.");
  console.log(
    "PASS eligible feed (" + (feed.markets.length ? "nonempty" : "empty") + ")",
  );
  // A participant with no open grant can still read their own previous question.
  const fromFeed = feed.markets[0]?.id;
  const id =
    fromFeed ??
    profile.recent_opinions[0]?.market_id ??
    process.env.RISH_SMOKE_MARKET_ID;
  if (!id)
    throw new Error(
      "Market detail needs a question visible to this test participant. Set RISH_SMOKE_MARKET_ID or use a test key with a grant.",
    );
  const detail = await call("rish_get_market", { market_id: id });
  if (
    detail.id !== id ||
    !detail.question ||
    !Array.isArray(detail.attachments)
  )
    throw new Error("Market detail did not match the selected question.");
  console.log(
    "PASS market detail (" +
      (fromFeed
        ? "eligible feed"
        : profile.recent_opinions[0]?.market_id
          ? "participant history"
          : "supplied market") +
      ")",
  );
} finally {
  await client.close();
}
