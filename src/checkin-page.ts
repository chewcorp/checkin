import { MANUAL_BACKDATE_DAYS } from "./config";
import { WHEEL, WHEEL_ERA } from "./feelings-wheel";
import { getLondonParts, londonDateTimeLocal } from "./london-time";
import { earliestManualObservedAt, isPromptUsable } from "./record-response";
import { PromptRow } from "./store";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// Safe to embed inside a <script> block: escapes "</" so a taxonomy word
// can never prematurely close the tag (defense in depth — WHEEL is
// developer-authored data, not user input).
function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replaceAll("</", "<\\/");
}

const STYLE = `
  :root {
    --ground: #faf9f7;
    --surface: #ffffff;
    --ink: #1f2328;
    --muted: #6b6f76;
    --line: #e4e1db;
    --focus: #4a6fdc;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --ground: #15171a;
      --surface: #1d2025;
      --ink: #e8eaed;
      --muted: #9aa0a8;
      --line: #2b2f36;
      --focus: #7c96e8;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--ground);
    color: var(--ink);
    font-family: ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  main {
    max-width: 26rem;
    margin: 0 auto;
    padding: 0.7rem 1.1rem 0;
    display: flex;
    flex-direction: column;
    gap: 0.45rem;
  }
  .eyebrow {
    font-size: 0.72rem;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0;
  }
  h1 {
    font-size: 1.55rem;
    font-weight: 800;
    margin: 0.1rem 0 0;
    text-wrap: balance;
  }
  .group-label {
    font-size: 0.72rem;
    letter-spacing: 0.09em;
    text-transform: uppercase;
    color: var(--muted);
    margin: 0 0 0.3rem;
  }
  .ladder-row { display: none; }
  .ladder-row.visible { display: block; }
  .chips {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 0.4rem;
  }
  .chip {
    --h: #888888;
    appearance: none;
    border: 1px solid color-mix(in oklab, var(--h) 38%, var(--line));
    background: color-mix(in oklab, var(--h) 11%, var(--surface));
    color: color-mix(in oklab, var(--h) 52%, var(--ink));
    border-radius: 999px;
    padding: 0.4rem 0.55rem;
    font: inherit;
    font-size: 0.85rem;
    font-weight: 600;
    line-height: 1.15;
    min-height: 44px;
    display: flex;
    align-items: center;
    justify-content: center;
    text-align: center;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
  }
  .chip[aria-pressed="true"] {
    background: color-mix(in oklab, var(--h) 26%, var(--surface));
    border-color: var(--h);
    box-shadow: inset 0 0 0 1.5px var(--h);
    color: color-mix(in oklab, var(--h) 62%, var(--ink));
    font-weight: 800;
  }
  .aux {
    display: flex;
    align-items: stretch;
    gap: 0.4rem;
    min-width: 0;
  }
  .aux input {
    flex: 1;
    min-width: 0;
    width: 100%;
    font: inherit;
    font-size: 1rem;
    padding: 0.55rem 0.7rem;
    border-radius: 0.7rem;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    min-height: 44px;
  }
  .aux input::placeholder { color: var(--muted); }
  .confidence-row {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    flex-shrink: 0;
  }
  .confidence-row .toggle { display: flex; gap: 0.3rem; }
  .confidence-row button {
    appearance: none;
    font: inherit;
    font-weight: 700;
    font-size: 0.85rem;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
    padding: 0.4rem 0.55rem;
    min-height: 44px;
    cursor: pointer;
  }
  .confidence-row button[aria-pressed="true"] {
    border-color: var(--focus);
    color: var(--ink);
    background: color-mix(in oklab, var(--focus) 14%, var(--surface));
    font-weight: 800;
  }
  .intensity-head { display: flex; align-items: baseline; gap: 0.6rem; margin-bottom: 0.3rem; }
  .intensity-head .hint { color: var(--muted); font-size: 0.82rem; }
  .intensity {
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    gap: 0.4rem;
    font-variant-numeric: tabular-nums;
  }
  .intensity button {
    appearance: none;
    font: inherit;
    font-weight: 700;
    min-height: 44px;
    border-radius: 0.6rem;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
    cursor: pointer;
  }
  .intensity.active button {
    color: color-mix(in oklab, var(--h) 55%, var(--ink));
    border-color: color-mix(in oklab, var(--h) 40%, var(--line));
    background: color-mix(in oklab, var(--h) calc(4% + var(--i) * 5.5%), var(--surface));
  }
  .intensity button:disabled { cursor: not-allowed; }
  .recorded {
    display: none;
    flex-direction: column;
    gap: 0.9rem;
    align-items: flex-start;
    border: 1px solid color-mix(in oklab, var(--h, #888888) 40%, var(--line));
    background: color-mix(in oklab, var(--h, #888888) 8%, var(--surface));
    border-radius: 1rem;
    padding: 1.1rem;
  }
  .recorded.open { display: flex; }
  .recorded .word {
    font-size: 1.5rem;
    font-weight: 800;
    color: color-mix(in oklab, var(--h) 60%, var(--ink));
  }
  .recorded .meta { color: var(--muted); font-size: 0.92rem; margin: 0; }
  .recorded .change {
    appearance: none;
    font: inherit;
    font-weight: 700;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    padding: 0.5rem 1rem;
    min-height: 44px;
    cursor: pointer;
  }
  .decline {
    appearance: none;
    font: inherit;
    font-size: 0.92rem;
    font-weight: 600;
    color: var(--muted);
    background: transparent;
    border: 0;
    padding: 0.55rem 0.2rem;
    min-height: 44px;
    cursor: pointer;
    align-self: flex-start;
  }
  .meta-text { color: var(--muted); margin: 0; }
  #status { color: var(--muted); margin: 0; min-height: 1.2em; }
  :is(button, input):focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: 2px;
  }
  .hidden { display: none !important; }
  .when-row { display: flex; flex-direction: column; gap: 0.25rem; }
  .when-row input[type="datetime-local"] {
    font: inherit;
    font-size: 1rem;
    padding: 0.55rem 0.7rem;
    border-radius: 0.7rem;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    min-height: 44px;
  }
  .when-hint { color: var(--muted); font-size: 0.82rem; margin: 0; }
  .feeling-help { position: fixed; inset: 0; z-index: 5; }
  .feeling-help-scrim {
    position: absolute;
    inset: 0;
    background: color-mix(in oklab, var(--ink) 28%, transparent);
  }
  .feeling-help-card {
    position: relative;
    max-width: 22rem;
    margin: 18vh 1.1rem 0;
    max-height: calc(100% - 18vh - 1rem);
    overflow-y: auto;
    background: var(--surface);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 1rem;
    padding: 1rem 1rem 0.85rem;
  }
  .feeling-help-word { font-size: 1.2rem; font-weight: 800; margin: 0 0 0.35rem; }
  .feeling-help-desc { margin: 0 0 0.6rem; }
  .feeling-help-boundary { margin: 0 0 0.75rem; color: var(--muted); font-size: 0.92rem; }
  .feeling-help-close {
    appearance: none;
    font: inherit;
    font-weight: 700;
    border-radius: 999px;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--ink);
    min-height: 44px;
    padding: 0.4rem 0.95rem;
    cursor: pointer;
  }
`;

