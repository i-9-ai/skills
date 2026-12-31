# Checked global discovery

Extend [catalog validation](2026-12-29-13-35-07-catalog-validation-cost.md) for [#132](https://github.com/i-9-ai/skills/issues/132) after [#133](https://github.com/i-9-ai/skills/pull/133). A consumer can request a verified global inventory including separately managed metadata without widening default discovery or losing routing terms.

1. Upgrade schema and index readers first. Keep v1 fields and the 220-character authoring contract. Support 1,024 code points on global paths only. Older readers must remain on compatible data.
2. Validate exact owner files and the intended set of package links at the collection boundary. Keep byte budgets, physical identity and fail-closed replacement. No installation, new grants, link edits, package execution or automatic updates.
3. Expose the same inputs in the helper and CLI. Use checked metadata explicitly for session context, retain project and plugin sources, bound presentation and report unavailable coverage. Metadata cannot confer telemetry or mutation authority.
4. Run npm ci, npm run check, npm run changeset:status, official package validation and independent review. Exercise 265 generated packages, tail-only matches, unsafe paths, stale evidence, no-write preview, repeat sync and recovery. Verify the hook through its process entrypoint.

Roll out consumers before any separately authorized writer. Back up existing bytes and metadata outside discovery. Stop writers on drift, disable the optional context input and restore only unchanged postimages before reverting consumers. Preserve index history. No host registration, deployment or real collection mutation in this change.
