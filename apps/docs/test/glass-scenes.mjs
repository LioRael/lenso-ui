// One source must not incur a full background copy or upload per glass.
// The single-lens scope test alone cannot detect this regression.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch({ headless: process.env.HEADED !== "1" });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    page.setDefaultTimeout(12000);
    if (process.env.GLASS_BACKEND === "webgl")
      await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/en/glass-lab", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await page.evaluate(async () => {
      const { mountScene } = await import("/test/glass-scope-fixture.tsx");
      const fixture = document.createElement("div");
      fixture.style.cssText = "position:fixed;inset:0;z-index:10000";
      document.body.prepend(fixture);
      const count = (window.count = { uploads: 0, mirrors: 0, patches: 0, tiles: 0 });
      // Record the actual allocation so another scene cannot mask a leak.
      const remove = WebGL2RenderingContext.prototype.deleteTexture;
      window.liveTextures = new Set();
      WebGL2RenderingContext.prototype.deleteTexture = function (texture) {
        window.liveTextures.delete(texture);
        return remove.call(this, texture);
      };
      if (window.GPUQueue) {
        const copy = GPUQueue.prototype.copyExternalImageToTexture;
        GPUQueue.prototype.copyExternalImageToTexture = function (src, dst, size) {
          if (src.source.dataset?.testid === "scene") {
            if (
              (size.width ?? size[0]) === src.source.width &&
              (size.height ?? size[1]) === src.source.height
            )
              count.uploads++;
            else count.patches++;
            window.liveTextures.add(dst.texture);
          }
          return copy.call(this, src, dst, size);
        };
        const destroy = GPUTexture.prototype.destroy;
        GPUTexture.prototype.destroy = function () {
          window.liveTextures.delete(this);
          return destroy.call(this);
        };
      }
      for (const [object, method] of [
        [WebGL2RenderingContext.prototype, "texImage2D"],
        [WebGL2RenderingContext.prototype, "texSubImage2D"],
        [CanvasRenderingContext2D.prototype, "drawImage"],
      ]) {
        const draw = object[method];
        object[method] = function (...args) {
          if (method === "drawImage") {
            if (args[0]?.dataset?.testid === "scene" && this.canvas.width === 1200) count.mirrors++;
            if (
              this.canvas.dataset.glassRenderer === "texture-canvas" &&
              fixture.contains(this.canvas)
            )
              count.tiles++;
          } else if (args.at(-1)?.dataset?.testid === "scene") {
            if (method === "texSubImage2D" && args.length === 9) count.patches++;
            else count.uploads++;
            window.liveTextures.add(this.getParameter(this.TEXTURE_BINDING_2D));
          }
          return draw.apply(this, args);
        };
      }
      window.startScene = (poll = false) => {
        window.stopScene = mountScene(fixture, poll);
      };
      window.startScene();
      window.sample = (index) => {
        const c = fixture.querySelector('[data-testid="layer-' + index + '"] canvas');
        return c
          ? [...c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data]
          : [];
      };
    });
    const source = page.getByTestId("scene");
    await source.waitFor();
    const paint = async (color) =>
      source.evaluate((c, color) => {
        const ctx = c.getContext("2d");

        ctx.fillStyle = color;
        ctx.fillRect(0, 0, c.width, c.height);
        c.dispatchEvent(new Event("lenso-paint"));
      }, color);
    await paint("red");
    await page.waitForFunction(() => window.sample(0)[0] > 220 && window.sample(1)[0] > 220);
    // Flat colors cannot distinguish broad haze from a sharp transmitted
    // image. The central step must be steep while the shoulders stay soft.
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      ctx.fillStyle = "black";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "white";
      ctx.fillRect(220, 0, c.width - 220, c.height);
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction(() => window.sample(1)[1] > 220);
    const [core, shoulders] = await page
      .getByTestId("layer-0")
      .locator("canvas")
      .evaluate((c) => {
        const row = c.getContext("2d").getImageData(0, c.height >> 1, c.width, 1).data;
        const left = row[Math.round(c.width * 0.15) * 4],
          right = row[Math.round(c.width * 0.85) * 4];
        const at = (t) => {
          for (let x = Math.floor(c.width * 0.15); x < c.width * 0.85; x++)
            if (row[4 * x] >= left + (right - left) * t) return x;
          throw new Error("Missing luminance transition");
        };
        const width = (t) => ((at(1 - t) - at(t)) * c.clientWidth) / c.width;
        return [width(0.4), width(0.1)];
      });
    assert.ok(
      core > 0 && core <= 5 && shoulders >= core * 6,
      "Unexpected central transition and scatter widths " + [core, shoulders],
    );
    // A center scan misses the horizontal seams from turning off detail at
    // the bevel. A vertical color edge must retain its contrast at both ends.
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      for (let x = 0; x < c.width; x += 54) {
        ctx.fillStyle = ["#75b1dd", "#fa7745", "#224477", "#f4f4ef"][(x / 54) % 4];
        ctx.fillRect(x, 0, 54, c.height);
      }
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction(() => window.sample(0)[2] > window.sample(0)[0] + 10);
    const contrasts = await page
      .getByTestId("layer-0")
      .locator("canvas")
      .evaluate((c) => {
        const ctx = c.getContext("2d");
        const scale = c.width / c.clientWidth;
        return [5, 30, 55].map((y) => {
          const row = ctx.getImageData(0, Math.round(y * scale), c.width, 1).data;
          let delta = 0;
          for (const x of [41, 68, 95]) {
            for (let channel = 0; channel < 3; channel++) {
              delta += Math.abs(
                row[Math.round((x - 2) * scale) * 4 + channel] -
                  row[Math.round((x + 1) * scale) * 4 + channel],
              );
            }
          }
          return delta / 9;
        });
      });
    assert.ok(
      contrasts[1] > 12 && Math.min(...contrasts) > 0.8 * Math.max(...contrasts),
      "Bar edge contrast varied across the lens " + contrasts,
    );
    // A symmetric edge can still cast a stronger shadow on just one side.
    // Move a dark stripe relative to the mip grid, keeping the lens fixed.
    for (const center of [67, 74]) {
      const uploads = await page.evaluate(() => window.count.uploads);
      await source.evaluate((c, x) => {
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#f4f4ef";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = "#224477";
        ctx.fillRect(2 * (40 + x - 13), 0, 52, c.height);
        c.dispatchEvent(new Event("lenso-paint"));
      }, center);
      await page.waitForFunction((before) => window.count.uploads > before, uploads);
      const { asymmetry, drop } = await page
        .getByTestId("layer-0")
        .locator("canvas")
        .evaluate((c, x) => {
          const row = c.getContext("2d").getImageData(0, c.height >> 1, c.width, 1).data;
          const value = (i) => (row[4 * i] + row[4 * i + 1] + row[4 * i + 2]) / 3;
          const middle = Math.round((x * c.width) / c.clientWidth);
          const differences = Array.from({ length: 25 }, (_, i) =>
            Math.abs(value(middle - 14 - i) - value(middle + 13 + i)),
          );
          return {
            asymmetry: differences.reduce((sum, n) => sum + n, 0) / differences.length,
            drop: value(middle + 44) - value(middle + 14),
          };
        }, center);
      assert.ok(
        asymmetry < 2 && drop > 5 && drop < 24,
        JSON.stringify({ center, asymmetry, drop }),
      );
    }
    const upper = page.getByTestId("layer-1");
    const counts = () => page.evaluate(() => ({ ...window.count }));
    const start = await counts();
    await paint("blue");
    await page.waitForFunction(
      () =>
        window.sample(0)[2] > window.sample(0)[0] + 30 &&
        window.sample(1)[2] > window.sample(1)[0] + 30,
    );
    const full = await counts();
    assert.equal(full.uploads - start.uploads, 1);
    assert.equal(full.mirrors, 0);
    // Two adjacent producer writes must reach the lens in one cropped upload.
    // A full refresh would also pass the old single-pixel color check.
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      ctx.fillStyle = "lime";
      for (const x of [120, 220]) {
        const detail = { x, y: 60, width: 100, height: 200 };
        ctx.fillRect(x, 60, 100, 200);
        c.dispatchEvent(new CustomEvent("lenso-paint", { detail }));
      }
    });
    await page.waitForFunction(() => window.sample(0)[1] > window.sample(0)[2] + 30);
    const patch = await counts();
    assert.equal(patch.uploads, full.uploads);
    assert.equal(patch.patches, full.patches + 1);
    assert.equal(patch.tiles, full.tiles + 1);
    await upper.evaluate((n) => (n.style.left = "40px"));
    await page.waitForFunction(() => window.sample(1)[1] > window.sample(1)[2] + 30);
    assert.equal((await counts()).uploads, full.uploads);
    // A distant edit should not touch the texture until a lens moves into
    // its footprint. Counting tiles alone cannot detect a redundant mip rebuild.
    const beforeAway = await counts();
    await source.evaluate(async (c) => {
      const ctx = c.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(820, 60, 200, 200);
      c.dispatchEvent(
        new CustomEvent("lenso-paint", { detail: { x: 820, y: 60, width: 200, height: 200 } }),
      );
      for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
    });
    assert.deepEqual(await counts(), beforeAway);
    await upper.evaluate((n) => (n.style.left = "390px"));
    await page.waitForFunction(() => window.sample(1)[0] > 220);
    assert.equal((await counts()).patches, beforeAway.patches + 1);
    await upper.evaluate((n) => (n.style.left = "40px"));
    await page.waitForFunction(() => window.sample(1)[1] > window.sample(1)[2] + 30);
    const normal = await page.evaluate(() => window.sample(1));
    await source.evaluate((c) => {
      c.dataset.lensoLayers = "ordered";
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction((pixel) => window.sample(1)[0] > pixel[0] + 10, normal);
    await page.getByTestId("layer-0").evaluate((n) => (n.dataset.lensoLayer = "2"));
    await page.waitForFunction(
      (pixel) => window.sample(0)[0] > pixel[0] + 10 && window.sample(1)[0] === pixel[0],
      normal,
    );
    // A declared stack becomes incomplete if a foreground label enters it.
    await upper.evaluate((node) => node.append("Live label"));
    await page.waitForFunction(() => !window.sample(0).length && !window.sample(1).length);
    assert.equal(await upper.textContent(), "Live label");
    await upper.evaluate((node) => node.replaceChildren());
    await source.evaluate((c) => {
      delete c.dataset.lensoLayers;
    });
    await paint("red");
    await page.waitForFunction(() => window.sample(0)[0] > 220 && window.sample(1)[0] > 220);
    assert.equal(await page.evaluate(() => window.liveTextures.size), 1);
    await source.evaluate((c) => {
      c.dataset.lensoBackdrop = "live";
    });
    await page.waitForFunction(() => !window.sample(0).length && !window.sample(1).length);
    await page.waitForFunction(() => window.liveTextures.size === 0);
    const idle = await counts();
    await paint("blue");
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.deepEqual(await counts(), idle);
    if (
      await page.evaluate(
        () => typeof CanvasRenderingContext2D.prototype.drawElementImage === "function",
      )
    ) {
      await source.evaluate((c) => {
        const next = document.createElement("canvas");
        next.setAttribute("content", "drawable");
        next.dataset.lensoBackdrop = "drawable";
        next.style.cssText = c.style.cssText;
        next.width = c.width;
        next.height = c.height;
        next.innerHTML =
          '<div drawable style="width:600px;height:200px;background:red"><button>Activate scene</button></div>';
        c.replaceWith(next);
      });
      await page.waitForFunction(() => window.sample(0)[0] > window.sample(0)[2] + 50);
      const button = page.getByRole("button", { name: "Activate scene" });
      await button.focus();
      await page.keyboard.press("Enter");
      assert.ok(await button.evaluate((n) => document.activeElement === n));
      await page
        .locator("[drawable]")
        .first()
        .evaluate((n) => (n.style.backgroundColor = "blue"));
      await page.waitForFunction(() => window.sample(0)[2] > window.sample(0)[0] + 50);
    }
    await page.evaluate(() => window.stopScene());
    await page.evaluate(() => window.startScene());
    await source.waitFor();
    // A sharp step on a small lens cannot catch large surfaces retaining
    // small-button contrast. Keep the pattern, width and radius identical.
    await upper.evaluate((node) => (node.style.height = "128px"));
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      for (let x = 0; x < c.width; x++) {
        const l = Math.round(128 + 89 * Math.cos((x * Math.PI) / 18));
        ctx.fillStyle = `rgb(${l} ${l} ${l})`;
        ctx.fillRect(x, 0, 1, c.height);
      }
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction(
      () =>
        window.sample(0)[1] > 50 &&
        window.sample(1)[1] > 50 &&
        document.querySelector('[data-testid="layer-1"] canvas')?.height === 128,
    );
    const contrast = await page.evaluate(() =>
      [0, 1].map((i) => {
        const c = document.querySelector(`[data-testid="layer-${i}"] canvas`);
        const pixels = c
          .getContext("2d")
          .getImageData((c.width >> 1) - 18, c.height >> 1, 36, 1).data;
        const values = Array.from({ length: 36 }, (_, j) => pixels[j * 4 + 1]);
        return Math.max(...values) - Math.min(...values);
      }),
    );
    assert.ok(contrast[1] > 0 && contrast[1] < contrast[0] * 0.8, JSON.stringify(contrast));
    // Center contrast cannot detect the entire scatter footprint following
    // the bent ray. The warm side of a step should survive at the rim.
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ff7136";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#62c0ef";
      // The upper glass starts at 390 CSS px on a 2x source.
      const edge = (390 + 20) * 2;
      ctx.fillRect(edge, 0, c.width - edge, c.height);
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction(() => window.sample(1)[2] > window.sample(1)[0] + 15);
    const warm = await upper.locator("canvas[data-glass-renderer]").evaluate((c) => {
      const row = c.getContext("2d").getImageData(3, c.height >> 1, 9, 1).data;
      return Array.from({ length: 9 }, (_, i) => row[4 * i] - row[4 * i + 2]);
    });
    assert.ok(
      warm.slice(0, 4).every((v) => v > 0),
      "The neighboring blue band displaced the orange rim",
    );
    // A positive red-blue difference alone still passes when scatter
    // washes out the narrow band. Compare its peak with the outer shoulder.
    const average = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
    assert.ok(average(warm.slice(-4)) - average(warm.slice(0, 4)) > 15, JSON.stringify(warm));
    // Midline probes miss the lateral pull on straight edges. A vertical
    // step off center should bow out at both ends of the tall glass.
    const beforeStep = await counts();
    await source.evaluate((c) => {
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#18233b";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#f4edce";
      ctx.fillRect(2 * (390 + 96), 0, 400, c.height);
      c.dispatchEvent(new Event("lenso-paint"));
    });
    await page.waitForFunction((tiles) => window.count.tiles >= tiles + 2, beforeStep.tiles);
    const [top, middle, bottom] = await upper
      .locator("canvas[data-glass-renderer]")
      .evaluate((c) => {
        const ctx = c.getContext("2d");
        return [4, c.height >> 1, c.height - 5].map((y) => {
          const row = ctx.getImageData(96, y, 6, 1).data;
          return [0, 4, 8, 12, 16, 20].reduce((sum, i) => sum + row[i], 0) / 6;
        });
      });
    assert.ok(Math.max(top, bottom) + 3 < middle, JSON.stringify({ top, middle, bottom }));
    await page.evaluate(() => window.stopScene());
    // Signalled paints cannot catch a poll drawing stale pixels before a
    // producer moves the group. Check the previous animation callback's
    // pixels before the next write, along with the number of local draws.
    await page.evaluate(() => window.startScene(true));
    await page.waitForFunction(() => window.sample(0).length && window.sample(1).length);
    const motion = await source.evaluate(
      (c) =>
        new Promise((resolve) => {
          const ctx = c.getContext("2d");
          const container = c.parentElement;
          let i = 0,
            start = 0;
          const samples = [];
          function animate() {
            if (i === 4) start = window.count.tiles;
            if (i > 0) {
              const [red, , blue] = window.sample(0);
              samples.push(i % 2 ? red > blue + 50 : blue > red + 50);
            }
            if (i === 16) {
              resolve({ samples, tiles: window.count.tiles - start });
              return;
            }
            // Only move the lenses, leaving the source fixed.
            for (const el of container.querySelectorAll('[data-testid^="layer-"]'))
              el.style.transform = i % 2 ? "translateX(-10px)" : "translateX(10px)";
            ctx.fillStyle = i % 2 ? "blue" : "red";
            ctx.fillRect(0, 0, c.width, c.height);
            i++;
            requestAnimationFrame(animate);
          }
          requestAnimationFrame(animate);
        }),
    );
    assert.deepEqual(motion, { samples: Array(16).fill(true), tiles: 24 });
    await page.evaluate(() => window.stopScene());
    // Two lenses cannot exercise grouped presentation, stacking order, or
    // stale tiles after a transition back to independent canvases.
    await page.evaluate(async () => {
      const { mountGrid } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10001";
      document.body.prepend(host);
      window.stopGrid = mountGrid(host);
    });
    const cell = page.getByTestId("cell-1");
    const surface = page.getByTestId("cell-0").locator("canvas[data-lenso-glass-optics]");
    await surface.waitFor();
    // Bare tiles miss lost foreground events and whole-group fallback when
    // only a pair crosses. Track the original canvas across common motion.
    const sharedCount = (n) =>
      page.waitForFunction(
        (n) =>
          [...document.querySelectorAll('[data-testid="grid"] canvas[data-glass-renderer]')].filter(
            (c) => c.style.visibility === "hidden",
          ).length === n,
        n,
      );
    await sharedCount(16);
    const button = page.getByRole("button", { name: "Item 1", exact: true });
    await button.click();
    assert.equal(await button.getAttribute("data-clicked"), "yes");
    await button.evaluate((el) => delete el.dataset.clicked);
    await button.press("Enter");
    assert.equal(await button.getAttribute("data-clicked"), "yes");
    const original = await surface.elementHandle();
    const grid = page.getByTestId("grid");
    await grid.evaluate((el) => (el.style.transform = "translateY(5px)"));
    const afterPaint = () =>
      page.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
    await afterPaint();
    assert.ok(await original.evaluate((c) => c.isConnected));
    await grid.evaluate((el) => {
      el.style.transform = "";
      el.style.height = "320px";
      el.scrollTop = 6;
    });
    await afterPaint();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="grid"]').scrollTop === 6,
    );
    assert.ok(await original.evaluate((c) => c.isConnected));
    await grid.evaluate((el) => {
      el.scrollTop = 0;
      el.style.height = "";
    });
    await cell.evaluate((el) => {
      const move = el.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-80px)" }],
        1000,
      );
      move.pause();
      move.currentTime = 900;
    });
    await sharedCount(14);
    await cell.evaluate((el) => el.getAnimations().forEach((a) => a.cancel()));
    await sharedCount(16);
    // A drag changes only the moving lens until it hits a shared face.
    // A stale membership cache would leave that face behind the pointer.
    await cell.evaluate((el) => (el.style.transform = "translateX(-4px)"));
    await sharedCount(15);
    const stationary = await surface.elementHandle();
    await cell.evaluate((el) => (el.style.transform = "translateX(-12px)"));
    await afterPaint();
    assert.ok(await stationary.evaluate((c) => c.isConnected));
    await cell.evaluate((el) => (el.style.transform = "translateX(-64px)"));
    await sharedCount(14);
    assert.ok(!(await stationary.evaluate((c) => c.isConnected)));
    await cell.evaluate((el) => (el.style.transform = ""));
    await sharedCount(16);
    const fill = async (color) =>
      page.getByTestId("grid").evaluate((grid, color) => {
        const c = grid.previousElementSibling;
        const ctx = c.getContext("2d");
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, c.width, c.height);
        c.dispatchEvent(new Event("lenso-paint"));
      }, color);
    // A static screenshot cannot catch an unnecessary copy through every
    // hidden canvas, or a stale local image after a split without a new frame.
    await grid.evaluate((el) => {
      window.gridCopies = { local: 0, shared: 0 };
      for (const c of el.querySelectorAll("canvas")) {
        const pen = c.getContext("2d");
        const draw = pen.drawImage;
        pen.drawImage = function (...args) {
          if (c.hasAttribute("data-lenso-glass-optics")) window.gridCopies.shared++;
          else if (c.hasAttribute("data-glass-renderer")) window.gridCopies.local++;
          return draw.apply(this, args);
        };
      }
    });
    await fill("blue");
    await page.waitForFunction(() => {
      const c = document.querySelector('[data-testid="grid"] canvas[data-lenso-glass-optics]');
      return c?.getContext("2d").getImageData(60, 30, 1, 1).data[2] > 220;
    });
    if (
      (await cell.locator("canvas[data-glass-renderer]").getAttribute("data-glass-backend")) !==
      "canvas2d"
    )
      assert.deepEqual(await page.evaluate(() => window.gridCopies), { local: 0, shared: 1 });
    await cell.evaluate((el) => (el.style.left = "80px"));
    await surface.waitFor({ state: "detached" });
    await sharedCount(14);
    await cell.locator("canvas[data-glass-renderer]").waitFor();
    const restored = await page
      .getByTestId("cell-0")
      .locator("canvas[data-glass-renderer]")
      .evaluate((c) => c.getContext("2d").getImageData(60, 30, 1, 1).data[2]);
    assert.ok(restored > 220, "The split exposed a stale local image");
    await fill("red");
    await cell.evaluate((el) => (el.style.left = "156px"));
    await surface.waitFor();
    await page.waitForFunction(() => {
      const c = document.querySelector('[data-testid="grid"] canvas[data-lenso-glass-optics]');
      return c?.getContext("2d").getImageData(60, 30, 1, 1).data[0] > 220;
    });
    // The shared image may be the only up-to-date copy of untouched
    // lenses. A local patch must retain the previous frame everywhere else.
    await fill("lime");
    await afterPaint();
    await grid.evaluate((el) => {
      const c = el.previousElementSibling;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 280, 150);
      c.dispatchEvent(
        new CustomEvent("lenso-paint", { detail: { x: 0, y: 0, width: 280, height: 150 } }),
      );
    });
    await page.waitForFunction(() => {
      const c = document.querySelector('[data-testid="grid"] canvas[data-lenso-glass-optics]');
      return c?.getContext("2d").getImageData(60, 30, 1, 1).data[2] > 220;
    });
    assert.ok(
      await surface.evaluate(
        (c) => c.getContext("2d").getImageData(c.width - 60, c.height - 30, 1, 1).data[1] > 220,
      ),
      "Partial paint erased a distant lens",
    );
    await cell.evaluate((el) => (el.style.opacity = "0.5"));
    await sharedCount(15);
    await cell.evaluate((el) => (el.style.opacity = ""));
    await sharedCount(16);
    await cell.locator("span").evaluate((el) => (el.style.transform = "translateX(120px)"));
    await surface.waitFor({ state: "detached" });
    await sharedCount(0);
    await page.evaluate(() => window.stopGrid());
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "shared upload, damage, movement, overlap, reversal, unmark and cleanup passed",
    );
  } finally {
    await browser.close();
  }
}
