import { escapeHtml } from "./checkin-page";
import { authorizeReport, REPORT_AUTH_CHALLENGE } from "./export";

export const DECISION_BLOCKS = ["inbox", "friction", "wap", "review"] as const;
export type DecisionBlocks = (typeof DECISION_BLOCKS)[number];

const ALWAYS_ANSWERS = ["defer", "skip", "need-context"] as const;
// "." and ".." are excluded: URL parsing drops them, so /api/decisions/:id could never read them back.
const ID_PATTERN = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,200}$/;
const PROMPT_MAX = 280;

export interface Decision {
  id: string;
  prompt: string;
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
  context_link?: unknown;
  options?: unknown;
  blocks?: unknown;
};

export function validateEnqueue(
  input: EnqueueInput,
): { ok: true; value: Omit<Decision, "asked_at" | "answer" | "answered_at"> } | { ok: false; error: string } {
  const { id, prompt, context_link, options, blocks } = input;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return { ok: false, error: "invalid id" };
  if (typeof prompt !== "string" || prompt.trim().length === 0 || prompt.length > PROMPT_MAX) {
    return { ok: false, error: "invalid prompt" };
  }
  if ((prompt.match(/[.!?](\s|$)/g) ?? []).length > 2) {
    return { ok: false, error: "prompt must be at most two sentences" };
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
    `INSERT OR IGNORE INTO decision (id, prompt, asked_at, context_link, options, blocks)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(d.id, d.prompt, new Date().toISOString(), d.context_link, d.options ? JSON.stringify(d.options) : null, d.blocks)
    .run();
  if (result.meta.changes !== 1) return new Response("Conflict", { status: 409 });
  return new Response(JSON.stringify(await getDecision(env.DB, d.id)), { status: 201, headers: JSON_HEADERS });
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
  return new Response(renderDecidePage(open[0] ?? null, open.length), { headers: HTML_HEADERS });
}

function answerLabel(answer: string): string {
  return answer.startsWith("pick:") ? answer.slice(5) : answer === "need-context" ? "Need context" : answer;
}

export function renderDecidePage(decision: Decision | null, openCount: number): string {
  const body = decision
    ? `<p class="meta">${escapeHtml(decision.blocks)} · ${openCount} open · asked ${escapeHtml(decision.asked_at.slice(0, 10))}</p>
  <h1>${escapeHtml(decision.prompt)}</h1>
  <p class="meta">${escapeHtml(decision.id)}</p>
  ${decision.context_link ? `<p><a href="${escapeHtml(decision.context_link)}">Context</a></p>` : ""}
  <form method="post">
    <input type="hidden" name="id" value="${escapeHtml(decision.id)}">
    <div class="main">${allowedAnswers(decision)
      .filter((a) => !(ALWAYS_ANSWERS as readonly string[]).includes(a))
      .map((a) => `<button name="answer" value="${escapeHtml(a)}">${escapeHtml(answerLabel(a))}</button>`)
      .join("")}</div>
    <div class="aside">${ALWAYS_ANSWERS.map(
      (a) => `<button name="answer" value="${a}">${escapeHtml(answerLabel(a))}</button>`,
    ).join("")}</div>
  </form>`
    : `<h1>Nothing to decide</h1><p class="meta">The queue is clear.</p>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>decide</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; color: #222; background: #f6f5f2; }
    main { max-width: 32rem; margin: 0 auto; padding: 1.5rem 1rem; }
    h1 { font-size: 1.35rem; line-height: 1.35; }
    .meta { color: #666; font-size: 0.9rem; }
    button { font: inherit; border: 1px solid #bbb; border-radius: 0.75rem; background: #fff; cursor: pointer; }
    .main { display: grid; gap: 0.75rem; margin: 1.5rem 0; }
    .main button { padding: 1.1rem; font-size: 1.2rem; }
    .aside { display: flex; gap: 0.5rem; }
    .aside button { flex: 1; padding: 0.7rem; color: #555; }
  </style>
</head>
<body>
<main>
  ${body}
</main>
</body>
</html>`;
}
