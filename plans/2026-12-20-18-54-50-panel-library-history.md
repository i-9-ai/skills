# Inspect skill history and decide on a revision

[Issue 106](https://github.com/i-9-ai/skills/issues/106) follows the local
panel and feedback work in PRs 107 and 110.

## Outcome and ownership

Show what is available from each selected source and how one skill changed.
Bring saved work out of the collapsed overview. Connect a reported observation
to a revision pair, the exact diff, a human decision and separate recovery.
Keep a missing evaluation visibly distinct from a failed or passing one.

Retain the root contract for the UI and Changeset, root → src for receipt
reading and the MCP adapter, root → tests for disposable coverage, root →
website for localized promotion, the public documentation reference for guides
and root → plans for this entry. Only the plans index gains a link.

## Sequence and limits

1. Count the complete loaded catalog by source independently of search. Preserve
   missing-source warnings, eligibility and same-name identities.
2. Add keyboard-accessible history with dated reviews and proposal pairs,
   recorded decisions and their relationship to the inspected package.
   Reopen the verified proposal for all decisions. Keep local checks, host
   reports and missing behavioral evidence separate.
3. Distinguish leaving a proposal open from explicitly rejecting it. Record
   rejection only under the existing private lock for a matching, untouched
   proposal. Keep both versions, block later writes for that ID and require
   fresh consent for application or recovery. No new authority over skill files.
4. Document the operator loop and compare optional Git approaches separately.
   Exercise a renamed, disposable copy of skill-naming, including its reference
   and decision template. Keep original packages and user state untouched.

No automatic activation, Git integration, data migration, model execution,
new dependencies, production deployment, submission or publication. Temporary
native testing uses its own marketplace identity, synthetic paths and teardown.
The regular plugin and lab keep their current permissions and versions.

## History options

| Choice | Compare, attribute and review | Undo and sync | Privacy, portability and friction |
| --- | --- | --- | --- |
| Current private files | Reopen the exact package pair, report and receipt. A timestamp and reported file list do not identify a verified author. | Restore the retained original after checking the live package. No built-in sync. | Works offline without Git. Keep the private store with its selected collection. Losing the store loses the history. |
| Optional existing Git checkout | Compare additional revisions, inspect related files and use the team's review process. A commit author is distinct from the panel approver. | A revert is a new change requiring review. Sync only through the owner's existing process. | Convenient where Git already exists. Dirty files, ignored resources and embedded repositories complicate attribution. |
| Dedicated Git repository | One shared log and review policy across collections. Requires ownership, access control and path mapping. | Reverts, clones and conflict resolution become part of onboarding. | A second copy can retain sensitive content after deletion and mix unrelated sources. Adds a Git requirement for participants. |

Keep the local receipts as the default. If teams repeatedly need cross-machine
review, first offer an explicitly requested handoff of selected, reviewed
changes to an existing checkout. Show the exact file list and exclude history
stores, prompts, logs, unrelated work and secrets. Leave commits and pushes to
the owner. Re-inspect after any external change. Consider a dedicated repository
only if the team chooses shared custody and agrees on access and retention.
Neither Git option is implemented here.

## Verification and rollback

Use Node 24, npm ci, focused view, service and stdio tests, npm run check,
npm run package:check, npm run changeset:status and git diff --check. Verify
no-change, stale, missing, declined, interrupted, applied and restored cases.
Exercise keyboard, narrow layout, themes, locale fallback, localized site and
real filesystem behavior through a disposable UI fixture. Record MCP discovery,
served bytes and native icon/rendering separately. Require independent review
and CI on the exact revision and native acceptance before merge.

To roll back, disable the optional panel and retain all state. Revert code,
guide, index and promotion together. Do not open a store with rejections in an
older writer that cannot recognize them. Never remove or reuse those records
to make an older client accept a proposal.
