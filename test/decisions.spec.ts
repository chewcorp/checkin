import { env, SELF } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import migration from "../migrations/0007_decision_queue.sql?raw";
import linkMigration from "../migrations/0008_decision_link.sql?raw";
import contextMigration from "../migrations/0009_decision_context.sql?raw";
import { validateEnqueue } from "../src/decisions";
import worker, { Env } from "../src/index";

const token = "test-export-token";
const SEED = "inbox-seed-fixture";
const CONTEXT = "A short note, already covered elsewhere.\n\nFile: it moves.\nLeave: <nothing> changes.";
const BASE = "https://checkin.test";

const bearer = { authorization: `Bearer ${token}` };
const basic = { authorization: `Basic ${btoa(`russell:${token}`)}` };

async function applyMigration(): Promise<void> {
  await env.DB.prepare("DROP TABLE IF EXISTS decision_link").run();
  await env.DB.prepare("DROP TABLE IF EXISTS decision").run();
  const statements = `${migration}\n${linkMigration}\n${contextMigration}`
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
  await env.DB.prepare(
    `INSERT INTO decision (id, prompt, context, asked_at, options, blocks) VALUES (?, ?, ?, ?, ?, 'inbox')`,
  )
    .bind(SEED, "Inbox note: file it, or leave it in the inbox?", CONTEXT, new Date(Date.now() - 60_000).toISOString(), '["file","leave"]')
    .run();
}

function answer(id: string, value: string, headers: HeadersInit = basic): Promise<Response> {
  return SELF.fetch(`${BASE}/decide`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id, answer: value }).toString(),
    redirect: "manual",
  });
}

function enqueue(body: object): Promise<Response> {
  return SELF.fetch(`${BASE}/api/decisions`, {
    method: "POST",
    headers: { ...bearer, "content-type": "application/json" },
    body: JSON.stringify({ context: "Why it is asked.", ...body }),
  });
}

