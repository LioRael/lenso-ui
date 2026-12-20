// The page benchmark counts texture traffic but cannot detect a deferred
// hover color that never reaches the lens. Compare to a forced full repaint.
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const [site, out, mode = "chromium"] = process.argv.slice(2);
const server = await startStaticServer(site);
const browser = await { chromium, webkit }[mode].launch({ headless: mode === "webkit" });
try {
  await mkdir(out, { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 420, height: 800 },
    deviceScaleFactor: 2,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(server.base);
  await page.locator("#lens canvas[data-glass-renderer]").first().waitFor({ timeout: 6000 });
  const results = [];
  async function record(name) {
    await page.waitForTimeout(320);
    const data = await page.evaluate(() => {
      const canvas = document.querySelector("#lens canvas[data-glass-renderer]");
      const ctx = canvas.getContext("2d");
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = 0,
        blue = 0,
        nonempty = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (!pixels[i + 3]) continue;
        nonempty++;
        red += Math.max(0, pixels[i] - pixels[i + 2]);
        blue += Math.max(0, pixels[i + 2] - pixels[i]);
      }
      return {
        red,
        blue,
        nonempty,
        color: getComputedStyle(document.querySelector("a")).color,
        backend: canvas.dataset.glassBackend,
        scrollY,
      };
    });
    results.push({ name, ...data });
    await page.screenshot({ path: out + "/" + name + ".png" });
    return data;
  }
  await page.mouse.move(15, 590);
  await record("remote");
  await page.evaluate(() => scrollTo(0, 540));
  await page.mouse.move(15, 100);
  const hot = await record("hot");
  await page.evaluate(() => document.querySelector("#back").classList.toggle("refresh"));
  const reference = await record("full");
  await page.mouse.move(375, 200);
  const cold = await record("cold");
  await page.evaluate(() => document.querySelector("#back").classList.toggle("refresh"));
  const original = await record("original");
  await writeFile(out + "/hover.json", JSON.stringify({ results, errors }, null, 2));
  console.log(mode, results);
  assert.deepEqual(errors, []);
  assert(hot.blue > hot.red && cold.red > cold.blue);
  assert.deepEqual(hot, reference);
  assert.deepEqual(cold, original);
} finally {
  await browser.close();
  await server.close();
}
