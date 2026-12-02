import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import catalog from "../docs/feelings-catalog.md?raw";
import pageSource from "../src/checkin-page.ts?raw";
import { renderCheckinPage } from "../src/checkin-page";
import { FEELING_HELP } from "../src/feeling-catalog.data";
import { parseFeelingCatalog } from "../src/feeling-catalog";
import { WHEEL } from "../src/feelings-wheel";
import { PromptRow } from "../src/store";

const wheelWords = WHEEL.flatMap((sector) => [
  sector.core,
  ...sector.feelings.flatMap((feeling) => [feeling.word, ...feeling.finer]),
]);

const prompt: PromptRow = {
  id: "prompt-2026-08-14-w0",
  scheduled_for: "2026-08-14T09:00:00.000Z",
  sent_at: "2026-08-14T09:00:00.000Z",
  expires_at: "2026-08-15T01:00:00.000Z",
  response_token: "deadbeef",
  notification_id: null,
  status: "sent",
  created_at: "2026-08-14T09:00:00.000Z",
};
const now = new Date("2026-08-14T10:00:00.000Z");

describe("feeling catalogue at pick time (CCP-429)", () => {
  it("parses a description for every wheel word and nothing else", () => {
    const parsed = parseFeelingCatalog(catalog);
    expect(Object.keys(parsed).sort()).toEqual([...wheelWords].sort());
    for (const word of wheelWords) {
      expect(parsed[word].description.length, word).toBeGreaterThan(0);
    }
  });

  it("keeps a Boundary only where the catalogue has one", () => {
    const parsed = parseFeelingCatalog(catalog);
    const withBoundary = Object.values(parsed).filter((entry) => entry.boundary);
    const withoutBoundary = Object.values(parsed).filter((entry) => !entry.boundary);
    expect(withBoundary.length).toBeGreaterThan(0);
    expect(withoutBoundary.length).toBeGreaterThan(0);
    expect(parsed.annoyed.boundary).toBeUndefined();
    expect(parsed.snappy.boundary).toMatch(/boiling over > tetchy/);
    expect(parsed.irritated.description).not.toMatch(/sighing/);
    expect(parsed.angry.description).toMatch(/points outward/);
  });

  it("picks up a catalogue edit without any page-code input", () => {
    const edited = catalog.replace("## angry\n\n", "## angry\n\nEdited catalogue sentence. ");
    const parsed = parseFeelingCatalog(edited);
    expect(parsed.angry.description.startsWith("Edited catalogue sentence.")).toBe(true);
    expect(parsed.snappy).toEqual(parseFeelingCatalog(catalog).snappy);
  });

  it("serves the catalogue from the markdown and keeps it out of the page", async () => {
    expect(FEELING_HELP).toEqual(parseFeelingCatalog(catalog));
    const response = await SELF.fetch("http://example.com/feelings-help");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual(FEELING_HELP);

    const html = renderCheckinPage(prompt, now);
    expect(html).toContain('fetch("/feelings-help")');
    expect(html).not.toContain(FEELING_HELP.angry.description);
    expect(pageSource).not.toContain(FEELING_HELP.angry.description);
    expect(pageSource).not.toContain("FEELING_HELP");
  });

  it("hides the help until a long-press and leaves a missing Boundary blank-free", () => {
    const html = renderCheckinPage(prompt, now);
    expect(html).toContain('id="feeling-help" class="feeling-help" hidden');
    expect(html).toContain('id="feeling-help-boundary" hidden');
    expect(html).toMatch(/setTimeout\(function \(\) \{\s*var armed = hold;[\s\S]*?\}, 500\)/);
    expect(html).toContain("if (suppressPick) { suppressPick = false; return; }");
    expect(html).toContain("if (openingRelease) return;");
    expect(html).toContain("formMain.inert = true;");
    expect(html).toContain("formMain.inert = false;");
    expect(html).toContain("max-height: calc(100% - 18vh - 1rem);");
    expect(html).toContain("overflow-y: auto;");
    expect(html).toContain("helpBoundary.hidden = true;");
    expect(html).toContain('helpBoundary.textContent = "";');
    expect(html).toContain('helpBoundary.textContent = "Boundary: " + entry.boundary;');

    const visible = html.replace(/<script>[\s\S]*<\/script>/, "");
    expect(visible).not.toContain(FEELING_HELP.angry.description);
    expect(visible).not.toContain(FEELING_HELP.snappy.boundary);
    expect(visible.match(/class="chip"/g)).toHaveLength(6);
    const main = visible.slice(visible.indexOf("<main>"), visible.indexOf("</main>"));
    expect(main).not.toContain("feeling-help");
  });
});
