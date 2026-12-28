import { runAnswerRateAlert } from "./answer-rate-alert";
import {
  renderBackPage,
  renderCheckinPage,
  renderDeclinedPage,
  renderManualCheckinPage,
  renderRecordedPage,
} from "./checkin-page";
import { FEELING_HELP } from "./feeling-catalog.data";
import {
  AnalyticsExtractError,
  runAnalyticsExtract,
  writeExtractFailureMarker,
} from "./analytics-extract";
import {
  authorizeExport,
  authorizeReport,
  REPORT_AUTH_CHALLENGE,
  parseExportQuery,
  serializeResponses,
} from "./export";
import { loadHealthFacts } from "./health-facts";
import { assessHealth, renderHealthStrip } from "./health-strip";
import { handleDecidePage, handleDecisionLink, handleDecisionNotify, handleDecisionsApi } from "./decisions";
import { handleSli } from "./sli";
import { log } from "./logger";
import { runMissRunAlert } from "./miss-run-alert";
import { NoopNotifier, Notifier, PushoverNotifier } from "./notifier";
import {
  isBackOffered,
  recordBack,
  recordDecline,
  recordManualResponse,
  recordResponse,
} from "./record-response";
import { runScheduler, SchedulerEnv } from "./scheduler";
import { getPromptByToken, listResponses } from "./store";
import { runWeeklySummary } from "./weekly-summary";

export interface Env extends SchedulerEnv {
  PUSHOVER_TOKEN?: string;
  PUSHOVER_USER?: string;
  EXPORT_BEARER_TOKEN?: string;
  SLI_BEARER_TOKEN?: string;
  EXTRACT_BUCKET?: R2Bucket;
}

function buildNotifier(env: Env): Notifier {
  if (env.PUSHOVER_TOKEN && env.PUSHOVER_USER) {
    return new PushoverNotifier(env.PUSHOVER_TOKEN, env.PUSHOVER_USER);
  }
  return new NoopNotifier();
}

