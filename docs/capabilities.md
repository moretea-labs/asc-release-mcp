# Capability roadmap

**Shipped in v0.1.1:** local CLI and stdio MCP, offline demo, exact version and
attached-build reads, portable release receipt, and drift-aware resume. Everything
else below is a candidate, not a shipped capability.

## What to build next

1. **Release handoff:** add a secret-free, shareable status summary to the existing
   receipt. Keep the underlying structured output for CI and resume.
2. **Read-only TestFlight and review prerequisites:** distinguish an uploaded but
   unattached build from an unavailable listing or a missing prerequisite. Report
   unknown on missing permissions; do not treat absence of evidence as ready.
3. **One job-scoped write at a time, after the above is proven:** preview an exact
   build attachment, bind approval to the current version and build, and verify
   the result by re-reading Apple. Keep uploads, submissions and publication
   outside the first write milestone.

## Broader candidates

| Area | Near-term candidates | Later candidates |
|---|---|---|
| Identity | Explicit local profile, app allowlist, auth diagnostic, app/version/build status | Per-team policy and CI credential references |
| Preflight | Exact platform and build; missing store metadata; recognizable Apple state and uncertainty | Locale and device asset coverage, accessibility/privacy/compliance details |
| Binary | macOS signed archive validation and exact-build upload after proof and approval | Signed IPA/PKG transports; Apple Build Uploads API and Xcode Cloud, after host-specific tests |
| Release | Exact build attachment and receipt reconciliation; submission is a later, separately approved operation | Manual publication and phased rollouts with separate policy and approval; never assumed from submit |
| TestFlight | Read-only build visibility after host and permission testing | Bounded distribution, group management, Beta Review |
| Store listing | Read review prerequisites and identify gaps | Diff/apply per locale, asset manifests, screenshots and previews |
| Commerce | Not part of the first release | IAP/subscription validation and typed changes; pricing, territories and offers restricted |
| Analytics & feedback | Not part of the first release | Read reports with permission-aware warnings, review triage; replies remain explicit writes |
| Developer resources | Not part of the first release | Read certificates/profiles/capabilities and Cloud runs; defer private signing management |

First tag acceptance is stricter than the existence of an action. README and MCP must describe only shipped tools. Alpha slices can be tested safely with offline fixtures but are not advertised as able to submit an app. Production permissions are tested separately with an owner-approved test app.

## Public comparisons

- [rorkai App Store Connect CLI](https://github.com/rorkai/App-Store-Connect-CLI): broad terminal and CI release automation, with agent skills.
- [fastlane deliver](https://docs.fastlane.tools/actions/deliver/) and [pilot](https://docs.fastlane.tools/actions/pilot/): mature store-submission and TestFlight automation.
- [apple-asc-mcp](https://github.com/warunacds/apple-asc-mcp): an existing agent-oriented upload, metadata and review workflow.
- [appstoreconnect-mcp](https://github.com/yuraist/appstoreconnect-mcp): API-first CLI/MCP approach with broad App Store Connect access.

The project's focus is not a feature-count claim: preview exactly what will change, intentionally separate production transitions, and recover accurately from interruptions. Compare behavior with runnable scenarios before claiming any advantage over an existing tool.

## Maintenance

Keep `main` releasable and review user-visible behavior in small PRs. Use changelog entries for breaking changes, pin the public CLI/MCP version in installation examples, and make source and dependency provenance visible. Run offline CI on pull requests with minimal permissions. Keep live release smoke tests manual, segregated, and disabled on forks; never feed Apple credentials to untrusted code. Public registry publication is independently gated. Review incompatible Apple API changes and permission failures as product work, and keep stable machine-readable error codes.
