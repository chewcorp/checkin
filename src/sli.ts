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

export type SliBody = {
  readonly coverage: SliCoverage;
  readonly burden: BurdenReading;
  readonly recency: string | null;
  readonly longestGapMs: number;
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

async function answeredAtMsInWindow(
  db: D1Database,
  windowStartMs: number,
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
    if (!Number.isFinite(ms) || ms < windowStartMs || ms > nowMs) {
      continue;
    }
    times.push(ms);
  }
  times.sort((left, right) => left - right);
  return times;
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

function sliBody(
  strip: HealthStrip,
  failedCount: number,
  latest: string | null,
  longestGap: number,
): SliBody {
  if (!Number.isInteger(failedCount) || failedCount < 0) {
    throw new Error("failed count must be a non-negative integer");
  }
  if (!Number.isInteger(longestGap) || longestGap < 0) {
    throw new Error("longest gap must be a non-negative integer");
  }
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
  const windowStart = windowStartInstant(strip.window);
  const [failedCount, answeredAtMs] = await Promise.all([
    countFailedInWindow(source.DB, strip.window),
    answeredAtMsInWindow(source.DB, windowStart.getTime(), now.getTime()),
  ]);
  const document = sliBody(
    strip,
    failedCount,
    recency,
    longestGapMs(windowStart.getTime(), now.getTime(), answeredAtMs),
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
