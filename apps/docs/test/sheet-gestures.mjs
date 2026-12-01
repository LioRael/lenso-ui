import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4337";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/en/docs/react/components/sheet", { waitUntil: "networkidle" });
    await page.evaluate(async () => {
      const { mount } = await import("/test/sheet-gestures-fixture.tsx");
      for (const child of document.body.children)
        if (child instanceof HTMLElement) child.hidden = true;
      const host = document.createElement("main");
      document.body.append(host);
      mount(host);
    });
    const trigger = page.getByRole("button", { name: "Open places" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Places" });
    const handle = dialog.getByRole("button", { name: "Resize places" });
    const header = dialog.locator('[data-lenso-slot="sheet-header"]');
    const body = dialog.locator('[data-lenso-slot="sheet-body"]');
    const node = await dialog.elementHandle();
    const settle = async (point) => {
      await page.waitForFunction(
        ([element, snap]) =>
          element.dataset.snapPoint === String(snap) &&
          !element.hasAttribute("data-dragging") &&
          !element.hasAttribute("data-starting-style") &&
          !element.getAnimations().some((a) => a.playState === "running"),
        [node, point],
        { timeout: 5000 },
      );
    };
    const drag = async (delta, slow = false) => {
      const box = await header.boundingBox();
      const x = box.x + box.width / 2,
        y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      // Finish the flick with a longer movement so the release has a clear direction
      // even on browsers that deliver pointer input only once per rendered frame.
      for (const fraction of [0.1, 0.3, 1]) {
        await page.waitForTimeout(slow ? 80 : 8);
        await page.mouse.move(x, y + delta * fraction);
      }
      if (slow) {
        assert.equal(await dialog.getAttribute("data-dragging"), "");
        await page.waitForTimeout(150);
      }
      await page.mouse.up();
    };
    await settle(0.5);
    const grip = await handle.evaluate((e) => {
      const target = e.getBoundingClientRect(),
        mark = e.querySelector('[data-lenso-slot="sheet-handle-bar"]').getBoundingClientRect();
      const y = target.bottom - 2;
      const hits = (x) => e.contains(document.elementFromPoint(x, y));
      return [
        target.width,
        target.height,
        mark.width,
        mark.height,
        hits(target.left + 2),
        hits(target.right + 6),
      ];
    });
    assert.deepEqual(grip, [116, 24, 36, 5, true, false]);
    await drag(-78, true);
    await settle(0.5);
    await drag(-78);
    await settle(0.75);
    await handle.press("Home");
    await settle(0.25);
    await handle.press("ArrowUp");
    await settle(0.5);
    const override = body.getByRole("button", { name: "Fling override off" });
    await override.click();
    await drag(-78);
    await settle(0.5);
    await body.getByRole("button", { name: "Fling override on" }).click();
    await handle.press("End");
    await settle(1);
    const top = await dialog.evaluate((e) => e.getBoundingClientRect().top);
    const headerBox = await header.boundingBox();
    const x = headerBox.x + headerBox.width / 2,
      y = headerBox.y + headerBox.height - 5;
    const pull = Math.min(92, y - 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - pull, { steps: 6 });
    const draggedTop = await dialog.evaluate(async (element) => {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return element.getBoundingClientRect().top;
    });
    const stretch = top - draggedTop;
    assert.ok(stretch > 0 && stretch < pull, `a ${pull}px pull stretches the top by ${stretch}px`);
    await page.mouse.up();
    await settle(1);
    assert.ok(Math.abs(top - (await dialog.evaluate((e) => e.getBoundingClientRect().top))) < 1);
    if (engine === chromium) {
      // Trusted touch input exercises the native scrolling region and sheet handoff.
      const cdp = await page.context().newCDPSession(page);
      const swipeBody = async (distance) => {
        const box = await body.boundingBox();
        const x = Math.round(box.x + box.width / 2),
          y = Math.round(box.y + box.height / 2);
        const event = (type, offset) =>
          cdp.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: type === "touchEnd" ? [] : [{ x, y: y + offset }],
          });
        await event("touchStart", 0);
        for (let i = 1; i <= 6; i++) {
          await event("touchMove", Math.round((distance * i) / 6));
          await page.waitForTimeout(32);
        }
        await event("touchEnd", distance);
      };
      await swipeBody(-120);
      await page.waitForFunction((e) => e.scrollTop > 0, await body.elementHandle());
      await settle(1);
      await body.evaluate((e) => {
        e.scrollTop = 0;
      });
      await page.waitForFunction((e) => e.scrollTop === 0, await body.elementHandle());
      await page.waitForTimeout(180);
      await swipeBody(180);
      await settle(0.75);
      await cdp.detach();
    }
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await trigger.evaluate((e) => e === document.activeElement), true);
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "slow drag, flick, physics override, elastic limit, handle hit area, keyboard and focus passed",
      engine === chromium ? "including touch scroll and top-edge handoff" : "",
    );
  } finally {
    await browser.close();
  }
}
