# Resource-based catalog validation

[Issue #132](https://github.com/i-9-ai/skills/issues/132) extends the [single catalog](2026-09-14-23-58-02-global-skills-catalog.md) and [aggregate index](2026-09-14-23-06-58-aggregate-skill-index.md) contracts. Keep one small, valid collection usable beyond 256 entries. Preserve version 1 and every existing valid canonical byte sequence.

## Scope and traceability

| Requirement | Owner and boundary | Step | Acceptance |
| --- | --- | --- | --- |
| Capacity and bounded work | Portable catalog, schema and repository validation | 1 | 249, 256, 257, 265 and larger fixtures. Fail before replacing a manifest on overflow, ambiguity, invalid data or unsafe paths. |
| Consumers | Standalone index, installed search CLI and MCP | 2 | JSON and SQLite agree on source identity, history and counts. Page beyond offset 256. Existing aggregate and result budgets hold. |
| Validation cost | Repository checks and discovery | 3 | Compare repeatable wall time and input work. Preserve image identity, checked bytes and file stability. |
| Operator experience | Guide, release note and localized site | 4 | Explain remaining independent limits and separate host overhead from measured validation. |

## Implementation steps

1. Measure a clean baseline on Node 24 with synthetic data. Bound traversal, each entrypoint, total bytes and the serialized manifest before writing. Keep explicit link roots and stable file observations.
2. Validate each standalone reader independently, bound the aggregate during ingestion and use safe pagination. Keep installation receipts, evidence and host protocols independent.
3. Remove repeated work within a single verified read and specialize only measured hot paths. Compare before and after on the same inputs. Retain independent pre-write, official, packaging and CI checks.
4. Document the rule inventory, measurements and compatibility. Run npm ci, npm run check, npm run package:check, npm run changeset:status, npm run site:build and git diff --check. Require the pinned official CI validation and independent review on the exact PR head. Retain results and any limits in the PR.

## Authority and rollback

Use disposable fixtures only. Do not change trust, user collections, links, vendor tools, external workflows, installations or host settings. No merge or deployment. A consumer upgrading a writer must upgrade its readers first. Before reverting the source changes together, preserve any expanded catalog and keep its compatible reader until a verified earlier inventory can be restored. Never silently trim entries or delete packages.
