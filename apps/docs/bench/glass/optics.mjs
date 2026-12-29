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
      ["explicit", "webgl"],
      ["unavailable", "webgl"],
      ["rejected", "webgl"],
      ["software", "canvas2d"],
    ]) {
      const page = await browser.newPage({
        viewport: { width: 400, height: 320 },
        deviceScaleFactor: 1,
      });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.addInitScript((mode) => {
        if (mode === "rejected" && navigator.gpu) GPU.prototype.requestAdapter = async () => null;
        if (mode === "software" || mode === "unavailable")
          Object.defineProperty(navigator, "gpu", { value: undefined });
        if (mode === "software") {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
            return kind === "webgl2" ? null : get.call(this, kind, ...args);
          };
        }
      }, path);
      for (const name of ["large", "small", "large-dark", "small-dark"]) {
        await page.goto(server.base + "/?" + name + "&" + path);
        const lens = page.locator("#glass canvas[data-glass-renderer]");
        await lens.waitFor();
        await page.waitForFunction(() => {
          const c = document.querySelector("#glass canvas[data-glass-renderer]");
          return c?.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0;
        });
        const actual = await lens.getAttribute("data-glass-backend");
        if (expected) assert.equal(actual, expected, path + " " + name);
        results.push({ path, name, actual });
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
