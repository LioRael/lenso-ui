// A readable canvas nested in a native field may be invisible. Isolate the
// actual background layer and verify editing survives changes to its source.
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const [site, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const server = await startStaticServer(site);
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({ headless: engine === webkit });
    try {
      const p = await browser.newPage({
        deviceScaleFactor: 2,
        viewport: { width: 620, height: 500 },
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(server.base + "/");
      await p.getByRole("textbox").first().waitFor();
      await p.waitForTimeout(1450);
      const state = () =>
        p.getByRole("textbox").evaluateAll((nodes) =>
          nodes.map((n) => {
            const url = n.style.getPropertyValue("--lg-field-texture"),
              bg = getComputedStyle(n).backgroundImage;
            return [
              n.tagName,
              n.dataset.copy,
              url.length,
              !!url && bg.includes(url),
              n.querySelectorAll("canvas").length,
              n.value,
              n.defaultValue,
              n === document.activeElement,
              bg.length,
            ];
          }),
        );
      const report = { before: await state(), errors };
      console.log(engine.name(), report.before);
      const snap = (label) =>
        p.screenshot({ path: out + "/" + engine.name() + "-" + label + ".png" });
      await snap("normal");
      const style = await p.addStyleTag({
        content: "input,textarea{--lg-field-texture:none!important}",
      });
      await p.waitForTimeout(200);
      await snap("isolated");
      await style.evaluate((n) => n.remove());
      await p.waitForTimeout(200);
      await snap("restored");
      for (const name of ["Title", "Notes"])
        await p.getByRole("textbox", { name }).fill(name + " edited");
      await p
        .locator("#scene")
        .evaluate((n) => (n.style.background = "repeating-linear-gradient(70deg,#0a4,#fc4 28px)"));
      await p.waitForTimeout(600);
      report.changed = await state();
      await p.getByRole("button").click();
      await p.waitForTimeout(550);
      report.off = await state();
      await writeFile(out + "/" + engine.name() + ".json", JSON.stringify(report));
      assert.deepEqual(errors, []);
      assert.ok(report.before.every((r) => r[3] && !r[4]));
      assert.ok(report.changed.every((r) => r[5].endsWith(" edited") && r[3] && !r[6]));
      assert.ok(report.changed[1][7]);
      assert.ok(report.off.every((r) => !r[1] && !r[2] && !r[4]));
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
