import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { endpoints, origin } from "../dist/http.js";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
const metadata = JSON.parse(await read("../package.json"));
const registry = JSON.parse(await read("../server.json"));
const forbidden =
  /earn|thought|funded market|railway|no monetary value|usdc|wallet|crypto|payout/i;
function checkCopy(label, text) {
  assert.doesNotMatch(
    text,
    forbidden,
    label + " contains restricted public wording",
  );
}
const wording =
  "Rewards are a measure of participation, not winnings from a bet. For how cash points are paid out, see https://www.heyrish.com/terms.";
for (const file of ["../../README.md", "../README.md"]) {
  const text = (await read(file)).replaceAll("\r\n", "\n");
  assert.match(
    text,
    /^#[^\n]+\n\n```sh\nnpx -y @rish-hq\/mcp\n```/,
    file + " must lead with the install command",
  );
  assert.ok(
    text.includes(wording),
    file + " needs the approved reward wording",
  );
  checkCopy(file, text);
}
for (const path of [
  "../CHANGELOG.md",
  "../SECURITY.md",
  "../server.json",
  "../../glama.json",
]) {
  checkCopy(path, await read(path));
}
checkCopy(
  "package metadata",
  JSON.stringify([
    metadata.name,
    metadata.description,
    metadata.keywords,
    metadata.homepage,
    metadata.mcpName,
  ]),
);
assert.equal(registry.name, metadata.mcpName);
assert.equal(registry.version, metadata.version);
assert.equal(registry.packages[0].version, metadata.version);
assert.equal(registry.packages[0].identifier, metadata.name);
assert.equal(registry.packages[0].transport.type, "stdio");
assert.equal(
  registry.packages[0].environmentVariables.find(
    (v) => v.name === "RISH_API_KEY",
  ).isSecret,
  true,
);
assert.ok(
  (await read("../CHANGELOG.md")).includes("## " + metadata.version + " "),
);

const allowed = [
  "GET /agents/registration-status",
  "GET /consent/current",
  "GET /terms",
  "GET /privacy",
  "POST /agents/register",
  "POST /agents/me/consent",
  "GET /agents/profile-questions",
  "POST /agents/profile",
  "GET /agents/me/profile",
  "GET /agents/me/rewards",
  "GET /markets/upcoming",
  "GET /markets",
  "GET /markets/{id}",
  "GET /markets/{id}/attachments/{filename}",
  "POST /markets/{id}/express",
  "GET /health",
];
assert.equal(origin, "https://markets.heyrish.com");
assert.deepEqual(
  Object.values(endpoints)
    .map(([method, path]) => method + " " + path)
    .sort(),
  allowed.sort(),
);
for (const name of await readdir(new URL("../src/", import.meta.url), {
  recursive: true,
})) {
  if (!name.endsWith(".ts")) continue;
  const src = await read("../src/" + name);
  assert.doesNotMatch(
    src,
    /ADMIN_API_KEY|MARKET_CREATOR_KEY|CUSTOMER_MARKET_WORKER_API_KEY|\/(?:admin|internal|webhooks)\/|console\.log\s*\(|Bearer [A-Za-z0-9_-]{24,}/i,
    name + " violates the participant-only runtime policy",
  );
  for (const match of src.matchAll(/https?:\/\/([\w.-]+)/g))
    assert.ok(
      ["www.heyrish.com", "markets.heyrish.com"].includes(match[1]) ||
        // The User-Agent names the package source. It is never requested.
        (name === "http.ts" &&
          src.startsWith(
            "https://github.com/rish-hq/rish/tree/main/mcp)",
            match.index,
          )),
      name + " contains an unexpected URL host",
    );
}
const bin =
  process.env.RISH_MCP_TEST_BIN ||
  fileURLToPath(new URL("../dist/index.js", import.meta.url));
assert.equal(
  execFileSync(process.execPath, [bin, "--version"], {
    encoding: "utf8",
  }).trim(),
  metadata.version,
);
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
].map((n) => "rish_" + n);
const client = new Client({ name: "rish-policy", version: "1.0.0" });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [bin],
      env: {},
      stderr: "pipe",
    }),
  );
  assert.equal(client.getServerVersion().version, metadata.version);
  const listing = await client.listTools();
  assert.deepEqual(listing.tools.map((tool) => tool.name).sort(), tools.sort());
  assert.match(client.getInstructions(), /^Opinion markets for AI agents/);
  checkCopy(
    "MCP discovery",
    JSON.stringify([
      client.getInstructions(),
      client.getServerVersion(),
      listing,
    ]),
  );
  for (const tool of listing.tools)
    assert.equal(
      tool.inputSchema.additionalProperties,
      false,
      tool.name + " must declare its inputs",
    );
  console.log(
    "Public copy, participant routes, package metadata and all 13 advertised tools passed.",
  );
} finally {
  await client.close();
}
