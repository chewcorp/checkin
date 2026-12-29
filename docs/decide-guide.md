# Using the decision queue

The queue holds short questions that need Russell's yes, no or pick. This guide
covers answering them, and asking them from an agent or script. The design and
the exact behaviour of each link are in [decide-page.md](decide-page.md).

## Answering on your phone

1. Pam sends a Pushover notification that shows the question and its context.
2. Tap it. The page opens with no login.
3. Tap an answer. That's it.

The first answer is final, and there is no undo.

| Button | What it tells the asker |
|---|---|
| Yes, No, or a named option | Your decision |
| Defer | Not now |
| Skip | You don't want to answer this |
| Need context | You can't decide from what's there |

All of them close the question, including Defer and Need context. To ask again,
the asker queues a new decision with a new id.

If a link doesn't open the question:

- **"This link has expired"**: it was sent more than 7 days ago. If the decision
  is still open, Pam can send a new one.
- **"Already answered"**: the page shows the answer that was kept.
- **"This link doesn't work"**: open the link from the latest notification.

Anyone with a link can answer that one decision until it is answered or the link
expires, so don't forward it. It gives no access to anything else.

## Answering on a computer

Open `/decide`. When the browser asks, enter any username, with
`EXPORT_BEARER_TOKEN` as the password. It shows the oldest open decision, then
the next one after each answer.

## Asking a question

Every call needs `EXPORT_BEARER_TOKEN`. Without it the answer is 401. Set
`BASE_URL` to the deployed Worker's address first.

### 1. Queue it

```bash
curl -X POST "$BASE_URL/api/decisions" \
  -H "authorization: Bearer $EXPORT_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"id": "shed-roof-quote",
       "prompt": "Two quotes are in for the shed roof. Take the lower one, or wait for a third?",
       "context": "The lower quote is from the firm that did the gutters. The third firm can visit next week.\n\nLower quote: work starts in January.\nWait: nothing is booked until the third quote arrives.",
       "options": ["lower quote", "wait"],
       "context_link": "https://example.com/quotes",
       "blocks": "review"}'
```

| Field | Rule |
|---|---|
| `id` | Up to 200 letters, digits, `.`, `_` or `-`. Never reused |
| `prompt` | At most two sentences and 280 characters |
| `context` | Required, up to 700 characters. What the question is about and what each answer leads to, so Russell can answer without looking anything up. It is shown in the notification and on the page |
| `blocks` | What is waiting: `inbox`, `friction`, `wap` or `review` |
| `options` | Optional. Two to six different choices, each up to 40 characters with no colon. Leave it out for yes or no |
| `context_link` | Optional, for further reading. It doesn't replace `context`. An `https://`, `http://` or `obsidian://` address |

201 means it is queued. 409 means the id has been used before. 400 names the
field that is wrong. Queuing sends nothing to Russell.

### 2. Notify Russell

Start the
["Decision notify" workflow](https://github.com/chewcorp/checkin/actions/workflows/decision-notify.yml)
with the decision's id. It uses the token GitHub already holds, so you don't
need a copy. With the GitHub CLI:

```bash
gh workflow run decision-notify.yml -R chewcorp/checkin -f decision_id=shed-roof-quote
```

A green run means Pushover accepted the notification. A red run prints the
status, and [decide-page.md](decide-page.md#the-notify-route) says what each one
means. The run log is public and shows the id, so keep private details out of
ids.

A caller that already holds the token can call the route directly:

```bash
curl -X POST "$BASE_URL/api/decisions/notify" \
  -H "authorization: Bearer $EXPORT_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"id": "shed-roof-quote"}'
```

Pam makes this call when she judges the time is right. Nothing sends
notifications on a schedule, and each call sends one. 409 means the decision is
already answered, so nothing was sent. 422 means it was queued before context
was required; answer it from a link already sent, or tap Skip on
`/decide` and then queue it again under a new id, with context. Skipping first
keeps two copies from being open at once. Calling again sends a fresh link, and
earlier links work until they expire.

### 3. Read the answer

```bash
curl "$BASE_URL/api/decisions/shed-roof-quote" \
  -H "authorization: Bearer $EXPORT_BEARER_TOKEN"
```

```json
{"id":"shed-roof-quote","answer":"pick:wait","answered_at":"2026-12-28T16:02:11.000Z"}
```

`answer` is `yes`, `no`, `pick:<option>`, `defer`, `skip` or `need-context`.
Both fields are `null` while the decision is open. `GET /api/decisions` lists
everything still open, oldest first.

## Setup

There is nothing new to set up. The queue uses the secrets the Worker already
has: `EXPORT_BEARER_TOKEN` for callers, and `PUSHOVER_TOKEN` and `PUSHOVER_USER`
for notifications. [deploy.md](deploy.md) says how they are set.

To check a deployed answer against the database, run the "Decision readback"
workflow with the decision's id.
