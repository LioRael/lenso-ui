import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
for (const browserType of [chromium, webkit]) {
  const browser = await browserType.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 850 },
      reducedMotion: "reduce",
    });
    await page.goto(base + "/en/glass-lab", { waitUntil: "domcontentloaded" });
    const lens = page.getByRole("figure", { name: "Movable lens" });
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await lens.scrollIntoViewIfNeeded();
    // Each setting must change the fitted optics on the mounted surface, even at a fixed size.
    const recipe = async (parameter, key, expected) => {
      const input = page.getByRole("slider", { name: parameter, exact: true });
      await input.press(key);
      await page.waitForFunction(({ selector, scale }) => {
        const node = document.querySelector("[data-lenso-magnifier]");
        const filter = node?.style.getPropertyValue("--lg-filter").match(/#([\w-]+)/)?.[1];
        const map = filter && document.getElementById(filter)?.querySelector(selector);
        return map && Math.abs(Number(map.getAttribute("scale")) - scale) < 0.01;
      }, expected);
    };
    const green = 'feDisplacementMap[result="g-ray"]';
    await recipe("Size", "ArrowRight", { selector: green, scale: ((152 * 0.55) / 2) * 1.7 });
    await recipe("Depth", "End", { selector: green, scale: 76 * 1.7 });
    const positive = await lens.screenshot();
    await recipe("Bend", "Home", { selector: green, scale: -76 });
    assert.notDeepEqual(
      await lens.screenshot(),
      positive,
      "reversing the bend changes visible pixels",
    );
    await recipe("Dispersion", "End", {
      selector: 'feDisplacementMap[result="r-ray"]',
      scale: -98.8,
    });
    await recipe("Zoom", "End", { selector: 'feDisplacementMap[result="magnified"]', scale: 76 });
    await page.getByRole("slider", { name: "Frost", exact: true }).press("End");
    assert.equal(
      await lens.evaluate((e) => getComputedStyle(e).getPropertyValue("--lg-blur")),
      "12px",
    );
    await page.getByRole("button", { name: "Reset lens recipe" }).click();
    assert.equal(await lens.evaluate((e) => e.offsetWidth), 150);

    const original = await lens.boundingBox();
    await lens.press("ArrowRight");
    await lens.press("Shift+ArrowRight");
    assert.equal(Math.round((await lens.boundingBox()).x - original.x), 50);
    const stage = await lens.locator("..").boundingBox();
    const box = await lens.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(stage.x - 10, box.y + box.height / 2);
    await page.mouse.up();
    assert.ok(Math.abs((await lens.boundingBox()).x - stage.x) < 1, "drag stops at the edge");
    await page.getByRole("slider", { name: "Size", exact: true }).press("End");
    await page.waitForFunction(() => {
      const lens = document.querySelector("[data-lenso-magnifier]");
      return (
        lens.offsetWidth === 240 &&
        Math.abs(
          lens.getBoundingClientRect().left - lens.parentElement.getBoundingClientRect().left,
        ) < 1
      );
    });
    console.log(browserType.name(), "lens controls, keyboard, bounded drag and resize passed");
  } finally {
    await browser.close();
  }
}
