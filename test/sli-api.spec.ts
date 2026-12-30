import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildExportSlot,
  buildManifestObjectKey,
  type ExportSlot,
} from "../src/analytics-extract";
import { REPORT_AUTH_CHALLENGE } from "../src/export";
import {
  FRESHNESS_LOOKBACK_DAYS,
  addCivilDays,
  recentExportSlots,
  trailingLondonWindow,
} from "../src/health-strip";
import { fromLondonWallClock, getLondonParts } from "../src/london-time";
import {
  type LapsePromptEvent,
  type RestartReading,
  summarizeRestarts,
} from "../src/sli";

function requiredBinding(value: string | undefined, name: string): string {
  if (!value) {
    throw new Error(`${name} binding missing`);
  }
  return value;
}

const sliToken = requiredBinding(env.SLI_BEARER_TOKEN, "SLI_BEARER_TOKEN");
const exportToken = requiredBinding(env.EXPORT_BEARER_TOKEN, "EXPORT_BEARER_TOKEN");

function sliHeaders(): HeadersInit {
  return { authorization: `Bearer ${sliToken}` };
}

function exportHeaders(): HeadersInit {
  return { authorization: `Bearer ${exportToken}` };
}

async function insertPrompt(params: {
  id: string;
  status: string;
  sentAt: string | null;
  expiresAt: string | null;
  token: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO checkin_prompt
     (id, scheduled_for, sent_at, expires_at, response_token, notification_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.id,
      params.sentAt ?? "2026-09-20T08:00:00.000Z",
      params.sentAt,
      params.expiresAt,
      params.token,
      "secret-notification",
      params.status,
      params.sentAt ?? "2026-09-20T08:00:00.000Z",
    )
    .run();
}

async function insertResponse(params: {
  id: string;
  promptId: string | null;
  feeling: string;
  note: string | null;
  observedAt: string;
  submittedAt: string;
  firstSubmittedAt?: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO checkin_response
     (id, prompt_id, feeling, intensity, note, confidence, vocab_era, observed_at, submitted_at, first_submitted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      params.id,
      params.promptId,
      params.feeling,
      4,
      params.note,
      null,
      null,
      params.observedAt,
      params.submittedAt,
      params.firstSubmittedAt ?? params.submittedAt,
    )
    .run();
}

function manifestBody(slot: ExportSlot): string {
  const tableEntry = (table: string) => ({
    row_count: 1,
    source_row_count: 1,
    object_key: `raw/cloudflare/checkins/${table}/extraction_date=${slot.extractionDate}/${slot.objectTimestamp}.jsonl.gz`,
    source_count_mismatch: false,
  });
  return JSON.stringify({
    manifest_version: 2,
    extraction_timestamp: new Date(slot.scheduledAt.getTime() + 3 * 60_000).toISOString(),
    source_count_mismatch: false,
    tables: {
      checkin_prompt: tableEntry("checkin_prompt"),
      checkin_response: tableEntry("checkin_response"),
    },
  });
}

async function putManifest(slot: ExportSlot): Promise<void> {
  const bucket = env.EXTRACT_BUCKET;
  if (!bucket) {
    throw new Error("EXTRACT_BUCKET binding missing");
  }
  await bucket.put(buildManifestObjectKey(slot), manifestBody(slot));
}

async function putRecentManifest(): Promise<void> {
  const slot = recentExportSlots(new Date(), FRESHNESS_LOOKBACK_DAYS)[0];
  if (!slot) {
    throw new Error("no recent export slot");
  }
  await putManifest(slot);
}

async function countBucketLists(run: () => Promise<void>): Promise<number> {
  const bucket = env.EXTRACT_BUCKET;
  if (!bucket) {
    throw new Error("EXTRACT_BUCKET binding missing");
  }
  let lists = 0;
  const original = bucket.list.bind(bucket);
  bucket.list = ((...args: Parameters<R2Bucket["list"]>) => {
    lists += 1;
    return original(...args);
  }) as typeof bucket.list;
  try {
    await run();
    return lists;
  } finally {
    bucket.list = original;
  }
}

async function clearManifests(): Promise<void> {
  const bucket = env.EXTRACT_BUCKET;
  if (!bucket) {
    throw new Error("EXTRACT_BUCKET binding missing");
  }
  const listed = await bucket.list({
    prefix: "raw/cloudflare/checkins/manifests/",
  });
  await Promise.all(listed.objects.map((object) => bucket.delete(object.key)));
}

function windowStartMs(now: Date): number {
  const window = trailingLondonWindow(now);
  const start = fromLondonWallClock(window.start, 0);
  if (!start) {
    throw new Error(`London midnight missing for ${window.start}`);
  }
  return start.getTime();
}

function collectNumbers(value: unknown, into: number[]): void {
  if (typeof value === "number") {
    into.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectNumbers(item, into);
    }
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) {
      collectNumbers(item, into);
    }
  }
}

