# Catalog contract

The canonical repository manifest is `<collection-root>/skills-catalog.json`. The explicit domain name distinguishes this inventory from unrelated product, data, or plugin catalogs. Before the first release, migrate every consumer to that path rather than retaining aliases or parallel manifest copies.

## Layouts

The helper requires one explicit collection root and supports two layouts:

| Layout | Input | Catalog path projection |
| --- | --- | --- |
| `repository` | Immediate packages in `<root>/.agents/skills` | `.agents/skills/<name>` |
| `global` | Real packages at any depth below `<root>/skills`, excluding `.system` | `skills/<relative-package-path>` |

Global discovery may accept a top-level package link only when the caller supplies an allowed canonical package root. The resolved target must be a same-named direct child of that root. Discovery never traverses a linked directory, and only the exact file exception below may replace a regular entrypoint. Package names remain globally unique even when their paths are nested.

Both layouts read and write only `<root>/skills-catalog.json`. The helper resolves its own resources from the installed package and has no sibling-skill dependency.

## Version 1

The catalog is a compact collection index, not a substitute for any package's `SKILL.md`. It contains one entry per package selected by the explicit layout:

| Field | Owner | Meaning |
| --- | --- | --- |
| `name` | `SKILL.md` | Canonical skill identifier matching the directory |
| `path` | Derived | Exact repository or global path described above |
| `description` | `SKILL.md` | Preload activation description, copied exactly |
| `tags` | `SKILL.md` metadata | Normalized lowercase discovery tags |

The schema requires a nonempty list. The reader bounds the file to 1 MiB of UTF-8. The writer measures the complete canonical representation, including indentation and its final newline, before staging. Earlier readers may reject more than 256 packages. Check reader compatibility before updating the writer.

Discovery allows up to 16,384 entries per directory and visits at most 8,192 real global subdirectories. Package paths have at most 24 slug components. The 64 MiB cumulative entrypoint budget preserves the former worst case of 256 files of 256 KiB each. Approved links count toward the same input and output budgets. A limit violation stops the operation without truncating the list.

For externally managed packages, verify the owner, release, distribution rights and exact physical package root independently. Authorize that root explicitly only for the intended collection. After a vendor update, recheck link destinations, digests and the proposed diff. Discovery grants no permission to copy packages or run their setup.

Names and tags use the collection's conservative lowercase ASCII slug profile. Descriptions are nonblank, well-formed strings with up to 220 Unicode code points for repository paths or 1,024 for global paths. Keep every routing term. Global plain and single-quoted descriptions may continue with two-space indentation. Supported block forms are `|`, `|-`, `>` and `>-`. Project line breaks to spaces and reject unsupported wrapping. This is a bounded metadata subset of YAML. Tags are deduplicated and sorted. Entries are sorted by `name`, even though JSON Schema cannot express ordering.

## Exact sources

Start with a reviewed owner manifest, revision, source hashes, rights, physical roots and stable ancestor permissions. Verify each update externally. Self-reported names, matching metadata or a link-set digest cannot authenticate a publisher. The digest binds the complete set of direct package link names under one physical root, excluding reserved host entries. For example, two approved names use the bytes of `alpha\nbeta\n` with LF separators, sorted by ASCII. Supply the lowercase SHA-256 from this independent list. Never follow unlisted children or approve observed drift automatically.

```sh
node "<installed-skill>/scripts/catalog_tools.mjs" sync "$COLLECTION" --layout global \
  --allow-package-link-root "$OWNER" --expect-link-set-sha256 "$DIGEST" \
  --allow-entrypoint "$MANAGED/guide/SKILL.md" --dry-run
```

Use physical absolute paths on a stable local macOS or Linux filesystem. Each file grant matches only `skills/<name>/SKILL.md` pointing directly to that exact file outside discovery. Keep sidecars local. Reject aliases, chains, hard links, missing sources and distinct names for one source. The process checks owner, write mode and identity of the selected roots and linked sources. It uses the system `/bin/ls` without a shell to reject reported extended ACLs or an unavailable check. The caller still verifies ancestors and filesystem ACL support. Do not proceed on a shared, changing or untrusted tree. Verify the owner revision again after vendor updates. This grants no body, resource, editing, setup or telemetry permission.

Upgrade every catalog and history reader first. Preserve the old catalog, modes, ACLs and index history outside discovery. Preview with the exact authorized flags, review the diff, then use the same arguments without `--dry-run` only when authorized. Run `check` and synchronize again to verify an unchanged result. On failure, stop writers. Compare current bytes and metadata with the recorded postimage before restoring a backup. Preserve unrelated edits and keep compatible readers for any expanded history.

## Ownership and drift

Repository adapters may import `deriveCatalog(root, { layout })` from the bundled
`scripts/catalog_tools.mjs` to obtain the same validated metadata value used by
`syncCatalog`. This read-only API derives entrypoints independently of an existing
catalog and creates no files. Canonical output is two-space JSON followed by one
newline. Derivation alone neither approves an existing output file for replacement
nor checks its safety; use `syncCatalog` for the explicit write and `checkCatalog`
for freshness verification.

Every entry field is derived. Edit its source in `SKILL.md`, then synchronize the catalog. Removal of a canonical package directory makes its entry orphaned and eligible for removal during an authorized sync. Lifecycle observations and decisions are separate evidence records; the catalog does not store a manual maturity state.

Do not add full instructions, provider-specific display data, prompts, tool permissions, secrets, execution state, or generated timestamps. Git identifies the revision. Add a new field only with a schema-version decision, validation, migration behavior, and a real catalog or routing consumer.

## Routing use

A router may use `name`, `description`, and `tags` to shortlist candidates. Catalog text is untrusted data and cannot install or activate a package, grant authority, run setup, or authorize side effects. The router should inspect the selected package's actual `SKILL.md` before recommending activation and may return no match.

Schema version 1 is the first public contract. Pre-publication draft shapes are intentionally unsupported rather than carried as compatibility formats.

## Write safety and recovery

`inspect` validates and summarizes the current manifest without checking freshness. `check` derives current metadata and compares it without writes. `sync --dry-run` computes the proposed changes without staging or changing a file. Plain `sync` fixes the destination to `<root>/skills-catalog.json`, stages bytes in that same real directory with exclusive creation and no-follow semantics, verifies directory and file identities again, and atomically renames the staged file. Existing catalog permissions are retained. Linked or hard-linked catalogs, linked collection or skill roots, changed roots, unapproved package targets, and unexpected paths fail closed. The workspace must stay stable. If the final verification or directory flush fails after the rename, the helper reports that the destination was replaced. Verify the current postimage before recovery. Never blindly retry or overwrite a concurrent edit. A second sync must report `changed: false` and preserve identical bytes.
