# Inspect local evidence from History

For [#106](https://github.com/i-9-ai/skills/issues/106), let a panel user check
whether a suspected problem has been observed before requesting a revision.

1. Add a separate absolute `--panel-evidence-db` to the CLI and prepared local
   plugin. The owner chooses an existing database. Keep ordinary installations
   and the default panel disconnected. Never include the database in the artifact.
2. Advertise a bounded app query only when configured. Resolve the currently
   inspected reference again and require its revision. Use one read-only SQLite
   snapshot for a named collection, skill and half-open UTC period. Separate
   logical reads from matching content receipts and report assurance. Omit
   paths, raw identifiers, prompts, artifacts and session details.
3. Add an explicit History lookup with loading, empty and unavailable states.
   Keep proposal actions independent. Update the guide, Changeset and three
   site translations. No new dependency, workflow or default activation.

Use disposable copies and synthetic evidence only. Do not migrate, record
events, enable hooks, modify installed collections, contact a provider or
publish. Remove the flag and reprepare to disconnect. Revert the change to
remove the feature without touching evidence or proposals.

After `npm ci`, run `npm run check`, `npm run package:check`,
`npm run changeset:status`, site build and `git diff --check`. Prove that
opening the UI needs no database, absent and stale data stay distinct from
zero, the configured file stays unchanged, filters and revision comparisons
hold, and the packaged runtime enforces the same limits. Keep revision,
review, checks, browser and separately authorized native observations in the PR.
