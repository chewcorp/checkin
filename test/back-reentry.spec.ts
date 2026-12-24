import { env, SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { loadDeliveredPrompts } from "../src/health-facts";
import {
  addCivilDays,
  assessHealth,
  DeliveredStatus,
  deliveredPrompt,
  renderHealthStrip,
  trailingLondonWindow,
} from "../src/health-strip";
import { isBackOffered } from "../src/record-response";
import { getPromptById, insertPrompt, PromptStatus } from "../src/store";

const HOUR = 3_600_000;

/** Seeds `prompt-<today>-w<index>` rows, one per status, oldest first; the last one is live. */
async function seed(previous: readonly PromptStatus[]) {
  const today = trailingLondonWindow(new Date()).end;
  const rows = [...previous, "sent" as const].map((status, index) => {
    const scheduled = new Date(Date.now() - (previous.length - index + 1) * HOUR).toISOString();
    const overdue = index < previous.length && status === "sent";
    return {
      id: `prompt-${today}-w${index}`,
      scheduled_for: scheduled,
      sent_at: scheduled,
      expires_at: new Date(Date.now() + (overdue ? -HOUR / 2 : HOUR)).toISOString(),
      response_token: `beef0${index}`,
      notification_id: null,
      status,
      created_at: scheduled,
    };
  });
  for (const row of rows) {
    await insertPrompt(env.DB, row);
  }
  return rows[rows.length - 1];
}

const url = (token: string) => `http://example.com/c/${token}`;

const post = (token: string, body: Record<string, unknown>) =>
  SELF.fetch(url(token), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function clear() {
  await env.DB.prepare("DELETE FROM checkin_response").run();
  await env.DB.prepare("DELETE FROM checkin_prompt").run();
}

describe('one-tap "back"', () => {
  beforeEach(clear);

  it.each([0, 1, 2])("is hidden after %i expired prompts", async (count) => {
    const live = await seed(Array<PromptStatus>(count).fill("expired"));

    expect(await (await SELF.fetch(url(live.response_token))).text()).not.toContain('id="back"');
    expect((await post(live.response_token, { back: true })).status).toBe(400);
    expect((await getPromptById(env.DB, live.id))?.status).toBe("sent");
  });

  it("is offered only when the last three closed prompts are all misses", async () => {
    // "sent" here is past its expiry, so it is an expired prompt the sweep has not reached.
    const statuses: PromptStatus[] = ["answered", "declined", "reentered", "expired", "sent"];
    const misses: PromptStatus[] = ["reentered", "expired", "sent"];
    for (const a of statuses) {
      for (const b of statuses) {
        for (const c of statuses) {
          await clear();
          const live = await seed([a, b, c]);
          expect(await isBackOffered(env.DB, live, new Date()), `${a},${b},${c}`).toBe(
            [a, b, c].every((status) => misses.includes(status)),
          );
        }
      }
    }
  });

  it("looks past a prompt that never reached the user", async () => {
    const live = await seed(["expired", "expired", "expired", "failed"]);

    expect(await isBackOffered(env.DB, live, new Date())).toBe(true);
  });

  it("records one tap as its own status with no response row", async () => {
    const live = await seed(["expired", "expired", "expired"]);
    expect(await (await SELF.fetch(url(live.response_token))).text()).toContain('id="back">back<');

    const response = await post(live.response_token, { back: true });

    expect(response.status).toBe(200);
    expect((await getPromptById(env.DB, live.id))?.status).toBe("reentered");
    expect(await env.DB.prepare("SELECT id FROM checkin_response").first()).toBeNull();
    const reopened = await (await SELF.fetch(url(live.response_token))).text();
    expect(reopened).toContain("what feels closest?");
  });

  it("is not offered on an answered prompt, so the answer is kept", async () => {
    const live = await seed(["expired", "expired", "expired"]);
    expect((await post(live.response_token, { feeling: "calm", intensity: 4 })).status).toBe(200);

    expect(await (await SELF.fetch(url(live.response_token))).text()).not.toContain('id="back"');
    expect((await post(live.response_token, { back: true })).status).toBe(400);
    expect((await getPromptById(env.DB, live.id))?.status).toBe("answered");
    expect(
      await env.DB.prepare("SELECT feeling FROM checkin_response WHERE prompt_id = ?")
        .bind(live.id)
        .first(),
    ).toEqual({ feeling: "calm" });
  });

  it("reads one answered plus one back as 1/2 and counts back on /api/sli", async () => {
    const live = await seed(["expired", "expired", "expired"]);
    await env.DB.prepare("DELETE FROM checkin_prompt WHERE id != ?").bind(live.id).run();
    await env.DB.prepare("UPDATE checkin_prompt SET status = 'reentered'").run();
    const answered = { ...live, id: `${live.id.slice(0, -1)}0`, response_token: "cafe01" };
    await insertPrompt(env.DB, answered);
    expect((await post("cafe01", { feeling: "calm", intensity: 4 })).status).toBe(200);

    const sli = await SELF.fetch("https://example.com/api/sli", {
      headers: { authorization: "Bearer test-sli-token" },
    });

    const body = await sli.json<{ coverage: { answer: unknown } }>();
    expect(body.coverage.answer).toEqual({
      kind: "measured",
      answered: 1,
      declined: 0,
      back: 1,
      sent: 2,
      percent: 50,
      band: "friction",
    });
    const window = trailingLondonWindow(new Date());
    const delivered = await loadDeliveredPrompts(env.DB, window);
    const strip = assessHealth({
      observedAt: new Date().toISOString(),
      delivered,
      extract: { kind: "no-bucket" },
    });
    expect(renderHealthStrip(strip)).toContain("1 answered · 0 declined · 0 expired · 1 back.");
  });

  it("leaves a 17 Nov–8 Dec reading unchanged, and only adds to the denominator", () => {
    const pattern: DeliveredStatus[] = ["answered", "expired", "expired", "declined"];
    const read = (statuses: DeliveredStatus[]) =>
      assessHealth({
        observedAt: "2026-12-08T23:00:00.000Z",
        delivered: statuses.map((status, i) =>
          deliveredPrompt(addCivilDays("2026-11-17", Math.floor(i / 3)), status),
        ),
        extract: { kind: "no-bucket" },
      }).answer;
    const baseline = Array.from({ length: 22 * 3 }, (_, i) => pattern[i % pattern.length]);
    const unchanged = {
      kind: "measured",
      answered: 11,
      declined: 10,
      sent: 42,
      percent: 26,
      band: "failure",
    };

    expect(read(baseline)).toEqual({ ...unchanged, back: 0 });
    const withBack = baseline.map((status, i) => (i % 4 === 1 ? "reentered" : status));
    expect(read(withBack)).toEqual({ ...unchanged, back: 11 });
  });
});
