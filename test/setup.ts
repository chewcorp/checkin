import { env } from "cloudflare:test";
import { beforeAll } from "vitest";

beforeAll(async () => {
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS checkin_prompt (
      id TEXT PRIMARY KEY,
      scheduled_for TEXT NOT NULL,
      sent_at TEXT,
      expires_at TEXT,
      response_token TEXT NOT NULL UNIQUE,
      notification_id TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS checkin_response (
      id TEXT PRIMARY KEY,
      prompt_id TEXT REFERENCES checkin_prompt(id),
      feeling TEXT NOT NULL,
      intensity INTEGER NOT NULL CHECK (intensity >= 1 AND intensity <= 10),
      note TEXT,
      confidence TEXT CHECK (confidence IS NULL OR confidence IN ('weak', 'strong')),
      vocab_era TEXT,
      observed_at TEXT NOT NULL,
      submitted_at TEXT NOT NULL,
      first_submitted_at TEXT
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TRIGGER IF NOT EXISTS checkin_response_set_first_submitted_at
     AFTER INSERT ON checkin_response
     FOR EACH ROW
     WHEN NEW.first_submitted_at IS NULL
     BEGIN
       UPDATE checkin_response
       SET first_submitted_at = NEW.submitted_at
       WHERE id = NEW.id;
     END`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS weekly_summary (
      id TEXT PRIMARY KEY,
      sent_at TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS checkin_alert_state (
      id TEXT PRIMARY KEY,
      notified_status TEXT CHECK (notified_status IS NULL OR notified_status IN ('ok', 'breach')),
      evaluated_at TEXT NOT NULL,
      answered INTEGER NOT NULL,
      sent INTEGER NOT NULL,
      rate REAL,
      window_from TEXT NOT NULL,
      window_to TEXT NOT NULL
    )`,
  ).run();
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS decision (
      id TEXT PRIMARY KEY,
      prompt TEXT NOT NULL,
      asked_at TEXT NOT NULL,
      context_link TEXT,
      options TEXT,
      blocks TEXT NOT NULL CHECK (blocks IN ('inbox', 'friction', 'wap', 'review')),
      answer TEXT,
      answered_at TEXT,
      CHECK ((answer IS NULL) = (answered_at IS NULL))
    )`,
  ).run();
});
