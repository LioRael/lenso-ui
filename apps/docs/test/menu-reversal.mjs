import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { openMenuFixture } from "./menu-fixture-page.mjs";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4337";
// Timeline unit tests cannot detect a component replacing its presenter on reopen.
for (const [engine, type] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  const browser = await type.launch();
  try {
    for (const width of [1440, 390]) {
      if (process.env.MOTION_CASE && process.env.MOTION_CASE !== `${engine}-${width}`) continue;
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await openMenuFixture(page, base);
      await page.evaluate(async () => {
        const { mount } = await import("/test/menu-close-fixture.tsx");
        const host = document.querySelector("#fixture");
        window.mountCase = (kind, controlled = false) => {
          window.dispose?.();
          window.dispose = mount(host, kind, "light", controlled);
        };
      });
      const now = Date.now();
      await page.clock.install({ time: new Date(now) });
      await page.clock.pauseAt(new Date(now + 1000));
      for (const kind of ["text", "retained", "icon", "select", "select-anchored"]) {
        await page.evaluate((kind) => window.mountCase(kind), kind);
        const select = kind.startsWith("select");
        const trigger = page.getByRole(select ? "combobox" : "button", {
          name: select ? "Case select" : "Case menu",
          exact: true,
        });
        await trigger.waitFor();
        await page.clock.runFor(64);
        await trigger.click({ force: true });
        await page.clock.runFor(180);
        const popup = page.locator(
          `[data-lenso-slot="${select ? "select-popover" : "menu-popup"}"][data-open]`,
        );
        const handle = await popup.elementHandle();
        const measure = (e) => {
          const surface = e.querySelector(
            '[data-lenso-slot="menu-surface"], [data-lenso-slot="select-surface"]',
          );
          return {
            ...surface.getBoundingClientRect().toJSON(),
            opacity: Number(surface.style.getPropertyValue("--lg-menu-surface-opacity")),
          };
        };
        await page.keyboard.press("Escape");
        await page.clock.runFor(64);
        const before = await handle.evaluate(measure);
        assert.ok(before.opacity > 0, "reopen must interrupt a visible return");
        await trigger.click({ force: true });
        const after = await handle.evaluate(measure);
        for (const key of ["x", "y", "width", "height", "opacity"])
          assert.ok(
            Math.abs(before[key] - after[key]) < 1,
            `${engine}/${width}/${kind}: ${key} jumped on reversal (${before[key]} → ${after[key]})`,
          );
        await page.clock.runFor(700);
        assert.equal(await popup.getAttribute("data-menu-morphing"), null);
        if (kind === "icon") {
          // A visible reversal misses the trigger-only rebound. Once hidden,
          // the circular panel should stop resizing and still reopen in place.
          await page.keyboard.press("Escape");
          await page.clock.runFor(336);
          const hidden = await handle.evaluate(measure);
          assert.equal(hidden.opacity, 0);
          const transform = await trigger.evaluate((node) => node.style.transform);
          await page.clock.runFor(96);
          assert.notEqual(await trigger.evaluate((node) => node.style.transform), transform);
          assert.equal((await handle.evaluate(measure)).width, hidden.width);
          await trigger.click({ force: true });
          await page.clock.runFor(700);
          assert.equal((await handle.evaluate(measure)).opacity, 1);
          assert.equal(await popup.getAttribute("data-menu-morphing"), null);
        }
        await page.keyboard.press("Escape");
        await page.clock.runFor(700);
        assert.equal(await trigger.evaluate((e) => document.activeElement === e), true);
        if (kind === "retained") {
          // A detached panel releases its canvases automatically. The same
          // mounted node must release its contour and remeasure on reopen.
          assert.ok(
            await handle.evaluate(
              (e) => e.isConnected && e.hidden && !e.querySelector("canvas[data-lenso-live-rim]"),
            ),
          );
          await trigger.press("Enter");
          await page.clock.runFor(700);
          assert.ok(
            await handle.evaluate(
              (e) => !e.hidden && e.querySelector("[data-material-resting]") !== null,
            ),
          );
          await page.keyboard.press("Escape");
          await page.clock.runFor(700);
          assert.ok(
            await handle.evaluate(
              (e) => e.hidden && !e.querySelector("canvas[data-lenso-live-rim]"),
            ),
          );
        }
        console.log("PASS", engine, width, kind, "interrupted return retains its visible pose");
      }
      // An external prop update never calls Base UI's onOpenChange dismissal hook.
      for (const kind of ["icon", "select"]) {
        await page.evaluate((kind) => window.mountCase(kind, true), kind);
        const trigger = page.getByRole(kind === "select" ? "combobox" : "button", {
          name: kind === "select" ? "Case select" : "Case menu",
          exact: true,
        });
        await trigger.waitFor();
        await trigger.evaluate((node) => {
          node.focus();
          node.click();
        });
        await page.clock.runFor(160);
        const surface = page.locator(
          `[data-lenso-slot="${kind === "select" ? "select" : "menu"}-surface"]`,
        );
        const handle = await surface.elementHandle();
        await page.evaluate(() => window.dispose.setOpen(false));
        await page.clock.runFor(64);
        const closing = await handle.boundingBox();
        assert.ok(closing && closing.height > 0, "controlled exit must remain visible");
        assert.equal(await trigger.getAttribute("aria-expanded"), "false");
        await page.evaluate(() => window.dispose.setOpen(true));
        assert.equal(await trigger.getAttribute("aria-expanded"), "true");
        const reopened = await handle.boundingBox();
        assert.ok(
          reopened && Math.abs(reopened.height - closing.height) < 1,
          "reopen must keep the current glass geometry",
        );
        assert.equal(await handle.getAttribute("data-material-hidden"), null);
        await page.clock.runFor(700);
        await page.evaluate(() => window.dispose.setOpen(false));
        await page.clock.runFor(700);
        assert.equal(await surface.isVisible(), false);
        assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
        console.log("PASS", engine, width, kind, "external close and reopen");
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