describe("GET /api/sli", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM checkin_response").run();
    await env.DB.prepare("DELETE FROM checkin_prompt").run();
    await clearManifests();
    await putRecentManifest();
  });

  it("lets the SLI bearer read /api/sli and refuses it on export, report, and check-in", async () => {
    const sli = await SELF.fetch("http://example.com/api/sli", {
      headers: sliHeaders(),
    });
    expect(sli.status).toBe(200);
    expect(sli.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(sli.headers.get("cache-control")).toBe("private, no-store");
    expect(sli.headers.get("x-content-type-options")).toBe("nosniff");

    const responses = await SELF.fetch("https://example.com/api/responses", {
      headers: sliHeaders(),
    });
    expect(responses.status).toBe(401);
    expect(await responses.text()).toBe("Unauthorized");

    const report = await SELF.fetch("https://example.com/report", {
      headers: sliHeaders(),
    });
    expect(report.status).toBe(401);
    expect(report.headers.get("www-authenticate")).toBe(REPORT_AUTH_CHALLENGE);

    const checkin = await SELF.fetch("https://example.com/checkin", {
      headers: sliHeaders(),
    });
    expect(checkin.status).toBe(401);
    expect(checkin.headers.get("www-authenticate")).toBe(REPORT_AUTH_CHALLENGE);
  });

  it("rejects the export bearer, a missing Authorization header, and Basic", async () => {
    const exported = await SELF.fetch("https://example.com/api/sli", {
      headers: exportHeaders(),
    });
    expect(exported.status).toBe(401);
    expect(await exported.text()).toBe("Unauthorized");
    expect(exported.headers.get("www-authenticate")).toBeNull();

    const missing = await SELF.fetch("https://example.com/api/sli");
    expect(missing.status).toBe(401);
    expect(await missing.text()).toBe("Unauthorized");
    expect(missing.headers.get("www-authenticate")).toBeNull();

    const basic = await SELF.fetch("https://example.com/api/sli", {
      headers: { authorization: `Basic ${btoa(`reader:${sliToken}`)}` },
    });
    expect(basic.status).toBe(401);
    expect(await basic.text()).toBe("Unauthorized");
    expect(basic.headers.get("www-authenticate")).toBeNull();
  });

  it("rejects POST before auth with a body that is not JSON", async () => {
    const response = await SELF.fetch("https://example.com/api/sli", {
      method: "POST",
    });
    expect(response.status).toBe(405);
    const text = await response.text();
    expect(text).toBe("Method Not Allowed");
    expect(() => JSON.parse(text)).toThrow();
  });

  it("returns manifest_missing and does not list R2 when the lookback is empty", async () => {
    await clearManifests();
    const lists = await countBucketLists(async () => {
      const response = await SELF.fetch("https://example.com/api/sli", {
        headers: sliHeaders(),
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      const body = JSON.parse(text) as {
        coverage: {
          window: { dayCount: number };
          answer: { kind: string; reason?: string };
          failed: number | null;
        };
        recency: string | null;
        extract: { kind: string; reason?: string };
      };
      expect(body.coverage.answer).toEqual({ kind: "absent", reason: "no-sends" });
      expect(body.coverage.failed).toBeNull();
      expect(body.coverage.window.dayCount).toBe(14);
      expect(body.recency).toBeNull();
      expect(body.extract).toEqual({ kind: "error", reason: "manifest_missing" });
      expect(text).not.toContain('"feeling"');
      expect(text).not.toContain('"note"');
      expect(text).not.toContain('"prompt_id"');
      const numbers: number[] = [];
      collectNumbers(body, numbers);
      expect(numbers.every((value) => value !== 0)).toBe(true);
    });
    expect(lists).toBe(0);
  });

  it("reports an empty prompt table with no numeric zero", async () => {
    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      coverage: {
        window: { dayCount: number };
        answer: { kind: string; reason?: string };
        failed: number | null;
      };
      recency: string | null;
    };
    expect(body.coverage.answer).toEqual({ kind: "absent", reason: "no-sends" });
    expect(body.coverage.failed).toBeNull();
    expect(body.recency).toBeNull();
    expect(body.coverage.window.dayCount).toBe(14);
    const numbers: number[] = [];
    collectNumbers(body, numbers);
    expect(numbers).toContain(14);
    expect(numbers.every((value) => value !== 0)).toBe(true);
  });

  it("does not search older manifests, while /report still does", async () => {
    await clearManifests();
    const past = new Date(Date.now() - 40 * 86_400_000);
    await putManifest(buildExportSlot(past, 3, 0));

    const lists = await countBucketLists(async () => {
      const sli = await SELF.fetch("https://example.com/api/sli", {
        headers: sliHeaders(),
      });
      expect(sli.status).toBe(200);
      const body = (await sli.json()) as { extract: { kind: string; reason?: string } };
      expect(body.extract).toEqual({ kind: "error", reason: "manifest_missing" });
    });
    expect(lists).toBe(0);

    const reportLists = await countBucketLists(async () => {
      const report = await SELF.fetch("https://example.com/report", {
        headers: exportHeaders(),
      });
      const html = await report.text();
      expect(report.status).toBe(200);
      expect(html).toContain('data-extract="landed"');
    });
    expect(reportLists).toBeGreaterThan(0);
  });

  it("reports unreadable when recent manifest reads fail", async () => {
    await clearManifests();
    const bucket = env.EXTRACT_BUCKET;
    if (!bucket) {
      throw new Error("EXTRACT_BUCKET binding missing");
    }
    const original = bucket.get.bind(bucket);
    bucket.get = (async () => {
      throw new Error("r2 unavailable");
    }) as typeof bucket.get;
    try {
      const lists = await countBucketLists(async () => {
        const response = await SELF.fetch("https://example.com/api/sli", {
          headers: sliHeaders(),
        });
        expect(response.status).toBe(200);
        const body = (await response.json()) as {
          coverage: { answer: { kind: string } };
          recency: string | null;
          extract: { kind: string; reason?: string };
        };
        expect(body.coverage.answer.kind).toBe("absent");
        expect(body.recency).toBeNull();
        expect(body.extract.kind).toBe("unreadable");
        expect(body.extract.reason).toBeUndefined();
      });
      expect(lists).toBe(0);
    } finally {
      bucket.get = original;
    }
  });

  it("omits feeling text, notes, and prompt ids from the body", async () => {
    const feeling = "zircon-glimmer-feeling";
    const note = "quartz-margin-sentinel";
    const promptId = "prompt-sentinel-9";
    await insertPrompt({
      id: promptId,
      status: "answered",
      sentAt: "2026-11-01T08:00:00.000Z",
      expiresAt: "2026-11-01T20:00:00.000Z",
      token: "sentinel-token",
    });
    await insertResponse({
      id: "response-sentinel",
      promptId,
      feeling,
      note,
      observedAt: "2026-11-01T09:00:00.000Z",
      submittedAt: "2026-11-01T09:01:00.000Z",
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain(feeling);
    expect(text).not.toContain(note);
    expect(text).not.toContain(promptId);
    expect(text).not.toContain("sentinel-token");
    expect(text).not.toContain('"feeling"');
    expect(text).not.toContain('"note"');
    expect(text).not.toContain('"prompt_id"');
  });

  it("counts an in-window failed prompt with a null sent_at and drops the others", async () => {
    const window = trailingLondonWindow(new Date());
    await insertPrompt({
      id: `prompt-${window.end}-w1`,
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-in-window",
    });
    await insertPrompt({
      id: `prompt-${window.start}-w0`,
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-on-start",
    });
    await insertPrompt({
      id: `prompt-${addCivilDays(window.end, 1)}-w0`,
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-after-window",
    });
    await insertPrompt({
      id: "prompt-2020-01-01-w1",
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-before-window",
    });
    await insertPrompt({
      id: "not-a-prompt-id",
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-unparsed",
    });
    await insertPrompt({
      id: `prompt-${window.end}-extra`,
      status: "failed",
      sentAt: null,
      expiresAt: null,
      token: "failed-unparsed-in-range",
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const body = (await response.json()) as {
      coverage: {
        answer: { kind: string; reason?: string };
        failed: number | null;
      };
    };
    expect(body.coverage.answer).toEqual({ kind: "absent", reason: "no-sends" });
    expect(body.coverage.failed).toBe(2);

    const report = await SELF.fetch("https://example.com/report", {
      headers: exportHeaders(),
    });
    const html = await report.text();
    expect(report.status).toBe(200);
    expect(html).toContain('data-answer="absent"');
    expect(html).not.toMatch(/\d+%/);
  });

  it("returns failed 0 for a measured answer and keeps that prompt out of the report rate", async () => {
    const londonDate = getLondonParts(new Date()).dateKey;
    await insertPrompt({
      id: `prompt-${londonDate}-w1`,
      status: "answered",
      sentAt: `${londonDate}T08:01:00.000Z`,
      expiresAt: `${londonDate}T20:01:00.000Z`,
      token: "closed-answered",
    });
    await insertPrompt({
      id: "prompt-2020-01-01-w9",
      status: "failed",
      sentAt: "2020-01-01T08:00:00.000Z",
      expiresAt: "2020-01-01T20:00:00.000Z",
      token: "old-failed-sent",
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const body = (await response.json()) as {
      coverage: {
        answer: { kind: string; answered?: number; sent?: number };
        failed: number | null;
      };
      burden: {
        rates: { w1: { kind: string; percent?: number } };
        medianMinutes: { overall: number | null };
      };
    };
    expect(body.coverage.answer.kind).toBe("measured");
    expect(body.coverage.answer.answered).toBe(1);
    expect(body.coverage.answer.sent).toBe(1);
    expect(body.coverage.failed).toBe(0);
    expect(body.burden.rates.w1).toEqual({
      kind: "measured",
      answered: 1,
      closed: 1,
      percent: 100,
    });
    expect(body.burden.medianMinutes.overall).toBeNull();

    const report = await SELF.fetch("https://example.com/report", {
      headers: exportHeaders(),
    });
    const html = await report.text();
    expect(report.status).toBe(200);
    expect(html).toContain("1/1 · 100% · Healthy");
    expect(html).toContain('data-answer="measured"');
    expect(html).not.toContain("1/2");
  });

  it("uses the latest submitted_at, including a manual row", async () => {
    const londonDate = getLondonParts(new Date()).dateKey;
    const promptedObserved = "2026-12-01T00:00:00.000Z";
    const promptedSubmitted = "2026-11-01T10:00:00.000Z";
    const manualObserved = "2026-08-01T00:00:00.000Z";
    const manualSubmitted = "2026-11-11T18:04:00.000Z";
    await insertPrompt({
      id: `prompt-${londonDate}-w2`,
      status: "answered",
      sentAt: `${londonDate}T08:01:00.000Z`,
      expiresAt: `${londonDate}T20:01:00.000Z`,
      token: "prompted-recency",
    });
    await insertResponse({
      id: "response-prompted",
      promptId: `prompt-${londonDate}-w2`,
      feeling: "calm",
      note: null,
      observedAt: promptedObserved,
      submittedAt: promptedSubmitted,
    });
    await insertResponse({
      id: "response-manual",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: manualObserved,
      submittedAt: manualSubmitted,
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const body = (await response.json()) as { recency: string | null };
    expect(body.recency).toBe(manualSubmitted);
    expect(body.recency).not.toBe(promptedObserved);
    expect(body.recency).not.toBe(manualObserved);
    expect(body.recency).not.toBe(promptedSubmitted);
  });

  it("returns the longest gap between answers in the 14-day window", async () => {
    const before = new Date();
    const startMs = windowStartMs(before);
    const firstAt = new Date(startMs + 60 * 60 * 1000).toISOString();
    const secondAt = new Date(startMs + 60 * 60 * 1000 + 8 * 86_400_000).toISOString();
    const thirdAt = new Date(before.getTime() - 60 * 60 * 1000).toISOString();
    await insertResponse({
      id: "response-gap-first",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: firstAt,
      submittedAt: firstAt,
    });
    await insertResponse({
      id: "response-gap-second",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: secondAt,
      submittedAt: secondAt,
    });
    await insertResponse({
      id: "response-gap-third",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: thirdAt,
      submittedAt: thirdAt,
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const after = Date.now();
    const body = (await response.json()) as {
      longestGapMs: number;
      recency: string | null;
    };
    expect(response.status).toBe(200);
    expect(body.longestGapMs).toBe(Date.parse(secondAt) - Date.parse(firstAt));
    expect(body.recency).toBe(thirdAt);
    expect(after - Date.parse(thirdAt)).toBeLessThan(body.longestGapMs);
  });

  it("counts the gap from window start to the first answer", async () => {
    const before = new Date();
    const startMs = windowStartMs(before);
    const answerAt = new Date(before.getTime() - 60 * 60 * 1000).toISOString();
    await insertResponse({
      id: "response-leading-gap",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: answerAt,
      submittedAt: answerAt,
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const after = Date.now();
    const body = (await response.json()) as { longestGapMs: number };
    const leading = Date.parse(answerAt) - startMs;
    expect(response.status).toBe(200);
    expect(body.longestGapMs).toBeGreaterThanOrEqual(leading);
    expect(body.longestGapMs).toBeLessThanOrEqual(leading + (after - before.getTime()) + 5_000);
    expect(after - Date.parse(answerAt)).toBeLessThan(body.longestGapMs);
  });

  it("counts the gap from the last answer to the read time", async () => {
    const before = new Date();
    const startMs = windowStartMs(before);
    const answerAt = new Date(startMs + 60 * 60 * 1000).toISOString();
    await insertResponse({
      id: "response-trailing-gap",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: answerAt,
      submittedAt: answerAt,
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const after = Date.now();
    const body = (await response.json()) as { longestGapMs: number };
    const trailingMin = before.getTime() - Date.parse(answerAt);
    expect(response.status).toBe(200);
    expect(body.longestGapMs).toBeGreaterThanOrEqual(trailingMin);
    expect(body.longestGapMs).toBeLessThanOrEqual(after - Date.parse(answerAt));
    expect(Date.parse(answerAt) - startMs).toBeLessThan(body.longestGapMs);
  });

  it("returns the whole window as the gap when there are no answers", async () => {
    const before = new Date();
    const startMs = windowStartMs(before);
    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const after = Date.now();
    const body = (await response.json()) as {
      longestGapMs: number;
      recency: string | null;
      coverage: { answer: { kind: string } };
    };
    expect(response.status).toBe(200);
    expect(body.coverage.answer.kind).toBe("absent");
    expect(body.recency).toBeNull();
    expect(body.longestGapMs).toBeGreaterThanOrEqual(before.getTime() - startMs);
    expect(body.longestGapMs).toBeLessThanOrEqual(after - startMs);
  });

  it("does not treat a back tap as an answer that ends a gap", async () => {
    const londonDate = getLondonParts(new Date()).dateKey;
    await insertPrompt({
      id: `prompt-${londonDate}-w1`,
      status: "reentered",
      sentAt: `${londonDate}T08:01:00.000Z`,
      expiresAt: `${londonDate}T20:01:00.000Z`,
      token: "back-not-answer",
    });

    const before = new Date();
    const startMs = windowStartMs(before);
    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const after = Date.now();
    const body = (await response.json()) as {
      longestGapMs: number;
      recency: string | null;
      coverage: {
        answer: { kind: string; answered?: number; sent?: number; back?: number };
      };
    };
    expect(response.status).toBe(200);
    expect(body.coverage.answer.kind).toBe("measured");
    expect(body.coverage.answer.answered).toBe(0);
    expect(body.coverage.answer.sent).toBe(1);
    expect(body.coverage.answer.back).toBe(1);
    expect(body.recency).toBeNull();
    expect(body.longestGapMs).toBeGreaterThanOrEqual(before.getTime() - startMs);
    expect(body.longestGapMs).toBeLessThanOrEqual(after - startMs);
  });

  it("keeps answered, closed, back, and recency unchanged for the same data", async () => {
    const londonDate = getLondonParts(new Date()).dateKey;
    const submittedAt = `${londonDate}T09:00:00.000Z`;
    await insertPrompt({
      id: `prompt-${londonDate}-w0`,
      status: "answered",
      sentAt: `${londonDate}T08:01:00.000Z`,
      expiresAt: `${londonDate}T20:01:00.000Z`,
      token: "parity-answered",
    });
    await insertPrompt({
      id: `prompt-${londonDate}-w1`,
      status: "reentered",
      sentAt: `${londonDate}T12:01:00.000Z`,
      expiresAt: `${londonDate}T20:01:00.000Z`,
      token: "parity-back",
    });
    await insertResponse({
      id: `response-prompt-${londonDate}-w0`,
      promptId: `prompt-${londonDate}-w0`,
      feeling: "calm",
      note: null,
      observedAt: submittedAt,
      submittedAt,
    });

    const response = await SELF.fetch("https://example.com/api/sli", {
      headers: sliHeaders(),
    });
    const text = await response.text();
    const body = JSON.parse(text) as {
      longestGapMs: number;
      recency: string | null;
      coverage: {
        window: { dayCount: number };
        answer: {
          kind: string;
          answered?: number;
          sent?: number;
          back?: number;
          declined?: number;
        };
      };
    };
    expect(response.status).toBe(200);
    expect(body.coverage.window.dayCount).toBe(14);
    expect(body.coverage.answer).toMatchObject({
      kind: "measured",
      answered: 1,
      declined: 0,
      back: 1,
      sent: 2,
    });
    expect(body.recency).toBe(submittedAt);
    expect(typeof body.longestGapMs).toBe("number");
    expect(text).not.toContain('"feeling"');
    expect(text).not.toContain("calm");
  });

  it("ignores from and to query parameters", async () => {
    const response = await SELF.fetch(
      "https://example.com/api/sli?from=&to=",
      { headers: sliHeaders() },
    );
    const body = (await response.json()) as {
      coverage: { window: { dayCount: number } };
    };
    expect(response.status).toBe(200);
    expect(body.coverage.window.dayCount).toBe(14);
  });

  const HOUR = 3_600_000;
  const iso = (ms: number) => new Date(ms).toISOString();
  const fetchRestart = async () =>
    (await (await SELF.fetch("https://example.com/api/sli", { headers: sliHeaders() })).json<{ restart: RestartReading }>()).restart;

  it("reports no lapse when prompts are answered, declined, failed, scheduled, or still open", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const { start: day1, end: today } = trailingLondonWindow(now);
    const day2 = addCivilDays(day1, 1);

    await insertPrompt({ id: `prompt-${day1}-w0`, status: "answered", sentAt: iso(startMs + 9 * HOUR), expiresAt: iso(startMs + 25 * HOUR), token: "nl-0" });
    await insertResponse({ id: `response-prompt-${day1}-w0`, promptId: `prompt-${day1}-w0`, feeling: "calm", note: null, observedAt: iso(startMs + 9 * HOUR), submittedAt: iso(startMs + 9 * HOUR + 300_000) });
    await insertPrompt({ id: `prompt-${day1}-w1`, status: "declined", sentAt: iso(startMs + 13 * HOUR), expiresAt: iso(startMs + 29 * HOUR), token: "nl-1" });
    await insertPrompt({ id: `prompt-${day2}-w0`, status: "failed", sentAt: null, expiresAt: null, token: "nl-2" });
    await insertPrompt({ id: `prompt-${day2}-w1`, status: "scheduled", sentAt: null, expiresAt: null, token: "nl-3" });
    await insertPrompt({ id: `prompt-${today}-w0`, status: "sent", sentAt: iso(now.getTime() - 30 * 60_000), expiresAt: iso(now.getTime() + 15 * HOUR), token: "nl-4" });

    expect(await fetchRestart()).toEqual({ completed: 0, medianMs: null, backFirst: 0, open: null });
  });

  it("measures one completed restart from the first missed prompt in a run (including overdue sent) to the next answer", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const day1 = trailingLondonWindow(now).start;
    const day2 = addCivilDays(day1, 1);
    const m1 = startMs + 9 * HOUR;
    const ansSent = startMs + 33 * HOUR;
    const ansAt = ansSent + 900_000;

    await insertPrompt({ id: `prompt-${day1}-w0`, status: "expired", sentAt: iso(m1), expiresAt: iso(ansSent), token: "one-0" });
    await insertPrompt({ id: `prompt-${day1}-w1`, status: "expired", sentAt: iso(startMs + 13 * HOUR), expiresAt: iso(ansSent), token: "one-1" });
    await insertPrompt({ id: `prompt-${day1}-w2`, status: "sent", sentAt: iso(startMs + 17 * HOUR), expiresAt: iso(ansSent), token: "one-2" });
    await insertPrompt({ id: `prompt-${day2}-w0`, status: "answered", sentAt: iso(ansSent), expiresAt: iso(now.getTime() + HOUR), token: "one-3" });
    await insertResponse({ id: `response-prompt-${day2}-w0`, promptId: `prompt-${day2}-w0`, feeling: "calm", note: null, observedAt: iso(ansSent), submittedAt: iso(ansAt) });

    expect(await fetchRestart()).toEqual({ completed: 1, medianMs: ansAt - m1, backFirst: 0, open: null });
  });

  it("computes the median across several completed restarts (odd and even counts)", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const baseDay = trailingLondonWindow(now).start;
    const seedRestart = async (dayOffset: number, durationHours: number, tag: string) => {
      const d = addCivilDays(baseDay, dayOffset);
      const missMs = startMs + dayOffset * 24 * HOUR + 9 * HOUR;
      const ansMs = missMs + durationHours * HOUR;
      await insertPrompt({ id: `prompt-${d}-w0`, status: "expired", sentAt: iso(missMs), expiresAt: iso(missMs + 16 * HOUR), token: `${tag}-m` });
      await insertPrompt({ id: `prompt-${d}-w1`, status: "answered", sentAt: iso(ansMs - 60_000), expiresAt: iso(ansMs + 15 * HOUR), token: `${tag}-a` });
      await insertResponse({ id: `response-prompt-${d}-w1`, promptId: `prompt-${d}-w1`, feeling: "calm", note: null, observedAt: iso(ansMs - 60_000), submittedAt: iso(ansMs) });
    };

    await seedRestart(1, 4, "r1");
    await seedRestart(4, 10, "r2");
    expect(await fetchRestart()).toEqual({ completed: 2, medianMs: 7 * HOUR, backFirst: 0, open: null });

    await seedRestart(8, 48, "r3");
    expect(await fetchRestart()).toEqual({ completed: 3, medianMs: 10 * HOUR, backFirst: 0, open: null });
  });

  it("reports a lapse still open (including overdue sent) without closing it on decline or open sent", async () => {
    const before = Date.now();
    const today = trailingLondonWindow(new Date(before)).end;
    const yesterday = addCivilDays(today, -1);
    const missSent = before - 20 * HOUR;

    await insertPrompt({ id: `prompt-${yesterday}-w0`, status: "sent", sentAt: iso(missSent), expiresAt: iso(before - 4 * HOUR), token: "open-0" });
    await insertPrompt({ id: `prompt-${yesterday}-w1`, status: "declined", sentAt: iso(before - 10 * HOUR), expiresAt: iso(before + 6 * HOUR), token: "open-1" });
    await insertPrompt({ id: `prompt-${today}-w0`, status: "sent", sentAt: iso(before - HOUR), expiresAt: iso(before + 15 * HOUR), token: "open-2" });

    const restart = await fetchRestart();
    const after = Date.now();
    expect(restart).toMatchObject({ completed: 0, medianMs: null, backFirst: 0, open: { backFirst: false } });
    expect(restart.open?.durationMs).toBeGreaterThanOrEqual(before - missSent);
    expect(restart.open?.durationMs).toBeLessThanOrEqual(after - missSent);
  });

  it("keeps the pre-window start time for lapses that began before the window and excludes lapses finished before it", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const startDay = trailingLondonWindow(now).start;

    // Finished before the window: excluded from window count.
    await insertPrompt({ id: `prompt-${addCivilDays(startDay, -8)}-w0`, status: "expired", sentAt: iso(startMs - 8 * 24 * HOUR), expiresAt: iso(startMs - 7 * 24 * HOUR), token: "pre-old-m" });
    await insertResponse({ id: "response-pre-old", promptId: null, feeling: "calm", note: null, observedAt: iso(startMs - 6 * 24 * HOUR), submittedAt: iso(startMs - 6 * 24 * HOUR) });

    // Began 3 days before the window, completed 1 day into the window.
    const spanMiss = startMs - 3 * 24 * HOUR;
    const spanAns = startMs + 24 * HOUR;
    await insertPrompt({ id: `prompt-${addCivilDays(startDay, -3)}-w0`, status: "expired", sentAt: iso(spanMiss), expiresAt: iso(startMs - 2 * 24 * HOUR), token: "pre-span-m" });
    await insertPrompt({ id: `prompt-${addCivilDays(startDay, 1)}-w0`, status: "answered", sentAt: iso(startMs + 23 * HOUR), expiresAt: iso(startMs + 39 * HOUR), token: "pre-span-a" });
    await insertResponse({ id: `response-prompt-${addCivilDays(startDay, 1)}-w0`, promptId: `prompt-${addCivilDays(startDay, 1)}-w0`, feeling: "calm", note: null, observedAt: iso(spanAns), submittedAt: iso(spanAns) });
    expect(await fetchRestart()).toEqual({ completed: 1, medianMs: spanAns - spanMiss, backFirst: 0, open: null });

    // Still open from before the window: keeps pre-window start and avoids numeric zero on absent window.
    await env.DB.prepare("DELETE FROM checkin_response").run();
    await env.DB.prepare("DELETE FROM checkin_prompt").run();
    await insertPrompt({ id: `prompt-${addCivilDays(startDay, -3)}-w0`, status: "expired", sentAt: iso(spanMiss), expiresAt: iso(startMs - 2 * 24 * HOUR), token: "pre-open-m" });
    const before = Date.now();
    const openRestart = await fetchRestart();
    const after = Date.now();
    expect(openRestart).toMatchObject({ completed: null, medianMs: null, backFirst: null, open: { backFirst: false } });
    expect(openRestart.open?.durationMs).toBeGreaterThanOrEqual(before - spanMiss);
    expect(openRestart.open?.durationMs).toBeLessThanOrEqual(after - spanMiss);
  });

  it("handles late answers: out-of-order earlier prompt, edits keeping first_submitted_at, and backdated manual entries", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const day1 = trailingLondonWindow(now).start;
    const day4 = addCivilDays(day1, 3);

    // w0 sent +9h, answered late at +20h (after w1 missed at +13h), then edited at +23h -> closes at +20h (7h).
    await insertPrompt({ id: `prompt-${day1}-w0`, status: "answered", sentAt: iso(startMs + 9 * HOUR), expiresAt: iso(startMs + 25 * HOUR), token: "late-0" });
    await insertPrompt({ id: `prompt-${day1}-w1`, status: "expired", sentAt: iso(startMs + 13 * HOUR), expiresAt: iso(startMs + 29 * HOUR), token: "late-1" });
    await insertResponse({
      id: `response-prompt-${day1}-w0`,
      promptId: `prompt-${day1}-w0`,
      feeling: "calm",
      note: null,
      observedAt: iso(startMs + 9 * HOUR),
      submittedAt: iso(startMs + 23 * HOUR),
      firstSubmittedAt: iso(startMs + 20 * HOUR),
    });

    // Missed at +81h, manual catch-up backdated to +82h but submitted at +100h -> 19h.
    await insertPrompt({ id: `prompt-${day4}-w0`, status: "expired", sentAt: iso(startMs + 81 * HOUR), expiresAt: iso(startMs + 97 * HOUR), token: "late-2" });
    await insertResponse({
      id: "manual-late-catchup",
      promptId: null,
      feeling: "calm",
      note: null,
      observedAt: iso(startMs + 82 * HOUR),
      submittedAt: iso(startMs + 100 * HOUR),
    });

    expect(await fetchRestart()).toEqual({ completed: 2, medianMs: 13 * HOUR, backFirst: 0, open: null });
  });

  it("does not end a lapse on a back tap, and reports backFirst separately on open and completed restarts", async () => {
    const now = new Date();
    const startMs = windowStartMs(now);
    const day1 = trailingLondonWindow(now).start;
    const day2 = addCivilDays(day1, 1);
    const m1 = startMs + 9 * HOUR;
    const ansSent = startMs + 41 * HOUR;
    const ansAt = ansSent + 600_000;

    await insertPrompt({ id: `prompt-${day1}-w0`, status: "expired", sentAt: iso(m1), expiresAt: iso(startMs + 33 * HOUR), token: "bk-0" });
    await insertPrompt({ id: `prompt-${day1}-w1`, status: "expired", sentAt: iso(startMs + 13 * HOUR), expiresAt: iso(startMs + 37 * HOUR), token: "bk-1" });
    await insertPrompt({ id: `prompt-${day1}-w2`, status: "expired", sentAt: iso(startMs + 17 * HOUR), expiresAt: iso(ansSent), token: "bk-2" });
    await insertPrompt({ id: `prompt-${day2}-w0`, status: "reentered", sentAt: iso(startMs + 33 * HOUR), expiresAt: iso(startMs + 49 * HOUR), token: "bk-3" });
    await insertPrompt({ id: `prompt-${day2}-w1`, status: "reentered", sentAt: iso(startMs + 37 * HOUR), expiresAt: iso(startMs + 53 * HOUR), token: "bk-4" });

    const before = Date.now();
    const openRestart = await fetchRestart();
    const after = Date.now();
    expect(openRestart).toMatchObject({ completed: 0, medianMs: null, backFirst: 0, open: { backFirst: true } });
    expect(openRestart.open?.durationMs).toBeGreaterThanOrEqual(before - m1);
    expect(openRestart.open?.durationMs).toBeLessThanOrEqual(after - m1);

    await insertPrompt({ id: `prompt-${day2}-w2`, status: "answered", sentAt: iso(ansSent), expiresAt: iso(startMs + 57 * HOUR), token: "bk-5" });
    await insertResponse({ id: `response-prompt-${day2}-w2`, promptId: `prompt-${day2}-w2`, feeling: "calm", note: null, observedAt: iso(ansSent), submittedAt: iso(ansAt) });
    expect(await fetchRestart()).toEqual({ completed: 1, medianMs: ansAt - m1, backFirst: 1, open: null });
  });

  it("satisfies every restart counting invariant over all reachable event sequences up to length 4", () => {
    const windowStart = 1_000_000;
    const now = 2_000_000;
    const step = 10_000;
    type Action = "preMiss" | "preBack" | "preAnswer" | "miss" | "back" | "answer";
    const actions: readonly Action[] = ["preMiss", "preBack", "preAnswer", "miss", "back", "answer"];

    const verify = (seq: readonly Action[]) => {
      const promptEvents: LapsePromptEvent[] = [];
      const answers: number[] = [];
      let preTime = windowStart - 10 * step;
      let inTime = windowStart + step;
      const ordered: { kind: "miss" | "back" | "answer"; atMs: number }[] = [];
      for (const action of seq) {
        const atMs = action.startsWith("pre") ? (preTime += step) : (inTime += step);
        const kind = action.endsWith("Miss") || action === "miss" ? "miss" : action.endsWith("Back") || action === "back" ? "back" : "answer";
        if (kind === "answer") answers.push(atMs);
        else promptEvents.push({ kind, atMs });
        ordered.push({ kind, atMs });
      }
      ordered.sort((a, b) => a.atMs - b.atMs);
      const got = summarizeRestarts(windowStart, now, promptEvents, answers);
      const runs: { startMs: number; endMs: number | null; hadBack: boolean }[] = [];
      let openStart: number | null = null;
      let hadBack = false;
      for (const ev of ordered) {
        if (ev.kind === "miss" && openStart === null) { openStart = ev.atMs; hadBack = false; }
        else if (ev.kind === "back" && openStart !== null) hadBack = true;
        else if (ev.kind === "answer" && openStart !== null) {
          runs.push({ startMs: openStart, endMs: ev.atMs, hadBack });
          openStart = null;
          hadBack = false;
        }
      }
      if (openStart !== null) runs.push({ startMs: openStart, endMs: null, hadBack });
      const done = runs.filter((r) => r.endMs !== null && r.endMs >= windowStart);
      const open = runs.find((r) => r.endMs === null) ?? null;
      const durs = done.map((r) => r.endMs! - r.startMs).sort((a, b) => a - b);
      const mid = Math.floor(durs.length / 2);
      const expectedMedian = durs.length === 0 ? null : durs.length % 2 === 1 ? durs[mid] : Math.round((durs[mid - 1] + durs[mid]) / 2);
      expect(got).toEqual({
        completed: done.length,
        medianMs: expectedMedian,
        backFirst: done.filter((r) => r.hadBack).length,
        open: open === null ? null : { durationMs: now - open.startMs, backFirst: open.hadBack },
      });
    };

    const walk = (prefix: Action[], depth: number) => {
      verify(prefix);
      if (depth === 0) return;
      for (const action of actions) {
        prefix.push(action);
        walk(prefix, depth - 1);
        prefix.pop();
      }
    };
    walk([], 4);
  });
});
