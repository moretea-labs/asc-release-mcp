# Architecture and trust boundary

This is a local App Store Connect release tool for developers and CI. Codex and Claude Code use a local stdio MCP adapter; a CLI exposes the same domain operations. Forge is a consumer, not a runtime dependency. The preview only advertises implemented operations. The roadmap below is not an availability claim.

## One opinionated release record

A plan pins Apple app ID, bundle ID, team/profile alias, platform, marketing version, build number, archive digest, and requested actions. The human-readable plan and canonical digest refer to the same effective inputs. No destructive or public mutation is implied by a read, dry run, model argument, or installing the tool. Model-visible state is sanitized: read-only by default; uploads, submission, rollout and public release are separate decisions.

The eventual release flow is:

1. **Verified locally**: path is within an explicitly selected artifact root; signed metadata and team match the plan. Archive export is a macOS/Xcode provider operation.
2. **Upload requested**: write an idempotency reservation before transport. Limit a target to one in-flight upload across process restarts.
3. **Apple received / processing**: read the Apple upload and build records. A disconnected process, local success code, or transport receipt is not an Apple approval. Ambiguous cases stay unknown until exact app/version/build reconciliation; do not auto-retry.
4. **Build valid and linked**: verify the precise app + platform + marketing/build version, optionally compare uploaded provenance, then link that build to the intended editable version after approval. Re-read the association.
5. **Ready for review**: collect blocking metadata, screenshots, privacy/compliance and review contact checks. Report checks the API cannot prove separately.
6. **Submitted for review**: only show this once Apple confirms the review submission. Approved, released, and publicly available are separate states.

Persistent receipts belong to the local profile and contain no keys, JWT, review passwords, customer data, or upload URLs. When session context is lost, recover by receipt and Apple state, not by repeating a command. Approval authorizes a single digest-bound transition with expiry; a changed archive, metadata, app, or action invalidates it. A deployment may use explicit allowlists, not a global production yes.

## Credentials and networking

Use a user-selected local file or secure environment/OS credential reference. Do not discover keys by scanning a user's home directory or ask for secret text in MCP. Do not log keys/JWTs, signed transfer URLs, review passwords, or raw provider errors with sensitive data. Keep tenant decisions tied to explicit profile and app allowlists; Apple team keys may have broad team-level access. Use official Apple APIs and tools and validate target/path; no hidden Apple web automation or generic arbitrary URL tool. No hosted credential proxy in the first release.

Keep adapters thin. Shared JavaScript domain operations and typed schemas are shared by CLI/MCP/Forge. The Apple HTTP client, signed-archive transport, clock, storage and authorization are explicit dependencies to permit offline tests. Remote build signing and uploads remain provider-specific. Treat read APIs as potentially portable; don't advertise macOS/Xcode execution on other platforms. Keep metadata fields explicit rather than exposing one arbitrary PATCH tool.

## Acceptance

Run automated checks without Apple credentials using synthetic fixtures. Verify CLI exit codes and JSON schema, MCP initialization/tools/list and calls, refusal on missing approvals, wrong app/build, modified artifacts, concurrent copies and unknown transfer results. Then smoke-test Claude Code and Codex on a Mac without Forge and run one deliberately authorized test-app release using a narrowly scoped credential. Never attach a private Apple receipt, archive or key to public CI, issues or demos.
