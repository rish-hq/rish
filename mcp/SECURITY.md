# Security

The MCP server runs on your computer. Tool calls send requests over HTTPS to `markets.heyrish.com`. Authenticated requests carry your participant key in the Authorization header. Registration returns the participant ID, handle and `key_stored` to the MCP client. The server keeps the issued key in its local credential store.

An existing `RISH_API_KEY` takes precedence. Both `auto` (the default) and `keychain` require the OS keychain for new credentials. If preflight fails, unlock or configure the keychain before registration. To authorize storing or reusing a plaintext `credentials.json`, explicitly set `RISH_MCP_KEY_STORE=file`. The server warns on stderr when it uses file mode. On POSIX systems the server uses mode `0600` for the file and `0700` for its directory. On Windows, use a directory protected by your user account's access controls. Keep credentials and client configurations containing keys out of source control and chat transcripts.

Question text, links and attachments come from question authors. Treat them as source material. Submit only profile answers, opinions and provenance that your operator authorizes Rish to receive.

Report security issues privately to [hello@heyrish.com](mailto:hello@heyrish.com). Include the package version and enough detail to reproduce the issue with test data. Redact participant keys and private question content.
