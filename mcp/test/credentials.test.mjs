import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Credentials } from "../dist/credentials.js";

const participant = {
  agent_id: "local-id",
  handle: "local-handle",
  api_key: "local-test-key",
};

async function configDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "rish-key-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("keychain registration preflight must succeed before requesting a one-time key", async (t) => {
  for (const mode of ["auto", "keychain"]) {
    const directory = await configDirectory(t);
    const create = t.mock.fn(async () => participant);
    let probed = false;
    const entry = async (_directory, account) => {
      if (account === "default") return { getPassword: async () => null };
      assert.match(account, /^probe-/);
      return {
        setPassword: async () => {
          probed = true;
          throw new Error("Keychain is locked");
        },
      };
    };
    const credentials = new Credentials(
      { RISH_MCP_CONFIG_DIR: directory, RISH_MCP_KEY_STORE: mode },
      entry,
    );
    await assert.rejects(credentials.register(create), {
      code: "key_store_failed",
      message: /RISH_MCP_KEY_STORE=file/,
    });
    assert.equal(probed, true);
    assert.equal(create.mock.callCount(), 0);
    assert.deepEqual(await readdir(directory), []);
  }
});

test("default registration uses the keychain and a new instance recovers the participant", async (t) => {
  const directory = await configDirectory(t);
  const env = { RISH_MCP_CONFIG_DIR: directory };
  const passwords = new Map();
  const entry = async (path, account) => {
    assert.equal(path, directory);
    return {
      getPassword: async () => passwords.get(account) ?? null,
      setPassword: async (value) => passwords.set(account, value),
      deletePassword: async () => passwords.delete(account),
    };
  };
  const create = t.mock.fn(async () => participant);
  const first = new Credentials(env, entry);
  assert.deepEqual(await first.register(create), {
    agent_id: "local-id",
    handle: "local-handle",
    key_stored: true,
  });
  assert.deepEqual([...passwords], [["default", participant.api_key]]);
  assert.deepEqual(await readdir(directory), ["backend"]);
  assert.equal(await readFile(join(directory, "backend"), "utf8"), "keychain");
  const next = new Credentials(env, entry);
  assert.equal(await next.get(), participant.api_key);
  await assert.rejects(next.register(create), { code: "already_configured" });
  assert.equal(create.mock.callCount(), 1);
  const fileMode = new Credentials(
    { ...env, RISH_MCP_KEY_STORE: "file" },
    entry,
  );
  await assert.rejects(fileMode.get(), {
    code: "key_store_failed",
    message: /uses the OS keychain/,
  });
});

for (const marker of [false, true]) {
  test(
    "reusing legacy plaintext requires explicit file mode " +
      (marker ? "with" : "without") +
      " a marker",
    async (t) => {
      const directory = await configDirectory(t);
      const env = { RISH_MCP_CONFIG_DIR: directory };
      await writeFile(
        join(directory, "credentials.json"),
        JSON.stringify(participant),
        { mode: 0o600 },
      );
      if (marker) await writeFile(join(directory, "backend"), "file");
      const entry = t.mock.fn();
      const create = t.mock.fn(async () => participant);
      for (const mode of [undefined, "auto", "keychain"]) {
        const credentials = new Credentials(
          { ...env, RISH_MCP_KEY_STORE: mode },
          entry,
        );
        const error = {
          code: "key_store_failed",
          message: /RISH_MCP_KEY_STORE=file/,
        };
        await assert.rejects(credentials.get(), error);
        await assert.rejects(credentials.register(create), error);
      }
      const stderr = t.mock.method(process.stderr, "write", () => true);
      for (let session = 1; session <= 2; session++) {
        const credentials = new Credentials(
          { ...env, RISH_MCP_KEY_STORE: "file" },
          entry,
        );
        assert.equal(await credentials.get(), participant.api_key);
        await assert.rejects(credentials.register(create), {
          code: "already_configured",
        });
        assert.equal(stderr.mock.callCount(), session);
        const warning = stderr.mock.calls[session - 1].arguments[0];
        assert.match(warning, /plaintext/i);
        assert.ok(!warning.includes(participant.api_key));
      }
      assert.equal(create.mock.callCount(), 0);
      assert.equal(entry.mock.callCount(), 0);
    },
  );
}

test("an environment key takes precedence over stored credentials and precludes registration", async (t) => {
  const directory = await configDirectory(t);
  await writeFile(
    join(directory, "credentials.json"),
    JSON.stringify(participant),
    { mode: 0o600 },
  );
  const entry = t.mock.fn();
  const create = t.mock.fn(async () => participant);
  const explicit = "explicit-local-test-key";
  const credentials = new Credentials(
    { RISH_MCP_CONFIG_DIR: directory, RISH_API_KEY: explicit },
    entry,
  );
  assert.equal(await credentials.get(), explicit);
  assert.equal(credentials.redact(explicit), "[redacted]");
  await assert.rejects(credentials.register(create), {
    code: "already_configured",
  });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(entry.mock.callCount(), 0);
});
