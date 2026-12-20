import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(10000);
    await page.goto(base + "/en/glass-lab", { waitUntil: "domcontentloaded" });
    const toggle = page.getByRole("button", { name: "Backdrop refraction" });
    const lens = page.locator("[data-lenso-magnifier]");
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await toggle.click();
    await lens.scrollIntoViewIfNeeded();
    const flat = (node) =>
      node.style.getPropertyValue("--lg-filter").includes("contrast(") &&
      !node.hasAttribute("data-copy") &&
      !node.style.getPropertyValue("--lg-source-reach");
    await page.waitForFunction(flat, await lens.elementHandle());
    const scope = page.locator("[data-lenso-glass-outline]").first();
    await scope.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => {
      const e = document.querySelector("[data-lenso-glass-fusion]");
      return (
        e &&
        !e.hidden &&
        getComputedStyle(e).visibility === "visible" &&
        e.style.maskImage.includes("url(") &&
        e.style.getPropertyValue("--lg-filter").includes("contrast(") &&
        !document.querySelector("[data-lenso-fusion-field]") &&
        !!document.querySelector("[data-lenso-glass-fused]")
      );
    });
    await toggle.click();
    await lens.scrollIntoViewIfNeeded();
    await page.waitForFunction(
      (e) => !!e.style.getPropertyValue("--lg-source-reach"),
      await lens.elementHandle(),
    );
    await page.evaluate(async () => {
      const { mount } = await import("/test/glass-scope-fixture.tsx");
      const fixture = document.createElement("div");
      document.body.prepend(fixture);
      mount(fixture);
    });
    const outer = page.getByTestId("outer-glass");
    await outer.scrollIntoViewIfNeeded();
    await page.waitForFunction(flat, await outer.elementHandle());
    const inner = page.getByTestId("inner-glass");
    await page.waitForFunction(
      (e) => e.style.getPropertyValue("--lg-rim"),
      await inner.elementHandle(),
    );
    assert.equal(
      await inner.evaluate((e) =>
        getComputedStyle(e).getPropertyValue("--lenso-glass-refraction-mode").trim(),
      ),
      "on",
    );
    if (engine === webkit) {
      const scene = page.getByTestId("backdrop-scene");
      await scene.evaluate((node) => node.setAttribute("data-lenso-backdrop", ""));
      await page.waitForFunction(
        (lens) =>
          lens.getAttribute("data-copy") === "rim" &&
          getComputedStyle(lens).backdropFilter.includes("blur(3px)") &&
          getComputedStyle(lens.firstElementChild).maskImage.includes("data:image/svg+xml"),
        await inner.elementHandle(),
      );
      const hasWebGL = await page.evaluate(
        () => !!document.createElement("canvas").getContext("webgl2"),
      );
      const expectTextureColor = async (channel) =>
        page.waitForFunction(
          ({ lens, channel }) => {
            const canvas = lens.querySelector("canvas[data-glass-renderer]");
            if (!canvas || canvas.hidden) return false;
            const ctx = canvas.getContext("2d");
            const pixel = ctx.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
            return pixel[3] > 240 && pixel[channel] > pixel[2 - channel] + 20;
          },
          { lens: await inner.elementHandle(), channel },
        );
      if (hasWebGL) {
        const output = inner.locator("canvas[data-glass-renderer='texture-rim']");
        await output.waitFor({ state: "attached" });
        await scene.evaluate((node) => {
          node.style.backgroundColor = "rgb(250, 0, 0)";
        });
        await expectTextureColor(0);
        // A promoted output should stop compositing offscreen and resume with the latest paint.
        await scene.evaluate((node) => {
          node.parentElement.style.transform = "translateY(-200vh)";
        });
        await page.waitForFunction((node) => node.hidden, await output.elementHandle());
        await scene.evaluate((node) => {
          node.style.backgroundColor = "rgb(0, 0, 250)";
          node.parentElement.style.transform = "";
        });
        await expectTextureColor(2);
      }
      await inner.evaluate((node) => {
        node.textContent = "Updated foreground";
      });
      await page.waitForFunction(
        (node) =>
          node.firstElementChild?.hasAttribute("inert") &&
          node.lastChild?.textContent === "Updated foreground",
        await inner.elementHandle(),
      );
      await scene.evaluate((node) => {
        const canvas = document.createElement("canvas");
        canvas.setAttribute("data-lenso-backdrop", "");
        canvas.dataset.testid = "backdrop-canvas";
        canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
        node.replaceWith(canvas);
      });
      const canvas = page.getByTestId("backdrop-canvas");
      for (const color of ["red", "lime"]) {
        await canvas.evaluate((node, color) => {
          const context = node.getContext("2d");
          context.fillStyle = color;
          context.fillRect(0, 0, node.width, node.height);
        }, color);
        if (hasWebGL) {
          await page.waitForFunction(
            ({ lens, color }) => {
              const tile = lens.querySelector("canvas[data-glass-renderer='texture-canvas']");
              if (!tile || tile.hidden || lens.previousElementSibling?.querySelector("canvas"))
                return false;
              const [r, g] = tile
                .getContext("2d")
                .getImageData(tile.width >> 1, tile.height >> 1, 1, 1).data;
              return color === "red" ? r > g + 20 : g > r + 20;
            },
            { lens: await inner.elementHandle(), color },
          );
        }
      }
      await canvas.evaluate((node) => (node.dataset.lensoBackdrop = "live"));
      await page.waitForFunction(
        (lens) =>
          !lens.hasAttribute("data-copy") &&
          lens.hasAttribute("data-material-paints") &&
          getComputedStyle(lens).backdropFilter === "none",
        await inner.elementHandle(),
      );
      if (hasWebGL) {
        await canvas.evaluate((node) => {
          const image = new Image();
          image.dataset.testid = "backdrop-image";
          image.setAttribute("data-lenso-backdrop", "");
          image.style.cssText = node.style.cssText;
          node.replaceWith(image);
        });
        const image = page.getByTestId("backdrop-image");
        // A new src can report complete before WebKit can upload its decoded pixels.
        for (const [color, channel] of [
          ["red", 0],
          ["blue", 2],
        ]) {
          await image.evaluate((node, color) => {
            const pixels = document.createElement("canvas");
            pixels.width = pixels.height = 80;
            const context = pixels.getContext("2d");
            context.fillStyle = color;
            context.fillRect(0, 0, 80, 80);
            node.src = pixels.toDataURL();
            return node.decode();
          }, color);
          await expectTextureColor(channel);
        }
        await image.evaluate((node) => (node.dataset.lensoBackdrop = "live"));
        await page.waitForFunction(
          (lens) => !lens.hasAttribute("data-copy"),
          await inner.elementHandle(),
        );
      }
      console.log(
        "webkit: late DOM mark, live center, canvas replacement, repaint and unmark passed",
      );
    }
    const changeScope = page.getByRole("button", { name: "Change scope" });
    await changeScope.click();
    await page.waitForFunction(
      (e) =>
        getComputedStyle(e).getPropertyValue("--lenso-glass-refraction-mode").trim() === "on" &&
        !e.style.getPropertyValue("--lg-filter").includes("contrast("),
      await outer.elementHandle(),
    );
    await changeScope.click();
    await page.waitForFunction(flat, await outer.elementHandle());
    await page.emulateMedia({ contrast: "more" });
    await page.waitForFunction(
      (e) => e.hasAttribute("data-lenso-glass-opaque"),
      await outer.elementHandle(),
    );
    await page.emulateMedia({ contrast: "no-preference" });
    await page.waitForFunction(flat, await outer.elementHandle());
    const playback = page.getByRole("switch", { name: "Playback" });
    const track = playback.locator('[data-lenso-slot="switch-control"]');
    await track.scrollIntoViewIfNeeded();
    const box = await track.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const originalPaint = await track.evaluate((e) => e.style.backgroundImage);
    await page.mouse.down();
    await page.waitForFunction(
      (e) => Math.abs(Number(e.style.getPropertyValue("--lg-switch-lift-x")) - 1) < 0.001,
      await playback.elementHandle(),
    );
    assert.equal(
      await track.evaluate((e) => e.style.backgroundImage),
      originalPaint,
      "a held switch keeps its native track paint with refraction off",
    );
    // Change the scope without ending the user's active press.
    await changeScope.evaluate((button) => button.click());
    await page.waitForFunction(
      (e) => e.style.backgroundImage === "none",
      await track.elementHandle(),
    );
    const heldFilter = await track.locator("[data-control-lens-content]").evaluateHandle((e) => {
      const id = e.style.filter.match(/#([^")]+)/)?.[1];
      return document.getElementById(id);
    });
    assert.equal(await heldFilter.evaluate((e) => e?.isConnected), true);
    await changeScope.evaluate((button) => button.click());
    await page.waitForFunction(
      ([e, paint]) => e.style.backgroundImage === paint,
      [await track.elementHandle(), originalPaint],
    );
    assert.equal(await heldFilter.evaluate((e) => e.isConnected), false);
    await page.mouse.up();
    assert.equal(await playback.getAttribute("aria-checked"), "true");
    const trigger = page.getByRole("button", { name: "Choose animal" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Animal settings" });
    const input = dialog.getByRole("combobox");
    await input.fill("Cat");
    await input.press("ArrowDown");
    const list = page.getByRole("listbox");
    await list.waitFor();
    assert.equal(
      await list.evaluate((e) =>
        getComputedStyle(e).getPropertyValue("--lenso-glass-refraction-mode").trim(),
      ),
      "off",
    );
    await input.dispatchEvent("compositionstart", { data: "" });
    await input.dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
      keyCode: 229,
    });
    await input.dispatchEvent("compositionend", { data: "猫" });
    assert.equal(
      await input.getAttribute("aria-expanded"),
      "true",
      "IME confirmation keeps the suggestion list open",
    );
    await input.press("Escape");
    await list.waitFor({ state: "hidden" });
    assert.ok(await dialog.isVisible());
    assert.ok(await input.evaluate((e) => e === document.activeElement));
    await input.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.ok(await trigger.evaluate((e) => e === document.activeElement));
    console.log(
      engine.name(),
      "scoped refraction, fusion, popup inheritance and two-stage Escape passed",
    );
  } finally {
    await browser.close();
  }
}
