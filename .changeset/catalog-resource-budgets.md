---
"@i-9.ai/skills": minor
---

Validate and sync catalogs beyond 256 packages when their complete JSON fits in 1 MiB. Discovery checks up to 256 KiB per entrypoint and 64 MiB in total. Upgrade readers before sharing larger version 1 catalogs. The standalone JSON and SQLite index accepts up to 16,384 entries across sources. Follow pagination past 256 with `catalog search` or `skill_catalog_search`.

Reduce repeated catalog reads, metadata allocation and image validation work. Separate maintenance, installation and host limits still apply.
