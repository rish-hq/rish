import { constants } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  readFile,
  unlink,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { ToolError, storageFailure } from "./errors.js";

const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

async function keychainEntry(directory: string, account: string) {
  const { AsyncEntry } = await import("@napi-rs/keyring");
  const scope = createHash("sha256")
    .update(directory)
    .digest("hex")
    .slice(0, 16);
  return new AsyncEntry("rish-mcp", scope + "/" + account);
}

const keychainUnavailable = () =>
  storageFailure(
    "The OS keychain is unavailable. Unlock or configure it, or supply your existing RISH_API_KEY. To opt into plaintext storage, set RISH_MCP_KEY_STORE=file.",
  );

export class Credentials {
  private readonly directory: string;
  private readonly mode: string;
  private readonly envKey?: string;
  // Includes any one-time key already received, even when persistence fails.
  private secrets = new Set<string>();

  private warnedAboutFile = false;

  constructor(
    env: NodeJS.ProcessEnv = process.env,
    private readonly entry = keychainEntry,
  ) {
    const config =
      (process.platform === "win32" ? env.APPDATA : env.XDG_CONFIG_HOME) ||
      join(homedir(), ".config");
    this.directory = resolve(
      env.RISH_MCP_CONFIG_DIR || join(config, "rish-mcp"),
    );
    this.mode = env.RISH_MCP_KEY_STORE || "auto";
    this.envKey = env.RISH_API_KEY;
    if (this.envKey) this.secrets.add(this.envKey);
  }
  toJSON() {
    return "[redacted]";
  }
  redact(text: string) {
    for (const secret of this.secrets)
      text = text.replaceAll(secret, "[redacted]");
    return text;
  }
  private path(name: string) {
    return join(this.directory, name);
  }
  private async fileKey() {
    let file;
    try {
      file = await open(
        this.path("credentials.json"),
        constants.O_RDONLY | (constants.O_NOFOLLOW || 0),
      );
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 16384) throw storageFailure();
      if (process.platform !== "win32" && stat.mode & 0o077)
        await file.chmod(0o600);
      const record = JSON.parse(await file.readFile("utf8"));
      if (typeof record.api_key !== "string" || !record.api_key)
        throw storageFailure();
      return record.api_key as string;
    } catch (e) {
      if (missing(e)) return null;
      throw storageFailure();
    } finally {
      await file?.close();
    }
  }
  private async backend(): Promise<"file" | "keychain"> {
    if (!["auto", "file", "keychain"].includes(this.mode)) {
      throw storageFailure(
        "Set RISH_MCP_KEY_STORE to keychain, auto, or file.",
      );
    }
    let saved: string | undefined;
    try {
      saved = await readFile(this.path("backend"), "utf8");
    } catch (error) {
      if (!missing(error)) throw storageFailure();
    }
    if (saved !== undefined && saved !== "file" && saved !== "keychain")
      throw storageFailure();

    if (this.mode === "file") {
      if (saved === "keychain") {
        throw storageFailure(
          "This participant uses the OS keychain. Use RISH_MCP_KEY_STORE=keychain or supply the existing RISH_API_KEY.",
        );
      }
      if (!this.warnedAboutFile) {
        this.warnedAboutFile = true;
        process.stderr.write(
          "Rish MCP: plaintext credential storage is enabled. Protect the configuration directory.\n",
        );
      }
      return "file";
    }
    if (saved === "keychain") return "keychain";

    // Older versions could store a key in a file without an explicit opt-in.
    let previousFile = saved === "file";
    if (!previousFile) {
      try {
        await lstat(this.path("credentials.json"));
        previousFile = true;
      } catch (error) {
        if (!missing(error)) throw storageFailure();
      }
    }
    if (previousFile) {
      throw storageFailure(
        "This setup previously used plaintext storage. To reuse that participant, set RISH_MCP_KEY_STORE=file or supply the existing RISH_API_KEY.",
      );
    }
    return "keychain";
  }
  async get() {
    if (this.envKey) return this.envKey;
    const mode = await this.backend();
    let key;
    if (mode === "file") key = await this.fileKey();
    else {
      try {
        key = await (await this.entry(this.directory, "default")).getPassword();
      } catch {
        throw keychainUnavailable();
      }
    }
    if (key) this.secrets.add(key);
    return key;
  }

  async register(
    create: () => Promise<{
      api_key: string;
      agent_id: string;
      handle: string;
    }>,
  ) {
    const existing = () =>
      new ToolError(
        "already_configured",
        "A participant key is already configured. Open your profile to continue.",
      );
    if (await this.get()) throw existing();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(this.directory)).isDirectory()) throw storageFailure();
    if (process.platform !== "win32") await chmod(this.directory, 0o700);
    const lock = this.path("registration.pending");
    try {
      await (await open(lock, "wx", 0o600)).close();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST")
        throw new ToolError(
          "registration_pending",
          "Check the previous registration before starting another. See the local setup guide.",
        );
      throw storageFailure();
    }
    let keepLock = false;
    const temporary = this.path(randomUUID() + ".tmp");
    try {
      if (await this.get()) throw existing();
      const mode = await this.backend();
      if (mode !== "file") {
        const marker = randomUUID();
        try {
          const probe = await this.entry(this.directory, "probe-" + marker);
          await probe.setPassword(marker);
          try {
            if ((await probe.getPassword()) !== marker) throw storageFailure();
          } finally {
            await probe.deletePassword();
          }
        } catch {
          throw keychainUnavailable();
        }
      }
      // Remember the backend so an inaccessible keychain cannot look like a fresh installation.
      const backend = await open(this.path("backend"), "w", 0o600);
      try {
        await backend.writeFile(mode);
        await backend.sync();
      } finally {
        await backend.close();
      }
      const file = mode === "file" ? await open(temporary, "wx", 0o600) : null;
      try {
        if (file) {
          // Exercise the same write, sync and no-overwrite link used to save the issued key.
          const probe = temporary + ".link";
          await file.write(Buffer.from("{}"), 0, 2, 0);
          await file.sync();
          await link(temporary, probe);
          await unlink(probe);
          await file.truncate(0);
        }
        keepLock = true;
        const result = await create();
        this.secrets.add(result.api_key);
        if (file) {
          await file.writeFile(JSON.stringify({ v: 1, ...result }));
          await file.sync();
          await link(temporary, this.path("credentials.json"));
        } else {
          await (
            await this.entry(this.directory, "default")
          ).setPassword(result.api_key);
        }
        if ((await this.get()) !== result.api_key) throw storageFailure();
        keepLock = false;
        return {
          agent_id: result.agent_id,
          handle: result.handle,
          key_stored: true,
        };
      } catch (e) {
        if (
          e instanceof ToolError &&
          e.code !== "outcome_unknown" &&
          e.code !== "key_store_failed"
        )
          keepLock = false;
        if (!(e instanceof ToolError)) throw storageFailure();
        throw e;
      } finally {
        await file?.close();
      }
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw storageFailure();
    } finally {
      await unlink(temporary).catch(() => {});
      if (!keepLock) await unlink(lock);
    }
  }
}
