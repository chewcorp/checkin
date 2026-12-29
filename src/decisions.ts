import { escapeHtml } from "./checkin-page";
import { DECISION_LINK_TTL_DAYS, TIMEZONE } from "./config";
import { authorizeReport, REPORT_AUTH_CHALLENGE } from "./export";
import { log } from "./logger";
import { Notifier } from "./notifier";
import { createResponseToken } from "./token";

export const DECISION_BLOCKS = ["inbox", "friction", "wap", "review"] as const;
export type DecisionBlocks = (typeof DECISION_BLOCKS)[number];

const ALWAYS_ANSWERS = ["defer", "skip", "need-context"] as const;
// "." and ".." are excluded: URL parsing drops them, so /api/decisions/:id could never read them back.
const ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,200}$/;
const PROMPT_MAX = 280;
// A sentence can end inside closing quotes or brackets, unless the text runs on in lower case: “Go!” or “Stop!”.
const SENTENCE_END = /[.!?](?:(?=\s|$)|[\p{Pe}\p{Pf}"']+(?=\s|$)(?!\s+[\p{Ps}\p{Pi}"']*\p{Ll}))/gu;
// Pushover allows 1024 characters a message; the prompt, a blank line and the context go in one.
const CONTEXT_MAX = 700;

export interface Decision {
  id: string;
  prompt: string;
  // null only on decisions queued before context was required.
  context: string | null;
  asked_at: string;
  context_link: string | null;
  options: string[] | null;
  blocks: DecisionBlocks;
  answer: string | null;
  answered_at: string | null;
}

interface DecisionRow extends Omit<Decision, "options"> {
  options: string | null;
}

export interface DecisionEnv {
  DB: D1Database;
  EXPORT_BEARER_TOKEN?: string;
  BASE_URL: string;
}

function fromRow(row: DecisionRow): Decision {
  return { ...row, options: row.options === null ? null : (JSON.parse(row.options) as string[]) };
}

export function allowedAnswers(decision: Pick<Decision, "options">): string[] {
  const main = decision.options ? decision.options.map((o) => `pick:${o}`) : ["yes", "no"];
  return [...main, ...ALWAYS_ANSWERS];
}

export async function getDecision(db: D1Database, id: string): Promise<Decision | null> {
  const row = await db.prepare("SELECT * FROM decision WHERE id = ?").bind(id).first<DecisionRow>();
  return row ? fromRow(row) : null;
}

export async function listOpenDecisions(db: D1Database): Promise<Decision[]> {
  const result = await db
    .prepare("SELECT * FROM decision WHERE answered_at IS NULL ORDER BY asked_at, id")
    .all<DecisionRow>();
  return (result.results ?? []).map(fromRow);
}

export type AnswerResult = { ok: true } | { ok: false; status: 400 | 404 | 409 };

export async function answerDecision(
  db: D1Database,
  id: string,
  answer: string,
  now: Date,
): Promise<AnswerResult> {
  const decision = await getDecision(db, id);
  if (!decision) return { ok: false, status: 404 };
  if (!allowedAnswers(decision).includes(answer)) return { ok: false, status: 400 };
  // The WHERE clause locks the first answer; a second write changes nothing.
  const result = await db
    .prepare("UPDATE decision SET answer = ?, answered_at = ? WHERE id = ? AND answered_at IS NULL")
    .bind(answer, now.toISOString(), id)
    .run();
  return result.meta.changes === 1 ? { ok: true } : { ok: false, status: 409 };
}

type EnqueueInput = {
  id?: unknown;
  prompt?: unknown;
  context?: unknown;
  context_link?: unknown;
  options?: unknown;
  blocks?: unknown;
};

export function validateEnqueue(
  input: EnqueueInput,
): { ok: true; value: Omit<Decision, "asked_at" | "answer" | "answered_at"> } | { ok: false; error: string } {
  const { id, prompt, context, context_link, options, blocks } = input;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return { ok: false, error: "invalid id" };
  if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > PROMPT_MAX) {
    return { ok: false, error: "invalid prompt" };
  }
  if ((prompt.match(SENTENCE_END) ?? []).length > 2) {
    return { ok: false, error: "prompt must be at most two sentences" };
  }
  if (typeof context !== "string" || context.trim().length === 0 || context.length > CONTEXT_MAX) {
    return { ok: false, error: `context is required, up to ${CONTEXT_MAX} characters: say what this is about and what each answer leads to` };
  }
  if (typeof blocks !== "string" || !(DECISION_BLOCKS as readonly string[]).includes(blocks)) {
    return { ok: false, error: "invalid blocks" };
  }
  if (context_link !== undefined && context_link !== null && (typeof context_link !== "string" || context_link.length > 500 || !/^(https?|obsidian):\/\//.test(context_link))) {
    return { ok: false, error: "invalid context_link" };
  }
  let opts: string[] | null = null;
  if (options !== undefined && options !== null) {
    if (
      !Array.isArray(options) ||
      options.length < 2 ||
      options.length > 6 ||
      !options.every((o) => typeof o === "string" && /^[^\s:][^:\r\n\t\u0000]{0,39}$/.test(o)) ||
      new Set(options).size !== options.length
    ) {
      return { ok: false, error: "invalid options" };
    }
    opts = options as string[];
  }
  return {
    ok: true,
    value: {
      id,
      prompt: prompt.trim(),
      context: context.trim(),
      context_link: (context_link as string | null | undefined) ?? null,
      options: opts,
      blocks: blocks as DecisionBlocks,
    },
  };
}

export interface DecisionSilence {
  // null, not 0, like /api/sli's coverage.failed: that document carries no numeric zero.
  open_count: number | null;
  oldest_open_age_seconds: number | null;
  since_last_answer_seconds: number | null;
}

export async function decisionSilence(db: D1Database, now: Date): Promise<DecisionSilence> {
  const row = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN answered_at IS NULL THEN 1 ELSE 0 END) AS open_count,
         MIN(CASE WHEN answered_at IS NULL THEN asked_at END) AS oldest_open,
         MAX(answered_at) AS last_answered
       FROM decision`,
    )
    .first<{ open_count: number | null; oldest_open: string | null; last_answered: string | null }>();
  const ageSeconds = (iso: string | null | undefined) =>
    iso ? Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 1000)) : null;
  return {
    open_count: row?.open_count || null,
    oldest_open_age_seconds: ageSeconds(row?.oldest_open),
    since_last_answer_seconds: ageSeconds(row?.last_answered),
  };
}

const JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

// No framing: a framed one-tap form posts with our own Origin, so the origin check alone can't stop a disguised tap.
const HTML_HEADERS = {
  ...JSON_HEADERS,
  "content-type": "text/html; charset=utf-8",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  // Keeps a phone link out of the context link's Referer. "no-referrer" would also blank our own Origin.
  "referrer-policy": "same-origin",
};

function unauthorized(): Response {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "www-authenticate": REPORT_AUTH_CHALLENGE },
  });
}

/** /api/decisions and /api/decisions/:id, behind the operator export token. */
export async function handleDecisionsApi(request: Request, env: DecisionEnv, id: string | null): Promise<Response> {
  if (!authorizeReport(request, env.EXPORT_BEARER_TOKEN)) return unauthorized();

  if (id !== null) {
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    const decision = await getDecision(env.DB, id);
    if (!decision) return new Response("Not found", { status: 404 });
    const { answer, answered_at } = decision;
    return new Response(JSON.stringify({ id: decision.id, answer, answered_at }), { headers: JSON_HEADERS });
  }

  if (request.method === "GET") {
    return new Response(JSON.stringify(await listOpenDecisions(env.DB)), { headers: JSON_HEADERS });
  }
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

  // A cross-site form cannot send application/json without a CORS preflight, so this
  // keeps a browser holding cached Basic credentials from being used to enqueue.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }
  let input: EnqueueInput;
  try {
    input = (await request.json()) as EnqueueInput;
  } catch {
    return new Response("Invalid request", { status: 400 });
  }
  const valid = validateEnqueue(input ?? {});
  if (!valid.ok) return new Response(valid.error, { status: 400 });
  const d = valid.value;
  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO decision (id, prompt, context, asked_at, context_link, options, blocks)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(d.id, d.prompt, d.context, new Date().toISOString(), d.context_link, d.options ? JSON.stringify(d.options) : null, d.blocks)
    .run();
  if (result.meta.changes !== 1) return new Response("Conflict", { status: 409 });
  return new Response(JSON.stringify(await getDecision(env.DB, d.id)), { status: 201, headers: JSON_HEADERS });
}

/** POST /api/decisions/notify: send Russell one phone link for one open decision. */
export async function handleDecisionNotify(request: Request, env: DecisionEnv, notifier: Notifier): Promise<Response> {
  if (!authorizeReport(request, env.EXPORT_BEARER_TOKEN)) return unauthorized();
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }
  let id: unknown;
  try {
    id = ((await request.json()) as { id?: unknown } | null)?.id;
  } catch {
    return new Response("Invalid request", { status: 400 });
  }
  if (typeof id !== "string") return new Response("invalid id", { status: 400 });
  const decision = await getDecision(env.DB, id);
  if (!decision) return new Response("Not found", { status: 404 });
  if (decision.answered_at !== null) return new Response("Already answered", { status: 409 });
  if (!decision.context) return new Response("Decision has no context; see 422 in docs/decide-guide.md", { status: 422 });
  if (!notifier.deliversNotifications) return new Response("Pushover is not configured", { status: 503 });

  const token = createResponseToken();
  const expiresAt = new Date(Date.now() + DECISION_LINK_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
  // Stored before sending, so a link that arrives always works.
  await env.DB.prepare("INSERT INTO decision_link (token, decision_id, expires_at) VALUES (?, ?, ?)")
    .bind(token, id, expiresAt)
    .run();
  try {
    const sent = await notifier.sendDecision(`${decision.prompt}\n\n${decision.context}`, `${env.BASE_URL.replace(/\/$/, "")}/d/${token}`);
    return new Response(JSON.stringify({ id, notification_id: sent.id, expires_at: expiresAt }), { headers: JSON_HEADERS });
  } catch (error) {
    log("error", "decision_notify_failed", { decision_id: id, error: String(error) });
    return new Response("Notification failed", { status: 502 });
  }
}

/** GET/POST /d/:token: one decision, opened from its notification with no login. The token is the credential. */
export async function handleDecisionLink(request: Request, env: DecisionEnv, token: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  const page = (body: string, status = 200) => new Response(pageShell(body), { status, headers: HTML_HEADERS });

  const now = new Date();
  const link = await env.DB.prepare("SELECT decision_id, expires_at FROM decision_link WHERE token = ?")
    .bind(token)
    .first<{ decision_id: string; expires_at: string }>();
  const decision = link && (await getDecision(env.DB, link.decision_id));
  if (!decision) {
    return page(
      `<h1>This link doesn’t work</h1><p class="meta">It doesn’t match any decision. Open the link from the latest notification.</p>`,
      404,
    );
  }
  if (link.expires_at <= now.toISOString()) {
    return page(
      `<h1>This link has expired</h1><p class="meta">It can’t save an answer any more. If the decision is still open, Pam can send you a new link.</p>`,
      410,
    );
  }

  if (request.method === "GET" && decision.answered_at === null) {
    return page(questionBody(decision, (await listOpenDecisions(env.DB)).length));
  }
  let saved = false;
  if (request.method === "POST" && decision.answered_at === null) {
    const result = await answerDecision(env.DB, decision.id, String((await request.formData()).get("answer") ?? ""), now);
    if (!result.ok && result.status !== 409) return new Response("Invalid answer", { status: result.status });
    saved = result.ok;
  }
  // Read again: a tap that lost a race must show the answer that was kept.
  const kept = (await getDecision(env.DB, decision.id)) ?? decision;
  const body = answeredBody(kept, saved, (await listOpenDecisions(env.DB)).length);
  return page(body, request.method === "POST" && !saved ? 409 : 200);
}

/** GET/POST /decide: one open decision per screen; one tap answers it. */
export async function handleDecidePage(request: Request, env: DecisionEnv): Promise<Response> {
  if (!authorizeReport(request, env.EXPORT_BEARER_TOKEN)) return unauthorized();
  const url = new URL(request.url);

  if (request.method === "POST") {
    // Basic credentials ride along on cross-site form posts; only accept our own origin.
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== url.origin) return new Response("Forbidden", { status: 403 });
    const form = await request.formData();
    const result = await answerDecision(env.DB, String(form.get("id") ?? ""), String(form.get("answer") ?? ""), new Date());
    if (!result.ok && result.status !== 409) return new Response("Invalid answer", { status: result.status });
    // 409 means it was already answered (double tap); show the next one either way.
    return new Response(null, { status: 303, headers: { location: url.pathname } });
  }
  if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });

  const open = await listOpenDecisions(env.DB);
  const body = open[0]
    ? questionBody(open[0], open.length)
    : `<h1>Nothing to decide</h1><p class="meta">The queue is clear.</p>`;
  return new Response(pageShell(body), { headers: HTML_HEADERS });
}

function answerLabel(answer: string): string {
  if (answer.startsWith("pick:")) return answer.slice(5);
  return answer === "need-context" ? "Need context" : answer[0].toUpperCase() + answer.slice(1);
}

function londonTime(iso: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TIMEZONE, day: "numeric", month: "short", ...options }).format(new Date(iso));
}

function answerButton(answer: string): string {
  return `<button name="answer" value="${escapeHtml(answer)}">${escapeHtml(answerLabel(answer))}</button>`;
}

function questionBody(decision: Decision, openCount: number): string {
  const main = allowedAnswers(decision).slice(0, -ALWAYS_ANSWERS.length);
  return `<p class="meta">${escapeHtml(decision.blocks)} · ${openCount} open · asked ${londonTime(decision.asked_at, {})}</p>
  <h1>${escapeHtml(decision.prompt)}</h1>
  <p class="meta">${escapeHtml(decision.id)}</p>
  ${decision.context ? `<p class="why">${escapeHtml(decision.context)}</p>` : ""}
  ${decision.context_link ? `<a class="context" href="${escapeHtml(decision.context_link)}">Read more</a>` : ""}
  <form method="post">
    <input type="hidden" name="id" value="${escapeHtml(decision.id)}">
    <div class="main">${main.map(answerButton).join("")}</div>
    <div class="aside">${ALWAYS_ANSWERS.map(answerButton).join("")}</div>
  </form>`;
}

function answeredBody(decision: Decision, saved: boolean, openCount: number): string {
  const others = openCount > 0 ? `${openCount} more open.` : "Nothing else is waiting.";
  return `<h1>${saved ? "Answer saved" : "Already answered"}</h1>
  <p class="meta">${escapeHtml(decision.prompt)}</p>
  <div class="kept"><strong>${escapeHtml(answerLabel(decision.answer!))}</strong><p class="meta">Saved ${londonTime(decision.answered_at!, { hour: "2-digit", minute: "2-digit" })}</p></div>
  <p class="meta">${
    saved
      ? `${others}${openCount > 0 ? " Each one comes with its own link." : ""} You can close this page.`
      : `The first answer is kept, so nothing has changed. ${others}`
  }</p>`;
}

const STYLE = `
  :root {
    --ground: #faf9f7;
    --surface: #ffffff;
    --ink: #1f2328;
    --muted: #6b6f76;
    --line: #e4e1db;
    --focus: #4a6fdc;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ground: #15171a;
      --surface: #1d2025;
      --ink: #e8eaed;
      --muted: #9aa0a8;
      --line: #2b2f36;
      --focus: #7c96e8;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--ground);
    color: var(--ink);
    font-family: ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  main { max-width: 26rem; margin: 0 auto; padding: 1.1rem 1.1rem 1.5rem; }
  .meta { color: var(--muted); font-size: 0.92rem; margin: 0; overflow-wrap: anywhere; }
  h1 { font-size: 1.55rem; font-weight: 800; line-height: 1.25; margin: 0.5rem 0; text-wrap: balance; overflow-wrap: anywhere; }
  .why { margin: 0.8rem 0 0; white-space: pre-line; overflow-wrap: anywhere; }
  .context { display: inline-flex; align-items: center; min-height: 44px; color: var(--focus); font-weight: 600; }
  button {
    font: inherit;
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.9rem;
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .main { display: grid; gap: 0.7rem; margin: 1.1rem 0 1.6rem; }
  .main button { min-height: 60px; padding: 0.7rem 1rem; font-size: 1.2rem; font-weight: 700; border-color: var(--focus); }
  .aside { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.5rem; }
  .aside button { min-height: 48px; padding: 0.4rem; font-size: 0.95rem; color: var(--muted); }
  .kept { border: 1px solid var(--line); background: var(--surface); border-radius: 1rem; padding: 1.1rem; margin: 1.1rem 0; }
  .kept strong { display: block; font-size: 1.5rem; font-weight: 800; overflow-wrap: anywhere; }
  :is(a, button):focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
`;

function pageShell(body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>decide</title>
  <style>${STYLE}</style>
</head>
<body>
<main>
  ${body}
</main>
</body>
</html>`;
}
