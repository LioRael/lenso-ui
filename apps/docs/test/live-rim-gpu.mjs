import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
const base = process.env.DOCS_URL ?? "http://127.0.0.1:4337";
const out = process.env.MOTION_OUTPUT ?? "/tmp/lenso-menu-contour/gpu";
await mkdir(out, { recursive: true });
for (const [name, type] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  const browser = await type.launch(
    name === "chromium" ? { args: ["--use-angle=metal", "--enable-gpu"] } : {},
  );
  try {
    const page = await browser.newPage();
    await page.goto(`${base}/test/live-rim.html`, { waitUntil: "domcontentloaded" });
    const result = await page.evaluate(async () => {
      const {
        prepareLiveRim,
        foregroundRimPixels,
        paintLiveRim,
        releaseLiveRim,
        sampleMenu,
        menuOpeningExtent,
        createLiveRim,
      } = await import("/test/live-rim-fixture.ts");
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const checks = [];
      const shape = {
        level: 1,
        zoom: 1,
        saturation: 1,
        dispersion: 0,
        faceSaturation: 1,
        lightIntensity: 0.25,
        lightAngle: 0,
        appleMode: "light",
        materialProfile: "medium",
      };
      // Pixel-only tests miss premature release while another popup still draws.
      const firstOwner = {},
        secondOwner = {};
      await prepareLiveRim();
      const layout = { width: 250, height: 600 };
      paintLiveRim(44, 44, 22, shape, layout, firstOwner);
      const held = paintLiveRim(250, 600, 34, shape, layout, secondOwner);
      if (!held) return { unavailable: true };
      releaseLiveRim(firstOwner);
      releaseLiveRim(firstOwner);
      const retained = [held.canvas.width, held.canvas.height];
      releaseLiveRim(secondOwner);
      const released = [held.canvas.width, held.canvas.height];
      for (const mode of ["light", "dark"])
        for (const profile of ["small", "medium", "clear"])
          for (const size of [
            [44, 44, 22],
            [113.283, 109.077, 54.5385],
            [250, 600, 34],
            [306.25, 700.125, 34],
          ]) {
            const recipe = { ...shape, appleMode: mode, materialProfile: profile };
            const [w, h, r] = size;
            const gpu = paintLiveRim(w, h, r, recipe, layout, firstOwner);
            if (!gpu) return { unavailable: true };
            canvas.width = gpu.width;
            canvas.height = gpu.height;
            ctx.drawImage(
              gpu.canvas,
              0,
              gpu.canvas.height - gpu.height,
              gpu.width,
              gpu.height,
              0,
              0,
              gpu.width,
              gpu.height,
            );
            const actual = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            const expected = foregroundRimPixels(w, h, r, recipe).data;
            if (actual.length !== expected.length) throw new Error("GPU frame dimensions changed");
            let maxAlpha = 0,
              maxPremult = 0,
              sum = 0;
            for (let at = 0; at < actual.length; at += 4) {
              const alpha = Math.abs(actual[at + 3] - expected[at + 3]);
              const premult = Math.abs(
                (actual[at] * actual[at + 3]) / 255 - (expected[at] * expected[at + 3]) / 255,
              );
              maxAlpha = Math.max(maxAlpha, alpha);
              maxPremult = Math.max(maxPremult, premult);
              sum += alpha + premult;
            }
            checks.push({
              mode,
              profile,
              size,
              maxAlpha,
              maxPremult,
              mean: sum / ((actual.length / 4) * 2),
            });
          }
      // An already oversized scratch buffer hides reallocations at the spring peak.
      releaseLiveRim(firstOwner);
      const element = document.createElement("span");
      document.body.append(element);
      const rim = createLiveRim(element);
      const costs = [];
      // Reserve/grow/shrink pixels above, then guard against per-frame buffer allocation.
      let allocations = 0;
      for (const key of ["width", "height"]) {
        const property = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, key);
        Object.defineProperty(held.canvas, key, {
          get() {
            return property.get.call(this);
          },
          set(value) {
            if (property.get.call(this) !== value) allocations++;
            property.set.call(this, value);
          },
        });
      }
      const from = { width: 140, height: 44, x: 0, y: -44 };
      const destination = { ...layout, reserve: menuOpeningExtent(from, layout) };
      // Warm the renderer; include the consumer copy and CSS updates in timings.
      for (let round = 0; round < 3; round++) {
        let sum = 0,
          max = 0;
        for (let t = 0; t < 442; t += 16) {
          const pose = sampleMenu(t, true, from, layout, 34);
          const start = performance.now();
          rim.paint(pose.width, pose.height, pose.corner, shape, destination);
          const ms = performance.now() - start;
          sum += ms;
          max = Math.max(max, ms);
        }
        costs.push({ sum, max });
      }
      const animatedAllocations = allocations;
      rim.destroy();
      element.remove();
      const idle = [held.canvas.width, held.canvas.height];
      return { checks, costs, retained, released, idle, animatedAllocations };
    });
    await writeFile(`${out}/${name}.json`, JSON.stringify(result, null, 2));
    assert.ok(!result.unavailable, `${name}: GPU rim path unavailable`);
    assert.ok(result.retained[0] >= 504 && result.retained[1] >= 1204);
    assert.deepEqual(result.released, [1, 1]);
    assert.deepEqual(result.idle, [1, 1]);
    assert.equal(result.animatedAllocations, 2, "only allocate the two axes before the first pose");
    for (const c of result.checks) {
      assert.ok(c.maxAlpha <= 3 && c.maxPremult <= 3 && c.mean < 0.2, JSON.stringify(c));
    }
    console.log(
      `PASS ${name}: ${result.checks.length} GPU/reference pixel comparisons; warm submission totals ${result.costs
        .slice(1)
        .map((x) => x.sum.toFixed(1))
        .join(", ")}ms`,
    );

    // The pixel checks above start with an explicit paint. They cannot detect a
    // touch menu allocating a full panel before the tap or linking twice.
    const touch = await browser.newPage({
      viewport: { width: 375, height: 620 },
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
      isMobile: true,
    });
    // The directly mounted canvas and WEBGL_lose_context are compatibility-only.
    await touch.addInitScript(() => {
      Object.defineProperty(navigator, "gpu", { value: undefined });
      const get = HTMLCanvasElement.prototype.getContext;
      const candidates = (window.rimCandidates = new Set());
      HTMLCanvasElement.prototype.getContext = function (kind, ...options) {
        const context = get.call(this, kind, ...options);
        if (
          kind === "webgl2" &&
          context &&
          !this.isConnected &&
          this.width === 1 &&
          this.height === 1
        )
          candidates.add(this);
        return context;
      };
    });
    await touch.goto(`${base}/cn/glass-lab?gpu=menu`, { waitUntil: "domcontentloaded" });
    const trigger = touch.getByRole("button", { name: "场景菜单" });
    await trigger
      .locator('canvas[data-glass-renderer="texture-canvas"]')
      .waitFor({ state: "attached" });
    await touch.waitForFunction(() => window.rimCandidates.size > 0);
    const sizes = () =>
      touch.evaluate(() => Array.from(window.rimCandidates, (c) => [c.width, c.height]));
    assert.deepEqual(await sizes(), [[1, 1]]);
    // A correct final image can hide a copy on every animation frame or
    // a blank foreground when the final dimensions match the previous pose.
    await touch.evaluate(() => {
      window.directFrames = 0;
      const check = () => {
        const canvas = document.querySelector("[data-material-lens] canvas[data-lenso-live-rim]");
        if (canvas && window.rimCandidates.has(canvas)) window.directFrames++;
        if (!canvas?.closest("[data-material-resting]")) requestAnimationFrame(check);
      };
      check();
    });
    await trigger.tap();
    await touch.waitForFunction(() =>
      document.querySelector("[data-material-resting] canvas[data-lenso-live-rim]"),
    );
    await touch.evaluate(() => {
      const canvas = document.querySelector("[data-material-resting] canvas[data-lenso-live-rim]");
      const ctx = canvas.getContext("2d");
      if (!window.directFrames || !ctx?.getImageData(0, 0, canvas.width, 10).data.some((v) => v))
        throw Error("Missing direct animation or resting highlight");
    });
    const opened = await sizes();
    assert.equal(opened.length, 1);
    assert.ok(opened[0].every((size) => size > 1));
    await touch.keyboard.press("Escape");
    await touch.getByRole("menu").first().waitFor({ state: "detached" });
    assert.deepEqual(await sizes(), [[1, 1]]);
    // Hold an active pose without a timeline so neither another owner
    // nor a subsequent frame can hide a lost-context failure.
    await touch.evaluate(async () => {
      const { createLiveRim } = await import("/test/live-rim-fixture.ts");
      const host = document.createElement("div");
      host.dataset.lensoSlot = "menu-surface";
      document.body.append(host);
      const lens = host.appendChild(document.createElement("div"));
      const sibling = host.appendChild(document.createElement("div"));
      const rim = createLiveRim(lens);
      const other = createLiveRim(sibling);
      const shape = {
        level: 1,
        zoom: 1,
        saturation: 1,
        dispersion: 0,
        faceSaturation: 1,
        lightIntensity: 0.25,
        lightAngle: 0,
        appleMode: "light",
        materialProfile: "medium",
      };
      const layout = { width: 124, height: 46, reserve: { width: 130, height: 50 } };
      try {
        rim.paint(124, 46, 22, shape, layout);
        // Closing after a fully settled frame must reclaim its own canvas.
        const opening = lens.querySelector("canvas");
        rim.paint(124, 46, 22, shape, { ...layout, settled: true });
        const still = lens.querySelector("canvas");
        rim.paint(121, 45, 22, shape, layout);
        const canvas = lens.querySelector("canvas");
        if (canvas !== opening || still === canvas || still.isConnected)
          throw Error("Missing direct return");
        const gl = canvas.getContext("webgl2");
        const width = canvas.width;
        other.paint(112, 42, 21, shape, layout);
        if (
          !sibling.querySelector("canvas")?.getContext("2d") ||
          !canvas.isConnected ||
          canvas.width !== width
        )
          throw Error("Concurrent contour overwrote the mounted menu");
        await new Promise((resolve) => {
          canvas.addEventListener("webglcontextlost", resolve, { once: true });
          gl.getExtension("WEBGL_lose_context").loseContext();
        });
        const fallback = lens.querySelector("canvas")?.getContext("2d");
        if (!fallback?.getImageData(0, 0, width, 10).data.some((v) => v))
          throw Error("No visible fallback after context loss");
      } finally {
        other.destroy();
        rim.destroy();
        host.remove();
      }
    });
    assert.ok((await sizes()).every(([w, h]) => w === 1 && h === 1));
    await touch.close();
  } finally {
    await browser.close();
  }
}
