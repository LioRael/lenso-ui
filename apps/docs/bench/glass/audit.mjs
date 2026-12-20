// Inventory hydrated production examples. CSS material is intentional for
// thick surfaces. Never infer a renderer from a component or variant name.
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
const [site, out, engine = "chromium", ...selected] = process.argv.slice(2);
const directory = "/en/docs/react/components";
const names = selected.length
  ? selected
  : (await readdir(site + directory)).filter((name) => !name.includes("."));
const server = await startStaticServer(site);
const browser = await { chromium, webkit }[engine].launch({
  args: engine === "chromium" ? ["--use-angle=metal", "--enable-gpu"] : [],
});
await mkdir(out, { recursive: true });
function snapshot() {
  const examples = document.querySelectorAll("[data-story-preview]");
  const rows = [];
  const selector =
    "[data-material],[data-knob-material],[data-lenso-slot*='indicator'],[data-lenso-slot*='highlight'],[data-lenso-slot*='refraction'],[data-material-lens],[data-lenso-glass-surface],[data-glass=true],[data-lenso-glass-fusion],[data-lenso-magnifier],[data-lenso-slot=scroll-edge],[data-variant=glass]";
  const suspects = new Set(document.querySelectorAll(selector));
  for (const child of document.querySelectorAll(
    "canvas[data-glass-renderer],canvas[data-lenso-live-rim]",
  ))
    suspects.add(child.parentElement);
  for (const node of document.querySelectorAll("[data-story-preview] [data-lenso-slot]")) {
    const style = getComputedStyle(node);
    if (style.backdropFilter && style.backdropFilter !== "none") suspects.add(node);
  }
  for (const n of document.querySelectorAll(
    "[data-story-preview] input[data-copy], [data-story-preview] textarea[data-copy]",
  ))
    suspects.add(n);
  for (const n of suspects) {
    if (
      !n.closest(
        "[data-story-preview],[data-lenso-slot=menu-surface],[data-lenso-slot=select-surface],[data-lenso-slot=menu-popup],[data-lenso-slot=select-popover],[role=dialog]",
      )
    )
      continue;
    const r = n.getBoundingClientRect();
    const canvas = n.querySelector(":scope > canvas[data-glass-renderer]");
    const css = getComputedStyle(n);
    const rect = [r.x, r.y, r.width, r.height].map(Math.round);
    const backend = canvas?.dataset.glassBackend;
    const reason =
      !r.width || !r.height || css.visibility === "hidden"
        ? "hidden"
        : n.closest("[data-material-opaque],[data-lenso-glass-opaque],[data-contrast=increased]") ||
            matchMedia("(forced-colors:active)").matches
          ? "accessibility"
          : n.hasAttribute("data-lenso-glass-fused")
            ? "group"
            : backend
              ? "texture"
              : n.dataset.material === "thick"
                ? "thick"
                : n.querySelector("[data-material-lens]")
                  ? "child lens"
                  : n.dataset.lensoSlot === "scroll-edge"
                    ? "native edge"
                    : css.backdropFilter !== "none"
                      ? "native filter"
                      : "no direct texture";
    const rim = n.querySelector(
      ":scope > canvas[data-lenso-live-rim],:scope > [data-lenso-glass-outline]",
    );
    function pixels(canvas) {
      if (!canvas?.width || !canvas.height) return;
      try {
        const probe = document.createElement("canvas");
        probe.width = probe.height = 32;
        const pen = probe.getContext("2d");
        pen.drawImage(canvas, 0, 0, 32, 32);
        const data = pen.getImageData(0, 0, 32, 32).data;
        let painted = 0,
          hash = 0;
        for (let i = 0; i < data.length; i++) {
          if (i % 4 === 3 && data[i]) painted++;
          hash = (Math.imul(hash, 31) + data[i]) | 0;
        }
        return [painted, hash];
      } catch {
        return "unreadable";
      }
    }
    let visible = !!(
      r.width &&
      r.height &&
      css.visibility === "visible" &&
      r.right > 0 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.left < innerWidth
    );
    for (let a = n; a && visible; a = a.parentElement)
      if (+getComputedStyle(a).opacity === 0) visible = false;
    function shown(el) {
      if (!el || !visible) return false;
      const r = el.getBoundingClientRect();
      return !!(
        r.width &&
        r.height &&
        r.right > 0 &&
        r.bottom > 0 &&
        r.left < innerWidth &&
        r.top < innerHeight &&
        (el.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ??
          +getComputedStyle(el).opacity > 0)
      );
    }
    const field = n.style.getPropertyValue("--lg-field-texture");
    rows.push({
      fieldBackground: !!field && css.backgroundImage.includes(field),
      textureVisible: shown(canvas),
      rimVisible: shown(rim),
      visible,
      focus: n.matches(":focus-within"),
      knob: n.dataset.knobMaterial,
      pixels: pixels(canvas),
      rim: pixels(rim),
      ink: css.filter.slice(0, 140),
      shadow: css.boxShadow.slice(0, 220),
      mask: css.maskImage.slice(0, 80),
      fill: css.backgroundColor,
      transform: css.transform,

      slot: n.closest("[data-lenso-slot]")?.dataset.lensoSlot,
      material: n.dataset.material,
      variant: n.dataset.variant,
      backend,
      renderer: canvas?.dataset.glassRenderer,
      reason,
      rect,
      copy: n.dataset.copy,
      opacity: css.opacity,
      filter: css.backdropFilter?.slice(0, 90),
    });
  }
  return {
    examples: examples.length,
    media: Object.fromEntries(
      [
        "forced-colors:active",
        "prefers-reduced-motion:reduce",
        "prefers-reduced-transparency:reduce",
        "prefers-color-scheme:dark",
      ].map((q) => [q, matchMedia("(" + q + ")").matches]),
    ),
    disabled: document.querySelectorAll(
      "[data-story-preview] :disabled,[data-story-preview] [aria-disabled=true]",
    ).length,
    rows,
    focus: document.activeElement?.dataset?.lensoSlot,
    ink: [...document.querySelectorAll("[data-story-preview] *")]
      .filter((n) => getComputedStyle(n).filter.includes("url("))
      .map((n) => [n.dataset.lensoSlot, getComputedStyle(n).filter.slice(0, 130)]),
    filters: [...document.querySelectorAll("filter")].map((n) => [
      n.id,
      n.querySelectorAll("feDisplacementMap").length,
    ]),
  };
}
try {
  const pending = [...names];
  async function audit() {
    while (pending.length) {
      const name = pending.shift();
      const p = await browser.newPage({ viewport: { width: 1440, height: 950 } });
      p.setDefaultTimeout(12000);
      const result = { name, errors: [] };
      p.on("pageerror", (e) => result.errors.push(e.message));
      try {
        await p.goto(server.base + directory + "/" + name, { waitUntil: "domcontentloaded" });
        await p
          .locator("[data-component-story] [data-ready]")
          .first()
          .waitFor({ state: "attached", timeout: 4000 })
          .catch(() => {});
        await p.waitForTimeout(100);
        const first = p.locator("[data-story-preview]").first();
        if (await first.count())
          await first.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
        await p.waitForTimeout(280);
        result.light = await p.evaluate(snapshot);
        result.controls = await p
          .locator("[data-component-story] button")
          .evaluateAll((list) =>
            list
              .map((n) => [
                n.dataset.lensoSlot,
                n.getAttribute("aria-label"),
                n.innerText.slice(0, 50),
              ])
              .slice(0, 32),
          );
        const variant = p.locator('[data-component-story] [aria-label="variant"]:visible').first();
        if (await variant.count()) {
          await variant.click({ timeout: 3000 });
          await p.waitForTimeout(250);
          await p.getByRole("option").first().waitFor({ state: "visible", timeout: 5000 });
          result.variants = await p.getByRole("option").allInnerTexts();
          if (process.env.VARIANTS) {
            await p.keyboard.press("Escape");
            await p.waitForTimeout(600);
            const initial = await variant.innerText();
            for (const choice of new Set([...result.variants, initial])) {
              if (!choice || choice.includes("#")) continue;
              try {
                if ((await variant.innerText()) !== choice) {
                  await variant.press("Enter");
                  const option = p.getByRole("option", { name: choice, exact: true }).first();
                  await option.waitFor({ state: "visible", timeout: 4500 });
                  await p.waitForTimeout(550);
                  if (result.variants.length === 2) {
                    await p.keyboard.press(choice === result.variants[1] ? "End" : "Home");
                    await p.keyboard.press("Enter");
                  } else await option.click({ timeout: 4500 });
                  await p.waitForTimeout(900);
                  if ((await variant.innerText()).trim() !== choice.trim())
                    throw Error("Expected " + choice + " but got " + (await variant.innerText()));
                }
                await first.evaluate((n) =>
                  n.scrollIntoView({ block: "center", behavior: "instant" }),
                );
                await p.waitForTimeout(350);
                result["variant/" + choice] = await p.evaluate(snapshot);
              } catch (error) {
                console.error(name, choice, error.message);
                (result.skipped ??= []).push(choice);
                await p.keyboard.press("Escape");
              }
            }
            await variant.click({ timeout: 2300 });
            await p.waitForTimeout(250);
          }
          const option = p.getByRole("option", { name: "glass", exact: true }).first();
          if (await option.count()) {
            await option.click();
            await first.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
            await p.waitForTimeout(600);
            result.glass = await p.evaluate(snapshot);
          } else await p.keyboard.press("Escape");
        }
        const glassToggle = p
          .locator('[data-component-story] [aria-label="glass"][role=switch]:visible')
          .first();
        if (await glassToggle.count()) {
          const off = (await glassToggle.getAttribute("aria-checked")) === "false";
          if (off) await glassToggle.click();
          await first.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
          await p.waitForTimeout(650);
          if ((await glassToggle.getAttribute("aria-checked")) === "true")
            result.glassOn = await p.evaluate(snapshot);
          else (result.skipped ??= []).push("glass");
        }
        const controls = {
          input: "input",
          "input-group": "input",
          "input-otp": "input",
          "number-field": "input",
          textarea: "textarea",
          textfield: "input",
          "button-group": "button",
          "toggle-button-group": "button",
          "tab-bar": "[data-lenso-slot=tab-bar-link],[data-lenso-slot=tab-bar-button]",
          tabs: "[role=tab]",
          "segmented-control": "[role=radio],[role=tab],button",
          switch: "[data-lenso-slot=switch-control]",
          slider: "[data-lenso-slot=slider-thumb],[role=slider]",
          "glass-button": "button",
          "glass-toggle-button": "button",
          "glass-container": "button",
          "search-field": "input",
          toolbar: "button",
          "navigation-bar": "button",
          "color-slider": "[role=slider]",
          "page-control": "button",
          "toggle-button": "button",
        };
        const opens = [
          "popover",
          "modal",
          "drawer",
          "alert-dialog",
          "action-sheet",
          "sheet",
          "share-sheet",
          "popup-button",
          "notification",
          "tooltip",
          "combo-box",
          "date-picker",
          "color-picker",
          "toast",
        ].includes(name);
        const target = controls[name] ?? (opens ? "button" : null);
        if (target && (await first.count())) {
          const control = first.locator(target).first();
          if (await control.count()) {
            await control.scrollIntoViewIfNeeded({ timeout: 1400 }).catch(() => {});
            const box = await control.boundingBox();
            if (box) {
              const x = box.x + box.width / 2,
                y = box.y + box.height / 2;
              await p.mouse.move(x, y);
              await p.waitForTimeout(130);
              result.hover = await p.evaluate(snapshot);
              await control.focus({ timeout: 1200 }).catch(() => {});
              result.focus = await p.evaluate(snapshot);
              await p.mouse.down();
              await p.waitForTimeout(180);
              result.press = await p.evaluate(snapshot);
              if (!opens) {
                await p.mouse.move(x + Math.max(40, box.width * 0.85), y, { steps: 8 });
                result.drag = await p.evaluate(snapshot);
                if (["tab-bar", "slider", "switch", "segmented-control", "tabs"].includes(name))
                  await p.screenshot({ path: out + "/" + name + "-drag.png" });
              }
              await p.mouse.up();
              await p.waitForTimeout(520);
              result.released = await p.evaluate(snapshot);
              await p.keyboard.press("Escape");
              await p.waitForTimeout(280);
              result.closed = await p.evaluate(snapshot);
            }
          }
        }
        if (name === "menu" || name === "select") {
          const item = p
            .locator(
              name === "menu"
                ? "[data-story-preview] [data-lenso-slot=menu-trigger]:visible"
                : "[data-story-preview] [role=combobox]:visible",
            )
            .first();
          if (await item.count()) {
            await item.scrollIntoViewIfNeeded();
            await item.focus();
            await p.evaluate(() => {
              window.motion = [];
              let start = performance.now();
              const sample = () => {
                const surface = document.querySelector(
                  "[data-lenso-slot=menu-surface],[data-lenso-slot=select-surface]",
                );
                window.motion.push([
                  performance.now() - start,
                  !!surface,
                  surface?.dataset.material,
                  surface?.getAttribute("data-material-resting"),
                  surface?.querySelector("canvas[data-glass-renderer]")?.dataset.glassBackend,
                  (surface?.matches("[data-material-lens]")
                    ? surface
                    : surface?.querySelector("[data-material-lens]")
                  )?.dataset.copy,
                  getComputedStyle(surface ?? document.body).transform,
                  getComputedStyle(surface ?? document.body).backdropFilter?.slice(0, 100),
                  surface?.getBoundingClientRect().toJSON(),
                  document.activeElement?.dataset.lensoSlot,
                ]);
                if (performance.now() - start < 2000) requestAnimationFrame(sample);
              };
              requestAnimationFrame(sample);
            });
            await p.keyboard.press("Enter");
            await p.waitForTimeout(840);
            result.open = await p.evaluate(snapshot);
            await p.keyboard.press("Escape");
            await p.waitForTimeout(650);
            result.motion = await p.evaluate(() => window.motion);
            result.closed = await p.evaluate(snapshot);
            result.focusRestored = await item.evaluate((n) => n === document.activeElement);
          }
        }
        if (name === "tab-bar") {
          for (const step of ["minimize", "restore"]) {
            const toggle = first
              .getByRole("button", {
                name: /minimize navigation|restore navigation|expand navigation/i,
              })
              .first();
            if (await toggle.count()) {
              await toggle.click({ timeout: 2200 });
              await p.waitForTimeout(720);
              result[step] = await p.evaluate(snapshot);
              result[step].minimized = await first.locator("[data-minimized]").count();
            }
          }
        }
        const disabled = p
          .locator('[data-component-story] [aria-label="disabled"]:visible')
          .first();
        if ((await disabled.count()) && (await disabled.getAttribute("role")) === "switch") {
          await disabled.click({ timeout: 1200 }).catch(() => {});
          await p.waitForTimeout(150);
          result.disabled = await p.evaluate(snapshot);
        }
        if (
          result.press ||
          result.glass ||
          result.light.rows.length ||
          ["surface", "card", "menu", "select"].includes(name)
        ) {
          await p.emulateMedia({ colorScheme: "dark" });
          await p.waitForTimeout(200);
          result.dark = await p.evaluate(snapshot);
          await p.emulateMedia({ reducedMotion: "reduce" });
          await p.waitForTimeout(200);
          result.reducedMotion = await p.evaluate(snapshot);
          await p.emulateMedia({ reducedMotion: "no-preference", forcedColors: "active" });
          await p.waitForTimeout(200);
          result.forced = await p.evaluate(snapshot);
        }
      } catch (e) {
        result.errors.push(String(e));
      }
      await writeFile(out + "/" + name + ".json", JSON.stringify(result));
      console.log(name, result.light?.examples, result.light?.rows.length, result.errors.length);
      await p.close();
    }
  }
  await Promise.all(Array.from({ length: Number(process.env.JOBS ?? 1) }, audit));
} finally {
  await browser.close();
  await server.close();
}
