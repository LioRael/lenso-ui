// SSR coverage cannot tell whether the lens found the correct layer after
// hydration. Verify both ordinary backgrounds and the existing gradient demos.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { startStaticServer } from "./static-server.mjs";
import { verifyFusionWorker } from "./glass-worker.mjs";

const server = await startStaticServer();
try {
  for (const engine of [chromium, webkit]) {
    const browser = await engine.launch(
      engine === chromium && process.platform === "darwin"
        ? { args: ["--use-angle=metal", "--enable-gpu"] }
        : {},
    );
    try {
      const page = await browser.newPage({ viewport: { width: 1400, height: 950 } });
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      for (const [locale, name, selector, renderer = "texture-background"] of [
        ["en", "badge", '[data-lenso-slot="badge"] [data-material-lens]'],
        ["en", "notification", '[data-lenso-slot="notification"] [data-material-lens]'],
        ["en", "command", '[data-lenso-slot="command-action"]', "texture-canvas"],
        ["en", "glass", "[data-lenso-glass-surface]"],
        ["cn", "glass-button", '[data-lenso-slot="glass-button"]'],
        ["en", "glass-toggle-button", '[data-lenso-slot="glass-toggle-button"]'],
        ["cn", "glass-magnifier", "[data-lenso-magnifier]"],
        ["en", "glass-container", '[aria-label="Standalone Add"]'],
        ["cn", "tabs", '[data-lenso-slot="tabs-glass"] [data-material-lens]'],
        ["en", "tab-bar", "[data-tab-bar-group] [data-material-lens]"],
        [
          "en",
          "navigation-bar",
          '[data-lenso-slot="navigation-bar"] [data-lenso-slot="toolbar-group"]',
        ],
        ["cn", "toolbar", '[data-lenso-slot="toolbar-group"]'],
        [
          "en",
          "menu",
          '[data-lenso-slot="menu-trigger"]:not([data-menu-expand]), [data-lenso-slot="menu-bar"] > [data-material-lens]',
        ],
        ["cn", "search-field", '[data-lenso-slot="search-field-group"]'],
      ]) {
        await page.goto(server.base + "/" + locale + "/docs/react/components/" + name, {
          waitUntil: "load",
        });
        const preview = page.locator("[data-story-preview][data-lenso-glass-scope]");
        await page
          .locator("[data-component-story] [data-ready]")
          .first()
          .waitFor({ state: "attached" });
        await preview.evaluate((node) =>
          node.scrollIntoView({ block: "center", behavior: "instant" }),
        );
        // The command button only acquires optics after a choice is active.
        if (name === "command")
          await preview.getByRole("combobox", { name: "Find a command" }).press("ArrowDown");
        const lenses = preview.locator(selector);
        await lenses.first().waitFor({ state: "attached" });
        const count = await lenses.count();
        for (let i = 0; i < count; i++) {
          const canvas = lenses
            .nth(i)
            .locator(`:scope > canvas[data-glass-renderer="${renderer}"]`)
            .first();
          await canvas.waitFor({ state: "visible" });
          assert.ok(
            await canvas.evaluate(
              (c) => c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0,
            ),
            name,
          );
        }
        if (name === "navigation-bar") {
          // The body follows the sticky header in DOM order and moves behind
          // its masked, blurred edge. Verify that the lens resamples that body.
          const lens = lenses.first();
          const canvas = lens.locator(`:scope > canvas[data-glass-renderer="${renderer}"]`);
          const sample = (c) =>
            Array.from(c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data);
          const before = await canvas.evaluate(sample);
          await preview.locator('[data-lenso-slot="navigation-bar"]').evaluate((bar) => {
            const scroller = bar.parentElement;
            scroller.lastElementChild.style.backgroundColor = "rgb(255, 0, 0)";
            scroller.scrollTop = 120;
          });
          await preview
            .locator('[data-lenso-slot="scroll-edge"]')
            .first()
            .waitFor({ state: "visible" });
          await page.waitForFunction(
            ([selector, green]) => {
              const c = document.querySelector(selector);
              if (!c) return false;
              const pixel = c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
              return pixel[3] > 0 && pixel[1] < green - 10;
            },
            [
              `[data-story-preview] ${selector} > canvas[data-glass-renderer="${renderer}"]`,
              before[1],
            ],
          );
        }
        console.log(engine.name(), locale, name, count);
      }
      await verifyFusionWorker(page);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
