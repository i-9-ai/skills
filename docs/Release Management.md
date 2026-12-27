# Release management

Changesets owns release planning, changelog generation and version PRs. The
supported release path is automated: contribute a Changeset, merge the change,
then review and merge the generated version PR. Manual release preparation and
manual changes to generated version artifacts are outside this workflow.

## Contributions

Add a concrete release note and semantic version intent for user-visible changes:

```sh
npm run changeset
npm run changeset:status
```

The note must cover the delivered interfaces, capabilities and meaningful limits.
Use the usual protected PR process. Do not edit pending content into `CHANGELOG.md`.

## Dependabot contributions

The [Dependabot Changesets workflow](https://github.com/i-9-ai/skills/blob/main/.github/workflows/dependabot-changesets.yml)
runs after release-note validation completes. For an open, same-repository
Dependabot branch targeting `main`, it adds `.changeset/dependabot-<PR>.md` when
the PR has no changed Changeset. Existing notes are preserved, including notes
written by maintainers; inherited pending notes on `main` do not count.

Root npm manifest/lockfile updates receive a patch note, including development
dependencies. GitHub Actions-only updates receive an empty Changeset and do not
request a package release. Review the generated note and adjust its release
intent when dependency compatibility warrants a different package version.
Other changed paths require manual review. This does not fix unrelated build,
dependency or official-validation failures.

The follow-up job executes only default-branch code, installs no dependencies,
downloads no PR artifacts, and never checks out contribution code. It reads live
PR metadata and commits only one note through an expected-head API operation;
stale runs and repeated runs make no changes. It uses `contents: write` and
`pull-requests: read` with the ephemeral repository token, without a stored token.

GitHub may require a maintainer to select **Approve workflows to run** for PR
checks triggered by the generated `GITHUB_TOKEN` commit. Wait for checks on the
new head; do not merge based on checks from its parent. See
[GitHub workflow triggering](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow).
The initial missing-note check can fail before this follow-up adds the note.

After this workflow reaches `main`, backfill a PR or retry a transient API error
from the workflow's **Run workflow** form on `main`, or run:

```sh
gh workflow run dependabot-changesets.yml --ref main -f pull-request=123
```

The offline helper tests use synthetic API responses to check policy, pagination,
idempotence and head-race rejection. They do not establish hosted event delivery
or automatic approval of generated-commit checks. No skill package or consumer
interface is changed by this repository maintenance workflow.

## Automatic versioning and publication

The [release workflow](https://github.com/i-9-ai/skills/blob/main/.github/workflows/release.yml)
runs on pushes to `main`. Official Changesets actions select versioning,
publication or no work. The workflow pins each action by commit SHA.
For the exact `@changesets/cli` version, see `devDependencies` in
[package.json](https://github.com/i-9-ai/skills/blob/main/package.json).

1. Pending Changesets create or update a draft version PR.
2. `npm run version:packages` invokes the small repository script
   [version-packages.mjs](https://github.com/i-9-ai/skills/blob/main/.github/scripts/version-packages.mjs),
   which runs `changeset version`, refreshes the npm lockfile
   without lifecycle scripts, and synchronizes the Codex, Claude and Copilot
   plugin manifests with the package version.
3. Review the generated PR and mark it ready to run the protected checks.
4. Merging the version PR runs repository and packed-runtime checks, then the
   official pack action hands its artifact to the official publish action.
5. npm Trusted Publishing uploads the artifact; Changesets creates its Git tag
   and GitHub release. An independent read-only job checks public availability
   and tarball integrity for the exact published version.

The [Changesets validation workflow](https://github.com/i-9-ai/skills/blob/main/.github/workflows/changesets.yml)
uses ordinary `changeset status` against `origin/main` for contributions and
rehearses versioning when the official selector returns `version`. The generated
`changeset-release/main` PR skips the pending-note requirement because versioning
has consumed its notes. No custom generated-diff verifier,
reference receipt, replay engine or historical backfill is retained.

The pinned `@changesets/changelog-github` generator supplies PR, commit and author
references using the action's GitHub token. Previous changelog entries remain
under Changesets control. Repository checks remain offline; only hosted
versioning resolves GitHub references. Release runs are serialized.

## Required repository and npm settings

Enable **Allow GitHub Actions to create and approve pull requests** in repository
Actions settings. Version PRs still follow the repository's protected merge
process. If GitHub requires approval to run a generated PR's workflows, approve
those runs and wait for checks on the current head.

Keep the npm Trusted Publishing binding for `@i-9.ai/skills` at owner `i-9-ai`,
repository `skills`, workflow **`release.yml`**, with no environment. This workflow
filename is preserved to avoid changing the configured identity. Only the publish
job has `id-token: write`; no stored npm token is needed. Node 24 supplies the
supported npm runtime. See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).

The availability job verifies retrieval and integrity, not installed CLI or MCP
behavior. A failed availability check can follow a successful upload; inspect the
registry before retrying. Published versions cannot be overwritten: corrections
use a new Changeset. See the
[availability guide](https://github.com/i-9-ai/skills/blob/main/.github/scripts/package-availability.md).

## Development validation

```sh
npm ci
npm run check
npm run package:check
npm run changeset:status
git diff --check
```

Versioning runs only in automation or a disposable rehearsal checkout. The
consumer CLI no longer provides `repo prepare-version` or `repo verify-release`;
the npm aliases `release:prepare` and `release:verify` are removed. Local checks
and rehearsals do not publish, merge, install or prove a hosted release.

## Validation boundaries

The offline Changesets automation regression runs the same repository version
script in a disposable package. It checks package/lock and all three root plugin
versions, consumed notes, retained changelog history and the Codex manifest inside
the npm tarball. It uses the pinned GitHub changelog generator with synthetic
reference responses and a multi-paragraph note, and runs `git diff --check` on
the generated diff. Blank-line normalization applies only to new entries;
published history stays byte-identical. Packed-distribution tests separately exercise the real source
build and compiled installed CLI. `package.json` only invokes these procedures;
their JavaScript lives in the documented build and version scripts.

A local `act` rehearsal on 2026-10-17 executed the unmodified official
`select-mode`, `version`, `pack` and `publish` bundles at revision
`ae32849d5ba541f9ae29e40e22a623bc13562f51` with CLI `3.0.2` and Node `24.19.0`.
It verified the version action's commit payload for all three plugin manifests,
artifact-ID handoff and matching transferred bytes, package/Codex tarball versions,
publication outputs, tag target, release notes, availability integrity and the
already-published no-op.

GitHub, artifact storage and npm were local synthetic services. The artifact
service replaced `act`'s older backend, which rejected the SDK's `mime_type`
field. A local version commit represented the subsequent reviewed merge before
publication. This exercises action behavior and package contents, not hosted job
scheduling, real GitHub writes, npm OIDC authentication or public propagation.
