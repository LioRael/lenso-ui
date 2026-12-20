// Separate visual pass. Pixel reads and deliberate layer isolation must never
// share the timing trace. Sample pre-paint canvas state, not the physical panel.
import { chromium, webkit } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
const [site, out, engine = "chromium"] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const server = await startStaticServer(site);
const browser = await { chromium, webkit }[engine].launch({ headless: engine === "webkit" });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 850 }, deviceScaleFactor: 2 });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(server.base + "/cn");
  await p.waitForTimeout(1800);
  const output = await p.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const probe = document.createElement("canvas");
    probe.width = 96;
    probe.height = 16;
    const ctx = probe.getContext("2d", { willReadFrequently: true });
    function sample() {
      const c =
        document.querySelector("header nav canvas[data-glass-renderer]") ??
        document.querySelector("header canvas[data-glass-renderer]");
      if (!c) return null;
      ctx.clearRect(0, 0, 96, 16);
      ctx.drawImage(c, 0, 0, 96, 16);
      const bytes = ctx.getImageData(0, 0, 96, 16).data;
      return {
        t: performance.now(),
        y: scrollY,
        backend: c.dataset.glassBackend,
        width: c.width,
        pixels: [...bytes],
      };
    }
    const ys = [
      0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 480, 512, 544, 576, 608,
      640, 672, 704, 736, 992, 1152, 832, 512, 224, 32, 0,
    ];
    const steady = [],
      moving = [];
    for (const y of new Set(ys)) {
      scrollTo(0, y);
      await frame();
      await frame();
      await frame();
      await new Promise((r) => setTimeout(r, 90));
      steady.push(sample());
    }
    scrollTo(0, 0);
    await frame();
    await frame();
    for (const y of ys) {
      scrollTo(0, y);
      await frame();
      moving.push(sample());
    }
    const gl = document.createElement("canvas").getContext("webgl2");
    return {
      steady,
      moving,
      timer: !!gl?.getExtension("EXT_disjoint_timer_query_webgl2"),
      bands: document
        .getAnimations()
        .filter((a) => a.timeline?.constructor.name === "ScrollTimeline").length,
    };
  });
  await writeFile(out + "/scroll.json", JSON.stringify(output));
  await p.goto(server.base + "/cn/docs/react/components/tab-bar");
  const preview = p.locator("[data-story-preview]").first();
  await p.locator("[data-component-story] [data-ready]").first().waitFor({ state: "attached" });
  await preview.evaluate((n) => n.scrollIntoView({ block: "center", behavior: "instant" }));
  await p.waitForTimeout(900);
  const item = preview
    .locator('[data-lenso-slot="tab-bar-link"],[data-lenso-slot="tab-bar-button"]')
    .first();
  const rect = await item.boundingBox();
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  const states = [];
  const read = async (label) => {
    states.push(
      await preview.evaluate((n, label) => {
        const under = n.querySelector("[data-lenso-slot=tab-bar-highlight-optics]");
        const css = under && getComputedStyle(under);
        return {
          label,
          visible: under?.checkVisibility?.({ opacityProperty: true }),
          filter: css?.filter,
          t: performance.now(),
          ink: under?.getBoundingClientRect().toJSON(),
          tiles: [...n.querySelectorAll("canvas[data-glass-renderer]")].map((c) => [
            c.dataset.glassBackend,
            c.dataset.glassRenderer,
            c.checkVisibility?.({ opacityProperty: true }),
            c.getBoundingClientRect().toJSON(),
          ]),
          mask: n
            .querySelector("[data-lenso-slot=tab-bar-indicator]")
            ?.getBoundingClientRect()
            .toJSON(),
        };
      }, label),
    );
  };
  await read("rest");
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.waitForTimeout(320);
  await read("hold");
  for (let i = 1; i <= 16; i++) {
    await p.mouse.move(x + (rect.width * 1.25 * i) / 16, y);
    await read("drag");
  }
  await p.waitForTimeout(380);
  const region = await preview.boundingBox();
  const clip = {
    x: Math.max(0, region.x),
    y: Math.max(0, region.y),
    width: Math.min(1280 - region.x, region.width),
    height: Math.min(850 - region.y, region.height),
  };
  const snap = (label) => p.screenshot({ path: out + "/" + label + ".png", clip });
  await read("lifted");
  await snap("lifted");
  const control = await p.addStyleTag({
    content:
      '[data-story-preview] [data-lenso-slot="tab-bar-highlight-optics"] {filter:none!important}',
  });
  await p.waitForTimeout(100);
  await read("isolated");
  await snap("isolated");
  await control.evaluate((n) => n.remove());
  await p.waitForTimeout(100);
  await read("restored");
  await snap("restored");
  await p.mouse.up();
  await read("up");
  await p.waitForTimeout(650);
  await read("released");
  await snap("released");
  await writeFile(out + "/tabs.json", JSON.stringify({ states, errors }));
} finally {
  await browser.close();
  await server.close();
}
