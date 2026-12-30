import { DecisionSilence, decisionSilence } from "./decisions";
import { parseBearerToken } from "./export";
import { HealthFactsEnv, loadHealthFacts } from "./health-facts";
import {
  AnswerReading,
  BurdenReading,
  ExtractFacts,
  ExtractReading,
  HealthStrip,
  LondonDateWindow,
  addCivilDays,
  assessHealth,
  parsePromptDateKey,
} from "./health-strip";
import { fromLondonWallClock } from "./london-time";
import { PromptStatus, closedPromptOutcome } from "./store";

declare const positiveCount: unique symbol;

export type PositiveCount = number & { readonly [positiveCount]: "PositiveCount" };

export type AbsentCoverage = {
  readonly window: LondonDateWindow;
  readonly answer: Extract<AnswerReading, { kind: "absent" }>;
  readonly failed: null | PositiveCount;
};

export type MeasuredCoverage = {
  readonly window: LondonDateWindow;
  readonly answer: Extract<AnswerReading, { kind: "measured" }>;
  readonly failed: number;
};

export type SliCoverage = AbsentCoverage | MeasuredCoverage;

export type SliExtract =
  | ExtractReading
  | { readonly kind: "error"; readonly reason: "manifest_missing" };

export type OpenLapse = {
  readonly durationMs: number;
  readonly backFirst: boolean;
};

export type AbsentRestartReading = {
  readonly completed: null | PositiveCount;
  readonly medianMs: number | null;
  readonly backFirst: null | PositiveCount;
  readonly open: OpenLapse | null;
};

export type MeasuredRestartReading = {
  readonly completed: number;
  readonly medianMs: number | null;
  readonly backFirst: number;
  readonly open: OpenLapse | null;
};

export type RestartReading = AbsentRestartReading | MeasuredRestartReading;

export type SliBody = {
  readonly coverage: SliCoverage;
  readonly burden: BurdenReading;
  readonly recency: string | null;
  readonly longestGapMs: number;
  readonly restart: RestartReading;
  readonly extract: SliExtract;
  readonly decisions?: DecisionSilence;
};

export type SliSource = HealthFactsEnv & {
  readonly SLI_BEARER_TOKEN?: string;
};

const SLI_JSON_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

async function authorizeSli(
  request: Request,
  expectedToken: string | undefined,
): Promise<boolean> {
  if (!expectedToken) {
    return false;
  }
  const presented = parseBearerToken(request);
  if (!presented) {
    return false;
  }
  const encoder = new TextEncoder();
  // SHA-256 both sides so timingSafeEqual always sees two 32-byte digests.
  const [presentedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(presented)),
    crypto.subtle.digest("SHA-256", encoder.encode(expectedToken)),
  ]);
  return crypto.subtle.timingSafeEqual(presentedHash, expectedHash);
}

