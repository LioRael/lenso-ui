// The fixture's morph-only samples miss mount and placement. Include the click
// interval and exercise the actual wave scene with both local glass layers.
// Run against an idle Docs page. rAF cadence is not presented FPS.
// MENU_TRACE=1 records DOM and first local draw timing, including whether
// the local copy and positive opacity share a timeline tick. Leave it off for cadence runs.
// MENU_TRACE=copies also follows both panels through entry and exit. Copy times include
// synchronous waits inside drawImage, not asynchronous GPU completion.
// MENU_INPUT=mouse tests real pointer dispatch. HEADED=chromium selects
// windowed Chromium for high refresh rates and headless WebKit on macOS.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
const out = process.env.MOTION_OUTPUT ?? "/tmp/lenso-glass-menu";
const input = process.env.MENU_INPUT ?? "click";
assert.ok(["click", "mouse"].includes(input), "MENU_INPUT must be click or mouse");
const pointer = input === "mouse";
const rounds = Number(process.env.MENU_ROUNDS ?? 4);
assert.ok(Number.isSafeInteger(rounds) && rounds > 0, "MENU_ROUNDS must be a positive integer");
await mkdir(out, { recursive: true });

async function measureRound({ round, triggerHz, trace }) {
  const frame = () => new Promise(requestAnimationFrame);
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const rows = [];
  const control = (label) =>
    Array.from(document.querySelectorAll("button,[role=menuitem],[role=menuitemradio]")).find(
      (el) => el.textContent.trim() === label,
    );
  const trigger = control("场景菜单");
  if (!trigger) throw Error("Missing scene trigger");
  const sample = async (phase, button, duration = 442) => {
    const target = button ? control(button) : null;
    if (button && !target) throw Error("Missing " + button);
    // Selection dismisses the child first. The historical 533 ms window
    // can end while the parent is still morphing back to its trigger.
    // Track both removals without forcing layout or changing the window.
    const closing = phase === "close";
    const parent =
      closing && document.querySelector("[data-lenso-slot=menu-popup]:not([data-nested])");
    const child = closing && document.querySelector("[data-lenso-slot=menu-popup][data-nested]");
    if (closing && (!parent || !child)) throw Error("Missing panel before selection");
    const dt = [];
    let last = await frame();
    let start = last;
    const tail = [];
    let windowEnd;
    const mouse = target && window.pressSceneMenuControl;
    let pressed = !mouse;
    // Optional DOM timing distinguishes a slow mount from a late glass
    // attachment. Observing mutations can perturb cadence, so keep it opt-in.
    const timing = {};
    let observer, restoreDraw, fadeTick, copyTick;
    const observe = () => {
      if (!trace || (closing && trace !== "copies")) return;
      const selector =
        phase === "enter"
          ? "[data-lenso-slot=menu-popup][data-nested]"
          : "[data-lenso-slot=menu-popup]";
      const inputTime = performance.now();
      // An attached canvas may still be blank. Observe local texture writes
      // independently of the DOM, without forcing a layout or GPU readback.
      const surface = ":scope > [data-lenso-slot=menu-surface]";
      const texture = "canvas[data-glass-renderer=texture-canvas]";
      const proto = CanvasRenderingContext2D.prototype;
      const draw = proto.drawImage;
      restoreDraw = () => {
        proto.drawImage = draw;
      };
      const copies = trace === "copies" ? (timing.copies = []) : null;
      proto.drawImage = function (...args) {
        const before = copies ? performance.now() : 0;
        const result = draw.apply(this, args);
        if (copies && args[0] instanceof HTMLCanvasElement) {
          const end = performance.now();
          const source = args[0];
          const popup = this.canvas.closest("[data-lenso-slot=menu-popup]");
          const rim = this.canvas.hasAttribute("data-lenso-live-rim");
          const atlas = !this.canvas.isConnected && source.hasAttribute("data-lenso-backdrop");
          if (atlas || (popup && (rim || this.canvas.matches(texture)))) {
            copies.push({
              tick: document.timeline.currentTime,
              startMs: before - inputTime,
              durationMs: end - before,
              layer: atlas ? "atlas" : rim ? "rim" : "face",
              nested: popup?.hasAttribute("data-nested"),
              source: [source.width, source.height],
              output: [this.canvas.width, this.canvas.height],
            });
          }
        }
        if (
          !closing &&
          timing.firstCopyMs == null &&
          this.canvas.matches(texture) &&
          this.canvas.closest(selector) &&
          this.canvas.closest("[data-lenso-slot=menu-surface]")
        ) {
          timing.firstCopyMs = performance.now() - inputTime;
          copyTick = document.timeline.currentTime;
          if (!copies) restoreDraw();
        }
        return result;
      };
      if (closing) return;
      observer = new MutationObserver(() => {
        const popup = document.querySelector(selector);
        if (!popup) return;
        timing.mountMs ??= performance.now() - inputTime;
        const panel = popup.querySelector(surface);
        if (!panel) return;
        // Only watch inline animation styles on this surface.
        observer.observe(panel, { attributes: true, attributeFilter: ["style"] });
        const opacity = panel.style.getPropertyValue("--lg-menu-surface-opacity");
        if (Number(opacity) > 0 && timing.fadeMs == null) {
          timing.fadeMs = performance.now() - inputTime;
          fadeTick = document.timeline.currentTime;
        }
        if (panel.querySelector(texture)) timing.canvasMs ??= performance.now() - inputTime;
        if (timing.fadeMs != null && timing.canvasMs != null) observer.disconnect();
      });
      observer.observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["data-glass-renderer", "data-nested", "data-lenso-slot"],
      });
    };
    const press = (event) => {
      if (!pressed && event.isTrusted && target.contains(event.target)) {
        pressed = true;
        observe();
      }
    };
    let click;
    try {
      if (mouse) {
        // Keep sampling while Playwright sends the input. Begin with the
        // frame containing the real press, excluding the IPC wait before it.
        const box = target.getBoundingClientRect();
        window.addEventListener("pointerdown", press, true);
        click = mouse(box.x + box.width / 2, box.y + box.height / 2);
      } else if (target) {
        observe();
        target.click();
      }
      do {
        const next = await frame();
        if (document.hidden) throw Error("Backgrounded during " + phase);
        if (pressed) {
          if (!dt.length) start = last;
          if (windowEnd == null) {
            dt.push(next - last);
            if (next - start >= duration) windowEnd = next;
          } else tail.push(next - last);
          if (closing) {
            if (!child.isConnected) timing.childRemovedMs ??= next - start;
            if (!parent.isConnected) timing.parentRemovedMs ??= next - start;
            if (next - start > 5000) throw Error("Menu did not finish closing");
          }
        } else if (next - start > 3000) throw Error("Missing trusted pointerdown for " + button);
        last = next;
      } while (
        !pressed ||
        last - start < duration ||
        (closing && (parent.isConnected || child.isConnected))
      );
    } finally {
      observer?.disconnect();
      restoreDraw?.();
      if (mouse) window.removeEventListener("pointerdown", press, true);
      await click;
    }
    if (fadeTick != null && copyTick != null) timing.copyLagMs = copyTick - fadeTick;
    // The sampler and renderer can run in either order within a tick.
    // Use the same timeline as rAF instead of indexing by dt.length.
    if (timing.copies) timing.startTick = start;
    if (closing) {
      timing.fullExitHz = (1000 * (dt.length + tail.length)) / (last - start);
      timing.tail = tail;
    }
    rows.push({ phase, round, hz: (1000 * dt.length) / (windowEnd - start), dt, ...timing });
  };
  const verify = (count) => {
    const panels = document.querySelectorAll("[data-lenso-slot=menu-popup]");
    if (panels.length !== count || (count === 2 && !panels[1].hasAttribute("data-nested")))
      throw Error("Unexpected menu stack");
    for (const p of panels) {
      const canvas = p.querySelector(
        ":scope > [data-lenso-slot=menu-surface] canvas[data-glass-renderer=texture-canvas]",
      );
      if (!canvas?.width || !canvas.height || !p.getClientRects().length)
        throw Error(
          "Missing glass output " +
            JSON.stringify({
              panels: count,
              triggerHz: triggerHz ?? rows[0].hz,
              phase: rows.at(-1).phase,
              intervals: rows.at(-1).dt,
              bounds: p.getBoundingClientRect(),
            }),
        );
    }
  };
  if (round === 0) {
    await document.fonts.ready;
    await wait(1200);
    await sample("trigger", null, 1000);
  }
  await sample("open", "场景菜单");
  await wait(250);
  verify(1);
  await sample("enter", "外观");
  await wait(250);
  verify(2);
  await sample("stack");
  await sample("close", "浅色", 533);
  for (
    let i = 0;
    i < 100 && (document.querySelector("[role=menu]") || getComputedStyle(trigger).opacity !== "1");
    i++
  )
    await wait(50);
  verify(0);
  if (trigger.getAttribute("aria-expanded") === "true" || getComputedStyle(trigger).opacity !== "1")
    throw Error("Trigger did not return");
  await wait(250);
  return rows;
}

