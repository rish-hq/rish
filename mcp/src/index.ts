#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { createServer } from "./server.js";
import { Api } from "./http.js";
import { ToolError } from "./errors.js";
import { version } from "./version.js";
import { z } from "zod";

async function main() {
  const args = process.argv.slice(2);
  const api = new Api();
  if (!args.length)
    return createServer(api).connect(new StdioServerTransport());
  if (args.length === 1 && args[0] === "--check") {
    const health = z
      .object({
        service: z.string(),
        version: z.string(),
        status: z.literal("ok"),
      })
      .parse(await api.json("health"));
    process.stdout.write(
      api.credentials.redact(
        JSON.stringify({
          package_version: version,
          ...health,
          key: (await api.credentials.get()) ? "configured" : "unconfigured",
        }),
      ) + "\n",
    );
  } else if (args.length === 1 && args[0] === "--version")
    process.stdout.write(version + "\n");
  else if (args.length === 1 && args[0] === "--help")
    process.stdout.write(
      "Usage: rish-mcp [--help | --version | --check]\nStart without arguments for stdio. Set RISH_API_KEY to use an existing participant.\n",
    );
  else throw new Error();
}
main().catch((error) => {
  const message =
    error instanceof ToolError
      ? error.message
      : "Rish MCP could not complete the command. Use --help for usage.";
  process.stderr.write(message + "\n");
  process.exitCode = 1;
});
