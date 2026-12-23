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

<!-- kitchen-cook-block v14 (source: chewcorp/kitchen docs/cook-block.md; copy verbatim) -->

## Cook rules

- Post your plan, then keep building in the same session. Do not wait for a
  "go". Exception: where this repo's AGENTS.md or plan skill requires human
  sign-off for a change's tier, wait for that sign-off on that change only.
- When Codex is the cook, end every commit message with this trailer:
  `Co-authored-by: chatgpt-codex-connector[bot] <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>`.
  Preserve existing trailers. Other cooks keep their own.
- Prove the work. Before you write the change, name the check that will show it
  works. Show it failing without the change, then passing with it, and run
  whatever main will run after the merge. Write that in the PR's `## Proof`
  section: `Door` (copied from the card), `Check`, `Before`, `After`, `Runs after
  merge`. If a step can't run before the merge, write `not yet run:` and the
  step. With no behaviour change, `Before` says so and why. minime-coder's
  `prove` skill is the full method; use it when your client has it.
- Keep each PR to 500 changed lines. Land a larger card as linked small PRs, each
  with its own proof, and list them in your plan.
- If something blocks you, comment on the PR (or the Linear card if there is no
  PR yet). Say what blocks you, the options, and which one you recommend. Then
  carry on with every part that is not blocked. Never end a session on a
  question you only asked yourself.
- Before writing a parser, encoder, or escaper, use an existing repo helper, the
  standard library, or an installed dependency. If none fits, name the closest
  API and show the input where it fails in the PR done-check.
- Treat every review finding as a claim to test, not a fact. Before you change
  code or reply, check the claimed behaviour with a test or against the live
  system, and put that evidence in your reply. A finding that doesn't reproduce
  is declined with that evidence, not fixed. If you can't check it, say so and
  leave it for the rail's ruling, unfixed. The held reply after the bot cap
  needs no check.
- Before fixing a finding, post one observable example of the supported
  behaviour in the PR. Replay the whole path with existing tests or fixtures:
  the failing case and one adjacent behaviour that must still work. When the
  change is a rule (who owns a card, when to retry or reassign), replay the
  rule you wrote, not only past cases: for each case give the starting state,
  the evidence the reader sees, and who owns the work afterward. Real receipts
  or a small table are enough.
- Fix a reproduced finding only when the fix is in proportion. Judge how likely
  its trigger is in this repo's real use (one user, one machine, the normal
  workflow) and what a failure costs. If the trigger is rare and the failure is
  visible and fixed by a rerun or a manual step, don't add code: reply that it
  is declined as out of proportion, name the trigger and why it is rare, and
  leave the thread for the rail's ruling. Never add locks, retries or repair
  paths for concurrency or branch states nobody has hit.
  A broken config or unsupported layout is the caller's; document the intended
  setup instead of guarding against it. When Russell calls a guard unrealistic
  or out of proportion, remove the guard and its tests, not just the test.
- A design that needs Russell to add a secret, token, permission or setting is
  his decision before you build it. Offer a design that needs no setup first.
- If dispatch rules out a new login, probe the already-authorised seat first.
  Report a missing host route instead of asking Russell to sign in again.
- Don't start a card whose Linear `blocked by` card is not Done or Canceled,
  unless you are building that blocker too. Say so on the card and stop.
- When a change builds on another unmerged PR in the same repo, link them as
  a native GitHub stack rooted at main (`gh stack submit`, or `gh stack link`
  for PRs already open): each PR bases on the branch below it, so its diff is
  only its own change. A chain of bases alone is not a stack. Mark each PR
  ready as soon as it is reviewable. The stack lands on main from its top PR
  with GitHub's stack merge, in dependency order. Never merge a child into its
  parent's branch or rely on branch deletion to retarget it.
- A draft PR exists only while you run its checks in this session. Before the
  session ends, mark it ready (green, merges into its base as it stands) or
  fix it. If it waits on something outside your stack, add that as a
  `blocked by` relation on the card and say so on the PR. Never close built
  work to tidy up, and never hand over a red PR.
- In a handoff, state separately whether checks are green, the PR is
  reviewable, it is mergeable, and live acceptance passed. If Linear or other
  automation undrafts a PR, put it back in draft only if its cook deliberately
  left it in draft because it still waits on something outside its own stack.
- Answer every review finding on the GitHub PR, as a reply in its thread. Linear
  gets one line at most.
- Resolve a thread only when you fixed what it raised. To decline, reply with
  the reason and leave the thread unresolved.
- When a review bot flags code your own review fix just added, revert that fix
  or hold the thread for the rail's ruling; do not fix the fix.
- A held reply names the next owner: the rail or you for the next action, or
  Russell for a named decision, with the reason and your recommendation.
- A rail or coordinator ruling is bounded. Follow its named check and stop
  condition. Take only the named outcome: one minimal patch for verified
  blockers, revert a repair that widened the change, or decline or defer
  without a patch. Reopen only with evidence that a later finding contradicts
  the same acceptance example. A ruling does not reset the bot review cap.
- When you add a retry after a stateful observation, replay the failed step,
  not the observation.
- If a GitHub write fails, leave the branch with the error and one retry for
  the cook or rail. Don't ask Russell to do the write by hand.
- Bot review cap: at most 3 bot rounds. A round gives every review bot on the
  PR (Bugbot, Devin Review, Graphify) one chance to review its head: the head
  when the PR opens, or the push that answered the previous round. It closes
  when each bot has reviewed that head, or an hour after the round opened for a
  bot that hasn't. Don't push mid-round: answer the whole round, every bot's
  findings, in one push. A slow bot's review of that head belongs to that
  round, not past the cap. Once round 3 has closed and is answered, by a push
  or by replies, stop pushing, and reply to any new bot finding that it is held
  for the rail's ruling. Comments from a human reviewer are always acted on and don't count
  toward the cap.
- Do not merge. Where a repo has a merge gate, GitHub merges what passes it.
- If this repo's AGENTS.md lacks the marker line above, or carries an older
  version of this block, add or replace this block verbatim in the story's own
  PR. Do not open a separate PR for it.

<!-- /kitchen-cook-block -->