describe("decision queue", () => {
  beforeEach(applyMigration);

  it("migration creates an empty decision table", async () => {
    await env.DB.prepare("DELETE FROM decision").run();
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM decision").first())?.n).toBe(0);
  });

  it("rejects unauthenticated page, list, readback and enqueue", async () => {
    for (const [path, method] of [
      ["/decide", "GET"],
      ["/decide", "POST"],
      ["/api/decisions", "GET"],
      ["/api/decisions", "POST"],
      [`/api/decisions/${SEED}`, "GET"],
    ]) {
      const res = await SELF.fetch(`${BASE}${path}`, { method });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    const wrong = await SELF.fetch(`${BASE}/api/decisions/${SEED}`, { headers: { authorization: "Bearer nope" } });
    expect(wrong.status).toBe(401);
  });

  it("shows exactly one open decision, oldest first, with every answer button", async () => {
    expect((await enqueue({ id: "later-one", prompt: "Ship it?", blocks: "wap" })).status).toBe(201);
    const html = await (await SELF.fetch(`${BASE}/decide`, { headers: basic })).text();
    expect(html.match(/name="id"/g)).toHaveLength(1);
    expect(html).toContain(`value="${SEED}"`);
    // The id names the note; generic seed prompts rely on it being visible.
    expect(html).toContain(`<p class="meta">${SEED}</p>`);
    expect(html).toContain("2 open");
    for (const value of ["pick:file", "pick:leave", "defer", "skip", "need-context"]) {
      expect(html).toContain(`value="${value}"`);
    }
    expect(html).toContain("Need context");
    expect(html).not.toContain('value="yes"');
  });

  it("answers the seed in one tap, locks it, and reads it back matching D1", async () => {
    const res = await answer(SEED, "pick:leave");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/decide");

    const row = await env.DB.prepare("SELECT id, answer, answered_at FROM decision WHERE id = ?")
      .bind(SEED)
      .first<{ id: string; answer: string; answered_at: string }>();
    expect(row?.answer).toBe("pick:leave");
    expect(Number.isNaN(Date.parse(row!.answered_at))).toBe(false);

    const readback = await SELF.fetch(`${BASE}/api/decisions/${SEED}`, { headers: bearer });
    expect(readback.status).toBe(200);
    expect(await readback.json()).toEqual(row);

    // A second tap cannot change the locked answer.
    expect((await answer(SEED, "pick:file")).status).toBe(303);
    const again = await (await SELF.fetch(`${BASE}/api/decisions/${SEED}`, { headers: bearer })).json();
    expect(again).toEqual(row);

    const page = await (await SELF.fetch(`${BASE}/decide`, { headers: basic })).text();
    expect(page).toContain("Nothing to decide");
  });

  it("stores need-context like any other answer", async () => {
    expect((await answer(SEED, "need-context")).status).toBe(303);
    const body = await (await SELF.fetch(`${BASE}/api/decisions/${SEED}`, { headers: bearer })).json();
    expect(body).toMatchObject({ id: SEED, answer: "need-context" });
  });

  it("refuses answers outside the decision's set and cross-origin posts", async () => {
    expect((await answer(SEED, "yes")).status).toBe(400);
    expect((await answer(SEED, "pick:burn")).status).toBe(400);
    expect((await answer("missing", "yes")).status).toBe(404);
    const cross = await answer(SEED, "pick:file", { ...basic, origin: "https://evil.test" });
    expect(cross.status).toBe(403);
    const row = await env.DB.prepare("SELECT answer FROM decision WHERE id = ?").bind(SEED).first();
    expect(row?.answer).toBeNull();
  });

  it("redirects cleartext API calls before any Basic challenge", async () => {
    const res = await SELF.fetch(`http://checkin.test/api/decisions/${SEED}`, { redirect: "manual" });
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`https://checkin.test/api/decisions/${SEED}`);
  });

  it("refuses to be framed", async () => {
    const res = await SELF.fetch(`${BASE}/decide`, { headers: basic });
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("yes/no decisions offer yes and no", async () => {
    await env.DB.prepare("DELETE FROM decision").run();
    await enqueue({ id: "yn", prompt: "Keep the friction note?", blocks: "friction" });
    const html = await (await SELF.fetch(`${BASE}/decide`, { headers: basic })).text();
    expect(html).toContain('value="yes"');
    expect(html).toContain('value="no"');
    expect((await answer("yn", "yes")).status).toBe(303);
  });

  it("refuses a non-JSON enqueue, so a cross-site form cannot write", async () => {
    const res = await SELF.fetch(`${BASE}/api/decisions`, {
      method: "POST",
      headers: { ...basic, "content-type": "text/plain" },
      body: '{"id":"csrf","prompt":"x?","blocks":"inbox","z":"="}',
    });
    expect(res.status).toBe(415);
    expect(await env.DB.prepare("SELECT id FROM decision WHERE id = 'csrf'").first()).toBeNull();
  });

  it("lists open decisions and rejects duplicate enqueue", async () => {
    const list = (await (await SELF.fetch(`${BASE}/api/decisions`, { headers: bearer })).json()) as Array<{
      id: string;
      options: string[];
    }>;
    expect(list.map((d) => d.id)).toEqual([SEED]);
    expect(list[0].options).toEqual(["file", "leave"]);
    expect((await enqueue({ id: SEED, prompt: "Again?", blocks: "inbox" })).status).toBe(409);
  });

  it("reports silence fields on /api/sli", async () => {
    await env.DB.prepare("UPDATE decision SET asked_at = ? WHERE id = ?")
      .bind(new Date(Date.now() - 3600_000).toISOString(), SEED)
      .run();
    const sli = async () =>
      ((await (await SELF.fetch(`${BASE}/api/sli`, { headers: { authorization: "Bearer test-sli-token" } })).json()) as {
        decisions: { open_count: number | null; oldest_open_age_seconds: number | null; since_last_answer_seconds: number | null };
      }).decisions;

    const before = await sli();
    expect(before.open_count).toBe(1);
    expect(before.oldest_open_age_seconds).toBeGreaterThanOrEqual(3600);
    expect(before.since_last_answer_seconds).toBeNull();

    await answer(SEED, "defer");
    const after = await sli();
    expect(after).toMatchObject({ open_count: null, oldest_open_age_seconds: null });
    expect(after.since_last_answer_seconds).toBeLessThan(60);
  });
});

describe("phone links", () => {
  const OTHER = "other-decision";
  const pushoverEnv = { ...env, PUSHOVER_TOKEN: "app", PUSHOVER_USER: "user" } as unknown as Env;

  beforeEach(async () => {
    await applyMigration();
    await enqueue({ id: OTHER, prompt: "Ship it?", blocks: "wap" });
  });
  afterEach(() => vi.restoreAllMocks());

  function stubPushover(status = 200) {
    return vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(JSON.stringify({ status: 1, request: "push-1" }), { status }));
  }

  function notify(body: unknown, headers: HeadersInit = bearer, workerEnv = pushoverEnv): Promise<Response> {
    return worker.fetch(
      new Request(`${BASE}/api/decisions/notify`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      workerEnv,
    );
  }

  async function addLink(linkToken: string, decisionId: string, expiresInMs: number): Promise<string> {
    await env.DB.prepare("INSERT INTO decision_link (token, decision_id, expires_at) VALUES (?, ?, ?)")
      .bind(linkToken, decisionId, new Date(Date.now() + expiresInMs).toISOString())
      .run();
    return `/d/${linkToken}`;
  }

  function tap(path: string, fields: Record<string, string>): Promise<Response> {
    return SELF.fetch(`${BASE}${path}`, { method: "POST", body: new URLSearchParams(fields) });
  }

  const rows = async () => (await env.DB.prepare("SELECT id, answer, answered_at FROM decision ORDER BY id").all()).results;
  const answerOf = async (id: string) =>
    (await env.DB.prepare("SELECT answer FROM decision WHERE id = ?").bind(id).first<{ answer: string | null }>())?.answer;

  it("sends one notification whose link opens and answers the decision with no login", async () => {
    const pushover = stubPushover();
    const res = await notify({ id: SEED });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(JSON.parse(body)).toMatchObject({ id: SEED, notification_id: "push-1" });

    expect(pushover).toHaveBeenCalledTimes(1);
    const sent = pushover.mock.calls[0][1]!.body as URLSearchParams;
    expect(sent.get("message")).toBe(`Inbox note: file it, or leave it in the inbox?\n\n${CONTEXT}`);
    const url = new URL(sent.get("url")!);
    expect(url.pathname).toMatch(/^\/d\/[a-f0-9]{64}$/);
    vi.restoreAllMocks();

    // The link is the credential: it goes to Pushover only, never back to a caller.
    const linkToken = url.pathname.slice(3);
    expect(body).not.toContain(linkToken);
    const list = await SELF.fetch(`${BASE}/api/decisions`, { headers: bearer });
    expect(await list.text()).not.toContain(linkToken);

    const page = await SELF.fetch(`${BASE}${url.pathname}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("www-authenticate")).toBeNull();
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const html = await page.text();
    expect(html).toContain("2 open");
    expect(html).toContain('value="pick:leave"');
    expect(html).toContain(CONTEXT.replace("<nothing>", "&lt;nothing&gt;"));

    const saved = await tap(url.pathname, { answer: "pick:leave" });
    expect(saved.status).toBe(200);
    const savedHtml = await saved.text();
    expect(savedHtml).toContain("Answer saved");
    expect(savedHtml).toContain("1 more open.");
    expect(await answerOf(SEED)).toBe("pick:leave");
  });

  it("refuses to notify without the export token, and sends nothing", async () => {
    const pushover = stubPushover();
    const path = await addLink("abc123", SEED, 60_000);
    const refused: HeadersInit[] = [{}, { authorization: "Bearer nope" }, { authorization: `Bearer ${path.slice(3)}` }];
    for (const headers of refused) {
      expect((await notify({ id: SEED }, headers)).status).toBe(401);
      for (const [api, method] of [["", "GET"], ["", "POST"], [`/${SEED}`, "GET"]]) {
        expect((await SELF.fetch(`${BASE}/api/decisions${api}`, { method, headers })).status).toBe(401);
      }
    }
    expect(pushover).not.toHaveBeenCalled();
  });

  it("reports why a notification was not sent", async () => {
    const pushover = stubPushover(500);
    expect((await notify({ id: SEED }, { ...bearer, "content-type": "text/plain" })).status).toBe(415);
    expect((await notify({})).status).toBe(400);
    expect((await notify(null)).status).toBe(400);
    expect((await notify({ id: "missing" })).status).toBe(404);
    expect((await notify({ id: SEED }, bearer, env as unknown as Env)).status).toBe(503);
    await answer(OTHER, "yes");
    expect((await notify({ id: OTHER })).status).toBe(409);
    expect(pushover).not.toHaveBeenCalled();
    expect((await notify({ id: SEED })).status).toBe(502);
  });

  it("never sends a decision without context", async () => {
    const pushover = stubPushover();
    await env.DB.prepare("UPDATE decision SET context = NULL WHERE id = ?").bind(SEED).run();
    expect((await notify({ id: SEED })).status).toBe(422);
    expect(pushover).not.toHaveBeenCalled();
  });

  // Every link state x decision state x request, against the table in docs/decide-page.md.
  it("only a live link changes an answer, and only its own decision's", async () => {
    const requests: Array<Record<string, string> | null> = [
      null, // GET
      ...["pick:file", "pick:leave", "defer", "skip", "need-context", "yes", ""].map((a) => ({ answer: a })),
      { answer: "pick:file", id: OTHER },
      { answer: "yes", id: OTHER },
    ];
    let cases = 0;
    for (const link of ["unknown", "expired", "live"] as const) {
      for (const state of ["open", "used"] as const) {
        for (const request of requests) {
          await applyMigration();
          await enqueue({ id: OTHER, prompt: "Ship it?", blocks: "wap" });
          if (state === "used") await answer(SEED, "pick:leave");
          const path = link === "unknown" ? "/d/abc123" : await addLink("abc123", SEED, link === "expired" ? -1 : 60_000);
          const before = await rows();

          const res = request ? await tap(path, request) : await SELF.fetch(`${BASE}${path}`);
          const html = await res.text();

          const valid = request !== null && !["yes", ""].includes(request.answer);
          const saves = link === "live" && state === "open" && valid;
          const status =
            link === "unknown" ? 404
            : link === "expired" ? 410
            : state === "used" ? (request ? 409 : 200)
            : request && !valid ? 400
            : 200;
          const label = `${link} ${state} ${JSON.stringify(request)}`;
          expect(res.status, label).toBe(status);
          if (saves) {
            expect(await answerOf(SEED), label).toBe(request!.answer);
            expect(await answerOf(OTHER), label).toBeNull();
          } else {
            expect(await rows(), label).toEqual(before);
          }
          // A dead link shows neither the question nor the answer.
          expect(html.includes("Inbox note"), label).toBe(link === "live" && status !== 400);
          expect(html.includes("Already answered"), label).toBe(link === "live" && state === "used");
          cases++;
        }
      }
    }
    expect(cases).toBe(60);
  });

  it("keeps the first answer when another lands while a tap is being handled", async () => {
    const path = await addLink("abc123", SEED, 60_000);
    // The body is only read after the Worker has seen the decision open, so the other answer lands in between.
    const body = new ReadableStream(
      {
        async pull(controller) {
          await answer(SEED, "pick:leave");
          controller.enqueue(new TextEncoder().encode("answer=pick%3Afile"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const headers = { "content-type": "application/x-www-form-urlencoded" };
    const res = await worker.fetch(new Request(`${BASE}${path}`, { method: "POST", headers, body }), pushoverEnv);
    expect(await answerOf(SEED)).toBe("pick:leave");
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("<strong>leave</strong>");
  });
});

describe("validateEnqueue", () => {
  it.each([
    [{ prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a b", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a", prompt: "One. Two. Three.", blocks: "inbox" }, "prompt must be at most two sentences"],
    [{ id: "a", prompt: "He said “File it.” She said “Leave it.” Which should we do?", blocks: "inbox" }, "prompt must be at most two sentences"],
    [{ id: "a", prompt: 'He said "File it." She said "Leave it." Which should we do?', blocks: "inbox" }, "prompt must be at most two sentences"],
    [{ id: "a", prompt: "File it. (Pam would leave it.) Which one?", blocks: "inbox" }, "prompt must be at most two sentences"],
    [{ id: "a", prompt: "x?", blocks: "vault" }, "invalid blocks"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["only"] }, "invalid options"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["a:b", "c"] }, "invalid options"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["File\nit", "c"] }, "invalid options"],
    [{ id: ".", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "..", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a", prompt: "x?", blocks: "inbox", context_link: "javascript:alert(1)" }, "invalid context_link"],
  ])("rejects %j", (input, error) => {
    expect(validateEnqueue({ context: "Why.", ...input })).toEqual({ ok: false, error });
  });

  it("keeps periods inside ordinary ids", () => {
    expect(validateEnqueue({ id: "a.b", prompt: "x?", context: "Why.", blocks: "inbox" })).toMatchObject({ ok: true });
  });

  it.each([
    "Did they mean “Go!” or “Stop!” here? Pick one.",
    "Did they mean “Go!” — or “Stop!” here? Pick one.",
    "Did they mean “Go!” … or “Stop!” here? Pick one.",
  ])("counts two sentences as two when a quote ends mid-sentence: %s", (prompt) => {
    expect(validateEnqueue({ id: "a", prompt, context: "Why.", blocks: "inbox" })).toMatchObject({ ok: true });
  });

  it("accepts a pick decision with a link", () => {
    expect(
      validateEnqueue({ id: "a", prompt: "File it? Or leave it.", context: "Why.", blocks: "review", options: ["x", "y"], context_link: "obsidian://open?file=a" }),
    ).toMatchObject({ ok: true });
  });

  it("requires context that fits in one Pushover message with the longest prompt", () => {
    const input = { id: "a", prompt: `${"x".repeat(279)}?`, blocks: "inbox" };
    for (const context of [undefined, null, "", "  ", "x".repeat(701)]) {
      expect(validateEnqueue({ ...input, context }), String(context)).toMatchObject({ ok: false });
    }
    const longest = "x".repeat(700);
    expect(validateEnqueue({ ...input, context: longest })).toMatchObject({ ok: true });
    expect(`${input.prompt}\n\n${longest}`.length).toBeLessThanOrEqual(1024);
  });
});
