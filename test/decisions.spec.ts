import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import migration from "../migrations/0007_decision_queue.sql?raw";
import { validateEnqueue } from "../src/decisions";

const token = "test-export-token";
const SEED = "inbox-seed-fixture";
const BASE = "https://checkin.test";

const bearer = { authorization: `Bearer ${token}` };
const basic = { authorization: `Basic ${btoa(`russell:${token}`)}` };

async function applyMigration(): Promise<void> {
  await env.DB.prepare("DROP TABLE IF EXISTS decision").run();
  const statements = migration
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
  // Mirrors the deploy seed (scripts/seed-decision.sh) with a neutral id.
  await env.DB.prepare(
    `INSERT INTO decision (id, prompt, asked_at, options, blocks) VALUES (?, ?, ?, ?, 'inbox')`,
  )
    .bind(SEED, "Inbox note: file it, or leave it in the inbox?", new Date(Date.now() - 60_000).toISOString(), '["file","leave"]')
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

function enqueue(body: unknown): Promise<Response> {
  return SELF.fetch(`${BASE}/api/decisions`, {
    method: "POST",
    headers: { ...bearer, "content-type": "application/json" },
    body: JSON.stringify(body),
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

describe("validateEnqueue", () => {
  it.each([
    [{ prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a b", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a", prompt: "One. Two. Three.", blocks: "inbox" }, "prompt must be at most two sentences"],
    [{ id: "a", prompt: "x?", blocks: "vault" }, "invalid blocks"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["only"] }, "invalid options"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["a:b", "c"] }, "invalid options"],
    [{ id: "a", prompt: "x?", blocks: "inbox", options: ["File\nit", "c"] }, "invalid options"],
    [{ id: ".", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "..", prompt: "x?", blocks: "inbox" }, "invalid id"],
    [{ id: "a", prompt: "x?", blocks: "inbox", context_link: "javascript:alert(1)" }, "invalid context_link"],
  ])("rejects %j", (input, error) => {
    expect(validateEnqueue(input)).toEqual({ ok: false, error });
  });

  it("keeps periods inside ordinary ids", () => {
    expect(validateEnqueue({ id: "a.b", prompt: "x?", blocks: "inbox" })).toMatchObject({ ok: true });
  });

  it("accepts a pick decision with a link", () => {
    expect(
      validateEnqueue({ id: "a", prompt: "File it? Or leave it.", blocks: "review", options: ["x", "y"], context_link: "obsidian://open?file=a" }),
    ).toMatchObject({ ok: true });
  });
});
