// Isolate instrumentation from timed runs. A populated canvas alone cannot
// establish that new commands reached the worker or that old tiles were used.
export async function verify(page, url, filename) {
  await page.addInitScript(() => {
    const log = (window.paintLog = {
      sent: 0,
      gl: {},
      answers: {},
      workers: 0,
      terminated: 0,
      used: 0,
      closed: 0,
    });
    const gl = window.WebGL2RenderingContext?.prototype;
    if (gl) {
      for (const name of [
        "getError",
        "texImage2D",
        "texSubImage2D",
        "generateMipmap",
        "drawArrays",
        "blitFramebuffer",
        "copyTexSubImage2D",
      ]) {
        const method = gl[name];
        gl[name] = function (...args) {
          log.gl[name] = (log.gl[name] ?? 0) + 1;
          if (name === "texImage2D" || name === "texSubImage2D") {
            const src = args.at(-1);
            if (src instanceof HTMLCanvasElement) {
              const area = args.length === 9 ? args[4] * args[5] : src.width * src.height;
              log.gl.canvasPixels = (log.gl.canvasPixels ?? 0) + area;
            }
          }
          return method.apply(this, args);
        };
      }
    }
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    const bitmaps = new WeakSet();
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
      if (bitmaps.has(source)) log.used++;
      return draw.call(this, source, ...rest);
    };
    const close = ImageBitmap.prototype.close;
    ImageBitmap.prototype.close = function () {
      if (bitmaps.has(this)) log.closed++;
      return close.call(this);
    };
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.track = String(args[0]).includes("scene-raster-worker");
        if (this.track) {
          log.workers++;
          this.addEventListener("message", ({ data }) => {
            const kind = data.backend ?? "empty";
            log.answers[kind] = (log.answers[kind] ?? 0) + 1;
            if (data.bitmap) bitmaps.add(data.bitmap);
          });
        }
      }
      postMessage(...args) {
        if (this.track) log.sent++;
        return super.postMessage(...args);
      }
      terminate() {
        if (this.track) log.terminated++;
        super.terminate();
      }
    };
  });
  await page.goto(url.split("?")[0]);
  const records = [];
  async function sample(label) {
    await page.waitForTimeout(650);
    records.push({
      label,
      ...(await page.evaluate(() => ({
        ...window.paintLog,
        ...window.workload.audit(),
        issues: window.issues,
        fusion: [...document.querySelectorAll("[data-lenso-glass-fusion]")].map((n) =>
          Object.fromEntries(
            n
              .getAttributeNames()
              .filter((k) => k.startsWith("data-"))
              .map((k) => [k, n.getAttribute(k)]),
          ),
        ),
      }))),
    });
    await page.screenshot({ path: filename + "-" + label + ".png" });
  }
  await page.waitForSelector("#drag canvas[data-glass-renderer]");
  await sample("cold");
  for (const y of [40, 0]) {
    await page.evaluate((y) => (document.querySelector("#feed").scrollTop = y), y);
    await sample("scroll" + y);
  }
  await page.evaluate(() => (document.querySelector("#swatch").style.background = "#2772fb"));
  await sample("edit");
  for (const x of [12, 64, 0]) {
    await page.evaluate(
      (x) => (document.querySelector("#drag").style.transform = "translateX(" + x + "px)"),
      x,
    );
    await sample("drag" + x);
  }
  for (const y of [8, 80, 0]) {
    await page.evaluate(
      (y) => (document.querySelector("[data-cell]").style.transform = "translateY(" + y + "px)"),
      y,
    );
    await sample("fusion" + y);
  }
  await page.evaluate(() => window.workload.unmount());
  await sample("released");
  await page.evaluate(() => window.workload.mount());
  await sample("remount");
  await sample("settled");
  await page.evaluate(() => window.workload.unmount());
  await sample("end");
  return records;
}
