// Pointer replay never exercises a dormant group. A programmatic seek on a
// paused animation has no input event and writes no style attribute.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
const server = await startStaticServer(process.argv[2]);
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch({
      headless: true,
      args: engine === chromium ? ["--use-angle=metal", "--enable-gpu"] : [],
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
      });
      await page.goto(server.base + "/");
      await page.waitForFunction(() => window.workload?.audit().fused === 10);
      const result = await page.evaluate(async () => {
        const cell = document.querySelector('[data-cell="2"]');
        const edge = document.querySelector("canvas[data-lenso-glass-outline]");
        const sample = async () => {
          await new Promise((resolve) => setTimeout(resolve, 800));
          const r = edge.getBoundingClientRect(),
            b = cell.getBoundingClientRect();
          const x = Math.floor(((b.left + b.width / 2 - r.left) * edge.width) / r.width);
          const data = edge.getContext("2d").getImageData(x, 0, 1, edge.height).data;
          let peak = -1,
            alpha = 0;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > 18) {
              alpha = data[i];
              peak = (i - 3) / 4;
              break;
            }
          }
          if (!alpha) throw Error("Missing contour");
          return { top: b.top, peak: r.top + ((peak + 0.5) * r.height) / edge.height };
        };
        const start = await sample();
        // A redundant backend write causes full background uploads even
        // when the contour and all final pixels happen to be correct.
        let duplicateFields = 0;
        const observer = new MutationObserver((records) => {
          for (const record of records)
            if (record.oldValue === "scene" && record.target.dataset.lensoFusionField === "scene")
              duplicateFields++;
        });
        observer.observe(document.body, {
          subtree: true,
          attributes: true,
          attributeOldValue: true,
          attributeFilter: ["data-lenso-fusion-field"],
        });
        const frames = [{ transform: "translateY(0px)" }, { transform: "translateY(44px)" }];
        const animation = cell.animate(frames, { duration: 1000, fill: "both" });
        animation.pause();
        animation.currentTime = 0;
        await sample();
        animation.currentTime = 500;
        const seek = await sample();
        animation.effect.setKeyframes([frames[0], { transform: "translateY(28px)" }]);
        const edit = await sample();
        animation.cancel();
        const rest = await sample();
        observer.disconnect();
        return { start, seek, edit, rest, duplicateFields, issues: window.issues };
      });
      console.log(engine.name(), JSON.stringify(result));
      for (const key of ["seek", "edit", "rest"]) {
        const expected = result[key].top - result.start.top;
        assert.ok(Math.abs(result[key].peak - result.start.peak - expected) < 1, key);
      }
      assert.ok(Math.abs(result.seek.top - result.start.top - 22) < 1);
      assert.ok(Math.abs(result.edit.top - result.start.top - 14) < 1);
      assert.deepEqual(result.issues, []);
      assert.equal(result.duplicateFields, 0);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
