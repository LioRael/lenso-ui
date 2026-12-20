import { chromium, webkit } from "playwright";
import { createServer } from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, extname } from "node:path";
import { execFile } from "node:child_process";
const [site, file, mode] = process.argv.slice(2);
let done;
const result = new Promise((resolve) => (done = resolve));
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (req.method === "POST" && path === "/report") {
    let body = "";
    for await (const part of req) {
      body += part;
      if (body.length > 4e6) throw Error("Oversize");
    }
    res.end("ok");
    done(JSON.parse(body));
    return;
  }
  try {
    const name = path === "/" ? "/index.html" : path;
    if (!/^\/(index.html|stripes.mp4|assets\/[A-Za-z0-9._-]+)$/.test(name)) throw Error();
    const data = await readFile(resolve(site, "." + name));
    const type = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".mp4": "video/mp4",
    }[extname(name)];
    const range = req.headers.range?.match(/bytes=(\d+)-(\d*)/);
    if (range) {
      const start = +range[1],
        end = range[2] ? Math.min(data.length - 1, +range[2]) : data.length - 1;
      res.writeHead(206, {
        "accept-ranges": "bytes",
        "content-type": type,
        "content-range": `bytes ${start}-${end}/${data.length}`,
        "content-length": end - start + 1,
      });
      res.end(data.subarray(start, end + 1));
    } else {
      res.writeHead(200, {
        "accept-ranges": "bytes",
        "content-type": type,
        "content-length": data.length,
      });
      res.end(data);
    }
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = "http://127.0.0.1:" + server.address().port + "/?report";
console.log(url);
let browser, timer;
try {
  if (mode === "safari") execFile("open", ["-a", "Safari", url]);
  else if (mode === "ios") execFile("xcrun", ["simctl", "openurl", process.env.SIM, url]);
  else {
    browser = await (mode === "webkit" ? webkit : chromium).launch({ headless: mode === "webkit" });
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    page.on("pageerror", (e) => console.error(e.message));
    await page.goto(url);
  }
  const data = await Promise.race([
    result,
    new Promise(
      (_, reject) => (timer = setTimeout(() => reject(Error("Report timed out")), 240000)),
    ),
  ]);
  await writeFile(file, JSON.stringify(data), { flag: "wx" });
  console.log(data.browser, data.issues);
  for (const r of data.results)
    console.log(
      r.kind,
      r.marked,
      r.before?.backend,
      r.before?.copy,
      r.before?.opaque,
      r.before?.hash !== r.moved?.hash,
      r.flat && r.flat?.hash !== r.moved?.hash,
      r.chosen,
      r.left,
      r.error,
    );
} finally {
  clearTimeout(timer);
  await browser?.close();
  server.closeAllConnections();
  server.close();
}
