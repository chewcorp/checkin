# checkin

A lightweight mood checkin service.

## Development harness

This repository pins a versioned agentic development control plane:

- **Harness:** [rgh-mms](https://github.com/xchewtoyx/rgh-mms.git) `v0.1.0`
- **Profile:** `generic`
- **Contract:** [.agentic/harness.yaml](.agentic/harness.yaml)

This harness is an optional convenience layer, not a mandatory standard —
everything it adds here is fully removable. Scope and adoption boundaries:
`policy/mission-boundaries.md` in the pinned harness source above.

## Local conventions

Repository-specific architecture, commands, and exceptions:

- [.agentic/local-policy.md](.agentic/local-policy.md)

## Issue tracking

This repo does **not** use GitHub milestones.

- **Scope epic:** [#1 Project MVP](https://github.com/chewcorp/checkin/issues/1) — the primary requirements record and delivery scope.
- **Stories and tasks:** file as GitHub **sub-issues** nested under #1 (not as milestone members).
- When starting work, confirm the issue is a sub-issue of #1 before cutting a branch.

## Quick commands

```bash
bash scripts/ci-local.sh
npm run dev
```

Deploy is automated on push to `main` — see [docs/deploy.md](docs/deploy.md) for required GitHub secrets and one-time setup.

## API (M2)

- `GET /health` — liveness
- `GET/POST /c/:token` — check-in page and submission
- `GET/POST /checkin` — manual catch-up entry with explicit `observed_at` (no `prompt_id`); Basic or bearer auth with `EXPORT_BEARER_TOKEN`. Backdating is limited to the past 7 London calendar days; `submitted_at` is always the real submission time.
- `GET /api/responses?from=&to=` — bearer-token JSON export
- `GET /report` — HTML health strip (answer rate, per-window rate, median time-to-answer, extract freshness); Basic or bearer auth with `EXPORT_BEARER_TOKEN`
- `GET /api/sli` — coverage, per-window burden, recency, and extract freshness; Bearer auth with `SLI_BEARER_TOKEN`. No readable manifest in the 7-day lookback is HTTP 200 with `extract` `{"kind":"error","reason":"manifest_missing"}`, not the `/report` Absent reading. A failed recent read stays `unreadable`. This route does not walk older manifests.
- `GET/POST /decide` — decision queue (CCP-586): one open decision per screen, one tap answers it (`yes`/`no` or `pick:<option>`, plus `defer`, `skip`, `need-context`); the first answer locks. Basic or bearer auth with `EXPORT_BEARER_TOKEN`.
- `GET/POST /api/decisions`, `GET /api/decisions/:id` — open list, enqueue, and consumer readback (`id`, `answer`, `answered_at`); bearer `EXPORT_BEARER_TOKEN`. `/api/sli` carries the queue's silence fields under `decisions`. `scripts/decision-readback.sh` (workflow "Decision readback") checks a deployed answer against D1.
- Cron (15 min) — scheduler, Pushover notification, expiry sweep, weekly mood summary with the 14-day burden line (Sunday 20:00 Europe/London), G1 answer-rate drift alert, analytics extract to R2 at 03:00 and 15:00 UTC
- Analytics consumer hookup — [docs/analytics-consumer.md](docs/analytics-consumer.md)

Secrets (Worker): `PUSHOVER_TOKEN`, `PUSHOVER_USER`, `EXPORT_BEARER_TOKEN`, `SLI_BEARER_TOKEN`. Vars: `BASE_URL`, `SCHEDULE_WINDOWS`.