for (const engine of [webkit, chromium]) {
  const headed = process.env.HEADED === "1" || process.env.HEADED === engine.name();
  const browser = await engine.launch({
    headless: !headed,
    args:
      engine === chromium && process.platform === "darwin"
        ? ["--use-angle=metal", "--enable-gpu"]
        : undefined,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 375, height: 620 },
      deviceScaleFactor: 2,
      colorScheme: "light",
      reducedMotion: "no-preference",
    });
    // A dev-server reload would replace the scene midway through the sample.
    // The wave lab needs no WebSocket data. Only isolate this benchmark page.
    await page.routeWebSocket(/.*/, () => {});
    if (pointer)
      await page.exposeFunction("pressSceneMenuControl", (x, y) => page.mouse.click(x, y));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/cn/glass-lab?gpu=menu", { waitUntil: "domcontentloaded" });
    await page
      .locator("[data-lenso-slot=menu-trigger] canvas[data-glass-renderer=texture-canvas]")
      .first()
      .waitFor({ state: "attached" });
    // Keep individual evaluations short. A visible page can still be throttled.
    // Keep the same page and renderer alive, returning between complete rounds.
    const rows = [];
    for (let round = 0; round < rounds; round++) {
      const samples = await page.evaluate(measureRound, {
        round,
        triggerHz: rows[0]?.hz,
        trace: ["1", "copies"].includes(process.env.MENU_TRACE) && process.env.MENU_TRACE,
      });
      rows.push(...samples);
    }
    assert.deepEqual(errors, []);
    await writeFile(
      out + "/" + engine.name() + (pointer ? "-mouse.json" : ".json"),
      JSON.stringify(rows, null, 2),
    );
    console.log(engine.name(), headed ? "headed" : "headless", input, out);
    console.table(
      rows.map(({ round, phase, hz, dt, copies, tail, ...timing }) => ({
        ...timing,
        ...(tail && { tailFrames: tail.length }),
        ...(copies && { copies: copies.length }),
        round,
        phase,
        hz: hz.toFixed(2),
        firstMs: dt[0].toFixed(1),
        firstFourMs: dt
          .slice(0, 4)
          .reduce((a, b) => a + b, 0)
          .toFixed(1),
        p95Ms: dt.toSorted((a, b) => a - b)[Math.ceil(dt.length * 0.95) - 1].toFixed(1),
      })),
    );
  } finally {
    await browser.close();
  }
}
