# Antigravity Operations Runbook

This document is kept for compatibility.

Production runbook moved to:

- `docs/runbook.md`

Use `docs/runbook.md` as the source of truth for:

- env vars + docker compose bootstrap
- ingestion modes (`index_only`, `tracklist_refresh_only`, `tracklist_compute_only`, `full`, `gc`)
- cron auth statuses (`CRON_SECRET_NOT_CONFIGURED`, `CRON_SECRET_INVALID`)
- missing/missing-tracks debugging queries
- degradation playbooks for YouTube, MusicBrainz, Yandex
