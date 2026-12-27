---
"@i-9.ai/skills": minor
---

Add optional `--panel-evidence-db` to `mcp serve` and `plugin prepare`.
History can query observed reads by label, skill and period and compare
quality receipts with the inspected package content using `skill_panel_evidence`.
App visibility is a hint to the host. Any connected client can request the
summaries when configured. The panel stays disconnected by default.
Queries never create or migrate storage, enable hooks or approve changes.
