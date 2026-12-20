// Replay count variants from each archived production fixture. Rewrite only
// the fixture's array length before mount. Never change renderer code or A/B.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { startStaticServer } from "../../test/static-server.mjs";
import { gpuProbe } from "./gpu.mjs";
const gpu = process.env.GPU_TIMER === "1";
const desktop = process.env.DESKTOP === "1";
const [out, ...sites] = process.argv.slice(2);
await mkdir(out, { recursive: true });
for (const count of [3, 5, 10])
  for (const index of [0, 1, 1, 0]) {
    const server = await startStaticServer(sites[index]);
    const browser = await chromium.launch({ headless: false });
    try {
      const p = await browser.newPage({
        viewport: desktop ? { width: 1280, height: 850 } : { width: 390, height: 844 },
        deviceScaleFactor: desktop ? 2 : 3,
        hasTouch: !desktop,
        isMobile: !desktop,
      });
      const cdp = await browser.newBrowserCDPSession();
      const env = (await cdp.send("SystemInfo.getInfo")).gpu.devices;
      await p.route("**/assets/index-*.js", async (route) => {
        const res = await route.fetch();
        const code = await res.text();
        const pattern = /Array\.from\(\{length:10\}(?=,[^;]{0,90}?"data-cell")/g;
        if ([...code.matchAll(pattern)].length !== 1) throw Error("Unexpected fixture");
        await route.fulfill({
          contentType: "text/javascript",
          body: code.replace(pattern, "Array.from({length:" + count + "}"),
        });
      });
      if (gpu) await p.addInitScript(gpuProbe);
      await p.goto(server.base + "/");
      await p.waitForFunction((n) => window.workload?.audit().fused === n, count);
      await p.waitForTimeout(800);
      const name = count + "-" + (index ? "B" : "A") + "-" + Date.now();
      const ended = gpu ? null : new Promise((done) => cdp.once("Tracing.tracingComplete", done));
      if (gpu) await p.evaluate(() => window.startGpu());
      else
        await cdp.send("Tracing.start", {
          categories: "benchmark,viz,disabled-by-default-devtools.timeline.frame",
          transferMode: "ReturnAsStream",
        });
      const result = await p.evaluate(async () => {
        const cell = document.querySelector('[data-cell="2"]');
        const frames = [];
        const before = window.workload.audit();
        for (let i = 0; i <= 96; i++) {
          await new Promise(requestAnimationFrame);
          const y = (54 * (1 - Math.cos((4 * Math.PI * i) / 96))) / 2;
          cell.style.transform = "translateY(" + y + "px)";
          frames.push([performance.now(), y]);
        }
        return { before, after: window.workload.audit(), frames, issues: window.issues };
      });
      let events = [],
        timing;
      if (ended) {
        await cdp.send("Tracing.end");
        let pending;
        const { stream } = await ended;
        let raw = "";
        do {
          pending = await cdp.send("IO.read", { handle: stream });
          raw += pending.data;
        } while (!pending.eof);
        await cdp.send("IO.close", { handle: stream });
        events = JSON.parse(raw).traceEvents.filter((e) =>
          ["Display::FrameDisplayed", "BeginFrame", "DroppedFrame"].includes(e.name),
        );
      } else {
        timing = await p.evaluate(() => window.endGpu());
        if (
          !timing.rows.length ||
          timing.stats.some(([issued, ready, disjoint]) => issued !== ready || disjoint)
        )
          throw Error("Incomplete WebGL timing");
      }
      await p.screenshot({ path: out + "/" + name + ".png" });
      await writeFile(
        out + "/" + name + ".json",
        JSON.stringify({ env, count, index, desktop, events, timing, ...result }),
      );
      console.log(name, result.before.fused, result.after.fused, events.length);
    } finally {
      await browser.close();
      await server.close();
    }
  }
