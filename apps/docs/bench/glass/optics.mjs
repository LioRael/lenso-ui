// The scrolling workload cannot isolate the profile from changing layout,
// text antialiasing or background animation. Compare the same source pixels.
import { chromium } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const [site, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const server = await startStaticServer(site);
try {
  const browser = await chromium.launch({
    channel: "chromium",
    headless: process.env.HEADED !== "1",
  });
  try {
    const results = [];
    for (const [path, expected] of [
      ["default", process.env.GLASS_BACKEND],
      ["explicit", process.env.GLASS_BACKEND],
      ["unavailable", "webgl"],
      ["rejected", "css"],
      ["native", "css"],
    ]) {
      const page = await browser.newPage({
        viewport: { width: 400, height: 320 },
        deviceScaleFactor: 1,
      });
      const errors = [];
      // A GPU canvas cannot tell whether both renderer chunks were fetched.
      const stages = new Set();
      page.on("request", (request) => {
        const match = /\/scene-(webgl|webgpu)-[^/]+\.js$/.exec(new URL(request.url()).pathname);
        if (match) stages.add(match[1]);
      });
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript((mode) => {
        if (mode === "rejected" && navigator.gpu)
          GPU.prototype.requestAdapter = async () => {
            window.rejected = true;
            return null;
          };
        if (mode === "native" || mode === "unavailable")
          Object.defineProperty(navigator, "gpu", { value: undefined });
        if (mode === "native") {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
            if (kind === "webgl2") {
              window.blockedGL = true;
              return null;
            }
            return get.call(this, kind, ...args);
          };
        }
      }, path);
      for (const name of ["large", "small", "large-dark", "small-dark"]) {
        await page.goto(server.base + "/?" + name + "&" + path);
        let actual;
        if (expected === "css") {
          await page.waitForFunction(() => {
            const root = document.querySelector("#glass");
            return (
              (window.blockedGL || window.rejected) &&
              root &&
              getComputedStyle(root).backdropFilter.includes("blur(")
            );
          });
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          );
          assert.equal(
            await page.locator("#glass[data-copy], #glass canvas[data-glass-renderer]").count(),
            0,
          );
          actual = "css";
        } else {
          await page.waitForFunction(() => {
            const c = document.querySelector("#glass canvas[data-glass-renderer]");
            return (
              c && c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0
            );
          });
          actual = await page
            .locator("#glass canvas[data-glass-renderer]")
            .getAttribute("data-glass-backend");
        }
        if (expected) assert.equal(actual, expected, path + " " + name);
        if (actual === "webgpu") assert.deepEqual([...stages], ["webgpu"]);
        if (["unavailable", "native"].includes(path)) assert.deepEqual([...stages], ["webgl"]);
        if (path === "rejected") assert.deepEqual([...stages], ["webgpu"]);
        results.push({ path, name, actual, stages: [...stages] });
        // A populated texture can precede the CSS material handoff.
        // Match the settled appearance across fast and slow first paints.
        await page.waitForTimeout(650);
        await page.screenshot({ path: out + "/" + path + "-" + name + ".png" });
      }
      await page.close();
      assert.deepEqual(errors, []);
    }
    await writeFile(out + "/backends.json", JSON.stringify(results, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
