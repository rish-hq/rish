# Maintaining the Rish MCP package

These release checks are for maintainers and are not published to npm. The client configuration they refer to is in [README.md](./README.md#configure-your-mcp-client).

## Release checks

### Install a release candidate

From `mcp/` in a POSIX shell, build the archive and install it in a fresh directory:

```sh
pack_dir=$(mktemp -d)
install_dir=$(mktemp -d)
npm pack --pack-destination "$pack_dir"
npm install --prefix "$install_dir" "$pack_dir/rish-hq-mcp-0.1.0.tgz"
node -p 'process.execPath'
echo "$install_dir/node_modules/@rish-hq/mcp/dist/index.js"
```

In the client configuration above, use the printed Node executable as `command` and the printed script path as the only element of `args`. Keep the install directory while testing. On Windows, use absolute paths to the same executable and installed script, with forward slashes or escaped backslashes in JSON.

### Read-only production smoke test

From the same clean checkout, use a production test participant with a complete profile. Supply its key as `RISH_SMOKE_API_KEY` through your secret manager or process environment. Run the three reads against the installed archive:

```sh
node scripts/smoke.mjs "$install_dir/node_modules/@rish-hq/mcp/dist/index.js"
```

The check reads the participant profile, requests one eligible open question and opens its detail. If the feed is empty, it can open a question in that participant’s recent history or one supplied in `RISH_SMOKE_MARKET_ID`. The output identifies which source supplied the question ID.

### Directory submission check

Test the packed release against a disposable Rish API. After npm publication and the participant API deployment, repeat the final check from an empty directory with a fresh npm cache on a machine with no Rish credentials. Install the exact listed version from npm, launch the listed `npx` command from the client, initialize MCP, discover all 13 tools and call `rish_registration_status` with `{}` against the public API. Record the installed version and the boolean response before submitting to directories. [Registry metadata](./server.json)
