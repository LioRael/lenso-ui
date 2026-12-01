import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { openMenuFixture } from "./menu-fixture-page.mjs";

const url = process.env.DOCS_URL ?? "http://127.0.0.1:3000";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const family of ["sheet", "sidebar"]) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      const mount = async (short = false) => {
        await openMenuFixture(page, url);
        await page.evaluate(
          async (search) => {
            history.replaceState(null, "", "?" + search);
            const { mount } = await import("/test/scroll-bars-fixture.tsx");
            mount(document.getElementById("fixture"));
          },
          family + (short ? "&short" : ""),
        );
        await page.addStyleTag({ url: "/virtual:stylex.css?direct" });
      };
      const body = page.locator(
          `[data-lenso-slot="${family === "sheet" ? "sheet-body" : "sidebar-content"}"]`,
        ),
        header = page.locator(`[data-lenso-slot="${family}-header"]`),
        footer = page.locator(`[data-lenso-slot="${family}-footer"]`);
      await mount();
      await page.waitForFunction(() => document.querySelector("[data-scroll-bars]"));
      assert.equal(
        await body.getAttribute("data-scroll-bars"),
        engine === webkit ? "backdrop" : "filter",
      );
      await body.evaluate((n) => (n.scrollTop = 24));
      await page.waitForFunction((el) => el.scrollTop === 24, await body.elementHandle());
      assert.notEqual(await body.evaluate((n) => getComputedStyle(n).maskImage), "none");
      assert.equal(await header.evaluate((n) => getComputedStyle(n).maskImage), "none");
      assert.equal(await footer.evaluate((n) => getComputedStyle(n).filter), "none");
      // The scrollport extends under the bar, while the title and footer stay outside it.
      const bounds = await body.boundingBox(),
        title = await header.boundingBox(),
        foot = await footer.boundingBox();
      assert(Math.abs(bounds.y - title.y) < 2);
      assert(Math.abs(bounds.y + bounds.height - foot.y - foot.height) < 2);
      await header.evaluate((n) => {
        n.style.height = "32px";
        n.style.minHeight = "32px";
      });
      await page.waitForFunction(
        () =>
          document.querySelector("[data-scroll-bars]").style.getPropertyValue("--bar-top") ===
          "32px",
      );
      if (engine === webkit) {
        assert.equal(await header.evaluate((n) => n.style.getPropertyValue("--bar-blur")), "8px");
        await body.evaluate((n) => (n.scrollTop = n.scrollHeight));
        await page.waitForFunction(
          (n) => n.style.getPropertyValue("--bar-scroll-progress") === "0",
          await footer.elementHandle(),
        );
      } else {
        assert.equal(
          await page
            .locator('filter[id^="lenso-scroll-bars"] feGaussianBlur[result="top3blur"]')
            .getAttribute("stdDeviation"),
          "8",
        );
      }
      await page.evaluate(() => (document.documentElement.dataset.contrast = "increased"));
      await page.waitForFunction(() => !document.querySelector("[data-scroll-bars]"));
      assert.equal(await body.evaluate((n) => getComputedStyle(n).maskImage), "none");
      await mount(true);
      await body.waitFor();
      await body.evaluate(async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.equal(await body.getAttribute("data-scroll-bars"), null);
      assert.equal(await body.evaluate((n) => n.scrollHeight > n.clientHeight + 1), false);
      if (family === "sidebar") {
        await openMenuFixture(page, url);
        await page.evaluate(async () => {
          history.replaceState(null, "", "?layout");
          const { mount } = await import("/test/scroll-bars-fixture.tsx");
          mount(document.getElementById("fixture"));
        });
        await page.getByRole("button", { name: "Open collection" }).click();
        await page.locator('[role="dialog"] [data-scroll-bars]').waitFor();
        await page.keyboard.press("Escape");
        await page.setViewportSize({ width: 1080, height: 660 });
        await page.locator('[data-layout="inline"] [data-scroll-bars]').waitFor();
      }
      await page.close();
      console.log(
        engine.name(),
        family,
        "scroll under bars, resizing, contrast and short content passed",
      );
    }
    const docs = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    for (const name of ["Primitives", "模板"]) {
      await docs.goto(new URL("/cn/docs/react/components/sidebar", url).href);
      const scroller = docs.locator("#nd-sidebar[data-scroll-bars]");
      await scroller.evaluate((node) => (node.scrollTop = node.scrollHeight / 2));
      const link = docs.locator("aside").getByRole("link", { name, exact: true });
      assert.ok(
        await link.evaluate((node) => {
          const box = node.getBoundingClientRect();
          return node.contains(
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
          );
        }),
        `ScrollEdge must leave the pinned ${name} link clickable`,
      );
      const target = await link.getAttribute("href");
      await link.click();
      await docs.waitForURL(new URL(target, url).href);
    }
    await docs.close();
    console.log(engine.name(), "pinned docs sidebar links navigate above scrolled content");
  } finally {
    await browser.close();
  }
}
