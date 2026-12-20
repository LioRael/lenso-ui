// Production page probes. Keep readback separate from timed input.
import { gpuProbe } from "./gpu.mjs";
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
const [mode, out, rounds, ...sites] = process.argv.slice(2);
const mobile = mode.includes("mobile");
await mkdir(out, { recursive: true });
for (let round = 0; round < Number(rounds); round++) {
  const order = Array.from(sites.keys());
  if (round % 2) order.reverse();
  for (const index of order) {
    const name = mode + "-" + round + "-" + (index ? "B" : "A");
    const file = out + "/" + name;
    const server = await startStaticServer(sites[index]);
    const engine = mode.includes("webkit") ? webkit : chromium;
    const browser = await engine.launch({ headless: engine !== chromium });
    const log = { name, load: loadavg(), browser: browser.version(), errors: [] };
    try {
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 850 },
        deviceScaleFactor: mobile ? 3 : 2,
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.on("pageerror", (e) => log.errors.push(e.message));
      const session = engine === chromium ? await page.context().newCDPSession(page) : null;
      const system = session ? await browser.newBrowserCDPSession() : null;
      await session?.send("Performance.enable");
      log.gpu = (await system?.send("SystemInfo.getInfo"))?.gpu.devices;
      if (process.env.GPU_TIMER) await page.addInitScript(gpuProbe);
      await page.addInitScript(() => {
        const records = (window.traces = {
          frames: [],
          draws: [],
          events: [],
          uploads: [],
          poses: [],
          text: [],
          timelines: [],
        });
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
          records.text.push(performance.now());
          return fill.apply(this, args);
        };
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (...args) {
          const result = draw.apply(this, args);
          if (this.canvas.dataset.glassRenderer)
            records.draws.push([
              performance.now(),
              scrollY,
              this.canvas.width,
              this.canvas.height,
              this.canvas.dataset.glassBackend,
            ]);
          return result;
        };
        if (window.WebGL2RenderingContext)
          for (const key of ["texImage2D", "texSubImage2D"]) {
            const gl = WebGL2RenderingContext.prototype,
              fn = gl[key];
            gl[key] = function (...args) {
              const c = args.at(-1);
              if (c instanceof HTMLCanvasElement)
                records.uploads.push([performance.now(), scrollY, c.width, c.height]);
              return fn.apply(this, args);
            };
          }
        for (const name of ["pointerdown", "pointermove", "pointerup", "scroll"])
          addEventListener(
            name,
            (e) => records.events.push([name, performance.now(), scrollY, e.clientX, e.clientY]),
            true,
          );
        window.sample = (phase, check) => {
          if (!check) window.startGpu?.();
          let active = true;
          const frame = () => {
            if (!active) return;
            records.frames.push([phase, performance.now(), scrollY]);
            if (check) {
              const n = document.querySelector('[aria-label="拖动收藏按钮"]'),
                root = n.parentElement;
              const edge = root.querySelector("[data-lenso-glass-outline]"),
                f = root.querySelector("[data-lenso-glass-fusion]");
              const box = n.getBoundingClientRect(),
                r = edge?.getBoundingClientRect();
              let peak = null;
              if (r?.width && edge.width && edge.height) {
                const ctx = edge.getContext("2d");
                const x = Math.floor(((box.x + box.width / 2 - r.x) * edge.width) / r.width);
                if (ctx && x >= 0 && x < edge.width) {
                  const data = ctx.getImageData(x, 0, 1, edge.height).data;
                  let max = 0;
                  for (let i = 0; i < data.length; i += 4) {
                    const y = r.y + ((i / 4 + 0.5) * r.height) / edge.height - box.y;
                    if (Math.abs(y) < 16 && data[i + 3] > max) {
                      max = data[i + 3];
                      peak = y;
                    }
                  }
                }
              }
              records.poses.push({
                phase,
                t: performance.now(),
                box: box.toJSON(),
                plane: f?.getBoundingClientRect().toJSON(),
                edge: r?.toJSON(),
                others: [...root.querySelectorAll("[data-lenso-glass-fused]")]
                  .filter((x) => x !== n)
                  .map((x) => x.getBoundingClientRect().toJSON()),
                renderer: f?.querySelector("canvas[data-glass-renderer]")?.dataset.glassRenderer,
                peak,
                mode: f?.dataset.lensoFusionContourCompute,
                fused: n.hasAttribute("data-lenso-glass-fused"),
              });
            }
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
          window.stopSample = () => {
            active = false;
          };
        };
      });
      const measure = async (phase, action, check = false) => {
        const cpu = async () => ({
          metrics: (await session?.send("Performance.getMetrics"))?.metrics,
          processes: (await system?.send("SystemInfo.getProcessInfo"))?.processInfo,
        });
        const trace =
          !!session && process.env.TRACE && ["scroll", "reverse", "drag"].includes(phase);
        if (trace) {
          await session.send("Profiler.enable");
          await session.send("Profiler.start");
          await system.send("Tracing.start", {
            categories:
              "benchmark,cc,viz,devtools.timeline,disabled-by-default-devtools.timeline.frame,blink.user_timing",
            transferMode: "ReturnAsStream",
          });
        }
        if (process.env.ALLOC && session)
          await session.send("HeapProfiler.startSampling", {
            samplingInterval: 16384,
            includeObjectsCollectedByMajorGC: true,
            includeObjectsCollectedByMinorGC: true,
          });
        const before = await cpu();
        await page.evaluate(([phase, check]) => window.sample(phase, check), [phase, check]);
        await action();
        await page.evaluate(() => window.stopSample());
        log[phase] = { before, after: await cpu() };
        if (process.env.GPU_TIMER) log[phase].gpu = await page.evaluate(() => window.endGpu?.());
        if (process.env.ALLOC && session)
          await writeFile(
            file + "-" + phase + ".heapprofile",
            JSON.stringify((await session.send("HeapProfiler.stopSampling")).profile),
          );
        if (phase !== "drag" && phase !== "visual")
          await page.evaluate(() =>
            window.traces.timelines.push([
              scrollY,
              document
                .getAnimations()
                .filter((a) => a.timeline?.constructor.name === "ScrollTimeline")
                .map((a) => [
                  String(a.currentTime),
                  getComputedStyle(a.effect.target).backdropFilter,
                ]),
            ]),
          );

        if (trace) {
          const traceDone = new Promise((r) => system.once("Tracing.tracingComplete", r));
          await system.send("Tracing.end");
          const { profile } = await session.send("Profiler.stop");
          await writeFile(file + "-" + phase + ".cpuprofile", JSON.stringify(profile));
          const { stream } = await traceDone;
          let data = "";
          for (;;) {
            const part = await system.send("IO.read", { handle: stream });
            data += part.data;
            if (part.eof) break;
          }
          await system.send("IO.close", { handle: stream });
          await writeFile(file + "-" + phase + ".trace", data);
        }
      };
      await page.goto(server.base + "/cn", { waitUntil: "domcontentloaded" });
      // Hold the pointer over moving content so boundary events are reproducible.
      if (!mobile) await page.mouse.move(436, 414);
      await page.waitForTimeout(2000);
      log.navigation = await page
        .locator("canvas[data-glass-renderer]")
        .evaluateAll((nodes) =>
          nodes.map((n) => [
            n.dataset.glassBackend,
            n.width,
            n.height,
            n.getBoundingClientRect().top,
          ]),
        );
      await measure("idle", () => page.waitForTimeout(600));
      for (const [phase, ys] of [
        ["scroll", Array.from({ length: 48 }, (_, i) => i * 16)],
        ["reverse", [940, 1110, 880, 620, 400, 170, 70, 360, 860, 500, 260, 0]],
      ]) {
        await measure(phase, () =>
          page.evaluate(async (ys) => {
            for (const y of ys)
              await new Promise((resolve) =>
                requestAnimationFrame(() => {
                  scrollTo(0, y);
                  resolve();
                }),
              );
            await new Promise((r) => setTimeout(r, 250));
          }, ys),
        );
      }
      log.home = await page.evaluate(() => window.traces);
      await page.screenshot({ path: file + "-home.png" });
      await page.goto(server.base + "/cn/glass-lab", { waitUntil: "domcontentloaded" });
      const item = page.getByRole("button", { name: "拖动收藏按钮" });
      await item.waitFor();
      await page.waitForTimeout(1400);
      const separate = page.getByRole("button", { name: "分开", exact: true });
      if (await separate.count()) await separate.first().click();
      await item.scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      const box = await item.boundingBox(),
        x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      log.start = box;
      for (const check of [false, true]) {
        const phase = check ? "visual" : "drag";
        await page.mouse.move(x, y);
        await measure(
          phase,
          async () => {
            await page.mouse.down();
            await page.waitForTimeout(100);
            for (const [dx, dy] of [
              [-84, 0],
              [-45, 44],
              [50, 80],
              [95, 0],
              [0, -82],
              [-80, 0],
              [94, 0],
            ]) {
              await page.mouse.move(x + dx, y + dy, { steps: 4 });
            }
            await page.mouse.up();
            if (check) await page.screenshot({ path: file + "-release.png" });
            await page.waitForTimeout(650);
          },
          check,
        );
        if (!check) {
          const at = await item.boundingBox();
          await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
          await page.mouse.down();
          await page.mouse.move(x, y, { steps: 6 });
          await page.mouse.up();
          await page.waitForTimeout(500);
        }
      }
      await page.screenshot({ path: file + "-rest.png" });
      log.lab = await page.evaluate(() => window.traces);
      log.end = await item.boundingBox();
      log.loadEnd = loadavg();
      await writeFile(file + ".json", JSON.stringify(log), { flag: "wx" });
      console.log(
        name,
        log.navigation,
        log.home.frames.length,
        log.home.draws.length,
        log.start,
        log.end,
        log.lab.poses.length,
        log.errors,
      );
    } finally {
      await browser.close();
      await server.close();
    }
  }
}