async function handleExportResponses(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  if (!authorizeExport(request, env.EXPORT_BEARER_TOKEN)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const url = new URL(request.url);
  const query = parseExportQuery(url);
  if ("error" in query) {
    return new Response(query.error, { status: 400 });
  }

  const rows = await listResponses(env.DB, query.from, query.to);
  log("info", "responses_exported", { count: rows.length });
  return new Response(serializeResponses(rows), {
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function handleCheckinToken(
  request: Request,
  env: Env,
  token: string,
): Promise<Response> {
  const prompt = await getPromptByToken(env.DB, token);
  if (!prompt) {
    return new Response("Not found", { status: 404 });
  }

  const now = new Date();

  if (request.method === "GET") {
    const offerBack = await isBackOffered(env.DB, prompt, now);
    return new Response(renderCheckinPage(prompt, now, offerBack), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const payload = (await request.json()) as {
    decline?: boolean;
    back?: boolean;
    feeling?: string;
    intensity?: number;
    note?: string;
    confidence?: string | null;
    vocab_era?: string | null;
  };

  if (payload.decline === true) {
    const declined = await recordDecline(env.DB, { token, now });
    if (!declined.ok) {
      const status = declined.reason === "not_found" ? 404 : 400;
      return new Response("Unavailable", { status });
    }
    return new Response(renderDeclinedPage(), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (payload.back === true) {
    const back = await recordBack(env.DB, { token, now });
    if (!back.ok) {
      const status = back.reason === "not_found" ? 404 : 400;
      return new Response("Unavailable", { status });
    }
    return new Response(renderBackPage(), {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }

  if (!payload.feeling || payload.intensity === undefined) {
    return new Response("Invalid request", { status: 400 });
  }

  const result = await recordResponse(env.DB, {
    token,
    feeling: payload.feeling,
    intensity: Number(payload.intensity),
    note: payload.note,
    confidence: payload.confidence,
    vocabEra: payload.vocab_era,
    now,
  });

  if (!result.ok) {
    const status = result.reason === "not_found" ? 404 : 400;
    return new Response("Unavailable", { status });
  }

  return new Response(renderRecordedPage(), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function redirectToHttpsIfNeeded(request: Request): Response | null {
  const url = new URL(request.url);
  if (url.protocol === "http:" && !LOCAL_HOSTNAMES.has(url.hostname)) {
    url.protocol = "https:";
    return Response.redirect(url.toString(), 308);
  }
  return null;
}

const AUTHENTICATED_HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
};

async function handleManualCheckin(request: Request, env: Env): Promise<Response> {
  const redirected = redirectToHttpsIfNeeded(request);
  if (redirected) {
    return redirected;
  }

  if (!authorizeReport(request, env.EXPORT_BEARER_TOKEN)) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "www-authenticate": REPORT_AUTH_CHALLENGE },
    });
  }

  const now = new Date();

  if (request.method === "GET") {
    return new Response(renderManualCheckinPage(now), {
      headers: AUTHENTICATED_HTML_HEADERS,
    });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const mediaType = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    return new Response("Unsupported Media Type", { status: 415 });
  }

  let payload: {
    feeling?: string;
    intensity?: number;
    note?: string;
    confidence?: string | null;
    vocab_era?: string | null;
    observed_at?: string;
  };
  try {
    payload = (await request.json()) as typeof payload;
  } catch {
    return new Response("Invalid request", { status: 400 });
  }

  if (!payload.feeling || payload.intensity === undefined || !payload.observed_at) {
    return new Response("Invalid request", { status: 400 });
  }

  const result = await recordManualResponse(env.DB, {
    feeling: payload.feeling,
    intensity: Number(payload.intensity),
    note: payload.note,
    confidence: payload.confidence,
    vocabEra: payload.vocab_era,
    observedAt: String(payload.observed_at),
    now,
  });

  if (!result.ok) {
    const message =
      result.reason === "out_of_range" ? "observed_at out of range" : "Invalid request";
    return new Response(message, { status: 400 });
  }

  return new Response(renderRecordedPage(), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function handleReport(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const redirected = redirectToHttpsIfNeeded(request);
  if (redirected) {
    return redirected;
  }

  if (!authorizeReport(request, env.EXPORT_BEARER_TOKEN)) {
    return new Response("Unauthorized", {
      status: 401,
      headers: { "www-authenticate": REPORT_AUTH_CHALLENGE },
    });
  }

  const now = new Date();
  const facts = await loadHealthFacts(
    { DB: env.DB, EXTRACT_BUCKET: env.EXTRACT_BUCKET },
    now,
  );
  const strip = assessHealth(facts);
  return new Response(renderHealthStrip(strip), {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return Response.json({ status: "ok" });
    }

    // Catalogue text stays off the check-in document. Embedding all 258
    // entries grew that page from 22,759 bytes (5,848 gzip) to 72,380
    // (22,920 gzip), so the first long-press fetches this instead.
    if (url.pathname === "/feelings-help" && request.method === "GET") {
      return Response.json(FEELING_HELP, {
        headers: {
          "cache-control": "public, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    }

    if (url.pathname === "/api/responses") {
      return handleExportResponses(request, env);
    }

    if (url.pathname === "/api/sli") {
      return handleSli(request, {
        DB: env.DB,
        EXTRACT_BUCKET: env.EXTRACT_BUCKET,
        SLI_BEARER_TOKEN: env.SLI_BEARER_TOKEN,
      });
    }

    if (url.pathname === "/report") {
      return handleReport(request, env);
    }

    if (url.pathname === "/decide") {
      return redirectToHttpsIfNeeded(request) ?? handleDecidePage(request, env);
    }

    const linkMatch = url.pathname.match(/^\/d\/([a-f0-9]+)$/);
    if (linkMatch) {
      return redirectToHttpsIfNeeded(request) ?? handleDecisionLink(request, env, linkMatch[1]);
    }

    // POST only: GET /api/decisions/notify still reads back a decision with the id "notify".
    if (url.pathname === "/api/decisions/notify" && request.method === "POST") {
      return redirectToHttpsIfNeeded(request) ?? handleDecisionNotify(request, env, buildNotifier(env));
    }

    const decisionMatch = url.pathname.match(/^\/api\/decisions(?:\/([^/]+))?$/);
    if (decisionMatch) {
      let id: string | null = null;
      try {
        id = decisionMatch[1] === undefined ? null : decodeURIComponent(decisionMatch[1]);
      } catch {
        return new Response("Not Found", { status: 404 });
      }
      return redirectToHttpsIfNeeded(request) ?? handleDecisionsApi(request, env, id);
    }

    if (url.pathname === "/checkin") {
      return handleManualCheckin(request, env);
    }

    const tokenMatch = url.pathname.match(/^\/c\/([a-f0-9]+)$/);
    if (tokenMatch) {
      return handleCheckinToken(request, env, tokenMatch[1]);
    }

    return new Response("Not Found", { status: 404 });
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const now = new Date();
    log("info", "scheduler_run", {});
    const notifier = buildNotifier(env);
    await runScheduler(env, notifier, now);

    try {
      await runWeeklySummary(env, notifier, now);
    } catch (error) {
      log("error", "weekly_summary_failed", {
        error: error instanceof Error ? error.message : "unknown",
      });
    }

    try {
      await runAnswerRateAlert(env, notifier, now);
    } catch (error) {
      log("error", "answer_rate_alert_failed", {
        error: error instanceof Error ? error.message : "unknown",
      });
    }

    try {
      await runMissRunAlert(env, notifier, now);
    } catch (error) {
      log("error", "miss_run_alert_failed", {
        error: error instanceof Error ? error.message : "unknown",
      });
    }

    await runAnalyticsExtractGuarded(env, now);
  },
};

/**
 * The extract runs inside its own try/catch so a failure can never take down
 * the rest of the scheduled handler (N1). On failure the catch first writes a
 * durable `_status/` marker to the extract bucket — evidence readable with the
 * same credentials that operate the extract, unlike the log line — then logs
 * `analytics_extract_failed`. A marker write that itself fails is logged and
 * swallowed like every other failure in this path.
 */
export async function runAnalyticsExtractGuarded(env: Env, now: Date): Promise<void> {
  try {
    await runAnalyticsExtract(env, now);
  } catch (error) {
    if (env.EXTRACT_BUCKET && error instanceof AnalyticsExtractError) {
      try {
        await writeExtractFailureMarker(
          env.EXTRACT_BUCKET,
          error.slot,
          error.attemptId,
          error.message,
          // Failure time, not the scheduled tick — the extract can run for
          // minutes before throwing, and the marker's timestamp is what a
          // reader checks against surrounding evidence.
          new Date(),
        );
      } catch (markerError) {
        log("error", "analytics_extract_marker_write_failed", {
          error: markerError instanceof Error ? markerError.message : "unknown",
        });
      }
    }
    log("error", "analytics_extract_failed", {
      error: error instanceof Error ? error.message : "unknown",
      ...(error instanceof AnalyticsExtractError
        ? { attempt_id: error.attemptId }
        : {}),
    });
  }
}
