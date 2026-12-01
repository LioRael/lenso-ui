import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = process.env.DOCS_URL ?? "http://127.0.0.1:4337";
const backdropUrl =
  "/@fs" + new URL("../../../packages/glass/src/backdrop.ts", import.meta.url).pathname;
// A 24 fps H.264 fixture, one second of red followed by one second of blue.
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    for (const nested of [false, true]) {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const media =
        '<video muted playsinline preload="auto"><source src="/test/backdrop-video.mp4" type="video/mp4"></video>';
      await page.route(base + "/__video", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><style>body{margin:0;height:300vh} main,video{width:320px;height:180px} video{display:block;object-fit:cover;object-position:25% 50%}.lens{position:absolute;top:12px;width:72px;height:54px}</style>
          <section style="position:relative">
          ${nested ? `<main>${media}<span>Caption</span></main>` : media}
          <div class="lens" style="left:10px"></div><div class="lens" style="left:100px"></div><div class="lens" style="left:200px"></div></section>`,
        }),
      );
      await page.goto(base + "/__video", { waitUntil: "domcontentloaded" });
      await page.evaluate(
        async ({ url, publicGlass }) => {
          const optics = await import(url);
          const video = document.querySelector("video");
          if (!video.closest("main"))
            video.poster =
              "data:image/svg+xml," +
              encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="lime"/></svg>',
              );
          window.reads = 0;
          const draw = CanvasRenderingContext2D.prototype.drawImage;
          CanvasRenderingContext2D.prototype.drawImage = function (input, ...args) {
            if (input === video) window.reads++;
            return draw.call(this, input, ...args);
          };
          window.frames = 0;
          window.outstanding = new Set();
          window.maxOutstanding = 0;
          const request = video.requestVideoFrameCallback.bind(video);
          const cancel = video.cancelVideoFrameCallback.bind(video);
          video.requestVideoFrameCallback = (callback) => {
            const id = request((...args) => {
              window.outstanding.delete(id);
              window.frames++;
              callback(...args);
            });
            window.outstanding.add(id);
            window.maxOutstanding = Math.max(window.maxOutstanding, window.outstanding.size);
            return id;
          };
          video.cancelVideoFrameCallback = (id) => {
            window.outstanding.delete(id);
            cancel(id);
          };
          const source = video.closest("main") ?? video;
          source.setAttribute("data-lenso-backdrop", "");
          window.stops = [...document.querySelectorAll(".lens")].map((lens) =>
            publicGlass ? optics.attachGlass(lens) : optics.copyBackdrop(lens, source),
          );
          window.allColor = (channel) => {
            const copies = [...document.querySelectorAll("[inert] canvas")];
            return (
              copies.length === window.stops.length &&
              copies.every((canvas) => {
                const color = canvas.getContext("2d").getImageData(1, 1, 1, 1).data;
                return (
                  color[channel] > 210 &&
                  color[(channel + 1) % 3] < 65 &&
                  color[(channel + 2) % 3] < 65 &&
                  color[3] === 255
                );
              })
            );
          };
        },
        {
          url: engine === webkit ? backdropUrl.replace("/backdrop.ts", "/index.ts") : backdropUrl,
          publicGlass: engine === webkit,
        },
      );
      const video = page.locator("video");
      await page.waitForFunction((color) => window.allColor(color), nested ? 0 : 1);
      assert.equal(await video.count(), 1);
      assert.equal(
        await page
          .locator("[inert] canvas")
          .first()
          .evaluate((e) => getComputedStyle(e).objectFit),
        "cover",
      );
      if (nested) assert.equal(await page.locator("[inert] span").count(), 3);
      await video.evaluate((e) => e.play());
      await page.waitForFunction(() => window.frames >= 4);
      const before = await page.evaluate(() => [window.reads, window.frames]);
      await page.waitForFunction(() => window.allColor(2));
      const after = await page.evaluate(() => [window.reads, window.frames]);
      assert.equal(
        after[0] - before[0],
        after[1] - before[1],
        "one video sample per decoded frame across all lenses",
      );
      await video.evaluate((e) => e.pause());
      await page.waitForFunction(() => window.outstanding.size === 0);
      const paused = await page.evaluate(() => window.reads);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.reads), paused);
      await video.evaluate((e) => {
        e.currentTime = 0.25;
      });
      await page.waitForFunction(() => window.allColor(0));
      const seek = await video.evaluate((element) => {
        const reference = document.createElement("canvas").getContext("2d");
        reference.drawImage(element, 0, 0);
        const pixel = (context) => [...context.getImageData(1, 1, 1, 1).data];
        return {
          expected: pixel(reference),
          copies: [...document.querySelectorAll("[inert] canvas")].map((copy) =>
            pixel(copy.getContext("2d")),
          ),
        };
      });
      for (const actual of seek.copies) assert.deepEqual(actual, seek.expected);
      await video.evaluate((e) => {
        e.loop = true;
        return e.play();
      });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForFunction(() => window.outstanding.size === 0);
      const offscreen = await page.evaluate(() => window.reads);
      await page.waitForTimeout(200);
      assert.equal(await page.evaluate(() => window.reads), offscreen);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForFunction(() => window.outstanding.size === 1);
      await page.evaluate(() => window.stops.pop()());
      await page.waitForFunction(() => window.allColor(2));
      await page.evaluate(() => {
        for (const stop of window.stops) stop();
      });
      assert.equal(await page.locator("[inert] canvas").count(), 0);
      assert.deepEqual(
        await page.evaluate(() => [window.maxOutstanding, window.outstanding.size]),
        [1, 0],
      );
      assert.deepEqual(errors, []);
      console.log(
        engine.name(),
        nested ? "nested" : "direct",
        "video frames, pause, seek, offscreen and disposal passed",
      );
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
