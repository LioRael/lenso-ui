import { verify } from "./verify.mjs";
import { measureInput, profileMount } from "./input.mjs";
import { chromium, webkit } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { resolve, join, extname } from "node:path";
import { execFileSync } from "node:child_process";
import { loadavg, platform, release, cpus } from "node:os";
import { randomUUID } from "node:crypto";
const [mode, out, rounds, ...variants] = process.argv.slice(2);
if (!variants.length || !Number.isInteger(+rounds) || +rounds < 1)
  throw Error("run.mjs <mode> <fresh-output> <rounds> <build-A> [build-B]");
await mkdir(out, { recursive: true });
async function measure(dir, id) {
  const key = "/" + randomUUID() + "/";
  const meta = {
    id,
    mode,
    dir,
    date: new Date().toISOString(),
    load: loadavg(),
    os: platform(),
    release: release(),
    cpu: cpus()[0]?.model,
  };
  let done;
  const report = new Promise((r) => (done = r));
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, "http://localhost").pathname;
      if (path === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (!path.startsWith(key)) throw Error();
      const file = path.slice(key.length) || "index.html";
      if ((file === "report" || file === "checkpoint") && req.method === "POST") {
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 5000000) throw Error();
        }
        if (file === "checkpoint") console.log(id, body);
        else done(JSON.parse(body));
        res.end("ok");
        return;
      }
      if (!/^(index\.html|assets\/[\w.-]+)$/.test(file)) throw Error();
      const content = await readFile(resolve(dir, file));
      res.writeHead(200, {
        "cache-control": "no-store",
        "content-type":
          { ".js": "text/javascript", ".html": "text/html", ".css": "text/css" }[extname(file)] ??
          "application/octet-stream",
      });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const url = "http://127.0.0.1:" + port + key + "?run&report";
  let browser,
    timer,
    reverse = false;
  const filename = join(out, id);
  try {
    if (mode === "safari") {
      execFileSync("open", ["-a", "Safari", url]);
    } else if (mode === "ios-sim") {
      execFileSync("xcrun", ["simctl", "openurl", process.env.SIM, "" + url]);
    } else if (mode === "android") {
      const adb = (...args) => execFileSync("adb", ["-s", process.env.ANDROID_SERIAL, ...args]);
      adb("reverse", "tcp:" + port, "tcp:" + port);
      reverse = true;
      adb(
        "shell",
        "am",
        "start",
        "-a",
        "android.intent.action.VIEW",
        "-d",
        url.replace("&", "\\&"),
        "com.android.chrome",
      );
    } else {
      const engine = mode.includes("webkit") ? webkit : chromium;
      browser = await engine.launch({ headless: process.env.HEADED !== "1" });
      meta.version = browser.version();
      meta.headless = process.env.HEADED !== "1";
      const mobile = mode.includes("mobile");
      const page = await browser.newPage({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
        deviceScaleFactor: mobile ? 3 : 2,
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.on("pageerror", (e) => console.error(e.message));
      page.on("console", (m) => {
        if (m.type() === "error") console.error(m.text().slice(0, 250));
      });
      let session, system;
      if (engine === chromium) {
        session = await page.context().newCDPSession(page);
        system = await browser.newBrowserCDPSession();
        meta.processStart = (await system.send("SystemInfo.getProcessInfo")).processInfo;
        const { gpu } = await system.send("SystemInfo.getInfo");
        meta.graphics = { devices: gpu.devices, features: gpu.featureStatus };
        await session.send("Performance.enable");
        meta.before = await session.send("Performance.getMetrics");
      }
      if (process.env.VERIFY) {
        const records = await verify(page, url, filename);
        await writeFile(filename + ".verify.json", JSON.stringify(records, null, 2), {
          flag: "wx",
        });
        console.table(
          records.map(({ label, answers, used, sent, workers, terminated, closed, tiles }) => ({
            label,
            ...answers,
            used,
            sent,
            workers,
            terminated,
            closed,
            tiles: tiles.length,
          })),
        );
        const end = records.at(-1);
        if (
          records.some((r) => r.issues.length) ||
          end.workers !== end.terminated ||
          end.closed !== (end.answers.gpu ?? 0) + (end.answers["2d"] ?? 0) ||
          end.canvases
        )
          throw Error("Resource cleanup failed");
        if (
          process.env.REQUIRE_GPU &&
          (!end.answers.gpu ||
            !end.used ||
            records.find((r) => r.label === "settled").tiles.length !== 4)
        )
          throw Error("Expected GPU paint, raster reuse and remounted fusion");
        return;
      }
      if (process.env.INPUT_ONLY) {
        const input = await measureInput(page, url, mobile, filename);
        await writeFile(filename + ".input.json", JSON.stringify(input, null, 2), { flag: "wx" });
        return;
      }
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
      if (process.env.PROBE) {
        await page.waitForTimeout(1500);
        console.log(
          await page.evaluate(() => [
            window.workload?.audit(),
            document.body.innerText.slice(0, 200),
            window.issues,
            window.result?.error,
          ]),
        );
        await page.screenshot({ path: filename + ".png" });
      }
      await page.waitForFunction(() => window.result, undefined, { timeout: 480000 });
      if (session) {
        meta.after = await session.send("Performance.getMetrics");
        meta.processEnd = (await system.send("SystemInfo.getProcessInfo")).processInfo;
        await session.send("HeapProfiler.collectGarbage");
        meta.collected = await session.send("Performance.getMetrics");
      }
      if (process.env.INPUT) {
        try {
          meta.input = await measureInput(page, url, mobile, filename);
          if (session) meta.profile = await profileMount(page, session, filename);
        } catch (error) {
          await page.screenshot({ path: filename + "-error.png" }).catch(() => {});
          meta.input = {
            issues: [String(error)],
            events: await page.evaluate(() => window.inputEvents).catch(() => []),
          };
        }
      }
    }
    const result = await Promise.race([
      report,
      new Promise(
        (_, reject) => (timer = setTimeout(() => reject(Error("Missing report")), 480000)),
      ),
    ]);
    meta.loadEnd = loadavg();
    await writeFile(filename + ".json", JSON.stringify({ meta, result }, null, 2), { flag: "wx" });
    console.log(
      id,
      result.error,
      result.issues,
      result.phases.map((p) => [p.name, p.samples.length, p.tiles.length, p.fused]),
    );
    if (
      result.error ||
      result.issues.length ||
      meta.input?.issues.length ||
      result.visibility.length ||
      result.phases.length !== 9
    )
      throw Error("Invalid run: " + id);
  } finally {
    clearTimeout(timer);
    await browser?.close();
    server.close();
    if (reverse)
      execFileSync("adb", ["-s", process.env.ANDROID_SERIAL, "reverse", "--remove", "tcp:" + port]);
  }
}
for (let i = 0; i < Number(rounds); i++) {
  const order = Array.from(variants.keys());
  if (i % 2) order.reverse();
  for (const index of order)
    await measure(variants[index], mode + "-" + i + "-" + String.fromCharCode(65 + index));
}
