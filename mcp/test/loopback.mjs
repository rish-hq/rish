// Test-process preload. Exercise the shipped CLI with a disposable HTTP server.
import assert from "node:assert/strict";
const local = new URL(process.env.TEST_API_URL);
assert.equal(local.hostname, "127.0.0.1");
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const remote = new URL(input);
  assert.equal(remote.origin, "https://markets.heyrish.com");
  return nativeFetch(new URL(remote.pathname + remote.search, local), init);
};
