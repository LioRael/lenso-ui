import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { openMenuFixture } from "./menu-fixture-page.mjs";

const base = process.env.DOCS_URL ?? "http://localhost:3000";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 980, height: 660 } });
    const mount = async (example) => {
      await openMenuFixture(page, base);
      await page.evaluate(async (example) => {
        history.replaceState(null, "", "?" + example);
        await import("/test/responsive-layout-fixture.tsx");
      }, example);
      await page.addStyleTag({ url: "/virtual:stylex.css?direct" });
    };
    await mount("combo");
    const field = page.getByRole("combobox"),
      popup = page.locator("[data-slot=combobox-content]");
    await page.getByRole("button", { name: "Cities" }).click();
    await page.waitForFunction(
      () => document.querySelector("[data-slot=combobox-content]")?.dataset.side === "top",
    );
    await field.fill("Oslo");
    await page.getByRole("option", { name: "Oslo" }).waitFor();
    await page.waitForFunction(
      () => document.querySelector("[data-slot=combobox-content]").offsetHeight < 70,
    );
    assert.equal(await popup.getAttribute("data-side"), "top");
    await field.press("ArrowDown");
    await field.press("Enter");
    await popup.waitFor({ state: "hidden" });
    assert.equal(await field.inputValue(), "Oslo");

    await mount("sidebar");
    const layout = page.locator("[data-lenso-slot=sidebar-layout]"),
      toggle = page.getByRole("button", { name: "Library navigation" }),
      title = page.getByRole("textbox"),
      link = page.getByRole("link", { name: "Notes" });
    await title.fill("Draft");
    await toggle.click();
    await link.waitFor({ state: "hidden" });
    const setWidth = (width) =>
      page.locator("#host").evaluate((host, width) => (host.style.width = width), width);
    await setWidth("400px");
    await page.locator('[data-layout="drawer"]').waitFor();
    await toggle.click();
    const drawer = page.getByRole("dialog", { name: "Library navigation" });
    await drawer.waitFor();
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert(await toggle.evaluate((n) => n === document.activeElement));
    await setWidth("850px");
    await page.locator('[data-layout="inline"]').waitFor();
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await toggle.click();
    await link.waitFor();
    assert.equal(
      await layout
        .locator('[data-slot="collapsible-panel"]')
        .evaluate((n) => getComputedStyle(n).transitionDuration),
      "0s",
    );
    assert.equal(await title.inputValue(), "Draft");

    await mount("edge");
    const edge = page.locator("[data-lenso-slot=scroll-edge]");
    for (const distance of [0, 12, 24]) {
      await page
        .locator("#edge-frame > div")
        .first()
        .evaluate((n, y) => (n.scrollTop = y), distance);
      await page.waitForFunction(
        (expected) =>
          document
            .querySelector("[data-lenso-slot=scroll-edge]")
            .style.getPropertyValue("--material-edge-visibility") === expected,
        (distance / 24).toFixed(3),
      );
      const sigma = await edge.evaluate((n) =>
        parseFloat(getComputedStyle(n.firstElementChild).backdropFilter.slice(5)),
      );
      assert(Math.abs(sigma - (distance / 24) * 0.2125) < 0.001);
    }
    console.log(
      engine.name(),
      "passed responsive Sidebar, ComboBox filtering and soft scroll edge",
    );
  } finally {
    await browser.close();
  }
}
