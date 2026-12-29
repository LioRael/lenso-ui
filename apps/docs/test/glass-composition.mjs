// The ordinary grid uses a separate canvas. It cannot catch a texture handoff
// on the owned path, or stale pixels left in the producer after a split.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
for (const engine of [webkit, chromium]) {
  // Exercise the half-float scatter pass on the native macOS backend.
  const browser = await engine.launch({
    headless: process.env.HEADED !== "1",
    args:
      engine === chromium && process.platform === "darwin"
        ? ["--use-angle=metal", "--enable-gpu"]
        : undefined,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 900, height: 700 },
      deviceScaleFactor: 2,
    });
    page.setDefaultTimeout(15000);
    // This fixture exercises WebGL framebuffer and context-loss contracts.
    await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/en/glass-lab", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await page.evaluate(async () => {
      const { mountGrid, createGlassScene } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10001";
      document.body.prepend(host);
      window.stopGrid = mountGrid(host);
      window.createScene = createGlassScene;
    });
    const grid = page.getByTestId("grid");
    await grid.waitFor();
    const count = async (n, total = 16) =>
      page.waitForFunction(
        ([n, total]) => {
          const outputs = [
            ...document.querySelectorAll('[data-testid="grid"] canvas[data-glass-renderer]'),
          ];
          return (
            outputs.length === total &&
            outputs.filter((c) => c.style.visibility === "hidden").length === n
          );
        },
        [n, total],
      );
    assert.ok(
      await grid.evaluate((el) => {
        const c = el.previousElementSibling;
        const ordinary = document.createElement("canvas");
        ordinary.getContext("2d");
        if (window.createScene(ordinary, el)) return false;
        const transferred = document.createElement("canvas");
        if (transferred.transferControlToOffscreen) {
          transferred.transferControlToOffscreen();
          if (window.createScene(transferred, el)) return false;
        }
        const gl = c.getContext("webgl2", {
          preserveDrawingBuffer: true,
          antialias: false,
          depth: false,
        });
        const stats = (window.stats = {
          uploads: 0,
          blits: 0,
          copies: 0,
          draws: 0,
          composites: 0,
          bindings: 0,
          live: 0,
        });
        for (const [method, key] of [
          ["texImage2D", "uploads"],
          ["texSubImage2D", "uploads"],
          ["blitFramebuffer", "blits"],
          ["drawArrays", "draws"],
          ["drawArraysInstanced", "composites"],
        ]) {
          const original = gl[method];
          gl[method] = function (...args) {
            stats[key]++;
            return original.apply(this, args);
          };
        }
        // Draw counts alone miss repeated binds of the same optical program.
        const bind = gl.useProgram;
        gl.useProgram = function (program) {
          if (program) stats.bindings++;
          return bind.call(this, program);
        };
        const textures = new Set();
        for (const name of ["createTexture", "deleteTexture"]) {
          const fn = gl[name];
          gl[name] = function (...args) {
            const r = fn.apply(this, args);
            if (name === "createTexture") textures.add(r);
            else textures.delete(args[0]);
            stats.live = textures.size;
            return r;
          };
        }
        c.addEventListener("webglcontextlost", () => {
          textures.clear();
          stats.live = 0;
        });
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          if (args[0] === c && el.contains(this.canvas)) stats.copies++;
          return draw.apply(this, args);
        };
        // Fail after the texture was allocated. No marker or allocation
        // may survive, and the same canvas must accept the next attempt.
        const allocate = gl.createFramebuffer;
        gl.createFramebuffer = () => null;
        const failed = window.createScene(c, el);
        gl.createFramebuffer = allocate;
        if (failed || stats.live || c.dataset.lensoBackdrop !== "frames") return false;
        const scene = (window.scene = window.createScene(c, el, { coverage: "path" }));
        if (!scene || window.createScene(c, el)) return false;
        // An unsampled frame should reach the screen without a blit.
        // The grid will subsequently mount against the preserved buffer.
        let screen = false;
        if (
          !scene.render(
            () => {
              throw Error("unexpected texture paint");
            },
            (g) => {
              screen = g.getParameter(g.FRAMEBUFFER_BINDING) === null;
              g.clearColor(0, 0, 1, 1);
              g.clear(g.COLOR_BUFFER_BIT);
            },
          ) ||
          !screen ||
          stats.blits
        )
          return false;
        window.paint = () =>
          scene.render((g) => {
            g.clearColor(0, 0, 1, 1);
            g.clear(g.COLOR_BUFFER_BIT);
          });
        return true;
      }),
    );
    await count(16);
    const frame = () =>
      page.evaluate(async () => {
        // Measure just the producer submission. Layout and scroll notifications
        // on later animation frames may also request a geometry update.
        const prev = { ...window.stats };
        if (!window.paint()) throw Error("Producer rejected a valid frame");
        await new Promise((r) => queueMicrotask(() => queueMicrotask(r)));
        return Object.fromEntries(Object.entries(prev).map(([k, v]) => [k, window.stats[k] - v]));
      });
    await frame();
    assert.deepEqual(await frame(), {
      uploads: 0,
      blits: 0,
      copies: 0,
      draws: 16,
      composites: 1,
      bindings: 2,
      live: 0,
    });
    const cell = page.getByTestId("cell-1");
    await cell.evaluate((e) => {
      e.style.transform = "translateX(-72px)";
      e.style.borderRadius = "30px";
    });
    await count(14);
    const split = await frame();
    assert.equal(split.copies, 2);
    assert.equal(split.composites, 1);
    assert.ok(
      await cell
        .locator("canvas[data-glass-renderer]")
        .evaluate((c) => c.getContext("2d").getImageData(60, 30, 1, 1).data[2] > 220),
    );
    // A capsule has partially covered pixels near the rim. Repainting a
    // local tile must replace those pixels even over an opaque prior frame.
    const output = cell.locator("canvas[data-glass-renderer]");
    await output.evaluate((c) => c.getContext("2d").fillRect(0, 0, c.width, c.height));
    await frame();
    assert.ok(
      await output.evaluate((c) =>
        c
          .getContext("2d")
          .getImageData(0, 0, c.width, 1)
          .data.some((value, index) => index % 4 === 3 && value > 0 && value < 255),
      ),
    );
    await cell.evaluate((e) => {
      e.style.transform = "";
      e.style.borderRadius = "22px";
    });
    await count(16);
    await grid.evaluate((e) => (e.style.opacity = "0.8"));
    await count(0);
    // With every tile local, check both ends of the flipped scratch
    // buffer. Counting handoffs alone misses a stale strip or an inverted frame.
    const isolated = await frame();
    assert.equal(isolated.copies, 16);
    assert.equal(isolated.blits, 0);
    const restored = await grid.evaluate(async (e) => {
      const canvas = e.previousElementSibling;
      const gl = canvas.getContext("webgl2");
      window.scene.render((g) => {
        g.clearColor(0, 0, 1, 1);
        g.clear(g.COLOR_BUFFER_BIT);
        g.enable(g.SCISSOR_TEST);
        g.scissor(0, 0, canvas.width, 1);
        g.clearColor(1, 0, 0, 1);
        g.clear(g.COLOR_BUFFER_BIT);
      });
      await new Promise(requestAnimationFrame);
      const pixel = (y) => {
        const data = new Uint8Array(4);
        gl.readPixels(0, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return [...data];
      };
      return [pixel(canvas.height - 1), pixel(0)];
    });
    assert.deepEqual(restored, [
      [255, 0, 0, 255],
      [0, 0, 255, 255],
    ]);
    await grid.evaluate((e) => (e.style.opacity = ""));
    await count(16);
    await grid.evaluate((e) => e.append(document.createElement("span")));
    await count(0);
    await grid.evaluate((e) => e.lastElementChild.remove());
    await count(16);
    for (const width of [1000, 1200]) {
      await grid.evaluate((e, w) => {
        e.previousElementSibling.width = w;
        window.paint();
      }, width);
      await count(width === 1200 ? 16 : 0);
    }
    const lost = await grid.evaluate(async (el) => {
      const c = el.previousElementSibling;
      const ext = c.getContext("webgl2").getExtension("WEBGL_lose_context");
      if (!ext) return false;
      window.restore = () =>
        new Promise((resolve) => {
          c.addEventListener("webglcontextrestored", () => resolve(window.paint()), { once: true });
          ext.restoreContext();
        });
      const event = new Promise((resolve) =>
        c.addEventListener("webglcontextlost", () => resolve(true), { once: true }),
      );
      ext.loseContext();
      return event;
    });
    if (lost) {
      assert.equal(await page.evaluate(() => window.paint()), false);
      await page.waitForFunction(() => window.stats.live === 0);
      assert.ok(await page.evaluate(() => window.restore()));
      await count(16);
    }
    await page.evaluate(() => window.stopGrid());
    await page.waitForFunction(() => window.stats.live === 1);
    assert.deepEqual(
      await page.evaluate(() => {
        window.scene.dispose();
        window.scene.dispose();
        return [window.stats.live, window.paint()];
      }),
      [0, false],
    );
    // A second batch must preserve both the background and earlier lenses.
    await page.evaluate(async () => {
      const { mountGrid } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10001;overflow:auto";
      document.body.prepend(host);
      host.id = "dense-host";
      window.stopDense = mountGrid(host, true);
    });
    await grid.evaluate((el) => {
      const c = el.previousElementSibling;
      const gl = c.getContext("webgl2", {
        preserveDrawingBuffer: true,
        antialias: false,
        depth: false,
      });
      const draw = gl.drawArraysInstanced;
      window.runs = [];
      gl.drawArraysInstanced = function (...args) {
        window.runs.push(args[3]);
        return draw.apply(this, args);
      };
      const scene = (window.denseScene = window.createScene(c, el, { coverage: "path" }));
      window.paintDense = () =>
        scene.render((g) => {
          g.clearColor(0, 0, 1, 1);
          g.clear(g.COLOR_BUFFER_BIT);
          g.enable(g.SCISSOR_TEST);
          g.clearColor(1, 1, 1, 1);
          for (let i = 0; i < 72; i++) {
            g.scissor(76 + (i % 8) * 150, 40 + Math.floor(i / 8) * 80, 2, 2);
            g.clear(g.COLOR_BUFFER_BIT);
          }
          g.disable(g.SCISSOR_TEST);
        });
      window.paintDense();
    });
    await count(72, 72);
    const dense = await grid.evaluate(async (el) => {
      window.runs = [];
      window.paintDense();
      await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
      const c = el.previousElementSibling;
      const gl = c.getContext("webgl2");
      const bytes = new Uint8Array(4 * c.width * c.height);
      gl.readPixels(0, 0, c.width, c.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return {
        runs: window.runs,
        pixels: Array.from(
          { length: 72 },
          (_, i) =>
            bytes[((c.height - 41 - Math.floor(i / 8) * 80) * c.width + 76 + (i % 8) * 150) * 4],
        ),
      };
    });
    assert.deepEqual(dense.runs, [32, 32, 9]);
    assert.ok(
      dense.pixels.every((red) => red > 0 && red < 240),
      "each white dot must be blurred against blue",
    );
    await grid
      .getByTestId("cell-71")
      .evaluate((el) => (el.style.transform = "translate(-525px,-320px)"));
    await count(70, 72);
    await grid.getByTestId("cell-71").evaluate((el) => (el.style.transform = ""));
    await count(72, 72);
    await page.setViewportSize({ width: 900, height: 140 });
    await grid.evaluate(async (el) => {
      const host = el.closest("#dense-host");
      host.scrollTop = 200;
      if (host.scrollTop !== 200) throw Error("No scroll");
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
      window.paintDense();
    });
    await count(72, 72);
    // One tall first tile leaves too little height for the second shelf.
    // A fresh atlas batch must start before the instance limit is reached.
    await grid.evaluate(async (el) => {
      const cells = el.querySelectorAll("button");
      for (const [i, cell] of cells.entries()) {
        Object.assign(
          cell.style,
          i === 0
            ? { left: "4px", top: "4px", width: "100px", height: "340px" }
            : {
                left: 108 + ((i - 1) % 9) * 54 + "px",
                top: 4 + Math.floor((i - 1) / 9) * 40 + "px",
                width: "52px",
              },
        );
      }
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    });
    await count(72, 72);
    const shelves = await page.evaluate(async () => {
      window.runs = [];
      window.paintDense();
      await new Promise((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
      return window.runs;
    });
    assert.equal(
      shelves.reduce((a, b) => a + b, 0),
      73,
    );
    assert.ok(shelves.slice(0, -1).some((n) => n < 32));
    await page.evaluate(() => {
      window.denseScene.dispose();
      window.stopDense();
      document.getElementById("dense-host").remove();
    });
    // Unload the previous scene before resizing. Otherwise WebKit can
    // start a raster worker on resize and abort its import during navigation.
    await page.goto("about:blank");
    // The fixed grid fixture cannot scroll any siblings out of observation.
    // Losing those registrations used to force every remaining face local.
    await page.setViewportSize({ width: 375, height: 620 });
    await page.goto(base + "/cn/glass-lab?gpu=1", { waitUntil: "domcontentloaded" });
    const checkGrid = async (expected) => {
      await page.getByText(`直接合成 ${expected} / 16`, { exact: true }).waitFor();
      await page.waitForFunction((expected) => {
        const layers = [...document.querySelectorAll("canvas[data-glass-renderer]")];
        return (
          layers.length === 16 &&
          layers.filter((c) => c.style.visibility === "hidden").length === expected
        );
      }, expected);
    };
    await checkGrid(16);
    await page.getByRole("button", { name: "演示重叠" }).click();
    await checkGrid(14);
    await page.getByRole("button", { name: "复位" }).click();
    await checkGrid(16);
    assert.ok(
      await page.evaluate(() => {
        const top = document.querySelector("canvas[data-lenso-backdrop]").getBoundingClientRect();
        return top.top < -128 && top.bottom > 0;
      }),
      "expected a partially visible scene",
    );

    // A mounted menu canvas alone cannot distinguish local presentation
    // from a direct face. Count handoffs and verify the paused producer
    // actually gets its original pixels back on exit.
    // Fit the entire scene and controls so a fixed panel can safely share
    // the producer plane. Exercise an independently scrolling page below.
    await page.setViewportSize({ width: 375, height: 1150 });
    await page.goto(base + "/cn/glass-lab?gpu=menu", { waitUntil: "domcontentloaded" });
    const trigger = page.getByRole("button", { name: "场景菜单" });
    const menu = page.getByRole("menu", { name: "场景菜单" });
    const face = menu.locator(
      ':scope > [data-lenso-slot="menu-surface"] canvas[data-glass-renderer="texture-canvas"]',
    );
    const direct = async () => {
      await face.waitFor({ state: "attached" });
      await page.waitForFunction(
        (c) => c.style.visibility === "hidden" && c.closest("[data-material-resting]") !== null,
        await face.elementHandle(),
      );
    };
    // Start the first morph without waiting for a trigger texture. Otherwise
    // the renderer can arrive midway through the first visible popup unnoticed.
    const checkMotion = async (immediate) => {
      await trigger.evaluate((t, open) => {
        const root = t.parentElement;
        const probe = (window.motionProbe = { opening: 0, closing: 0, missing: 0, swapped: 0 });
        let first;
        function sample() {
          const popup = root.querySelector(':scope > [data-lenso-slot="menu-popup"]');
          // This scene has room below the trigger. A settled screenshot misses
          // an initial placement one trigger height too low before the morph.
          if (popup && probe.firstTop === undefined && popup.offsetHeight)
            probe.firstTop = popup.getBoundingClientRect().top;
          const surface = popup?.querySelector(
            ':scope > [data-lenso-slot="menu-surface"]:not([data-material-hidden])',
          );
          const lens = surface?.querySelector("[data-material-lens]");
          if (
            lens &&
            getComputedStyle(lens).opacity === "1" &&
            getComputedStyle(t).opacity === "0"
          ) {
            const canvas = lens.querySelector('canvas[data-glass-renderer="texture-canvas"]');
            const filter = getComputedStyle(lens).backdropFilter;
            if (!canvas || (filter && filter !== "none")) probe.missing++;
            if (canvas && first && canvas !== first) probe.swapped++;
            first ??= canvas;
            if (popup.hasAttribute("data-menu-morphing")) {
              if (popup.hasAttribute("data-open")) probe.opening++;
              else probe.closing++;
            }
          }
          probe.frame = requestAnimationFrame(sample);
        }
        sample();
        if (open) t.click();
      }, immediate);
      if (!immediate) await trigger.click();
      await direct();
      const top = await menu.evaluate((panel) => panel.getBoundingClientRect().top);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      const probe = await page.evaluate(() => {
        cancelAnimationFrame(window.motionProbe.frame);
        return window.motionProbe;
      });
      assert.ok(probe.opening > 0 && probe.closing > 0, JSON.stringify(probe));
      assert.equal(probe.missing, 0);
      assert.equal(probe.swapped, 0);
      assert.ok(Math.abs(probe.firstTop - top) < 1, JSON.stringify({ probe, top }));
    };
    await page.locator('canvas[data-lenso-backdrop="frames"]').waitFor({ state: "attached" });
    await checkMotion(true);
    await page.getByRole("button", { name: "深色外观" }).click();
    await page.getByRole("button", { name: "彩条", exact: true }).click();
    // A settled screenshot misses a blur-only morph or a renderer swap
    // on the last frame. Track the same sampled canvas through both legs.
    await trigger
      .locator('canvas[data-glass-renderer="texture-canvas"]')
      .waitFor({ state: "attached" });
    await checkMotion(false);
    await trigger.click();
    await direct();
    const counts = await page.evaluate(async () => {
      const c = document.querySelector("canvas[data-lenso-backdrop]");
      const gl = c.getContext("webgl2");
      const ctx = CanvasRenderingContext2D.prototype;
      const draw = ctx.drawImage,
        compose = gl.drawArraysInstanced;
      let copies = 0,
        presentations = 0;
      ctx.drawImage = function (...args) {
        if (args[0] === c) copies++;
        return draw.apply(this, args);
      };
      gl.drawArraysInstanced = function (...args) {
        presentations++;
        return compose.apply(this, args);
      };
      for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
      gl.drawArraysInstanced = compose;
      ctx.drawImage = draw;
      return { copies, presentations };
    });
    assert.equal(counts.copies, 0);
    assert.ok(counts.presentations > 0);
    // A regular popup never exercises fractional parent coverage or
    // the independent foreground of an overlapping child.
    const appearance = menu.getByRole("menuitem", { name: "外观" });
    await appearance.press("Enter");
    const child = page.getByRole("menuitem", { name: "浅色", exact: true });
    await child.waitFor();
    await page.waitForFunction(
      (c) => {
        const surface = c.closest('[data-lenso-slot="menu-surface"]');
        return Number(getComputedStyle(surface).scale) < 1 && !surface.getAnimations().length;
      },
      await face.elementHandle(),
    );
    await direct();
    // Parent presentation alone cannot detect an opaque native layer
    // covering the dark submenu. Check its own live, colored pixels.
    const subFace = page.locator(
      '[data-lenso-slot="menu-popup"][data-nested] > [data-lenso-slot="menu-surface"] canvas[data-glass-renderer="texture-canvas"]',
    );
    const checkFallback = async (output) => {
      const coverage = await output.evaluate(async (canvas) => {
        const lens = canvas.closest("[data-material-lens]");
        const source = document.querySelector("canvas[data-lenso-backdrop]");
        const opacity = source.style.opacity;
        const sample = async (value) => {
          source.style.opacity = value;
          await new Promise(requestAnimationFrame);
          return [lens.hasAttribute("data-copy"), lens.hasAttribute("data-material-paints")];
        };
        return [await sample("0.98"), await sample(opacity)];
      });
      assert.deepEqual(
        coverage,
        [
          [false, true],
          [true, false],
        ],
        "same-frame native fallback",
      );
    };
    await subFace.waitFor({ state: "visible" });
    await page.waitForFunction(
      (canvas) => {
        const lens = canvas.parentElement;
        if (!lens || lens.hasAttribute("data-material-paints")) return false;
        const pixels = canvas
          .getContext("2d")
          .getImageData(0, Math.floor(canvas.height / 2), canvas.width, 1).data;
        let low = 255,
          high = 0;
        // Contrast alone would miss a translucent optical pass. An owned
        // opaque scene must stay opaque through the center of the panel.
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 3] !== 255) return false;
          low = Math.min(low, pixels[i]);
          high = Math.max(high, pixels[i]);
        }
        return high - low > 20;
      },
      await subFace.elementHandle(),
    );
    // Correct pixels can still conceal a full native paint stack allocated
    // during transparent placement. Losing coverage must install it in time.
    if (engine === webkit) {
      assert.equal(await page.locator("[data-nested] [data-material-live-paints]").count(), 0);
      await checkFallback(subFace);
    }
    await page.keyboard.press("Escape");
    await child.waitFor({ state: "hidden" });
    await direct();
    // Selection closes both levels. The parent is semantically closed
    // but still visible while the child returns. Catch a local canvas
    // handoff during that interval, which Escape alone cannot exercise.
    await appearance.press("Enter");
    await child.waitFor();
    await direct();
    await face.evaluate((canvas) => {
      const ctx = canvas.getContext("2d");
      const draw = ctx.drawImage;
      window.parentCopies = 0;
      ctx.drawImage = function (...args) {
        if (canvas.closest("[data-menu-child-count][data-ending-style]")) window.parentCopies++;
        return draw.apply(this, args);
      };
    });
    await child.click();
    await menu.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => window.parentCopies), 0);
    await trigger.press("Enter");
    await direct();
    // A working lens can still leave a disconnected readout stuck on the
    // trigger or the previous output mode when scene telemetry is isolated.
    await page.getByText("主菜单 · GPU 直接合成", { exact: true }).waitFor();
    await page.getByText(/^[1-9]\d* FPS$/).waitFor();
    await menu.getByRole("menuitemradio", { name: "照片" }).click();
    await menu.waitFor({ state: "hidden" });
    assert.equal(
      await page.getByRole("button", { name: "照片", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await page.getByRole("button", { name: "暂停背景" }).click();
    await page.getByText("背景已暂停", { exact: true }).waitFor();
    await page.getByText(/^触发器 · /).waitFor();
    const sample = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        const c = document.querySelector("canvas[data-lenso-backdrop]"),
          gl = c.getContext("webgl2");
        const pixels = new Uint8Array(8 * 8 * 4);
        gl.readPixels(c.width / 2, c.height / 2, 8, 8, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return Array.from(pixels);
      });
    const background = await sample();
    await trigger.press("Enter");
    await direct();
    assert.notDeepEqual(await sample(), background);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    assert.deepEqual(await sample(), background);

    // A resting DOMRect cannot detect compositor-only overscroll. The live
    // glass must already be visible inside the fixed popup before first input.
    await page.setViewportSize({ width: 375, height: 620 });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await trigger.press("Enter");
    await menu.locator("[data-material-resting]").first().waitFor();
    await face.waitFor({ state: "visible" });
    await page.getByText("主菜单 · 实时纹理 · 独立输出", { exact: true }).waitFor();
    let local = await face.elementHandle();
    const pixels = () =>
      local.evaluateHandle(async (c) => {
        // Wait for the anchor and the optical pass, including the initial
        // handoff from the opening animation, before comparing pixels.
        for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
        return c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      });
    const initial = await pixels();
    const checkSample = async (label) => {
      const current = await pixels();
      // Allow a single channel rounding step on a repeated GPU readback.
      const same = await initial.evaluate(
        (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= 1),
        current,
      );
      await current.dispose();
      assert.ok(same, label);
      assert.ok(await local.isVisible());
    };
    // Stable texture pixels cannot expose an unused native paint stack,
    // or a transparent frame when the producer becomes unsampleable.
    if (engine === webkit) {
      assert.equal(await menu.locator("[data-material-local-paints]").count(), 0);
      await checkFallback(local);
      await checkSample("restored sample after native fallback");
    }
    // The synthetic scene test cannot catch producer resources from the
    // lost context being reused or disposed after the scene has recovered.
    const lossFallback = await local.evaluate(async (output) => {
      const lens = output.closest("[data-material-lens]");
      const source = document.querySelector("canvas[data-lenso-backdrop]");
      const ext = source.getContext("webgl2").getExtension("WEBGL_lose_context");
      if (!ext) return null;
      const event = (type) =>
        new Promise((resolve) => source.addEventListener(type, resolve, { once: true }));
      const lost = event("webglcontextlost");
      ext.loseContext();
      await lost;
      await new Promise(requestAnimationFrame);
      const fallback = !lens.hasAttribute("data-copy") && lens.hasAttribute("data-material-paints");
      const restored = event("webglcontextrestored");
      ext.restoreContext();
      await restored;
      return fallback;
    });
    if (lossFallback !== null) {
      if (engine === webkit) assert.ok(lossFallback, "native paint during context loss");
      await face.waitFor({ state: "visible" });
      // Loss invalidates the local output. Compare the replacement pixels
      // with the image captured before losing the context.
      await local.dispose();
      local = await face.elementHandle();
      await checkSample("paused menu after context restoration");
    }
    for (const top of [97, 0]) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: "instant" }), top);
      await page.waitForFunction((y) => window.scrollY === y, top);
      await checkSample(`paused sample at scrollY=${top}`);
    }
    // Keep momentum from the boundary wheel separate from the exact
    // scroll positions above. It can otherwise reverse the next scroll.
    await page.mouse.move(6, 300);
    await page.mouse.wheel(0, -97);
    await checkSample("boundary scroll");
    // A center probe misses leaked scratch pixels from the second atlas
    // row. Compare the entire paused producer while both panels are local.
    await page.evaluate(() => {
      const canvas = document.querySelector("canvas[data-lenso-backdrop]");
      const gl = canvas.getContext("webgl2");
      const { width, height } = canvas;
      const read = () => {
        const data = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const before = read();
      // Copy counts miss a scatter pass whose output no panel consumes.
      // In this paused local stack every scatter upload must be followed
      // by a finish pass with the same optical parameters.
      const upload = gl.uniform4fv;
      const pending = new Set();
      let redundant = 0;
      gl.uniform4fv = function (location, values, ...rest) {
        if (this.getParameter(this.FRAMEBUFFER_BINDING)) {
          if (pending.has(values)) redundant++;
          pending.add(values);
        } else pending.delete(values);
        return upload.call(this, location, values, ...rest);
      };
      window.finishScatter = () => {
        gl.uniform4fv = upload;
        return redundant + pending.size;
      };
      window.checkRestore = () => {
        const after = read();
        return before.every((v, i) => v === after[i]);
      };
    });
    await appearance.press("Enter");
    await child.waitFor();
    await subFace.waitFor({ state: "visible" });
    await page.waitForFunction((c) => {
      const surface = c.closest('[data-lenso-slot="menu-surface"]');
      return Number(getComputedStyle(surface).scale) < 1 && !surface.getAnimations().length;
    }, local);
    assert.equal(await page.evaluate(() => window.finishScatter()), 0, "unused local scatter");
    assert.ok(await page.evaluate(() => window.checkRestore()), "stack restore after local copies");
    await page.keyboard.press("Escape");
    await child.waitFor({ state: "hidden" });
    await initial.dispose();
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    // The direct path has no copies and paused pixels cannot detect two
    // presentations of the same live producer frame during a local morph.
    await page.getByRole("button", { name: "播放背景" }).click();
    await page.evaluate(() => {
      window.scrollTo({ top: 0, behavior: "instant" });
      const proto = CanvasRenderingContext2D.prototype;
      const draw = proto.drawImage;
      const source = document.querySelector("canvas[data-lenso-backdrop]");
      const snapshots = new WeakSet();
      const frames = new Map();
      const triggers = new Set();
      // Overlap alone misses a local trigger copy in the two placement
      // frames before the first panel transform.
      let placementCopies = 0;
      const sizes = new Map();
      const stale = [];
      // A mounted, correctly sized canvas can still have copied several
      // fully transparent poses or missed the first visible pose.
      const entry = { hidden: 0, visible: null, drawn: null };
      const nested = '[data-lenso-slot="menu-popup"][data-nested]';
      const observer = new MutationObserver((records) => {
        for (const { target } of records) {
          if (
            target.dataset.lensoSlot === "menu-surface" &&
            Number(target.style.getPropertyValue("--lg-menu-surface-opacity")) > 0 &&
            target.closest(nested)
          ) {
            entry.visible = document.timeline.currentTime;
            observer.disconnect();
            break;
          }
        }
      });
      observer.observe(document.body, { subtree: true, attributeFilter: ["style"] });
      // One GPU copy can still hide two layout reads, before and after the
      // popup transform. Count each lens separately during a stacked entry.
      const bounds = Element.prototype.getBoundingClientRect;
      const reads = new Map();
      Element.prototype.getBoundingClientRect = function () {
        if (
          this.hasAttribute("data-material-lens") &&
          this.closest('[data-menu-morphing],[data-menu-child-count],[data-menu-motion="stacked"]')
        ) {
          const t = document.timeline.currentTime;
          let samples = reads.get(this);
          if (!samples) reads.set(this, (samples = new Map()));
          samples.set(t, (samples.get(t) ?? 0) + 1);
        }
        return bounds.call(this);
      };
      proto.drawImage = function (...args) {
        if (args[0] === source && !this.canvas.isConnected) snapshots.add(this.canvas);
        const fromScene = args[0] === source || snapshots.has(args[0]);
        const trigger = fromScene && this.canvas.closest('[data-lenso-slot="menu-trigger"]');
        if (trigger) {
          triggers.add(document.timeline.currentTime);
          if (
            trigger.nextElementSibling?.matches(
              "[data-open]:popover-open:not([data-menu-morphing])",
            )
          )
            placementCopies++;
        }
        // A single copy per frame can still be clipped if the output kept
        // the previous pose's dimensions until after the atlas handoff.
        if (fromScene && this.canvas.closest("[data-material-lens]")) {
          if (this.canvas.closest(nested)) {
            const surface = this.canvas.closest('[data-lenso-slot="menu-surface"]');
            if (surface.style.getPropertyValue("--lg-menu-surface-opacity") === "0") entry.hidden++;
            entry.drawn ??= document.timeline.currentTime;
          }
          const { width, height } = this.canvas;
          let seen = sizes.get(this.canvas);
          if (!seen) sizes.set(this.canvas, (seen = new Set()));
          seen.add(`${width}x${height}`);
          if (width !== args[7] || height !== args[8])
            stale.push([width, height, args[7], args[8]]);
        }
        if (fromScene && this.canvas.closest("[data-menu-morphing]")) {
          const t = document.timeline.currentTime;
          frames.set(t, (frames.get(t) ?? 0) + 1);
        }
        return draw.apply(this, args);
      };
      window.finishCopies = (stop) => {
        if (stop) proto.drawImage = draw;
        const result = {
          entry,
          placementCopies,
          overlap: [...frames.keys()].some((stamp) => triggers.has(stamp)),
          copies: [...frames.values()],
          resized: [...sizes.values()].some((seen) => seen.size > 1),
          stale: stale.splice(0),
        };
        sizes.clear();
        return result;
      };
      window.finishReads = (stop) => {
        if (stop) Element.prototype.getBoundingClientRect = bounds;
        const samples = [...reads.values()].flatMap((m) => [...m.values()]);
        reads.clear();
        return samples;
      };
    });
    await trigger.press("Enter");
    await menu.locator("[data-material-resting]").first().waitFor();
    const checkSizes = async (stop) => {
      const result = await page.evaluate((last) => window.finishCopies(last), stop);
      assert.ok(result.resized, "expected resizing local glass");
      assert.deepEqual(result.stale, [], "stale glass output dimensions");
      if (stop) {
        assert.equal(result.entry.hidden, 0, "transparent submenu copies");
        assert.notEqual(result.entry.visible, null);
        assert.equal(result.entry.drawn, result.entry.visible, "first visible submenu frame");
      }
      if (!stop) {
        assert.ok(!result.overlap, "trigger copied alongside opening panel");
        assert.equal(
          result.placementCopies,
          0,
          "trigger switched to local output during placement",
        );
      }
      return result.copies;
    };
    const copies = await checkSizes(false);
    assert.ok(copies.length >= 2, "expected live local morph frames");
    assert.ok(copies.filter((n) => n === 1).length > copies.length / 2, JSON.stringify(copies));
    const checkReads = async (stop) => {
      const counts = await page.evaluate((last) => window.finishReads(last), stop);
      assert.ok(counts.length >= 2, "expected live lens measurements");
      assert.ok(counts.filter((n) => n === 1).length > counts.length / 2, JSON.stringify(counts));
    };
    await checkReads(false);
    await appearance.press("Enter");
    await subFace.waitFor({ state: "visible" });
    await page.waitForFunction(
      (c) => {
        const surface = c.closest('[data-lenso-slot="menu-surface"]');
        return (
          !surface.style.transform &&
          surface.style.getPropertyValue("--lg-menu-surface-opacity") === "1"
        );
      },
      await subFace.elementHandle(),
    );
    await checkReads(true);
    await checkSizes(true);
    await page.keyboard.press("Escape");
    await child.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    // A visible canvas cannot distinguish the scatter atlas from the
    // fallback. Compare the same frozen frame with half floats disabled,
    // including the corners and both sides of the stacked tile boundary.
    await page.addInitScript(() => {
      const proto = WebGL2RenderingContext.prototype;
      const uniform = proto.uniform1f,
        extension = proto.getExtension,
        storage = proto.texStorage2D;
      window.broadTextures = 0;
      proto.uniform1f = function (location, value) {
        return uniform.call(
          this,
          location,
          this.canvas.hasAttribute("data-lenso-backdrop") ? 0.46 : value,
        );
      };
      proto.getExtension = function (name) {
        if (location.hash === "#full" && name.startsWith("EXT_color_buffer")) return null;
        return extension.call(this, name);
      };
      proto.texStorage2D = function (...args) {
        if (args[2] === this.RGBA16F) window.broadTextures++;
        return storage.apply(this, args);
      };
    });
    const sampleTile = (canvas) => {
      const ctx = canvas.getContext("2d");
      return [1, Math.floor(canvas.height / 2), canvas.height - 2].flatMap((y) =>
        Array.from(ctx.getImageData(0, y, canvas.width, 1).data),
      );
    };
    const sampleStack = async () => [
      ...(await face.evaluate(sampleTile)),
      ...(await subFace.evaluate(sampleTile)),
    ];
    const stack = async (full) => {
      await page.goto(
        base + "/cn/glass-lab?gpu=menu" + (full ? "&fallback=1#full" : "&fallback=0"),
        { waitUntil: "domcontentloaded" },
      );
      await trigger.waitFor();
      await trigger.press("Enter");
      await menu.locator("[data-material-resting]").first().waitFor();
      await appearance.press("Enter");
      await subFace.waitFor({ state: "visible" });
      // The child timeline can continue after the parent's CSS animation.
      // Sample only once both optical rectangles have stopped moving.
      await page.waitForFunction(
        ([parent, child]) => {
          const pose = [parent, child]
            .map((c) => {
              const r = c.getBoundingClientRect();
              return [r.x, r.y, r.width, r.height, c.width, c.height].join();
            })
            .join();
          window.stableFrames = pose === window.previousPose ? window.stableFrames + 1 : 0;
          window.previousPose = pose;
          return window.stableFrames >= 4;
        },
        [await face.elementHandle(), await subFace.elementHandle()],
      );
      return {
        tex: await page.evaluate(() => window.broadTextures),
        pixels: await sampleStack(),
      };
    };
    const shared = await stack(false);
    // Allocation failure happens before the first frame. It cannot detect a
    // mid-frame error after a warmed scatter pass has already touched a tile.
    const recovered = await page.evaluate(
      async ([parent, child]) => {
        const c = document.querySelector("canvas[data-lenso-backdrop]");
        const gl = c.getContext("webgl2");
        const mip = gl.generateMipmap;
        const check = gl.getError;
        let generations = 0;
        let injected = false;
        let retried = false;
        gl.generateMipmap = function (target) {
          generations++;
          return mip.call(this, target);
        };
        gl.getError = function () {
          const status = check.call(this);
          if (generations === 1 && !injected && status === this.NO_ERROR) {
            injected = true;
            queueMicrotask(() => {
              retried = generations >= 2;
            });
            return this.INVALID_OPERATION;
          }
          return status;
        };
        try {
          for (let i = 0; i < 8 && !injected; i++) await new Promise(requestAnimationFrame);
          return {
            injected,
            retried,
            visible: [parent, child].every(
              (tile) => tile.isConnected && tile.style.visibility !== "hidden",
            ),
          };
        } finally {
          gl.generateMipmap = mip;
          gl.getError = check;
        }
      },
      [await face.elementHandle(), await subFace.elementHandle()],
    );
    assert.ok(
      recovered.injected && recovered.retried && recovered.visible,
      JSON.stringify(recovered),
    );
    const retriedPixels = await sampleStack();
    const full = await stack(true);
    assert.deepEqual(retriedPixels, full.pixels, "failed batch did not repaint both local tiles");
    assert.equal(shared.tex, 1);
    assert.equal(full.tex, 0);
    assert.equal(shared.pixels.length, full.pixels.length);
    assert.ok(
      shared.pixels.every((v, i) => Math.abs(v - full.pixels[i]) <= 1),
      "scatter output diverged",
    );
    // A restored producer alone cannot detect stale tiles in the intermediate
    // iOS snapshot. Follow both panels through one copy and a failed retry.
    // At DPR 2 the pair cannot fit side by side, so even a row-only packer
    // passes. Give the producer room for either arrangement.
    await page.setViewportSize({ width: 402, height: 778 });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgent", { value: "iPhone" });
      Object.defineProperty(window, "devicePixelRatio", { value: 3 });
      // A stacked-only test misses a resize that bypasses the snapshot
      // while there is still just one panel.
      const proto = CanvasRenderingContext2D.prototype;
      const draw = proto.drawImage;
      // Pixel equality cannot detect a second clear of a fresh bitmap.
      const clear = proto.clearRect;
      const cleared = new WeakSet();
      proto.clearRect = function (...args) {
        cleared.add(this.canvas);
        return clear.apply(this, args);
      };
      const snapshots = new WeakSet();
      proto.drawImage = function (input, ...rest) {
        if (
          input === document.querySelector("canvas[data-lenso-backdrop]") &&
          !this.canvas.isConnected
        ) {
          window.firstSnapshotCleared ??= cleared.has(this.canvas);
          snapshots.add(this.canvas);
        }
        if (
          snapshots.has(input) &&
          this.canvas.closest("[data-menu-morphing]") &&
          document.querySelectorAll('[role="menu"]').length === 1
        ) {
          window.stagedSingle = true;
          proto.clearRect = clear;
          proto.drawImage = draw;
        }
        return draw.call(this, input, ...rest);
      };
    });
    const packed = await stack(false);
    assert.equal(
      await page.evaluate(() => window.firstSnapshotCleared),
      false,
      "fresh snapshot clear",
    );
    assert.ok(await page.evaluate(() => window.stagedSingle), "single-panel snapshot");
    const result = await page.evaluate(
      async ([parent, child]) => {
        const source = document.querySelector("canvas[data-lenso-backdrop]");
        const proto = CanvasRenderingContext2D.prototype;
        const draw = proto.drawImage;
        let snapshot, failureFrame, crop;
        const across = parent.width + child.width;
        const taller = Math.max(parent.height, child.height);
        let copies = 0;
        const staged = new Set();
        const direct = new Set();
        proto.drawImage = function (input, ...rest) {
          if (input === source && !this.canvas.isConnected) {
            snapshot = this.canvas;
            if (!copies) crop = [rest[2], rest[3], snapshot.width * snapshot.height];
            if (++copies === 2) {
              failureFrame = document.timeline.currentTime;
              throw Error("Snapshot unavailable");
            }
          }
          if (this.canvas === parent || this.canvas === child) {
            if (input === snapshot) staged.add(this.canvas);
            if (input === source && document.timeline.currentTime === failureFrame)
              direct.add(this.canvas);
          }
          return draw.call(this, input, ...rest);
        };
        try {
          for (let i = 0; i < 12 && direct.size < 2; i++) await new Promise(requestAnimationFrame);
          return {
            fallback: [copies, staged.size, direct.size, snapshot?.width],
            bothFit: across <= source.width && parent.height + child.height <= source.height,
            vertical: [Math.max(parent.width, child.width), parent.height + child.height],
            acrossPixels: across * taller,
            acrossCapacity: Math.ceil(across / 256) * Math.ceil(taller / 256) * 256 * 256,
            crop,
          };
        } finally {
          proto.drawImage = draw;
        }
      },
      [await face.elementHandle(), await subFace.elementHandle()],
    );
    assert.deepEqual(result.fallback, [2, 2, 2, 0], "stacked snapshot fallback");
    assert.ok(result.bothFit, "both arrangements must fit the producer");
    assert.deepEqual(result.crop.slice(0, 2), result.vertical);
    assert.ok(result.crop[0] * result.crop[1] < result.acrossPixels, "avoid copying row padding");
    assert.ok(
      result.crop[2] <= result.acrossCapacity,
      "discard excess width when growing vertically",
    );
    assert.deepEqual(await sampleStack(), packed.pixels, "snapshot changed glass pixels");
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "owned composition, cache reuse, overlap, fallback, resize, lifetime and menu passed",
    );
  } finally {
    await browser.close();
  }
}
