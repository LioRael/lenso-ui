// Checking data-glass-backend alone misses GL contexts on rims and workers.
// Install the check before any application code and keep it across navigations.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { startStaticServer } from "./static-server.mjs";
import { verifyFusionWorker } from "./glass-worker.mjs";

function audit() {
  const realm = typeof document === "undefined" ? "worker" : "page";
  console.log("glass-audit:init " + realm);
  for (const cls of [globalThis.HTMLCanvasElement, globalThis.OffscreenCanvas]) {
    if (!cls) continue;
    const get = cls.prototype.getContext;
    cls.prototype.getContext = function (kind, ...args) {
      if (kind === "webgl2" || kind === "webgl")
        console.log("glass-audit:unexpected " + realm + " " + kind);
      if (kind === "webgpu") console.log("glass-audit:surface " + realm);
      return get.call(this, kind, ...args);
    };
  }
  const request = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    const device = await request.apply(this, args);
    device.addEventListener("uncapturederror", (event) =>
      console.log("glass-audit:unexpected " + event.error.message),
    );
    return device;
  };
}

const server = await startStaticServer();
const browser = await chromium.launch({
  headless: process.env.HEADED !== "1",
  channel: process.env.CHANNEL,
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 920 },
    deviceScaleFactor: 2,
  });
  const events = [],
    errors = [];
  page.on("console", (msg) => {
    if (msg.text().startsWith("glass-audit:")) events.push(msg.text().slice(12));
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (/\/scene-webgl-[^/]+\.js$/.test(new URL(request.url()).pathname))
      errors.push(request.url());
  });
  await page.addInitScript(audit);
  await page.route("**/*worker*.js", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: "(" + audit.toString() + ")();\n" + (await response.text()),
    });
  });
  const base = server.base + "/cn/glass-lab/";
  const face = 'canvas[data-glass-backend="webgpu"]';
  const direct = async (n) =>
    page.waitForFunction(
      ([selector, count]) =>
        [...document.querySelectorAll(selector)].filter((c) => c.style.visibility === "hidden")
          .length === count,
      [face, n],
    );
  const button = (name) => page.getByRole("button", { name, exact: true }).first();
  await page.goto(base);
  await page
    .locator("[data-lenso-glass-fusion] " + face)
    .first()
    .waitFor({ state: "attached" });
  await button("照片选项").click();
  await page
    .locator('[data-lenso-slot="menu-surface"] ' + face)
    .first()
    .waitFor({ state: "attached" });
  await page.keyboard.press("Escape");
  const lens = page.getByLabel("可移动透镜");
  await lens.scrollIntoViewIfNeeded();
  await lens.press("ArrowRight");
  await lens.locator(face).waitFor({ state: "attached" });
  assert.equal(await verifyFusionWorker(page), 16);
  await page.goto(base + "?gpu=1");
  await direct(16);
  for (const name of ["彩条", "照片", "波纹"]) {
    await button(name).click();
    await page.waitForFunction(
      (name) =>
        [...document.querySelectorAll('button[aria-pressed="true"]')].some(
          (b) => b.textContent.trim() === name,
        ),
      name,
    );
    await direct(16);
  }
  await button("演示重叠").click();
  await direct(14);
  await button("复位").click();
  await direct(16);
  await page.setViewportSize({ width: 1240, height: 960 });
  await direct(16);
  await page.goto(base + "?gpu=menu");
  await direct(1);
  await button("场景菜单").click();
  await page.getByText("主菜单 · GPU 直接合成", { exact: true }).waitFor();
  await page.getByRole("menuitem", { name: "外观" }).hover();
  await page.getByText("深色", { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.getByText("触发器 · GPU 直接合成", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(
    events.filter((e) => e.startsWith("unexpected")),
    [],
  );
  assert.ok(events.includes("surface worker"), JSON.stringify(events));
  assert.ok(events.includes("surface page"));
  console.log(
    browser.version(),
    "WebGPU scenes, raster worker, lenses, overlap, menu and submenu passed",
    events,
  );
} finally {
  await browser.close();
  await server.close();
}
