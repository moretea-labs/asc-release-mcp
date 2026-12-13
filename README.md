# Moretea ASC Release MCP

**Find out what’s blocking your App Store release, and pick up where you left off.**

Moretea ASC is a local, read-only **App Store Connect CLI and MCP server** for iOS
and macOS developers using Codex, Claude Code, or CI. Ask about an exact app,
version, and build. Save a release preflight receipt before switching sessions;
on resume it checks Apple again, tells you what changed, and gives one next
action instead of guessing whether to retry.

[Get v0.1.1](https://github.com/moretea-labs/asc-release-mcp/releases/tag/v0.1.1) ·
[Try the offline demo](#try-it-without-an-apple-account) ·
[Add to Codex or Claude Code](#add-to-claude-code-or-codex)

| If you need to… | Use |
|---|---|
| Check whether the intended build is attached and what state Apple reports | `moretea-asc status` / `asc_release_status` |
| Record exactly what you checked before handing the release to another session | `moretea-asc plan` / `asc_release_plan` |
| Check for drift and get a single next action after a pause | `moretea-asc resume` / `asc_release_resume` |

**Read-only in v0.1.1.** It does not upload builds, edit App Store metadata,
submit for App Review, publish an app, or distribute TestFlight builds. Preflight
is not an Apple review or a full submission-readiness check. Use Xcode or your
existing release tool for those changes.

## Try it without an Apple account

Node.js 22+ is the only prerequisite. The pinned GitHub package works without
cloning, installing Forge, or logging in to npm.

```sh
npx -y --package=https://github.com/moretea-labs/asc-release-mcp/releases/download/v0.1.1/moretea-asc-0.1.1.tgz moretea-asc demo
```

## Add to Claude Code or Codex

Pick just one line for your client. Both start the same local MCP with the
bundled offline example; live credentials are never read in demo mode.

```sh
claude mcp add --transport stdio moretea_asc -- npx -y --package=https://github.com/moretea-labs/asc-release-mcp/releases/download/v0.1.1/moretea-asc-0.1.1.tgz moretea-asc mcp --demo
codex mcp add moretea_asc -- npx -y --package=https://github.com/moretea-labs/asc-release-mcp/releases/download/v0.1.1/moretea-asc-0.1.1.tgz moretea-asc mcp --demo
```

Then ask: “Run the Moretea ASC demo and tell me the next step.” The result
is labeled `synthetic_fixture`. There is no network call to Apple.

## Pick up where you left off

The exact preflight returns a portable receipt (not an authorization or proof of
Apple approval). Pass it to `asc_release_resume` or save the CLI plan and run
`moretea-asc resume --receipt release-plan.json`. Resume re-reads the exact
version and attached build, flags changes, and gives one next action.
Uncertain effects are not retried. To see it from a local checkout:

```sh
node bin/moretea-asc.mjs plan --demo > release-plan.json
node bin/moretea-asc.mjs resume --demo --receipt release-plan.json
```

Exit codes: 0 normal observation, 2 blocked, drift, or ambiguous, and 1 on error.
See the [capability roadmap](docs/capabilities.md) and [trust design](docs/architecture.md).

## App Store Connect credentials

For live reads, use a Team API Key with permission to **read** the selected app.
Keep the `.p8` outside this repo, mode 600. Run `moretea-asc setup` once in a
real terminal (use the same pinned npx command with `setup` in place of `demo`).
It stores only the key-file path and the two identifiers in a private local
profile, and never receives the contents in chat. Add a separate live MCP entry
without `--demo` if needed. CI can instead set all three of `ASC_KEY_FILE`,
`ASC_KEY_ID` and `ASC_ISSUER_ID` in its environment. The CLI never accepts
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
