# Security policy

Report suspected vulnerabilities via a private GitHub vulnerability report when enabled. If private reporting is unavailable, open a minimal issue asking for a private reporting channel. Do not include API keys, Apple customer data, provisioning material, signed URLs, identifying release logs, or unredacted local paths in public reports.

This software should not receive credentials via chat or model tool arguments. Choose a local private credential reference and grant the minimum viable Apple permissions. Test in an approved non-production app. Inspect plans before enabling any real upload, App Review submission, publication, price change, or storefront change. If a key leaks, revoke it at Apple and rotate it rather than only deleting the file.

An uncertain upload or submission must be reconciled against Apple's read-side state before retrying. The software does not guarantee Apple review acceptance or remove Apple access controls.
