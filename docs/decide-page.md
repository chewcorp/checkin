# The phone decision page

This is the design for answering a queued decision from a phone, for
[CCP-1537](https://linear.app/chewcorp/issue/CCP-1537). It follows Russell's
picks of 28 December 2026 on
[CCP-586](https://linear.app/chewcorp/issue/CCP-586): the link opens with no
login, Pam triggers the notification, and the page is one tap with a context
link and a queue count.

Every screen is in the mockup,
[`docs/mockups/decide-page.html`](mockups/decide-page.html). Open it in a
browser; it is self-contained. To use the queue, read the
[guide](decide-guide.md).

## The parts

| Part | What it does |
|---|---|
| `/api/decisions`, `/api/decisions/:id` | Queue a decision, list the open ones, read an answer |
| `POST /api/decisions/notify` | Sends one notification for one decision |
| `/d/<token>` | The phone page, with no login, for one decision |
| `/decide` | The same look behind the operator login, showing the oldest open decision |
| `decision`, `decision_link` | The D1 tables for decisions and for the links sent |

The code is in `src/decisions.ts`.

## The journey

1. A caller queues a decision with `POST /api/decisions`. Nothing is sent.
2. Pam decides it is time to ask and calls `POST /api/decisions/notify` with
   the decision's id. No scheduled job sends these.
3. The Worker makes a new random link for that decision and sends it by
   Pushover. The notification shows the question and its context, so Russell
   can decide from the notification alone.
4. Russell taps the notification. The question opens with no login.
5. One tap on an answer saves it and shows what was saved.
6. Pam or Strategy Lab reads the answer from `GET /api/decisions/:id`.

That is two taps from notification to saved answer.

## The question screen

From top to bottom:

- **One line of facts:** what the decision blocks, how many decisions are
  open including this one, and the date it was asked.
- **The question,** at most two sentences (the API already enforces this).
- **The decision's id,** small, because some questions are generic and the id
  names the note.
- **The context:** what the question is about and what each answer leads to.
  Every new decision must have it.
- **Read more,** only when the decision has a `context_link`.
- **The main answers:** Yes and No, or one button for each option. Full width
  and at least 60px high.
- **Defer, Skip and Need context:** smaller, in one row, set apart so they
  aren't tapped by mistake.

Six options is the most the API accepts. The page is plain HTML forms with no
script. It uses the check-in page's colours, in light and dark.

There is no confirmation step and no undo. CCP-586 settled that the first
answer locks, and a confirmation would add a tap to every answer to guard
against a rare slip.

## What each link shows

The Worker checks in this order and stops at the first match.

| Link | Opening it (`GET`) | Tapping an answer (`POST`) |
|---|---|---|
| **Unknown:** matches no stored link | "This link doesn't work", 404 | The same page, 404. Nothing saved |
| **Expired:** more than 7 days since it was sent | "This link has expired", 410. The question and any answer stay hidden | The same page, 410. Nothing saved |
| **Used:** its decision already has an answer, from this link or anywhere else | "Already answered", with the saved answer and time, 200 | The same page, 409. The first answer stays |
| **Live:** its decision is open | The question, 200 | Saves the answer and shows "Answer saved", 200 |

- **A second tap** gets "Already answered" with the answer that was kept. If
  two different buttons were tapped quickly, the page shows which one counted.
- **Reloading after answering** also gives "Already answered".
- **An answer that isn't one of the decision's choices** gets 400 and saves
  nothing. The page's own buttons can't cause this.
- **Opening a link never answers anything,** so a link preview is harmless.

"Answer saved" and "Already answered" say how many other decisions are open.
They don't lead to the next one, because a link answers only its own decision.
When nothing else is open, "Answer saved" says so.

"Nothing to decide" is the empty queue. It appears on `/decide`, which is not
tied to one decision and moves on to the next open one after each answer.

## Rules the code keeps

1. **A link answers only its own decision.** The decision comes from the
   stored link, never from the form.
2. **An expired or used link can't change an answer.** The first answer is
   locked by the same `UPDATE … WHERE answered_at IS NULL` that `/decide` uses.
3. **Links are 64 random hex characters** from `createResponseToken()`, the
   function the check-in links use.
4. **Links live in their own table.** `GET /api/decisions` returns every column
   of `decision`, so a link stored there would leak into that list.
5. **Each notification makes a new link.** Earlier links for the same decision
   keep working until they expire, so it doesn't matter which notification
   Russell taps.
6. **A link lasts 7 days.** Check-in links last 16 hours because a mood reading
   goes stale. A decision doesn't, and an expired link is a dead end on the
   phone. The cost is that anyone holding the link can answer that one decision
   for up to 7 days.
7. **`/api/decisions*` stays behind `EXPORT_BEARER_TOKEN`,** including the new
   notify route.
8. **The page can't be framed or cached,** as `/decide` already does, and it
   doesn't send its address to the context link.

### The notify route

`POST /api/decisions/notify`, with `EXPORT_BEARER_TOKEN` and a JSON body of
`{"id": "<decision id>"}`.

| Result | Status |
|---|---|
| Sent. Returns `id`, `notification_id` and `expires_at`, but not the link | 200 |
| Not JSON, or no `id` | 415 or 400 |
| No or wrong token | 401 |
| No such decision | 404 |
| Already answered, so nothing is sent | 409 |
| Queued before context was required, so nothing is sent | 422 |
| Pushover refused or couldn't be reached | 502 |
| Pushover isn't set up on this Worker | 503 |

The notification's title is "Decision", its text is the question followed by the
context, and its link is labelled "Answer". Both therefore pass through Pushover, as the
weekly mood summary already does.