async function latestSubmittedAt(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT MAX(submitted_at) AS latest_submitted_at FROM checkin_response`,
    )
    .first<{ latest_submitted_at: string | null }>();
  return row?.latest_submitted_at ?? null;
}

function windowStartInstant(window: LondonDateWindow): Date {
  const start = fromLondonWallClock(window.start, 0);
  if (!start) {
    throw new Error(`London midnight missing for ${window.start}`);
  }
  return start;
}

async function answeredAtMsUpTo(
  db: D1Database,
  nowMs: number,
): Promise<number[]> {
  const result = await db
    .prepare(
      `SELECT COALESCE(first_submitted_at, submitted_at) AS answered_at
       FROM checkin_response`,
    )
    .all<{ answered_at: string | null }>();
  const times: number[] = [];
  for (const row of result.results ?? []) {
    if (!row.answered_at) {
      continue;
    }
    const ms = Date.parse(row.answered_at);
    if (!Number.isFinite(ms) || ms > nowMs) {
      continue;
    }
    times.push(ms);
  }
  times.sort((left, right) => left - right);
  return times;
}

export type LapsePromptEvent = {
  readonly kind: "miss" | "back";
  readonly atMs: number;
};

async function loadLapsePromptEvents(
  db: D1Database,
  nowIso: string,
  nowMs: number,
): Promise<LapsePromptEvent[]> {
  // Keep prefilter aligned with closedPromptOutcome in src/store.ts.
  const result = await db
    .prepare(
      `SELECT status, sent_at, expires_at FROM checkin_prompt
       WHERE sent_at IS NOT NULL AND (
         status IN ('expired', 'reentered')
         OR (status = 'sent' AND expires_at IS NOT NULL AND expires_at < ?)
       )`,
    )
    .bind(nowIso)
    .all<{ status: PromptStatus; sent_at: string | null; expires_at: string | null }>();
  const events: LapsePromptEvent[] = [];
  for (const row of result.results ?? []) {
    if (!row.sent_at) continue;
    const outcome = closedPromptOutcome(row.status, row.expires_at, nowIso);
    if (outcome !== "expired" && outcome !== "reentered") continue;
    const atMs = Date.parse(row.sent_at);
    if (!Number.isFinite(atMs) || atMs > nowMs) continue;
    events.push({ kind: outcome === "expired" ? "miss" : "back", atMs });
  }
  return events;
}

function medianMs(durations: readonly number[]): number | null {
  if (durations.length === 0) return null;
  const sorted = [...durations].sort((left, right) => left - right);
  const mid = Math.floor(sorted.length / 2);
  return Math.round(
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
  );
}

type TimelineEvent = { readonly kind: "answer"; readonly atMs: number } | LapsePromptEvent;

const TIMELINE_ORDER: Record<TimelineEvent["kind"], number> = { answer: 0, miss: 1, back: 2 };

export type RestartSummary = {
  readonly completed: number;
  readonly medianMs: number | null;
  readonly backFirst: number;
  readonly open: OpenLapse | null;
};

export function summarizeRestarts(
  windowStartMs: number,
  nowMs: number,
  promptEvents: readonly LapsePromptEvent[],
  answeredAtMs: readonly number[],
): RestartSummary {
  const events: TimelineEvent[] = [
    ...answeredAtMs
      .filter((atMs) => Number.isFinite(atMs) && atMs <= nowMs)
      .map((atMs): TimelineEvent => ({ kind: "answer", atMs })),
    ...promptEvents.filter((event) => Number.isFinite(event.atMs) && event.atMs <= nowMs),
  ];
  events.sort((a, b) =>
    a.atMs !== b.atMs ? a.atMs - b.atMs : TIMELINE_ORDER[a.kind] - TIMELINE_ORDER[b.kind],
  );

  let lapseStartMs: number | null = null;
  let lapseBackFirst = false;
  const completedDurations: number[] = [];
  let backFirstCount = 0;

  for (const event of events) {
    if (event.kind === "miss") {
      if (lapseStartMs === null) {
        lapseStartMs = event.atMs;
        lapseBackFirst = false;
      }
    } else if (event.kind === "back") {
      if (lapseStartMs !== null) lapseBackFirst = true;
    } else if (lapseStartMs !== null) {
      if (event.atMs >= windowStartMs) {
        completedDurations.push(event.atMs - lapseStartMs);
        if (lapseBackFirst) backFirstCount += 1;
      }
      lapseStartMs = null;
      lapseBackFirst = false;
    }
  }

  return {
    completed: completedDurations.length,
    medianMs: medianMs(completedDurations),
    backFirst: backFirstCount,
    open:
      lapseStartMs === null
        ? null
        : { durationMs: Math.max(0, nowMs - lapseStartMs), backFirst: lapseBackFirst },
  };
}

function longestGapMs(
  windowStartMs: number,
  nowMs: number,
  answeredAtMs: readonly number[],
): number {
  let longest = 0;
  let previous = windowStartMs;
  for (const answeredAt of answeredAtMs) {
    longest = Math.max(longest, answeredAt - previous);
    previous = answeredAt;
  }
  return Math.max(longest, nowMs - previous);
}

async function countFailedInWindow(
  db: D1Database,
  window: LondonDateWindow,
): Promise<number> {
  const result = await db
    .prepare(
      `SELECT id FROM checkin_prompt
       WHERE status = 'failed' AND id >= ? AND id < ?`,
    )
    .bind(`prompt-${window.start}`, `prompt-${addCivilDays(window.end, 1)}`)
    .all<{ id: string }>();
  let count = 0;
  for (const row of result.results ?? []) {
    const dateKey = parsePromptDateKey(row.id);
    if (!dateKey || dateKey < window.start || dateKey > window.end) {
      continue;
    }
    count += 1;
  }
  return count;
}

function recentManifestMissing(extract: ExtractFacts): boolean {
  return (
    extract.kind === "bucket" &&
    extract.manifests.length === 0 &&
    extract.unreadableKeys.length === 0
  );
}

function assertNonNegativeInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
}

function restartForStrip(strip: HealthStrip, summary: RestartSummary): RestartReading {
  assertNonNegativeInteger(summary.completed, "completed restarts");
  assertNonNegativeInteger(summary.backFirst, "back-first count");
  if (summary.medianMs !== null) assertNonNegativeInteger(summary.medianMs, "restart median");
  if (summary.open !== null) assertNonNegativeInteger(summary.open.durationMs, "open lapse duration");
  if (strip.answer.kind === "absent") {
    return {
      completed: summary.completed === 0 ? null : (summary.completed as PositiveCount),
      medianMs: summary.medianMs,
      backFirst: summary.backFirst === 0 ? null : (summary.backFirst as PositiveCount),
      open: summary.open,
    };
  }
  return summary;
}

function sliBody(
  strip: HealthStrip,
  failedCount: number,
  latest: string | null,
  longestGap: number,
  restartSummary: RestartSummary,
): SliBody {
  if (!Number.isInteger(failedCount) || failedCount < 0) {
    throw new Error("failed count must be a non-negative integer");
  }
  if (!Number.isInteger(longestGap) || longestGap < 0) {
    throw new Error("longest gap must be a non-negative integer");
  }
  const restart = restartForStrip(strip, restartSummary);
  if (strip.answer.kind === "absent") {
    const coverage: AbsentCoverage = {
      window: strip.window,
      answer: strip.answer,
      failed: failedCount === 0 ? null : (failedCount as PositiveCount),
    };
    return {
      coverage,
      burden: strip.burden,
      recency: latest,
      longestGapMs: longestGap,
      restart,
      extract: strip.extract,
    };
  }
  const coverage: MeasuredCoverage = {
    window: strip.window,
    answer: strip.answer,
    failed: failedCount,
  };
  return {
    coverage,
    burden: strip.burden,
    recency: latest,
    longestGapMs: longestGap,
    restart,
    extract: strip.extract,
  };
}

export async function handleSli(
  request: Request,
  source: SliSource,
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405 });
  }
  if (!(await authorizeSli(request, source.SLI_BEARER_TOKEN))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const [facts, recency, decisions] = await Promise.all([
    loadHealthFacts(
      { DB: source.DB, EXTRACT_BUCKET: source.EXTRACT_BUCKET },
      now,
      { walk: false },
    ),
    latestSubmittedAt(source.DB),
    decisionSilence(source.DB, now),
  ]);
  const strip = assessHealth(facts);
  const windowStartMs = windowStartInstant(strip.window).getTime();
  const [failedCount, allAnsweredAtMs, lapsePromptEvents] = await Promise.all([
    countFailedInWindow(source.DB, strip.window),
    answeredAtMsUpTo(source.DB, nowMs),
    loadLapsePromptEvents(source.DB, nowIso, nowMs),
  ]);
  const answeredInWindow = allAnsweredAtMs.filter((ms) => ms >= windowStartMs);
  const document = sliBody(
    strip,
    failedCount,
    recency,
    longestGapMs(windowStartMs, nowMs, answeredInWindow),
    summarizeRestarts(windowStartMs, nowMs, lapsePromptEvents, allAnsweredAtMs),
  );
  const body = {
    ...(recentManifestMissing(facts.extract)
      ? { ...document, extract: { kind: "error" as const, reason: "manifest_missing" as const } }
      : document),
    decisions,
  };
  return new Response(JSON.stringify(body), {
    headers: SLI_JSON_HEADERS,
  });
}
