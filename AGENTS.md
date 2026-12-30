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
- `GET/POST /c/:token` — check-in page and submission; after 3 missed prompts in a row the page also offers a one-tap `back` (prompt status `reentered`, no response row, closed and not answered)
- `GET/POST /checkin` — manual catch-up entry with explicit `observed_at` (no `prompt_id`); Basic or bearer auth with `EXPORT_BEARER_TOKEN`. Backdating is limited to the past 7 London calendar days; `submitted_at` is always the real submission time.
- `GET /api/responses?from=&to=` — bearer-token JSON export
- `GET /report` — HTML health strip (answer rate, per-window rate, median time-to-answer, extract freshness); Basic or bearer auth with `EXPORT_BEARER_TOKEN`
- `GET /api/sli` — coverage, per-window burden, recency, longest unanswered gap in the 14-day window (`longestGapMs`), restart time after a lapse (`restart`: completed count, median ms, `backFirst`, and open lapse duration/back flag), and extract freshness; Bearer auth with `SLI_BEARER_TOKEN`. A measured answer reading counts `back` apart from `declined`. A `back` tap is not an answer and does not end a gap or a lapse (it is reported separately in `restart` when it came first). No readable manifest in the 7-day lookback is HTTP 200 with `extract` `{"kind":"error","reason":"manifest_missing"}`, not the `/report` Absent reading. A failed recent read stays `unreadable`. This route does not walk older manifests.
- `GET/POST /decide` — decision queue (CCP-586): one open decision per screen, one tap answers it (`yes`/`no` or `pick:<option>`, plus `defer`, `skip`, `need-context`); the first answer locks. Basic or bearer auth with `EXPORT_BEARER_TOKEN`.
- `GET/POST /d/:token` — one decision from its Pushover notification, no login: the token answers that decision only, for 7 days, and the first answer locks. Behaviour table: [docs/decide-page.md](docs/decide-page.md).
- `POST /api/decisions/notify` — `{"id"}` sends one Pushover link for an open decision; bearer `EXPORT_BEARER_TOKEN`. Pam calls it, or starts the "Decision notify" workflow (`scripts/notify-decision.sh`), which needs no copy of the token; no cron does.
- `GET/POST /api/decisions`, `GET /api/decisions/:id` — open list, enqueue (`context` is required: what the question is about and what each answer leads to), and consumer readback (`id`, `answer`, `answered_at`); bearer `EXPORT_BEARER_TOKEN`. `/api/sli` carries the queue's silence fields under `decisions`. `scripts/decision-readback.sh` (workflow "Decision readback") checks a deployed answer against D1.
- Cron (15 min) — scheduler, Pushover notification, expiry sweep, weekly mood summary with the 14-day burden line (Sunday 20:00 Europe/London), G1 answer-rate drift alert, analytics extract to R2 at 03:00 and 15:00 UTC
- Analytics consumer hookup — [docs/analytics-consumer.md](docs/analytics-consumer.md)

Secrets (Worker): `PUSHOVER_TOKEN`, `PUSHOVER_USER`, `EXPORT_BEARER_TOKEN`, `SLI_BEARER_TOKEN`. Vars: `BASE_URL`, `SCHEDULE_WINDOWS`.

<!-- kitchen-cook-block v21 (source: chewcorp/kitchen docs/cook-block.md; copy verbatim) -->

## Cook rules

- Post your plan, then keep building in the same session. Do not wait for a
  "go". Exception: where this repo's AGENTS.md or plan skill requires human
  sign-off for a change's tier, wait for that sign-off on that change only.
- When Codex is the cook, end every commit message with this trailer:
  `Co-authored-by: chatgpt-codex-connector[bot] <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>`.
  Preserve existing trailers. Other cooks keep their own.