function pageShell(body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>checkin</title>
  <style>${STYLE}</style>
</head>
<body>
${body}
</body>
</html>`;
}

function londonMoment(now: Date): string {
  const weekday = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    weekday: "long",
  })
    .format(now)
    .toLowerCase();
  const { hour } = getLondonParts(now);
  const period = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  return `${weekday} ${period}`;
}

export function renderExpiredPage(): string {
  return pageShell(`  <main>
    <header>
      <p class="eyebrow">check-in</p>
      <h1>This link has expired</h1>
    </header>
    <p class="meta-text">Check-in links only last a few hours. The next prompt will bring a fresh one.</p>
  </main>`);
}

export function renderCheckinPage(prompt: PromptRow, now: Date, offerBack = false): string {
  if (!isPromptUsable(prompt, now)) {
    return renderExpiredPage();
  }
  return renderFeelingForm("prompt", now, offerBack);
}

export function renderManualCheckinPage(now: Date): string {
  return renderFeelingForm("manual", now);
}

function renderFeelingForm(
  mode: "prompt" | "manual",
  now: Date,
  offerBack = false,
): string {
  const manual = mode === "manual";
  const earliest = earliestManualObservedAt(now);
  const whenSection = manual
    ? `    <section class="when-row" id="form-when">
      <p class="group-label">when was this?</p>
      <input id="observed-at" type="datetime-local" required
        min="${escapeHtml(londonDateTimeLocal(earliest))}"
        max="${escapeHtml(londonDateTimeLocal(now))}"
        value="${escapeHtml(londonDateTimeLocal(now))}"
        aria-label="Observed at (Europe/London)">
      <p class="when-hint">Backdating is limited to the past ${MANUAL_BACKDATE_DAYS} London days. Submission time is recorded separately.</p>
    </section>
`
    : "";
  const declineButton = manual
    ? ""
    : `    <button type="button" class="decline" id="decline">Not now</button>
`;
  const backButton = offerBack
    ? `    <button type="button" class="decline" id="back">back</button>
`
    : "";
  const backSection = offerBack
    ? `    <section class="recorded" id="returned">
      <span class="word">back</span>
      <p class="meta">This check-in is closed.</p>
      <button class="change" id="returned-change" type="button">Change</button>
    </section>
`
    : "";
  const skippedSection = manual
    ? ""
    : `    <section class="recorded" id="skipped">
      <span class="word">Not now</span>
      <p class="meta">This check-in is closed.</p>
      <button class="change" id="skipped-change" type="button">Change</button>
    </section>
`;
  const recordedChangeLabel = manual ? "Record another" : "Change answer";
  const eyebrow = manual
    ? `catch-up · last ${MANUAL_BACKDATE_DAYS} days`
    : `check-in · ${escapeHtml(londonMoment(now))}`;
  const heading = manual ? "How were you?" : "How are you?";

  const coreChips = WHEEL.map(
    (sector) =>
      `<button type="button" class="chip" style="--h:${sector.hue}" aria-pressed="false" data-word="${escapeHtml(sector.core)}">${escapeHtml(sector.core)}</button>`,
  ).join("");

  const intensities = Array.from({ length: 10 }, (_, index) => {
    const value = index + 1;
    return `<button type="button" style="--i:${value}" data-intensity="${value}" disabled>${value}</button>`;
  }).join("");

  return pageShell(`  <main>
    <header>
      <p class="eyebrow">${eyebrow}</p>
      <h1>${heading}</h1>
    </header>
${whenSection}    <section id="row-0" class="ladder-row visible">
      <p class="group-label">what feels closest?</p>
      <div class="chips" id="chips-0" role="group" aria-label="Core feelings">${coreChips}</div>
    </section>
    <section id="row-1" class="ladder-row">
      <p class="group-label">narrow it down</p>
      <div class="chips" id="chips-1" role="group" aria-label="More specific feelings"></div>
    </section>
    <section id="row-2" class="ladder-row">
      <p class="group-label">narrower still (optional)</p>
      <div class="chips" id="chips-2" role="group" aria-label="Most specific feelings"></div>
    </section>
    <section class="aux" id="form-note">
      <input id="note" type="text" maxlength="200" placeholder="Add a note (optional)" aria-label="Optional note">
      <div class="confidence-row" id="form-confidence">
        <div class="toggle" id="confidence-toggle" role="group" aria-label="Confidence (optional)">
          <button type="button" data-confidence="weak" aria-pressed="false" aria-label="weak confidence">weak</button>
          <button type="button" data-confidence="strong" aria-pressed="false" aria-label="strong confidence">strong</button>
        </div>
      </div>
    </section>
    <section id="form-intensity">
      <div class="intensity-head">
        <p class="eyebrow">intensity</p>
        <span class="hint" id="intensity-hint">pick a feeling first</span>
      </div>
      <div class="intensity" id="intensity" role="group" aria-label="Intensity from 1 to 10">${intensities}</div>
    </section>
${backButton}${declineButton}    <section class="recorded" id="recorded">
      <span class="word" id="recorded-word"></span>
      <p class="meta" id="recorded-meta"></p>
      <button class="change" id="recorded-change" type="button">${recordedChangeLabel}</button>
    </section>
${skippedSection}${backSection}    <p id="status" role="status"></p>
  </main>
  <div id="feeling-help" class="feeling-help" hidden>
    <div class="feeling-help-scrim" id="feeling-help-dismiss"></div>
    <div class="feeling-help-card" role="dialog" aria-modal="true" aria-labelledby="feeling-help-word">
      <p class="feeling-help-word" id="feeling-help-word"></p>
      <p class="feeling-help-desc" id="feeling-help-desc"></p>
      <p class="feeling-help-boundary" id="feeling-help-boundary" hidden></p>
      <button type="button" class="feeling-help-close" id="feeling-help-close">Close</button>
    </div>
  </div>
  <script>
    var WHEEL = ${jsonForScript(WHEEL)};
    var WHEEL_ERA = ${jsonForScript(WHEEL_ERA)};
    var KIND = ${jsonForScript(mode)};
    (function () {
      var depth = [null, null, null]; // selected word at [core, middle, outer]
      var hueByDepth = ["#888888", "#888888", "#888888"];
      var confidence = null;
      var saving = false;
      var suppressPick = false;
      var openingRelease = false;
      var hold = null;
      var helpAnchor = null;

      var helpPanel = document.getElementById("feeling-help");
      var helpWord = document.getElementById("feeling-help-word");
      var helpDesc = document.getElementById("feeling-help-desc");
      var helpBoundary = document.getElementById("feeling-help-boundary");
      var helpClose = document.getElementById("feeling-help-close");
      var formMain = document.querySelector("main");

      var helpRequest = null;

      function loadHelp() {
        if (!helpRequest) {
          helpRequest = fetch("/feelings-help").then(function (response) {
            if (!response.ok) throw new Error("help");
            return response.json();
          });
        }
        return helpRequest;
      }

      function showEntry(word, entry) {
        if (helpPanel.hidden || helpWord.textContent !== word) return;
        if (!entry || !entry.description) {
          helpDesc.textContent = "";
          return;
        }
        helpDesc.textContent = entry.description;
        if (entry.boundary) {
          helpBoundary.hidden = false;
          helpBoundary.textContent = "Boundary: " + entry.boundary;
        }
      }

      function openHelp(word, anchor) {
        helpAnchor = anchor;
        helpWord.textContent = word;
        helpDesc.textContent = "";
        helpBoundary.hidden = true;
        helpBoundary.textContent = "";
        helpPanel.hidden = false;
        formMain.inert = true;
        openingRelease = true;
        helpClose.focus({ preventScroll: true });
        loadHelp().then(function (catalog) {
          showEntry(word, catalog[word]);
        }).catch(function () {
          helpRequest = null;
          if (helpPanel.hidden || helpWord.textContent !== word) return;
          helpDesc.textContent = "Description unavailable.";
        });
      }

      function closeHelp() {
        if (helpPanel.hidden) return;
        helpPanel.hidden = true;
        helpBoundary.hidden = true;
        helpBoundary.textContent = "";
        formMain.inert = false;
        if (helpAnchor) helpAnchor.focus({ preventScroll: true });
        helpAnchor = null;
      }

      function chipButton(target) {
        if (!(target instanceof Element)) return null;
        var button = target.closest("button.chip");
        return button instanceof HTMLButtonElement ? button : null;
      }

      function clearHold() {
        if (!hold) return;
        clearTimeout(hold.timer);
        hold = null;
      }

      function onPointerDown(event) {
        if (event.button !== 0) return;
        var button = chipButton(event.target);
        if (!button || !event.currentTarget.contains(button)) return;
        clearHold();
        hold = {
          word: button.getAttribute("data-word"),
          button: button,
          x: event.clientX,
          y: event.clientY,
          timer: setTimeout(function () {
            var armed = hold;
            hold = null;
            if (!armed) return;
            suppressPick = true;
            openHelp(armed.word, armed.button);
          }, 500),
        };
      }

      function onPointerMove(event) {
        if (!hold) return;
        var dx = event.clientX - hold.x;
        var dy = event.clientY - hold.y;
        if (dx * dx + dy * dy > 100) clearHold();
      }

      function onPointerUp() {
        var suppress = suppressPick;
        clearHold();
        if (suppress) setTimeout(function () { suppressPick = false; }, 400);
        if (openingRelease) setTimeout(function () { openingRelease = false; }, 0);
      }

      var rowEls = [document.getElementById("row-0"), document.getElementById("row-1"), document.getElementById("row-2")];
      var chipEls = [document.getElementById("chips-0"), document.getElementById("chips-1"), document.getElementById("chips-2")];
      for (var row = 0; row < chipEls.length; row++) {
        chipEls[row].addEventListener("pointerdown", onPointerDown);
        chipEls[row].addEventListener("pointermove", onPointerMove);
        chipEls[row].addEventListener("contextmenu", function (event) {
          var button = chipButton(event.target);
          if (!button || !event.currentTarget.contains(button)) return;
          event.preventDefault();
          clearHold();
          suppressPick = true;
          openHelp(button.getAttribute("data-word"), button);
          setTimeout(function () { suppressPick = false; }, 400);
        });
      }
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      document.getElementById("feeling-help-dismiss").addEventListener("click", function () {
        if (openingRelease) return;
        closeHelp();
      });
      helpClose.addEventListener("click", function (event) {
        event.stopPropagation();
        closeHelp();
      });
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape") closeHelp();
        if (event.key !== "?") return;
        var button = chipButton(event.target);
        if (!button) return;
        event.preventDefault();
        openHelp(button.getAttribute("data-word"), button);
        openingRelease = false;
      });
      var intensityWrap = document.getElementById("intensity");
      var hint = document.getElementById("intensity-hint");
      var statusEl = document.getElementById("status");
      var confidenceToggle = document.getElementById("confidence-toggle");
      var intensityButtons = intensityWrap.querySelectorAll("button");
      var formIds = KIND === "manual"
        ? ["row-0", "row-1", "row-2", "form-when", "form-note", "form-confidence", "form-intensity"]
        : ["row-0", "row-1", "row-2", "form-note", "form-confidence", "form-intensity", "decline"];

      var backEl = document.getElementById("back");
      if (backEl) formIds.push("back");

      function coreSector(word) {
        for (var i = 0; i < WHEEL.length; i++) {
          if (WHEEL[i].core === word) return WHEEL[i];
        }
        return null;
      }

      function middleFeeling(sector, word) {
        for (var i = 0; i < sector.feelings.length; i++) {
          if (sector.feelings[i].word === word) return sector.feelings[i];
        }
        return null;
      }

      function deepestWord() {
        return depth[2] || depth[1] || depth[0];
      }

      function renderRow(rowIndex, words, hue) {
        var container = chipEls[rowIndex];
        container.innerHTML = "";
        for (var i = 0; i < words.length; i++) {
          var button = document.createElement("button");
          button.type = "button";
          button.className = "chip";
          button.style.setProperty("--h", hue);
          button.setAttribute("aria-pressed", "false");
          button.setAttribute("data-word", words[i]);
          button.textContent = words[i];
          container.appendChild(button);
        }
      }

      function clearRow(rowIndex) {
        chipEls[rowIndex].innerHTML = "";
        rowEls[rowIndex].classList.remove("visible");
        depth[rowIndex] = null;
      }

      function updateIntensityState() {
        var word = deepestWord();
        var active = word !== null;
        intensityWrap.classList.toggle("active", active);
        if (active) {
          var activeDepth = depth[2] ? 2 : depth[1] ? 1 : 0;
          intensityWrap.style.setProperty("--h", hueByDepth[activeDepth]);
        }
        hint.textContent = active ? "how strongly " + word + "?" : "pick a feeling first";
        for (var j = 0; j < intensityButtons.length; j++) intensityButtons[j].disabled = !active;
      }

      chipEls[0].addEventListener("click", function (event) {
        if (suppressPick) { suppressPick = false; return; }
        var target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        var word = target.getAttribute("data-word");
        var sector = coreSector(word);
        if (!sector) return;

        hueByDepth[0] = sector.hue;
        hueByDepth[1] = sector.hue;
        hueByDepth[2] = sector.hue;
        clearRow(1);
        clearRow(2);
        depth[0] = word;

        var all = chipEls[0].querySelectorAll(".chip");
        for (var i = 0; i < all.length; i++) {
          all[i].setAttribute("aria-pressed", String(all[i].getAttribute("data-word") === word));
        }

        var middleWords = [];
        for (var m = 0; m < sector.feelings.length; m++) middleWords.push(sector.feelings[m].word);
        renderRow(1, middleWords, sector.hue);
        rowEls[1].classList.add("visible");
        updateIntensityState();
      });

      chipEls[1].addEventListener("click", function (event) {
        if (suppressPick) { suppressPick = false; return; }
        var target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        var word = target.getAttribute("data-word");
        var sector = coreSector(depth[0]);
        if (!sector) return;
        var feeling = middleFeeling(sector, word);
        if (!feeling) return;

        clearRow(2);
        depth[1] = word;

        var all = chipEls[1].querySelectorAll(".chip");
        for (var i = 0; i < all.length; i++) {
          all[i].setAttribute("aria-pressed", String(all[i].getAttribute("data-word") === word));
        }

        renderRow(2, feeling.finer, sector.hue);
        rowEls[2].classList.add("visible");
        updateIntensityState();
      });

      chipEls[2].addEventListener("click", function (event) {
        if (suppressPick) { suppressPick = false; return; }
        var target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        var word = target.getAttribute("data-word");

        depth[2] = word;

        var all = chipEls[2].querySelectorAll(".chip");
        for (var i = 0; i < all.length; i++) {
          all[i].setAttribute("aria-pressed", String(all[i].getAttribute("data-word") === word));
        }
        updateIntensityState();
      });

      confidenceToggle.addEventListener("click", function (event) {
        var target = event.target;
        if (!(target instanceof HTMLButtonElement)) return;
        var value = target.getAttribute("data-confidence");
        confidence = confidence === value ? null : value;
        var all = confidenceToggle.querySelectorAll("button");
        for (var i = 0; i < all.length; i++) {
          all[i].setAttribute("aria-pressed", String(all[i].getAttribute("data-confidence") === confidence));
        }
      });

      intensityWrap.addEventListener("click", function (event) {
        var target = event.target;
        var word = deepestWord();
        if (!(target instanceof HTMLButtonElement) || !word || saving) return;
        var hue = intensityWrap.style.getPropertyValue("--h");
        submit(Number(target.getAttribute("data-intensity")), word, confidence, hue);
      });

      function setRecorded(recorded) {
        setClosed("recorded", recorded);
      }

      function setClosed(which, open) {
        for (var i = 0; i < formIds.length; i++) {
          document.getElementById(formIds[i]).classList.toggle("hidden", open);
        }
        document.getElementById("recorded").classList.toggle("open", which === "recorded" && open);
        var skipped = document.getElementById("skipped");
        if (skipped) skipped.classList.toggle("open", which === "skipped" && open);
        var returned = document.getElementById("returned");
        if (returned) returned.classList.toggle("open", which === "returned" && open);
      }

      function submit(intensity, feeling, submittedConfidence, hue) {
        saving = true;
        statusEl.textContent = "Saving…";
        var note = document.getElementById("note").value;
        var body = { feeling: feeling, intensity: intensity, note: note, vocab_era: WHEEL_ERA };
        if (submittedConfidence) body.confidence = submittedConfidence;
        if (KIND === "manual") {
          var observed = document.getElementById("observed-at");
          if (observed) body.observed_at = observed.value;
        }
        fetch(window.location.pathname, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }).then(function (response) {
          saving = false;
          if (!response.ok) {
            statusEl.textContent = "Could not save — please try again.";
            return;
          }
          statusEl.textContent = "";
          var recorded = document.getElementById("recorded");
          recorded.style.setProperty("--h", hue);
          document.getElementById("recorded-word").textContent = feeling;
          var meta = "Recorded · intensity " + intensity + " of 10";
          if (submittedConfidence) meta += " · " + submittedConfidence + " confidence";
          if (note.trim()) meta += " · \\u201c" + note.trim() + "\\u201d";
          document.getElementById("recorded-meta").textContent = meta;
          setRecorded(true);
        }).catch(function () {
          saving = false;
          statusEl.textContent = "Could not save — please try again.";
        });
      }

      function submitClose(body, which) {
        if (saving) return;
        saving = true;
        statusEl.textContent = "Saving…";
        fetch(window.location.pathname, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: body,
        }).then(function (response) {
          saving = false;
          if (!response.ok) {
            statusEl.textContent = "Could not save — please try again.";
            return;
          }
          statusEl.textContent = "";
          setClosed(which, true);
        }).catch(function () {
          saving = false;
          statusEl.textContent = "Could not save — please try again.";
        });
      }

      var declineEl = document.getElementById("decline");
      if (declineEl) declineEl.addEventListener("click", function () {
        submitClose(JSON.stringify({ decline: true }), "skipped");
      });
      if (backEl) backEl.addEventListener("click", function () {
        submitClose(JSON.stringify({ back: true }), "returned");
      });

      document.getElementById("recorded-change").addEventListener("click", function () {
        setRecorded(false);
      });

      var skippedChange = document.getElementById("skipped-change");
      if (skippedChange) skippedChange.addEventListener("click", function () {
        setClosed("skipped", false);
      });
      var returnedChange = document.getElementById("returned-change");
      if (returnedChange) returnedChange.addEventListener("click", function () {
        setClosed("returned", false);
      });
    })();
  </script>`);
}

export function renderDeclinedPage(): string {
  return pageShell(`  <main>
    <header>
      <p class="eyebrow">check-in</p>
      <h1>Not now</h1>
    </header>
    <p class="meta-text">This check-in is closed.</p>
  </main>`);
}

export function renderBackPage(): string {
  return pageShell(`  <main>
    <header>
      <p class="eyebrow">check-in</p>
      <h1>back</h1>
    </header>
    <p class="meta-text">This check-in is closed.</p>
  </main>`);
}

export function renderRecordedPage(): string {
  return pageShell(`  <main>
    <header>
      <p class="eyebrow">check-in</p>
      <h1>Recorded</h1>
    </header>
    <p class="meta-text">Thanks — this check-in has been saved.</p>
  </main>`);
}
