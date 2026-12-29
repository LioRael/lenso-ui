// Isolate instrumentation from timed runs. A populated canvas alone cannot
// establish that new commands reached the worker or that old tiles were used.
export async function verify(page, url, filename) {
  await page.addInitScript(() => {
    const log = (window.paintLog = {
      sent: 0,
      gl: {},
      glContexts: 0,
      webgpu: { draws: 0, pixels: 0, copies: 0, submissions: 0 },
      answers: {},
      workers: 0,
      terminated: 0,
      used: 0,
      closed: 0,
    });
    for (const cls of [window.HTMLCanvasElement, window.OffscreenCanvas]) {
      if (!cls) continue;
      const get = cls.prototype.getContext;
      cls.prototype.getContext = function (kind, ...args) {
        if (kind === "webgl2" || kind === "webgl") log.glContexts++;
        return get.call(this, kind, ...args);
      };
    }
    // Count the actual six-vertex lens draws separately from mipmap passes.
    const queue = window.GPUQueue?.prototype;
    if (queue) {
      const copy = queue.copyExternalImageToTexture;
      queue.copyExternalImageToTexture = function (source, dest, size) {
        log.webgpu.copies++;
        log.webgpu.pixels += (size.width ?? size[0]) * (size.height ?? size[1]);
        return copy.call(this, source, dest, size);
      };
      const submit = queue.submit;
      queue.submit = function (commands) {
        log.webgpu.submissions++;
        return submit.call(this, commands);
      };
      const pass = GPURenderPassEncoder.prototype;
      const draw = pass.draw;
      pass.draw = function (...args) {
        if (args[0] === 6) log.webgpu.draws++;
        return draw.apply(this, args);
      };
    }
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
  const backend = process.env.GLASS_BACKEND;
  if (backend === "webgpu")
    await page.addInitScript(() => {
      const request = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await request.apply(this, args);
        window.devices = (window.devices ?? 0) + 1;
        window.destroyGlassDevice = () => device.destroy();
        return device;
      };
    });
  if (backend === "webgl")
    await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  // Both initial load and recovery must respect the selected graphics API.
  let glRequests = 0;
  page.on("request", (request) => {
    if (/\/scene-webgl-[^/]+\.js$/.test(new URL(request.url()).pathname)) glRequests++;
  });
  await page.goto(url.split("?")[0]);
  const records = [];
  async function sample(label) {
    await page.waitForTimeout(650);
    records.push({
      label,
      glRequests,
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
  if (backend === "webgpu") {
    if (glRequests) throw Error("WebGL scene loaded before device loss");
    // Destroy a live device with all four lenses mounted. A cold fallback
    // does not exercise migration of existing subscriptions and textures.
    await page.evaluate(() => {
      window.previousDevices = window.devices;
      window.destroyGlassDevice();
    });
    await page.waitForFunction(() => {
      const { tiles } = window.workload.audit();
      return (
        window.devices > window.previousDevices &&
        tiles.length === 4 &&
        tiles.every(([actual]) => actual === "webgpu")
      );
    });
    await sample("device-loss");
    if (await page.evaluate(() => window.paintLog.glContexts))
      throw Error("WebGL requested during WebGPU lifecycle");
  }
  await page.evaluate(() => window.workload.unmount());
  await sample("end");
  // A healthy WebGL fallback otherwise makes a broken WebGPU renderer pass.
  if (backend) {
    if (glRequests !== Number(backend === "webgl"))
      throw Error("Unexpected WebGL scene request count " + glRequests);
    for (const r of records) {
      if (r.issues.length) throw Error(JSON.stringify(r.issues));
      if (["released", "end"].includes(r.label)) {
        if (r.canvases) throw Error("Canvases still mounted at " + r.label);
        continue;
      }
      if (r.label === "remount") continue;
      // A ready lens can hide an idle contour that blocks the next drag.
      if (r.label === "cold" && r.fusion[0]?.["data-lenso-fusion-contour-compute"] !== backend)
        throw Error("Fusion contour did not finish warming on " + backend);
      const expected = backend;
      if (r.fused !== 10 || r.tiles.length !== 4 || r.tiles.some(([actual]) => actual !== expected))
        throw Error(
          "Expected four " + expected + " outputs at " + r.label + ": " + JSON.stringify(r.tiles),
        );
    }
    if (backend === "webgpu" && records[1].webgpu.draws <= records[0].webgpu.draws)
      throw Error("Scrolling did not draw WebGPU lenses");
  }
  return records;
}
