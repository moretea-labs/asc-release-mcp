# Moretea ASC Release MCP

A local, read-only App Store Connect release helper: inspect an exact version and
its attached build, or produce a bounded, digest-bound preflight. It does **not**
upload builds, edit metadata, submit for review, or release an app. Preflight is
not an Apple review or full submission-readiness determination.

## Quickstart

Requires Node.js 22 or later. No runtime dependencies or telemetry.

```sh
npm ci --ignore-scripts
npm run check
npm test
node bin/moretea-asc.mjs status --fixture fixtures/synthetic-asc.json \
  --app 1234567890 --platform IOS --version 1.2.3
node bin/moretea-asc.mjs plan --fixture fixtures/synthetic-asc.json \
  --app 1234567890 --platform IOS --version 1.2.3 \
  --build-id bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb --build-number 45
```

Fixture results are labeled `synthetic_fixture` and never call Apple. CLI exit
codes are 0 for a normal result, 2 for a blocked plan, and 1 for errors.

## Connect an MCP client

Configure a local stdio server with command `node` and arguments
`["/absolute/path/to/asc-release-mcp/bin/moretea-asc.mjs", "mcp"]`. For an
offline demo append `["--fixture", "/absolute/path/to/fixtures/synthetic-asc.json"]`.
From the checkout root, register just the offline fixture using either client:

```sh
claude mcp add --transport stdio moretea_asc -- node "$PWD/bin/moretea-asc.mjs" mcp \
  --fixture "$PWD/fixtures/synthetic-asc.json"
codex mcp add moretea_asc -- node "$PWD/bin/moretea-asc.mjs" mcp \
  --fixture "$PWD/fixtures/synthetic-asc.json"
```

Try: “Use `asc_status` to inspect app `1234567890`, `IOS`, version `1.2.3`.”
The result should be labeled `synthetic_fixture`. Both client adapters were
smoke-tested with that fixture. Use a separate profile/configuration for live
App Store Connect rather than accidentally dropping the fixture flag in a demo.

The server negotiates the MCP 2025-era initialize handshake and advertises only
`asc_status` and `asc_release_plan`. No website, local HTTP port, or runtime
daemon is started.

## App Store Connect credentials

Use a Team API Key with permissions sufficient to **read** the selected app.
Keep its `.p8` file outside this repo, mode 600, owned by your local user,
and pass the absolute path in `ASC_KEY_FILE`; also set `ASC_KEY_ID` and
`ASC_ISSUER_ID` in the local process environment. The CLI never accepts
the private key on the command line or as MCP input. Use the narrowest Apple
roles available for your account. Live key-file checks currently target
Unix-like hosts; offline fixtures work without keys.

Requests are bounded GETs to the official Apple API; redirects are rejected.
Output includes only the selected version/build fields and no token or
raw upstream error bodies. A local terminal approval primitive exists for
future effects, but no write path is registered or callable in this release.

References: [Apple API authentication](https://developer.apple.com/documentation/appstoreconnectapi/generating-tokens-for-api-requests),
[version listing](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-apps-_id_-appstoreversions),
[attached build lookup](https://developer.apple.com/documentation/appstoreconnectapi/get-v1-appstoreversions-_id_-build).
See [LICENSE](LICENSE) and [NOTICE](NOTICE).