- **Proof.** Before you write the change, say what result would show it works. In
  the pull request, copy the card's `Door` line, then show:

  1. **It ran for real.** Run the changed thing the way its user or `main` will, on
     the commit you want merged, and show what it did. For a fix, show the fault
     first. A run against a stand-in for a real service doesn't count.
  2. **Its rules hold,** if it changes merging, retries, routing, permissions,
     deletion or the order of steps. State each rule in one sentence and check it
     formally: with a model checker such as TLA+, naming the code each step stands
     for, or over every reachable case of the real code, listing what you left out.
     Remove what protects each rule and show the check fail. Repeat any break it
     finds on the real code.
  3. **What isn't shown, and why.** If the real run can only happen after merging,
     do the closest safe run first, leave the merge to a person, and keep the card
     open until the real output is on the pull request.

  Show the evidence where the reader will see it. Put the log output, screenshot,
  recording or model results in the pull request itself, with the command and
  commit, or GitHub's own run, that produced them. Introduce each one, say what to
  notice in it, and say which conclusion it supports. Write full sentences that
  someone who hasn't seen the work can follow. The reviewer works as a journal's
  peer reviewer would: check rigorously that the data supports each conclusion,
  but don't run it again or distrust the data, unless falsified data is ever
  found. If nothing runs, as with most documents, say so.
- Unless the change is routine or its door is green, the merge is Russell's to
  decide. Write the description so they can choose merge, send back or look closer
  in about 30 seconds. Open with your
  recommendation and the reason, put each piece of evidence under the conclusion it
  supports, and end with what each choice leads to.
  [Explaining a change](https://github.com/chewcorp/kitchen/blob/main/docs/explain-a-change.md)
  says what counts as routine, and has the principles, a worked example and how to
  add pictures. A routine or green change needs only its proof.
- Write the pull request's door as one word, such as `Door: green`. If the card
  gives a reason after it, put the reason on its own line.
- Keep each PR to 500 changed lines. Land a larger card as linked small PRs, each
  with its own proof, and list them in your plan.
- **Host sessions.** Open Remote Control on a host only for a step that needs
  that host, and end the session when that step finishes. Say on the card that
  it ended. A later host step opens a new session. The card and its repo own
  the work, never the host.
- **Consent covers access.** Russell, 26 Dec: "If I have consented to the work,
  then I have consented to the access." Raise no access card and ask for no
  typed yes for work he has agreed. Use a route that raises no card, such as a
  preapproved folder or an agent already on that host. If there is none, hand
  it to the coordinator, who keeps ownership, finds the way through and names
  the next step and who takes it; never just wait. This never gets round a
  permission check that refused a step, and amber and red merges stay his.
- If something blocks you, comment on the PR (or the Linear card if there is no
  PR yet). Say what blocks you, the options, and which one you recommend. Then
  carry on with every part that is not blocked. Never end a session on a
  question you only asked yourself.
- Before writing a parser, encoder, or escaper, use an existing repo helper, the
  standard library, or an installed dependency. If none fits, name the closest
  API and show the input where it fails in the PR done-check.
- Treat every review finding as a claim, not a fact. First ask whether it
  matters to what the card asked for and what the repository says it is for. If
  it doesn't, decline it with that reason and write no test. If it does, check
  that it is real. Fix a real one, with a test if the fix needs one. If you
  can't tell, leave it for the rail's ruling. The held reply after the bot cap
  needs no check.
- Fix a finding you confirmed in the push that answers its round. If that round is
  still open when your turn ends, come back when it closes. If the finding arrives
  after that push, fix it in the push that answers the next round. Calling it
  optional, or saving a CI run, is no reason to leave it: an open thread blocks
  the merge. Leave one open only when another rule here or a ruling tells you to,
  and then your reply hands it to the rail.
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
- Before you open a pull request, draft or not, run every check GitHub will run
  on it, using the repository's check command where it has one. Open it only
  when they pass, and name the command you ran. If a check can only run on
  GitHub, open a draft, name that check, and mark it ready when it passes.
  Passing checks are the minimum for opening a pull request. They don't show
  that the work does what the card asked.
- A draft PR exists only while a check that can only run on GitHub is running.
  Before the session ends, mark it ready (green, merges into its base as it stands) or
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
  toward the cap. Always push a fix for a failed check, even after the
  last round. It doesn't count either.
- A pull request that changes only Markdown gets one bot round. Answer it in
  one push, then stop. The rail reads later findings once. It acts only if the
  text could cause a wrong merge, deployment, deletion or spend, or skip a
  hold. It closes the rest with a one-line reason. If the rail orders a patch,
  make it, even though you have stopped. It doesn't count as a round.
- Do not merge. Where a repo has a merge gate, GitHub merges what passes it.
- If this repo's AGENTS.md lacks the marker line above, or carries an older
  version of this block, add or replace this block verbatim in the story's own
  PR. Do not open a separate PR for it.

<!-- /kitchen-cook-block -->
