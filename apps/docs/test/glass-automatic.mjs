// Marked fixtures cannot tell whether ordinary controls discover a source,
// composite interleaved content and release the old texture.
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
const base = process.env.DOCS_URL ?? "http://127.0.0.1:4310";
// Exercise the complete scene workflow with and without a WebGPU adapter.
// A separate fresh document below tests native paint without either backend.
for (const [engine, forceWebGL] of [
  [chromium, false],
  [webkit, false],
  [chromium, true],
]) {
  const browser = await engine.launch({ headless: process.env.HEADED !== "1" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    if (forceWebGL)
      await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/en/glass-lab", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await page.evaluate(async () => {
      const { mountAutomatic } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10000";
      document.body.prepend(host);
      window.endAuto = mountAutomatic(host);
      window.samples = () =>
        [...host.querySelectorAll("canvas[data-glass-renderer]")].map((c) => [
          ...c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data,
        ]);
    });
    const root = page.getByTestId("background");
    await root.waitFor();
    const color = async (channel) => {
      try {
        await page.waitForFunction(
          (channel) =>
            window.samples().length === 2 && window.samples().every((p) => p[channel] > 200),
          channel,
        );
      } catch (e) {
        console.log(
          engine.name(),
          errors,
          await root.evaluate((n) => [
            window.samples(),
            [...n.children].map((x) => [
              x.tagName,
              x.dataset,
              getComputedStyle(x).getPropertyValue("--lg-material"),
              x.getBoundingClientRect(),
            ]),
          ]),
        );
        throw e;
      }
    };
    await color(0);
    // A plain wrapper must not move positioned lenses behind a sibling
    // scroller. Direct siblings alone cannot detect this ordering bug.
    await root.evaluate((n) => {
      const wrapper = document.createElement("div");
      wrapper.append(...n.children);
      const feed = document.createElement("div");
      feed.style.cssText = "position:absolute;inset:0;overflow:auto";
      feed.innerHTML =
        '<div style="height:260px;background:blue"></div><div style="height:260px;background:lime"></div>';
      n.append(feed, wrapper);
    });
    await color(2);
    await root.evaluate((n) => {
      n.firstChild.scrollTop = 260;
    });
    await color(1);
    await root.evaluate((n) => n.replaceChildren(...n.lastChild.children));
    await color(0);
    // Only a sliver remains visible. Center samples alone would inspect
    // a hidden pixel and miss a resized or displaced optical field.
    const lensSize = await page.getByTestId("lens").evaluate((n) => {
      const c = n.querySelector("canvas[data-glass-renderer]");
      return [c.width, c.height, c.dataset.glassBackend];
    });
    for (const [margin, left, top, overflow, bg, channel, fx, fy] of [
      [0, -84, 80, "visible", "blue", 2, 0.825, 0.5],
      [0, 64, -38, "visible", "lime", 1, 0.5, 0.8],
      [80, -84, 80, "hidden", "red", 0, 0.825, 0.5],
      [80, 556, 80, "clip", "blue", 2, 0.175, 0.5],
      [80, 64, 218, "auto", "lime", 1, 0.5, 0.2],
      [0, 64, 80, "visible", "red", 0, 0.5, 0.5],
    ]) {
      await root.evaluate(
        (n, [margin, left, top, overflow, bg]) => {
          Object.assign(n.style, { marginLeft: margin + "px", overflow, backgroundColor: bg });
          Object.assign(n.querySelector("[data-testid=lens]").style, {
            left: left + "px",
            top: top + "px",
          });
        },
        [margin, left, top, overflow, bg],
      );
      await page.waitForFunction(
        ([channel, fx, fy, [width, height, backend]]) => {
          const c = document.querySelector('[data-testid="lens"] canvas[data-glass-renderer]');
          if (
            !c ||
            c.hidden ||
            c.width !== width ||
            c.height !== height ||
            c.dataset.glassBackend !== backend
          )
            return false;
          const p = c.getContext("2d").getImageData(fx * width, fy * height, 1, 1).data;
          return p[channel] > 200 && p[(channel + 1) % 3] < 170 && p[3] === 255;
        },
        [channel, fx, fy, lensSize],
      );
    }
    await root.evaluate((n) => {
      n.style.removeProperty("margin-left");
      n.style.removeProperty("overflow");
    });
    await color(0);
    // A rounded opaque card exposes its parent through the corners.
    // Verify that changing the radius changes the sampled layer as well.
    for (const [left, overflow, radius, channel] of [
      [0, "visible", "50%", 0],
      [90, "hidden", "50%", 2],
      [0, "visible", "100%", 0],
      [95, "auto", "200px 0 0 0 / 95px 0 0 0", 2],
      [0, "visible", "50%", 0],
      [0, "visible", "0", 2],
    ]) {
      await root.evaluate(
        (n, [left, overflow, radius]) => {
          n.parentElement.style.backgroundColor = "red";
          Object.assign(n.style, { backgroundColor: "blue", overflow, borderRadius: radius });
          Object.assign(n.querySelector("[data-testid=lens]").style, {
            left: left + "px",
            top: "0px",
          });
        },
        [left, overflow, radius],
      );
      await page.waitForFunction(
        ([channel, backend]) => {
          const c = document.querySelector('[data-testid="lens"] canvas[data-glass-renderer]');
          if (!c || c.hidden || c.dataset.glassBackend !== backend) return false;
          const p = c.getContext("2d").getImageData(c.width >> 1, c.height >> 1, 1, 1).data;
          return (
            window.samples().some((pixel) => pixel[2] > 210 && pixel[0] < 175) &&
            p[channel] > 210 &&
            p[channel] - p[2 - channel] > 30 &&
            p[3] > 230
          );
        },
        [channel, lensSize[2]],
      );
    }
    await root.evaluate((n) => {
      n.parentElement.style.removeProperty("background-color");
      n.style.removeProperty("border-radius");
      n.style.removeProperty("overflow");
      n.style.backgroundColor = "red";
      Object.assign(n.querySelector("[data-testid=lens]").style, { left: "64px", top: "80px" });
    });
    await color(0);
    // The DOM applies these effects to the completed card. Change its
    // paint on every step so an old texture cannot satisfy the assertion.
    for (const [property, value, paint, channel] of [
      ["opacity", "0.65", "blue", 2],
      ["clipPath", "inset(0 round 45px)", "lime", 1],
      ["maskImage", "linear-gradient(black,transparent)", "red", 0],
      ["mixBlendMode", "multiply", "blue", 2],
      ["filter", "invert(1)", "lime", 1],
      ["backdropFilter", "invert(1)", "transparent", 0],
    ]) {
      await root.evaluate(
        (n, [property, value, paint]) => {
          n.parentElement.style.backgroundColor = "cyan";
          Object.assign(n.style, {
            backgroundColor: paint,
            opacity: "1",
            clipPath: "none",
            maskImage: "none",
            mixBlendMode: "normal",
            filter: property === "backdropFilter" ? "invert(1)" : "none",
            backdropFilter: "none",
            [property]: value,
          });
        },
        [property, value, paint],
      );
      await page.waitForFunction(
        ([channel, backend]) => {
          const canvases = document.querySelectorAll(
            '[data-testid="background"] canvas[data-glass-renderer]',
          );
          const pixels = window.samples();
          return (
            canvases.length === 2 &&
            [...canvases].every((c) => !c.hidden && c.dataset.glassBackend === backend) &&
            pixels.length === 2 &&
            pixels.every((p) => p[channel] > 210 && p[(channel + 1) % 3] < 170 && p[3] === 255)
          );
        },
        [channel, lensSize[2]],
      );
    }
    // Cyan becomes red in the shared scene, then cyan again when the
    // browser inverts the entire card. Check the final composited pixel.
    const center = await page.screenshot({ clip: { x: 126, y: 108, width: 4, height: 4 } });
    const composited = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const ctx = document.createElement("canvas").getContext("2d");
      ctx.drawImage(image, 0, 0);
      return [...ctx.getImageData(2, 2, 1, 1).data];
    }, center.toString("base64"));
    assert.ok(
      composited[0] + 40 < Math.min(composited[1], composited[2]),
      JSON.stringify(composited),
    );
    await root.evaluate((n) => {
      n.parentElement.style.removeProperty("background-color");
      for (const name of [
        "opacity",
        "clip-path",
        "mask-image",
        "mix-blend-mode",
        "filter",
        "backdrop-filter",
      ])
        n.style.removeProperty(name);
      n.style.backgroundColor = "red";
    });
    await color(0);
    // A canceled decode must release the pending cache entry. Ordinary
    // navigation rarely interrupts a decode at precisely this point.
    assert.deepEqual(
      await page.getByTestId("lens").evaluate(async (node) => {
        const { prewarmGlass } = await import("/test/glass-scope-fixture.tsx");
        const probe = node.cloneNode(false);
        probe.style.width = "137px";
        node.after(probe);
        const decode = HTMLImageElement.prototype.decode;
        try {
          HTMLImageElement.prototype.decode = function () {
            if (this.src.startsWith("data:image/png"))
              return Promise.reject(new DOMException("Loading was canceled.", "EncodingError"));
            return decode.call(this);
          };
          const canceled = await prewarmGlass(probe);
          HTMLImageElement.prototype.decode = decode;
          return [canceled, await prewarmGlass(probe)];
        } finally {
          HTMLImageElement.prototype.decode = decode;
          probe.remove();
        }
      }),
      [false, true],
    );
    await root.evaluate(
      (n) => (n.style.background = "radial-gradient(circle at 50% 50%, lime, lime)"),
    );
    await color(1);
    await root.evaluate((n) => {
      const c = document.createElement("canvas");
      c.width = c.height = 20;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 20, 20);
      n.style.background = "url(" + c.toDataURL() + ") center / cover";
    });
    await color(2);
    await root.evaluate((n) => (n.style.background = "blue"));
    await color(2);
    // A primary-color assertion cannot distinguish the two platform tone
    // curves. Probe the known macOS Regular endpoints on both backends.
    for (const [mode, expected] of [
      ["light", 139],
      ["dark", 45],
    ]) {
      await root.evaluate((n, mode) => {
        for (const el of n.children) {
          el.style.setProperty("--lenso-glass-platform", "macos", "important");
          el.style.setProperty("--lenso-material-action-mode", mode, "important");
          el.style.setProperty("--lenso-glass-clarity", "0", "important");
        }
        n.style.background = "black";
      }, mode);
      await page.waitForFunction(
        (expected) =>
          window.samples().length === 2 &&
          window.samples().every((p) => p[3] === 255 && Math.abs(p[0] - expected) < 3),
        expected,
      );
    }
    await root.evaluate((n) => {
      for (const el of n.children)
        for (const p of [
          "--lenso-glass-platform",
          "--lenso-material-action-mode",
          "--lenso-glass-clarity",
        ])
          el.style.removeProperty(p);
      n.style.background = "blue";
    });
    await color(2);
    // Outer decoration should not prevent interior sampling. Changing just
    // the blend mode must invalidate the previously shared background.
    await root.evaluate((n) => {
      n.style.border = "3px solid white";
      n.style.boxShadow = "0 4px 12px #0004, 0 2px 5px #0002";
      n.style.background = "linear-gradient(yellow,yellow),red";
      n.style.backgroundBlendMode = "multiply";
    });
    await color(0);
    await root.evaluate((n) => (n.style.backgroundBlendMode = "screen"));
    await color(1);
    await root.evaluate((n) => {
      n.style.border = "";
      n.style.boxShadow = "";
      n.style.backgroundBlendMode = "";
      n.style.background = "blue";
    });
    await color(2);
    const splitColors = async (left, right) =>
      page.waitForFunction(
        ([left, right]) => {
          const [a, b] = window.samples();
          return a?.[left] > 200 && a?.[right] < 180 && b?.[right] > 200 && b?.[left] < 180;
        },
        [left, right],
      );
    // A pixel stop is specified in layout space. Using the scaled DOM
    // width as layout width moves both samples to the same side.
    for (const [transform, scale, a, b] of [
      ["translate3d(64px, 12px, 0)", "none", 0, 2],
      ["translateX(35px) scale(.5)", "none", 2, 0],
      ["none", "1.85 1.2", 0, 2],
      ["translateZ(0)", "none", 2, 0],
    ]) {
      await root.evaluate(
        (n, [transform, scale, a]) => {
          Object.assign(n.style, {
            transformOrigin: "top left",
            transform,
            scale,
            background:
              a === 0
                ? "linear-gradient(to right, red 215px, blue 225px)"
                : "linear-gradient(to right, blue 215px, red 225px)",
          });
        },
        [transform, scale, a],
      );
      await splitColors(a, b);
    }
    // A translucent ancestor requires a separate background below it.
    // Exercise both its own gradient and a child with a CSS pixel stop.
    await root.evaluate((n) => {
      n.parentElement.style.background = "lime";
      Object.assign(n.style, {
        transform: "translateX(40px) scale(.5)",
        background: "linear-gradient(to right,red 215px,transparent 225px)",
      });
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const stripe = document.createElement("div");
      stripe.style.cssText =
        "position:absolute;inset:0;background:linear-gradient(to right, transparent 215px,blue 225px)";
      n.prepend(stripe);
      n.style.transform = "translateX(18px) scale(1.85, 1.2)";
    });
    await splitColors(0, 2);
    await root.evaluate((n) => {
      n.firstChild.remove();
      for (const prop of ["transform", "transform-origin", "scale"]) n.style.removeProperty(prop);
      n.parentElement.style.removeProperty("background");
      n.style.background = "red";
    });
    await color(0);
    // A center sample cannot detect a mirrored texture. Alternate the
    // colors to catch stale frames, then replace the gradient with media.
    // Projected cards paint in local coordinates. A nested camera and a
    // reversed canvas catch both a second projection and a culled layer.
    for (const [transform, left, media, nested = false] of [
      ["rotate(32deg)", 0, false],
      ["scaleX(-1)", 2, false],
      ["skewX(26deg)", 0, false],
      ["rotate(-27deg) scaleX(-1)", 2, true],
      ["rotateY(55deg)", 0, false],
      ["rotateX(50deg) rotateZ(20deg)", 2, false],
      ["perspective(800px) rotateY(40deg)", 0, false],
      ["rotateY(132deg)", 2, true, true],
      ["rotateY(24deg)", 0, false, true],
      ["perspective(800px) rotateY(40deg)", 2, true, true],
    ]) {
      await root.evaluate(
        (n, [transform, left, media, nested]) => {
          Object.assign(n.parentElement.style, {
            perspective: nested ? "980px" : "",
            transform: nested ? "perspective(1400px) rotateX(10deg)" : "",
          });
          Object.assign(n.style, {
            margin: "180px 120px",
            transformOrigin: "center",
            transform,
            background:
              left === 0 || media
                ? "linear-gradient(to right,red 127px,blue 129px)"
                : "linear-gradient(to right,blue 127px,red 129px)",
          });
          if (media) {
            const c = document.createElement("canvas");
            c.width = 600;
            c.height = 240;
            c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
            const pen = c.getContext("2d");
            pen.fillStyle = "blue";
            pen.fillRect(0, 0, 128, 240);
            pen.fillStyle = "red";
            pen.fillRect(128, 0, 472, 240);
            n.prepend(c);
          }
        },
        [transform, left, media, nested],
      );
      await page.waitForFunction(
        ([left, backend]) => {
          const c = document.querySelector('[data-testid="lens"] canvas[data-glass-renderer]');
          if (!c || c.hidden || c.dataset.glassBackend !== backend) return false;
          return [0.17, 0.83].every((x, i) => {
            const pixel = c.getContext("2d").getImageData(x * c.width, 0.5 * c.height, 1, 1).data;
            const channel = i ? 2 - left : left;
            return pixel[channel] > 200 && pixel[2 - channel] < 180 && pixel[3] === 255;
          });
        },
        [left, lensSize[2]],
      );
      if (media) await root.evaluate((n) => n.firstChild.remove());
    }
    await root.evaluate((n) => {
      Object.assign(n.parentElement.style, { perspective: "", transform: "" });
      for (const prop of ["margin", "transform", "transform-origin"]) n.style.removeProperty(prop);
      n.style.background = "red";
    });
    await color(0);
    // A tilted lens projects its center away from the center of its
    // screen bounds. The near edge also stretches past an affine sample.
    for (const [tilt, card, stop, center] of [
      ["perspective(80px) rotateY(60deg)", "none", 97, 2],
      ["perspective(80px) rotateY(-60deg)", "none", 159, 0],
      ["perspective(95px) rotateY(55deg)", "rotateY(30deg)", 97, 2],
    ]) {
      await root.evaluate(
        (n, [tilt, card, stop]) => {
          n.querySelector('[data-testid="lens"]').style.transform = tilt;
          Object.assign(n.style, {
            transform: card,
            margin: "180px 120px",
            background: `linear-gradient(to right,red ${stop - 1}px,blue ${stop + 1}px)`,
          });
        },
        [tilt, card, stop],
      );
      await page.waitForFunction(
        ([center, backend]) => {
          const c = document.querySelector('[data-testid="lens"] canvas[data-glass-renderer]');
          if (!c || c.hidden || c.dataset.glassBackend !== backend) return false;
          return [0.14, 0.5, 0.86].every((x, i) => {
            const pixel = c.getContext("2d").getImageData(x * c.width, 0.5 * c.height, 1, 1).data;
            const channel = [0, center, 2][i];
            return (
              pixel[channel] > 210 && pixel[channel] - pixel[2 - channel] > 45 && pixel[3] === 255
            );
          });
        },
        [center, lensSize[2]],
      );
    }
    await root.evaluate((n) => {
      n.querySelector('[data-testid="lens"]').style.removeProperty("transform");
      Object.assign(n.style, { transform: "", margin: "", background: "red" });
    });
    await color(0);
    // The center is behind the eye. The visible wings cross siblings
    // beyond both measured edges. A DOMRect-only lookup returns lime.
    await root.evaluate((n) => {
      Object.assign(n.style, { overflow: "hidden", margin: "180px 120px", background: "lime" });
    });
    await color(1);
    await root.evaluate((n) => {
      for (const [left, width, background] of [
        [179, 120, "blue"],
        [0, 77, "red"],
      ]) {
        const stripe = document.createElement("div");
        Object.assign(stripe.style, {
          position: "absolute",
          top: "0",
          height: "100%",
          left: left + "px",
          width: width + "px",
          background,
        });
        n.prepend(stripe);
      }
    });
    for (const angle of [60, -60]) {
      await page.getByTestId("lens").evaluate((n, angle) => {
        n.style.transform = `perspective(60px) translateZ(75px) rotateY(${angle}deg)`;
      }, angle);
      await page.waitForFunction(
        ([angle, backend]) => {
          const c = document.querySelector('[data-testid="lens"] canvas[data-glass-renderer]');
          if (
            !c ||
            c.hidden ||
            c.dataset.glassBackend !== backend ||
            c.width > 512 ||
            c.height > 256
          )
            return false;
          const p = c
            .getContext("2d")
            .getImageData(c.width * (angle > 0 ? 0.73 : 0.27), c.height * 0.5, 1, 1).data;
          return p[angle > 0 ? 2 : 0] > 220 && p[1] < 195 && p[3] === 255;
        },
        [angle, lensSize[2]],
      );
    }
    await root.evaluate((n) => {
      n.firstChild.remove();
      n.firstChild.remove();
      n.querySelector('[data-testid="lens"]').style.removeProperty("transform");
      Object.assign(n.style, { overflow: "", margin: "", background: "red" });
    });
    await color(0);
    // Full coverage doesn't imply opaque pixels. Clearing the bitmap
    // without a DOM mutation must reveal current paint below both lenses.
    await root.evaluate((n) => {
      const c = document.createElement("canvas");
      c.width = 600;
      c.height = 240;
      c.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
      const ctx = c.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 600, 240);
      n.prepend(c);
    });
    await color(2);
    await root.evaluate((n) => n.firstChild.getContext("2d").clearRect(0, 0, 240, 240));
    await splitColors(0, 2);
    await root.evaluate((n) => (n.style.background = "lime"));
    await splitColors(1, 2);
    // Two correct tiles can still hide a full-size copy per consumer.
    const copies = await root.evaluate(async (n) => {
      const proto = CanvasRenderingContext2D.prototype,
        draw = proto.drawImage;
      const counts = new Map(),
        producer = n.firstChild;
      try {
        proto.drawImage = function (...args) {
          if (args[0] === producer) {
            const t = document.timeline.currentTime;
            counts.set(t, (counts.get(t) ?? 0) + 1);
          }
          return draw.apply(this, args);
        };
        for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
        return [...counts.values()];
      } finally {
        proto.drawImage = draw;
      }
    });
    assert.ok(copies.length && copies.every((count) => count === 1), JSON.stringify(copies));
    await page.getByTestId("lens").evaluate((n) => (n.style.display = "none"));
    await page.waitForFunction(() => window.samples().length === 1);
    await root.evaluate((n) => n.firstChild.getContext("2d").clearRect(0, 0, 600, 240));
    await page.waitForFunction(() => window.samples()[0]?.[1] > 210);
    await page.getByTestId("lens").evaluate((n) => (n.style.display = ""));
    await color(1);
    await root.evaluate(async (n) => {
      const c = n.firstChild,
        ctx = c.getContext("2d");
      ctx.fillRect(240, 0, 360, 240);
      const img = new Image();
      img.src = c.toDataURL();
      await img.decode();
      img.style.cssText = c.style.cssText;
      c.replaceWith(img);
      n.style.background = "transparent";
      n.parentElement.style.background = "red";
    });
    await root.locator('[data-glass-renderer="texture-image"]').first().waitFor();
    await splitColors(0, 2);
    await root.evaluate((n) => (n.parentElement.style.background = "lime"));
    await splitColors(1, 2);
    await root.evaluate((n) => {
      n.firstChild.remove();
      n.parentElement.style.background = "";
      n.style.background = "red";
    });
    await color(0);
    // With fixed paint the lens and its source move together. Only the
    // source's viewport position changes, so a size-only key stays stale.
    await root.evaluate((n) => {
      n.parentElement.style.overflow = "auto";
      n.parentElement.style.height = "360px";
      const outside = document.createElement("canvas");
      outside.dataset.lensoBackdrop = "";
      outside.style.cssText = "position:absolute;left:0;top:0;width:600px;height:500px";
      const ctx = outside.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, outside.width, outside.height);
      n.before(outside);
      n.style.marginBlock = "210px";
      n.style.background = "linear-gradient(red 200px,lime 200px) fixed";
    });
    await color(1);
    await root.evaluate((n) => (n.parentElement.scrollTop = 210));
    await color(0);
    await root.evaluate((n) => (n.parentElement.scrollTop = 0));
    await color(1);
    await root.evaluate((n) => (n.style.backgroundAttachment = "scroll"));
    await color(0);
    await root.evaluate((n) => {
      n.previousElementSibling.remove();
      n.style.marginBlock = "";
      n.parentElement.style.height = "";
      n.parentElement.style.overflow = "";
      n.style.overflow = "auto";
      n.style.background =
        "linear-gradient(to right,transparent 240px,blue 240px) fixed,linear-gradient(red 50%,lime 50%) local";
      for (const item of n.querySelectorAll(":scope > [data-testid=lens],:scope > button"))
        item.style.position = "fixed";
      const spacer = document.createElement("div");
      spacer.style.cssText = "width:1px;height:600px";
      n.prepend(spacer);
    });
    await splitColors(0, 2);
    await root.evaluate((n) => (n.scrollTop = 340));
    await splitColors(1, 2);
    await root.evaluate((n) => (n.scrollTop = 0));
    await splitColors(0, 2);
    await root.evaluate((n) => {
      n.firstChild.remove();
      for (const item of n.querySelectorAll(":scope > [data-testid=lens],:scope > button"))
        item.style.position = "absolute";
      n.style.overflow = "";
      n.style.background = "blue";
      const panel = document.createElement("section");
      panel.style.cssText =
        "position:absolute;inset:0;overflow:auto;background:linear-gradient(to right,red 50%,lime 50%) local";
      panel.innerHTML = '<div style="height:1px;width:1400px"></div>';
      n.prepend(panel);
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.scrollLeft = 460));
    await splitColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Probe a painted stroke and its gap. A plain background behind a
    // decorative border cannot distinguish missing paint from correct paint.
    const gap = () =>
      page.waitForFunction(() => {
        const [a, b] = window.samples();
        return a?.[2] > 200 && a[0] < 200 && b?.[2] > 200;
      });
    await root.evaluate((n) => {
      const panel = document.createElement("div");
      panel.style.cssText =
        "position:absolute;left:92px;top:74px;width:100px;height:360px;border-left:72px dotted red";
      n.prepend(panel);
    });
    await splitColors(0, 2);
    await root.evaluate((n) => (n.firstChild.style.top = "2px"));
    await gap();
    await root.evaluate((n) => {
      n.firstChild.style.top = "74px";
      n.firstChild.style.borderLeftStyle = "dashed";
    });
    await splitColors(0, 2);
    await root.evaluate((n) => {
      n.firstChild.style.borderLeft = "144px double red";
      n.firstChild.style.left = "56px";
    });
    await gap();
    await root.evaluate((n) => (n.firstChild.style.left = "104px"));
    await splitColors(0, 2);
    await root.evaluate((n) => {
      const panel = n.firstChild;
      panel.style.cssText =
        "position:absolute;left:108px;top:-60px;width:10px;height:340px;border:114px double lime;border-radius:116px / 128px";
    });
    await splitColors(1, 2);
    await root.evaluate((n) => {
      const panel = n.firstChild;
      panel.style.border = "54px groove red";
      panel.style.borderRightStyle = "ridge";
      panel.style.left = "87px";
    });
    await splitColors(0, 2);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // All 1,440 cells are in the captured area. Offscreen row culling
    // alone cannot keep a dense heatmap under a fixed element count.
    await root.evaluate((n) => {
      const grid = document.createElement("section");
      grid.style.cssText =
        "position:absolute;inset:0;display:grid;grid-template-columns:repeat(60,10px);grid-auto-rows:10px";
      for (let i = 0; i < 1440; i++) {
        const cell = document.createElement("div");
        cell.style.backgroundColor = i % 60 < 25 ? "red" : "lime";
        grid.append(cell);
      }
      n.prepend(grid);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const grid = n.firstChild;
      for (const [i, cell] of [...grid.children].entries()) {
        cell.style.opacity = ".84";
        cell.style.backgroundColor = i % 60 < 25 ? "lime" : "red";
      }
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const grid = n.firstChild;
      grid.style.display = "block";
      grid.innerHTML =
        '<svg width="600" height="240" viewBox="0 0 600 240">' +
        Array.from(
          { length: 1440 },
          (_, i) =>
            '<rect x="' +
            (i % 60) * 10 +
            '" y="' +
            Math.floor(i / 60) * 10 +
            '" width="10" height="10" fill="' +
            (i % 60 < 25 ? "red" : "lime") +
            '"/>',
        ).join("") +
        "</svg>";
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const svg = n.querySelector("svg");
      svg.insertAdjacentHTML(
        "afterbegin",
        '<defs><linearGradient id="dense-green"><stop stop-color="lime"/></linearGradient></defs>',
      );
      for (const [i, cell] of [...svg.querySelectorAll("rect")].entries())
        cell.setAttribute("fill", i % 60 < 25 ? "url(#dense-green)" : "red");
    });
    await splitColors(1, 0);
    // The next read batch must pick up edits to the shared SVG.
    await root.evaluate((n) => n.querySelector("stop").setAttribute("stop-color", "blue"));
    await splitColors(2, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Keep a full-density sample when a fixed lens moves over thousands of
    // rows, first nested and then direct siblings. Offscreen rows must
    // still contribute descendants that overflow into the sampled area.
    await root.evaluate((n) => {
      n.parentElement.style.cssText += ";overflow:auto;height:240px;bottom:auto";
      n.style.height = "96000px";
      for (const item of n.querySelectorAll(":scope > [data-testid=lens],:scope > button"))
        item.style.position = "fixed";
      const list = document.createElement("section");
      list.style.cssText = "position:absolute;inset:0";
      for (let i = 0; i < 1200; i++) {
        const row = document.createElement("div");
        row.style.cssText = "height:80px;position:relative";
        const cell = document.createElement("span");
        cell.style.cssText =
          "display:block;height:100%;background:" + ["blue", "lime", "red"][i % 3];
        row.append(cell);
        list.append(row);
      }
      n.prepend(list);
    });
    await color(1);
    await root.evaluate((n) => (n.parentElement.scrollTop = 1000 * 80));
    await color(0);
    await root.evaluate((n) => (n.firstChild.children[1001].firstChild.style.background = "blue"));
    await color(2);
    await root.evaluate((n) => {
      const list = n.firstChild;
      list.replaceWith(...list.children);
      n.parentElement.scrollTop = 999 * 80;
    });
    await color(1);
    await root.evaluate((n) => (n.parentElement.scrollTop = 997 * 80));
    await color(0);
    await root.evaluate((n) => {
      const row = n.children[1199];
      const overlay = document.createElement("div");
      overlay.style.cssText = `position:absolute;top:${(998 - 1199) * 80}px;left:0;width:100%;height:80px;background:blue`;
      row.append(overlay);
    });
    await color(2);
    await root.evaluate((n) => {
      n.parentElement.scrollTop = 0;
      n.parentElement.style.cssText = "position:fixed;inset:0;z-index:10000";
      n.style.height = "240px";
      for (const row of [...n.children].slice(0, 1200)) row.remove();
      for (const item of n.querySelectorAll(":scope > [data-testid=lens],:scope > button"))
        item.style.position = "absolute";
    });
    await color(2);
    // The right lens falls beyond two full periods. A painter that
    // stretches the last stop to the edge would give both the same color.
    await root.evaluate(
      (n) =>
        (n.style.background =
          "repeating-linear-gradient(90deg, red -950px -720px,lime -720px -470px)"),
    );
    await splitColors(0, 1);
    await root.evaluate(
      (n) =>
        (n.style.background =
          "repeating-radial-gradient(160px 120px at left 128px bottom 130px, blue 0 100%,lime 100% 200%)"),
    );
    await splitColors(2, 1);
    await root.evaluate(
      (n) =>
        (n.style.background =
          "repeating-conic-gradient(from -60deg at 250px 100px,lime 0deg 60deg,red 60deg 120deg)"),
    );
    await splitColors(0, 1);
    // Space puts the gap between full tiles. Round resizes them to fit.
    await root.evaluate(
      (n) =>
        (n.style.background =
          "linear-gradient(blue,blue) left top / 201px 100% space no-repeat, lime"),
    );
    await splitColors(2, 1);
    await root.evaluate(
      (n) =>
        (n.style.background =
          "linear-gradient(90deg,lime 35%,red 35%) center / 490px 100% round no-repeat, blue"),
    );
    await splitColors(1, 0);
    // More than 2,000 tiles in a single background, over a second layer.
    await root.evaluate(
      (n) =>
        (n.style.background =
          "radial-gradient(circle, transparent 1px,lime 2px) right 13px bottom 19px / 8px 8px repeat, blue"),
    );
    await color(1);
    await root.evaluate((n) => (n.style.background = "blue"));
    await color(2);
    // Background color follows the last clip. The first layer paints
    // only the content box and must not cover the left lens in the padding.
    await root.evaluate((n) => {
      const layer = document.createElement("div");
      layer.style.cssText =
        "position:absolute;inset:0;padding-left:240px;background:linear-gradient(lime,35%,lime) content-box,red padding-box";
      n.prepend(layer);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.style.background =
        "linear-gradient(blue,blue) right 340px bottom 0px / 100% 100% no-repeat, lime";
    });
    await splitColors(2, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Live form properties can change without an attribute mutation or
    // event. Exercise both a styled checkbox and a wrapped, scrolled field.
    await root.evaluate((n) => {
      const form = document.createElement("form");
      form.innerHTML = `<style>
      #sample-check { background: red }
      #sample-check:checked { background: lime }
      </style><input id="sample-check" type="checkbox" style="position:absolute;appearance:none;left:0;top:0;margin:0;width:240px;height:220px;border:none">
      <textarea style="position:absolute;appearance:none;left:260px;top:0;width:260px;height:220px;box-sizing:border-box;padding:0;background:lime;color:blue;border:none;font:80px/80px monospace"></textarea>
      <input type="radio" checked><input type="range"><select><option>City</option></select><progress value=".5"></progress><meter value=".7"></meter>
      <div style="position:absolute;left:0;top:0;height:40px;overflow:hidden"><input style="border:2px inset gray"><input type="button" style="border:2px outset gray" value="Send"><input type="date" value="2026-12-19"><select multiple><option selected>One</option><option>Two</option></select></div>`;
      form.querySelector("textarea").value = " ".repeat(40);
      n.prepend(form);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.querySelector("input").checked = true;
      n.querySelector("textarea").value = "█".repeat(40);
    });
    await splitColors(1, 2);
    await root.evaluate((n) => {
      const field = n.querySelector("textarea");
      field.value += "\n\n\n\n";
      n.querySelector("input").checked = false;
    });
    await splitColors(0, 2);
    await root.evaluate((n) => (n.querySelector("textarea").scrollTop = 10000));
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const select = n.querySelector("select");
      select.style.cssText =
        "position:absolute;appearance:none;left:260px;top:0;width:260px;height:220px;background:red;color:blue;border:none;font:80px monospace";
      select.innerHTML = "<option></option><option>██████</option>";
      n.querySelector("input").checked = true;
    });
    await splitColors(1, 0);
    await root.evaluate((n) => (n.querySelector("select").selectedIndex = 1));
    await splitColors(1, 2);
    await root.evaluate((n) => n.querySelector("form").remove());
    await color(2);
    // A multi-select can change visible selections with the same first
    // selected index and count. Scroll far past the old 512-option limit.
    await root.evaluate((n) => {
      const el = document.createElement("select");
      el.id = "large-list";
      el.multiple = true;
      el.size = 5;
      el.style.cssText =
        "position:absolute;left:0;top:0;width:520px;height:220px;appearance:none;padding:0;margin:0;border:none;background:transparent;font:40px/44px monospace";
      const sheet = document.createElement("style");
      sheet.id = "list-css";
      sheet.textContent =
        "#large-list option{background:red;color:transparent}#large-list option:nth-child(n+1101){background:lime}#large-list option:checked{background:lime}";
      document.head.append(sheet);
      el.innerHTML = "<option>row</option>".repeat(1200);
      for (const i of [0, 51, 52, 53]) el.options[i].selected = true;
      n.prepend(el);
    });
    await color(0);
    await root.evaluate((n) => {
      const el = n.firstChild;
      for (let i = 1; i <= 3; i++) {
        el.options[50 + i].selected = false;
        el.options[i].selected = true;
      }
    });
    await color(1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      for (let i = 1; i <= 3; i++) el.options[i].selected = false;
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.scrollTop = n.firstChild.scrollHeight));
    await color(1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.style.writingMode = "vertical-rl";
      document.getElementById("list-css").textContent =
        "#large-list option{background:red;color:transparent}#large-list option:nth-last-child(-n+6){background:lime}";
      el.scrollLeft = -el.scrollWidth;
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("list-css").remove();
    });
    await color(2);
    // The optgroup label is not an option. Check its background and
    // glyphs separately, then verify the row order after a parent reflection.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;left:0;top:0;width:520px;height:220px";
      for (const left of [0, 260]) {
        const el = document.createElement("select");
        el.multiple = true;
        el.size = 3;
        el.style.cssText =
          "position:absolute;top:0;width:250px;height:220px;appearance:none;padding:0;margin:0;border:none;background:transparent;font:180px monospace;left:" +
          left +
          "px";
        el.innerHTML =
          '<optgroup label="█" style="text-align:center;color:transparent;background:' +
          (left ? "lime" : "red") +
          '"><option style="background:blue">row</option></optgroup>';
        host.append(el);
      }
      n.prepend(host);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      for (const group of n.firstChild.querySelectorAll("optgroup")) {
        group.style.color = group.style.backgroundColor === "red" ? "lime" : "red";
        group.style.background = "transparent";
      }
    });
    await splitColors(1, 0);
    // Clear the previous green/red pair so it cannot satisfy the rotation check.
    await root.evaluate((n) => n.firstChild.replaceChildren());
    await color(2);
    await root.evaluate((n) => {
      const el = document.createElement("select");
      el.multiple = true;
      el.size = 3;
      n.firstChild.append(el);
      el.style.cssText =
        "position:absolute;left:150px;top:-150px;width:220px;height:520px;transform:rotate(90deg);appearance:none;padding:0;margin:0;border:none;background:transparent;font:40px monospace;color:transparent";
      el.innerHTML =
        '<option style="background:red">row</option>'.repeat(5) +
        '<option style="background:lime">row</option>'.repeat(10);
    });
    await splitColors(1, 0);
    await root.evaluate((n) => (n.firstChild.style.transform = "scaleX(-1)"));
    await splitColors(0, 1);
    // A 45-degree rotation has dependent projected spans.
    await root.evaluate((n) => {
      n.firstChild.style.transform = "none";
      Object.assign(n.firstChild.firstChild.style, {
        width: "360px",
        left: "80px",
        transform: "rotate(45deg)",
      });
    });
    await splitColors(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Check the same ordered filter chain on native Canvas and WebKit.
    // A white or missing tile cannot satisfy the opposing channels.
    await root.evaluate((n) => {
      const layer = document.createElement("div");
      layer.style.cssText =
        "position:absolute;inset:0;background:linear-gradient(to right,cyan 230px,magenta 260px);filter:invert(1) blur(3px) saturate(120%) contrast(1.1) brightness(1.05)";
      n.prepend(layer);
    });
    await splitColors(0, 1);
    await root.evaluate(
      (n) =>
        (n.firstChild.style.filter =
          "drop-shadow(0px 1px 2px black) grayscale(0) sepia(0) opacity(95%) hue-rotate(0deg) invert(100%)"),
    );
    await root.evaluate(
      (n) => (n.firstChild.style.background = "linear-gradient(to right,magenta 230px,cyan 260px)"),
    );
    await splitColors(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // A transparent caster has no background alpha to borrow. Its inset
    // and spread shadows should independently reach the two lenses.
    await root.evaluate((n) => {
      const card = document.createElement("div");
      card.style.cssText =
        "position:absolute;left:0;top:0;width:240px;height:220px;border-radius:32px / 20%;box-shadow:inset 0 0 0 122px red,260px 0 8px 15px lime,260px 0 0 30px red";
      n.prepend(card);
    });
    await splitColors(0, 1);
    await root.evaluate(
      (n) => (n.firstChild.style.boxShadow = "inset 180px 0 8px 10px lime, 260px 0 0 -12px red"),
    );
    await splitColors(1, 0);
    await root.evaluate((n) => (n.firstChild.style.boxShadow = "0 0 0 300px lime"));
    await splitColors(2, 1);
    await root.evaluate((n) => {
      n.firstChild.remove();
      n.style.boxShadow = "inset 250px 0 red, inset -350px 0 lime";
    });
    await splitColors(0, 1);
    await root.evaluate((n) => (n.style.boxShadow = "inset 250px 0 lime, inset -350px 0 red"));
    await splitColors(1, 0);
    await root.evaluate((n) => (n.style.boxShadow = ""));
    await color(2);
    // A translucent card must preserve the backing color. Checking each
    // layer in isolation misses transparent holes and foreground feedback.
    await root.evaluate((n) => {
      n.parentElement.style.background = "red";
      n.style.background = "rgb(0 0 255 / 15%)";
      n.style.overflow = "hidden";
      const side = document.createElement("div");
      side.style.cssText = "position:absolute;inset:0 0 0 50%;background:lime";
      n.prepend(side);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.parentElement.style.background = "blue";
      n.style.background = "linear-gradient(to right,transparent 42%,red 50%)";
      n.firstChild.remove();
    });
    await splitColors(2, 0);
    await root.evaluate((n) => {
      n.style.background = "rgba(0,0,0,.08)";
      n.style.backdropFilter = "blur(4px)";
      n.parentElement.style.background = "linear-gradient(to right,lime 230px,blue 270px)";
    });
    await splitColors(1, 2);
    await page.waitForFunction(() => window.samples().every((p) => p[3] === 255));
    await root.evaluate((n) => {
      n.style.background = "blue";
      n.style.backdropFilter = "";
      n.style.overflow = "";
      n.parentElement.style.background = "";
    });
    await color(2);
    // A transparent scope must not start sampling the surrounding page
    // when its own opaque layer disappears, even through a nested card.
    await root.evaluate((n) => {
      n.parentElement.style.background = "red";
      n.style.background = "transparent";
      n.setAttribute("data-lenso-glass-scope", "");
    });
    await page.waitForFunction(() => window.samples().length === 0);
    await root.evaluate((n) => n.removeAttribute("data-lenso-glass-scope"));
    await color(0);
    await root.evaluate((n) => {
      n.style.background = "blue";
      n.parentElement.style.background = "";
    });
    await color(2);
    // The receiving slot and its painted ancestors live outside the
    // document observer. Editing them must wake a stationary lens.
    await root.evaluate((n) => {
      const wrapper = document.createElement("div");
      wrapper.style.cssText = "position:relative;width:600px;height:240px;background:red";
      const shadow = wrapper.attachShadow({ mode: "open" });
      shadow.innerHTML =
        '<section style="position:relative;width:600px;height:240px;background:lime"><slot></slot></section>';
      n.before(wrapper);
      wrapper.append(n);
      n.style.background = "transparent";
    });
    await color(1);
    await root.evaluate((n) => (n.parentElement.shadowRoot.firstChild.style.background = "blue"));
    await color(2);
    await root.evaluate(
      (n) => (n.parentElement.shadowRoot.firstChild.style.background = "transparent"),
    );
    await color(0);
    await root.evaluate((n) => {
      n.parentElement.replaceWith(n);
      n.style.background = "blue";
    });
    await color(2);
    // Ink occupies only part of the blur kernel. Compare the red and
    // green contributions against each other over the blue background.
    const contrastingColors = (left, right) =>
      page.waitForFunction(
        ([left, right]) => {
          const [a, b] = window.samples();
          return a && b && a[left] > a[right] + 60 && b[right] > b[left] + 60;
        },
        [left, right],
      );
    // The first vertical column changes sides when writing-mode flips.
    // More characters force a second column under both lenses, even though
    // neither the element bounds nor the background color changed.
    await root.evaluate((n) => {
      const article = document.createElement("article");
      article.style.cssText = "position:absolute;inset:0";
      for (const [x, mode, color] of [
        [67, "vertical-lr", "red"],
        [192, "vertical-rl", "lime"],
      ]) {
        const column = document.createElement("div");
        column.style.cssText =
          "position:absolute;top:32px;height:150px;width:244px;text-align:center;font:110px/122px monospace;word-break:break-all;text-orientation:upright;left:" +
          x +
          "px;writing-mode:" +
          mode +
          ";color:" +
          color;
        column.textContent = "█";
        article.append(column);
      }
      n.prepend(article);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const [a, b] = n.firstChild.children;
      a.style.writingMode = "vertical-rl";
      b.style.writingMode = "vertical-lr";
    });
    await color(2);
    await root.evaluate((n) => {
      for (const el of n.firstChild.children) el.textContent = "███";
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const [a, b] = n.firstChild.children;
      a.style.writingMode = "sideways-rl";
      b.style.writingMode = "sideways-lr";
      for (const el of [a, b]) {
        el.style.textOrientation = "mixed";
        el.textContent = "████";
        el.style.color = el === a ? "lime" : "red";
      }
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      const [a, b] = n.firstChild.children;
      a.style.writingMode = "vertical-lr";
      b.style.writingMode = "vertical-rl";
      for (const el of [a, b]) {
        el.style.textCombineUpright = "all";
        el.textContent = "██";
        el.style.color = el === a ? "red" : "lime";
      }
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const [a, b] = n.firstChild.children;
      for (const el of [a, b]) {
        el.style.textCombineUpright = "none";
        el.style.font = "900 120px/122px sans-serif";
        el.textContent = "田";
        el.style.color = el === a ? "lime" : "red";
      }
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Pseudo-elements and controls have no text Range. The second column
    // of the textarea is blank and must follow negative scrollLeft in rl.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "vertical-fields";
      sheet.textContent = `
      .vertical-fields{position:absolute;inset:0}
      .vertical-fields>div::before{content:"█";display:block;}
      .vertical-fields::before,.vertical-fields::after,.vertical-fields>input,.vertical-fields>textarea{position:absolute;top:0;width:244px;height:214px;margin:0;border:none;padding:0;box-sizing:border-box;appearance:none;background:transparent;font:110px/122px monospace;text-align:center;white-space:pre;text-orientation:upright;resize:none}
      .vertical-fields::before{left:67px;content:"█";writing-mode:vertical-lr;color:red}
      .vertical-fields::after{left:192px;content:"█";writing-mode:vertical-rl;color:lime}
      .vertical-fields.flip::before{writing-mode:vertical-rl}
      .vertical-fields.flip::after{writing-mode:vertical-lr}
      .vertical-fields.fields::before,.vertical-fields.fields::after{content:none}
      .vertical-fields>input{left:67px;width:122px;writing-mode:vertical-lr;color:lime}
      .vertical-fields>textarea{left:314px;width:122px;writing-mode:vertical-rl;color:red;overflow:hidden}
      `;
      document.head.append(sheet);
      const layer = document.createElement("article");
      layer.className = "vertical-fields";
      n.prepend(layer);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.classList.add("flip"));
    await color(2);
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.className = "vertical-fields fields";
      layer.innerHTML = '<input value="█"><textarea>█\n\n█</textarea>';
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      n.querySelector("input").value = "";
      n.querySelector("textarea").scrollLeft = -122;
    });
    await page.waitForFunction(() => {
      const [a, b] = window.samples();
      return (
        a &&
        b &&
        a[2] > 200 &&
        b[2] > 200 &&
        Math.abs(a[1] - a[0]) < 45 &&
        Math.abs(b[1] - b[0]) < 45
      );
    });
    await root.evaluate((n) => {
      n.querySelector("input").value = "█";
      n.querySelector("textarea").scrollLeft = -244;
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.innerHTML = "<select><option>█</option></select><select><option>█</option></select>";
      for (const [index, el] of [...layer.children].entries()) {
        el.style.cssText =
          "position:absolute;appearance:none;top:0;height:214px;width:122px;padding:0;border:none;background:transparent;text-align:center;font:110px/122px monospace;text-orientation:upright;" +
          (index
            ? "left:314px;color:lime;writing-mode:vertical-rl"
            : "left:67px;color:red;writing-mode:vertical-lr");
      }
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.innerHTML = "<div></div><div></div>";
      for (const [index, el] of [...layer.children].entries()) {
        el.style.cssText =
          "position:absolute;top:0;height:214px;width:244px;text-align:center;font:110px/122px monospace;text-orientation:upright;" +
          (index
            ? "left:192px;color:red;writing-mode:vertical-rl"
            : "left:67px;color:lime;writing-mode:vertical-lr");
      }
    });
    await contrastingColors(1, 0);
    // Sample well away from the middle. A horizontal track at y=200
    // cannot reach either lens, and flipping direction reverses the fill.
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.className = "";
      layer.style.cssText = "position:absolute;inset:0;background:black";
      layer.replaceChildren();
      for (const [type, cx, ink] of [
        ["input", 128, "red"],
        ["progress", 375, "lime"],
      ]) {
        for (let i = -6; i <= 6; i++) {
          const el = document.createElement(type);
          if (type === "input") el.type = "range";
          el.max = 100;
          el.value = 45;
          el.style.cssText =
            "position:absolute;top:0;width:10px;height:400px;margin:0;writing-mode:vertical-lr;left:" +
            (cx - 5 + i * 10) +
            "px;accent-color:" +
            ink;
          layer.append(el);
        }
      }
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.direction = "rtl"));
    await page.waitForFunction(() => {
      const [a, b] = window.samples();
      return a && b && Math.abs(a[1] - a[0]) < 45 && Math.abs(b[1] - b[0]) < 45;
    });
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("vertical-fields").remove();
    });
    await color(2);
    // Changing just the border image must also invalidate a cached source.
    await root.evaluate(
      (n) => (n.style.borderImage = "linear-gradient(to right,lime 50%,red 50%) 0 fill / 0"),
    );
    await contrastingColors(1, 0);
    await root.evaluate(
      (n) => (n.style.borderImageSource = "linear-gradient(to right,red 50%,lime 50%)"),
    );
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.style.borderImage = ""));
    await color(2);
    // A regular stroke cannot reproduce a filled center or a tiled image.
    await root.evaluate((n) => {
      const layer = document.createElement("div");
      layer.style.cssText =
        "position:absolute;left:0;top:0;box-sizing:border-box;width:600px;height:240px;border:solid black;border-width:20px 0 20px 180px;border-image:linear-gradient(to right,red 30%,lime 30%) 10% 0 10% 30% fill";
      n.prepend(layer);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.borderImageSlice = "10% 0 10% 30%"));
    await contrastingColors(0, 2);
    await root.evaluate((n) => {
      const c = document.createElement("canvas");
      c.width = 74;
      c.height = 100;
      const pen = c.getContext("2d");
      pen.fillStyle = "lime";
      pen.fillRect(0, 0, 42, 40);
      pen.fillStyle = "red";
      pen.fillRect(42, 0, 42, 40);
      const el = n.firstChild;
      el.style.width = "640px";
      el.style.borderWidth = "90px 0 0";
      el.style.borderImage = 'url("' + c.toDataURL() + '") 40 0 0 / 2 0 0 repeat';
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.style.borderImageRepeat = "round"));
    await color(1);
    await root.evaluate((n) => (n.firstChild.style.borderImageRepeat = "space"));
    await contrastingColors(2, 0);
    // Only the outset enters the lenses. The element itself is offscreen.
    await root.evaluate((n) => {
      n.firstChild.style.cssText =
        "position:absolute;left:0;top:-150px;width:600px;height:100px;overflow:hidden;border-image:linear-gradient(to right,red 50%,lime 50%) 0 0 100% / 0 0 240px / 0 0 280px";
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Transparent glyphs reveal only their own background layers. Keep the
    // opposite lens over whitespace to catch a full rectangular fill.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:67px;top:0;width:520px;height:214px;white-space:pre;font:204px/214px monospace;background:linear-gradient(to right,red 50%,lime 50%);background-clip:text;color:transparent";
      el.innerHTML = "█ <em style='font-style:normal'>██</em>";
      n.prepend(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.firstChild.data = "  "));
    await contrastingColors(2, 1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.textContent = "█";
      el.style.backgroundImage = "linear-gradient(lime,lime),linear-gradient(red,red)";
      el.style.backgroundClip = "text,border-box";
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.style.background = "red";
      el.style.backgroundClip = "text";
      el.style.color = "black";
      el.style.webkitTextFillColor = "transparent";
      el.textContent = "█";
    });
    await contrastingColors(0, 2);
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "clip-letters";
      sheet.textContent =
        '.clip-letters::before{position:absolute;left:67px;top:0;width:520px;height:214px;content:"█ ██";white-space:pre;font:204px/214px monospace;background:linear-gradient(to right,lime 50%,red 50%);background-clip:text;color:transparent}';
      document.head.append(sheet);
      const el = n.firstChild;
      el.style.cssText = "position:absolute;inset:0";
      el.className = "clip-letters";
      el.textContent = "";
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      document.getElementById("clip-letters").remove();
      n.firstChild.remove();
    });
    await color(2);
    // Retaining a pair of full-size buffers per label exceeds the capture
    // budget. Reusing them without clearing would turn both lenses green.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;inset:0";
      for (let i = 0; i < 72; i++) {
        const label = document.createElement("span");
        label.style.cssText =
          "position:absolute;left:67px;top:0;width:520px;height:214px;white-space:pre;font:204px/214px monospace;color:transparent;background-clip:text";
        label.style.backgroundColor = i === 0 ? "red" : "lime";
        label.textContent = i === 0 ? "█" : "  ██";
        host.append(label);
      }
      n.prepend(host);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Both lines share one inline box. Its union covers the right lens
    // even where the second line ends before it.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText =
        "position:absolute;left:0;top:-86px;width:600px;white-space:pre;font:96px/130px monospace;color:transparent";
      host.innerHTML = "<span>██████████\n████</span>";
      host.firstChild.style.background = "linear-gradient(to right,red 70%,lime 70%)";
      n.prepend(host);
    });
    await contrastingColors(1, 2);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await contrastingColors(0, 2);
    await root.evaluate((n) => {
      const el = n.firstChild.firstChild;
      el.style.webkitBoxDecorationBreak = "slice";
      el.style.backgroundClip = "text";
    });
    await contrastingColors(1, 2);
    await root.evaluate((n) => {
      const el = n.firstChild.firstChild;
      el.style.backgroundClip = "border-box";
      n.firstChild.style.direction = "rtl";
      el.style.background = "linear-gradient(to right,red 30%,lime 30%)";
      el.textContent = "██████████\n██████";
    });
    await contrastingColors(2, 0);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await contrastingColors(2, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText =
        "position:absolute;left:4px;top:0;height:270px;writing-mode:vertical-lr;white-space:pre;font:140px/247px monospace;color:transparent";
      host.innerHTML = "<span>AAA\nAAA</span>";
      host.firstChild.style.background = "linear-gradient(to bottom,red 32%,lime 32%)";
      n.prepend(host);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await color(1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Reflow the same text without editing it. Its second line grows
    // from four to seven characters under a scaled parent.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText =
        "position:absolute;left:42px;top:-86px;width:750px;word-break:break-all;font:120px/162.5px monospace;color:transparent;transform-origin:top left;transform:scale(.8)";
      host.innerHTML = "<span>AAAAAAAAAAAAAA</span>";
      host.firstChild.style.background = "linear-gradient(to right,red 75%,lime 75%)";
      n.prepend(host);
    });
    await contrastingColors(1, 2);
    await root.evaluate((n) => (n.firstChild.style.width = "510px"));
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Under perspective each line has a different scale. Projecting the
    // union instead of the fragments also fills the gap on the right.
    await root.evaluate((n) => {
      const card = document.createElement("div");
      card.style.cssText =
        "position:absolute;left:0;top:-86px;width:600px;height:260px;white-space:pre;font:96px/130px monospace;color:transparent;transform:perspective(670px) rotateY(26deg) rotateX(12deg)";
      card.innerHTML = "<div><span>██████████\n████</span></div>";
      card.querySelector("span").style.background = "linear-gradient(to right,red 68%,lime 68%)";
      n.prepend(card);
    });
    await contrastingColors(1, 2);
    await root.evaluate(
      (n) => (n.firstChild.querySelector("span").style.webkitBoxDecorationBreak = "clone"),
    );
    await contrastingColors(0, 2);
    await root.evaluate((n) => {
      const card = n.firstChild;
      card.firstChild.style.transform = "scale(.9) rotate(-5deg)";
      card.querySelector("span").style.webkitBoxDecorationBreak = "slice";
    });
    await contrastingColors(1, 2);
    await root.evaluate((n) => {
      const card = n.firstChild;
      card.firstChild.style.transform = "";
      card.style.transform = "perspective(750px) rotateY(-18deg) rotateX(-10deg)";
      const label = card.querySelector("span");
      label.style.backgroundClip = "text";
      label.style.backgroundImage = "linear-gradient(to right,lime 68%,red 68%)";
    });
    await contrastingColors(0, 2);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // At 45 degrees both measured extents contain the same width and
    // height information. The line thickness disambiguates their sum.
    await root.evaluate((n) => {
      const card = document.createElement("div");
      card.style.cssText =
        "position:absolute;left:0;top:-86px;width:600px;height:260px;white-space:pre;font:96px/130px monospace;color:transparent;transform-origin:128px 196px;transform:rotate(45deg) scale(1.4)";
      card.innerHTML = "<span>██████████\n████</span>";
      card.firstChild.style.background = "linear-gradient(to right,red 68%,lime 68%)";
      n.prepend(card);
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await color(0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    await root.evaluate((n) => {
      const card = document.createElement("div");
      card.style.cssText =
        "position:absolute;left:0;top:0;width:600px;height:600px;writing-mode:vertical-lr;white-space:pre;font:96px/130px monospace;color:transparent;transform-origin:65px 110px;transform:translateX(63px) rotate(-45deg) scale(1.4)";
      card.innerHTML = "<span>AAAAAAAAAA\nAAAAAA</span>";
      card.firstChild.style.background = "linear-gradient(to bottom,red 78%,lime 78%)";
      n.prepend(card);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await color(0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Projected line bounds include corners behind the camera. Keep the
    // rear fragments in the strip length, but never show their pixels.
    await root.evaluate((n) => {
      const card = document.createElement("div");
      card.style.cssText =
        "position:absolute;left:0;top:45px;width:600px;height:260px;white-space:pre;font:96px/130px monospace;color:transparent;transform-origin:300px 65px;transform:perspective(100px) rotateY(70deg)";
      card.innerHTML = "<span>██████████\n███</span>";
      card.firstChild.style.background = "linear-gradient(to right,red 32%,lime 32%)";
      n.prepend(card);
    });
    await contrastingColors(0, 2);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await contrastingColors(1, 2);
    await root.evaluate((n) => {
      const card = n.firstChild;
      card.style.transform = "perspective(100px) rotateY(-70deg)";
      card.firstChild.style.background = "linear-gradient(to right,red 52%,lime 52%)";
      card.firstChild.style.webkitBoxDecorationBreak = "slice";
    });
    await contrastingColors(2, 0);
    await root.evaluate((n) => (n.firstChild.firstChild.style.webkitBoxDecorationBreak = "clone"));
    await contrastingColors(2, 1);
    await root.evaluate((n) => {
      const el = n.firstChild.firstChild;
      el.style.backgroundClip = "text";
      el.style.backgroundImage = "linear-gradient(to right,lime 52%,red 52%)";
    });
    await contrastingColors(2, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // One text node can be much longer than the sampled area. The useful
    // glyphs move across both lenses without a text or layout mutation.
    const longInk = (index, channel) =>
      page.waitForFunction(
        ([index, channel]) => {
          const samples = window.samples();
          if (samples.length !== 2) return false;
          const ink = samples[index],
            bg = samples[1 - index];
          return ink[channel] > ink[1 - channel] + 60 && bg[2] > Math.max(bg[0], bg[1]) + 60;
        },
        [index, channel],
      );
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:67px;top:0;width:510px;height:220px;overflow:auto;white-space:pre;font:205px/220px monospace;color:red";
      el.textContent = "█  \n" + "   █\n".repeat(8400) + "  █";
      n.prepend(el);
    });
    await longInk(0, 0);
    await root.evaluate((n) => (n.firstChild.scrollTop = n.firstChild.scrollHeight));
    await longInk(1, 0);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.style.backgroundImage = "linear-gradient(lime,lime)";
      el.style.backgroundClip = "text";
      el.style.color = "transparent";
    });
    await longInk(1, 1);
    await root.evaluate((n) => (n.firstChild.scrollTop = 0));
    await longInk(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:16px;top:0;width:480px;height:220px;overflow:auto;writing-mode:vertical-lr;text-orientation:upright;text-align:center;white-space:pre;font:180px/240px monospace;color:red";
      el.textContent = "█\n" + "   \n".repeat(8400) + "█";
      n.prepend(el);
    });
    await longInk(0, 0);
    await root.evaluate((n) => (n.firstChild.scrollLeft = n.firstChild.scrollWidth));
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Unlike a long DOM text node, a textarea exposes neither Range
    // fragments nor its internal scrollable text as children.
    await root.evaluate((n) => {
      const el = document.createElement("textarea");
      el.style.cssText =
        "position:absolute;left:67px;top:0;width:510px;height:220px;appearance:none;padding:0;margin:0;border:none;resize:none;overflow:hidden;background:transparent;font:205px/220px monospace;color:red";
      el.value = "█\n" + "abcd\n".repeat(8400) + "  █";
      n.prepend(el);
    });
    await longInk(0, 0);
    await root.evaluate((n) => (n.firstChild.scrollTop = n.firstChild.scrollHeight));
    await longInk(1, 0);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.style.cssText +=
        ";writing-mode:vertical-rl;left:16px;width:480px;text-orientation:upright;text-align:center;font:180px/240px monospace;color:lime";
      el.value = "█\n" + "\n".repeat(33000) + "█";
      el.scrollLeft = 0;
    });
    await longInk(1, 1);
    await root.evaluate((n) => (n.firstChild.scrollLeft = -n.firstChild.scrollWidth));
    await longInk(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Check the last soft-wrapped line, then both ends of a single
    // unwrapped line where font advance rounding accumulates.
    await root.evaluate((n) => {
      const el = document.createElement("textarea");
      el.style.cssText =
        "position:absolute;left:67px;top:0;width:510px;height:220px;appearance:none;padding:0;margin:0;border:none;resize:none;overflow:hidden;background:transparent;font:205px/220px monospace;color:red";
      el.value = "█".repeat(33600) + "\n  █";
      n.prepend(el);
      el.scrollTop = el.scrollHeight;
    });
    await longInk(1, 0);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.wrap = "off";
      el.value = "█" + " ".repeat(39998) + "█ ";
      el.scrollTop = 0;
      el.scrollLeft = 0;
    });
    await longInk(0, 0);
    await root.evaluate((n) => (n.firstChild.scrollLeft = n.firstChild.scrollWidth));
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Transparent text isolates decoration paint from glyphs. The underline
    // comes from the parent, crosses a space and falls outside its line box.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;inset:0;color:transparent;font:40px/60px monospace;text-decoration-skip-ink:none";
      el.innerHTML =
        '<div style="position:absolute;left:68px;width:210px;text-decoration:underline red;text-decoration-thickness:54px;text-underline-offset:38px"><span>AA    AA</span></div><div style="position:absolute;left:272px;width:220px;top:130px;text-decoration:overline lime;text-decoration-thickness:54px">ABCDEFG</div>';
      n.prepend(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.firstChild.style.cssText =
        "position:absolute;left:18px;width:220px;top:20px;text-align:center;text-decoration:line-through lime;text-decoration-thickness:50px";
      el.firstChild.firstChild.textContent = "ABCDEFG ABCDEFG";
      el.lastChild.style.cssText =
        "position:absolute;left:320px;width:100px;height:220px;writing-mode:vertical-rl;font:40px/100px monospace;text-decoration:line-through red;text-decoration-thickness:60px";
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Generated labels and control values need measured advances instead of Range.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText = "position:absolute;inset:0";
      el.className = "decorated-label";
      const sheet = document.createElement("style");
      sheet.id = "decorated-label";
      sheet.textContent =
        '.decorated-label::before{content:"ABCDEFG";position:absolute;top:60px;left:44px;width:190px;height:100px;font:40px/100px monospace;color:transparent;text-decoration:line-through red;text-decoration-thickness:55px}';
      document.head.append(sheet);
      const field = document.createElement("input");
      field.value = "ABCDEFG";
      field.style.cssText =
        "position:absolute;left:285px;top:60px;width:190px;height:100px;appearance:none;border:none;background:transparent;color:transparent;font:40px/100px monospace;text-decoration:line-through lime;text-decoration-thickness:55px";
      el.append(field);
      n.prepend(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("decorated-label").remove();
    });
    await color(2);
    // The centers fall in the gap between glyphs. Only the shadow of the
    // continuous strike can reach both, including its blurred second copy.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:8px;top:-150px;width:245px;white-space:pre;font:40px/60px monospace;color:transparent;text-decoration:line-through white;text-decoration-thickness:60px;text-shadow:0 230px red,247px 230px 5px lime";
      el.textContent = "I        I";
      n.prepend(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // The glyph and its box miss both lenses. Only its two shadows enter
    // the sample region, including the blurred shadow behind the first.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:-300px;top:0;width:180px;height:220px;font:210px/220px monospace;color:transparent;text-shadow:365px 0 red,612px 0 7px lime,365px 0 lime";
      el.textContent = "█";
      n.prepend(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.textShadow = "365px 0 8px lime,612px 0 red"));
    await contrastingColors(1, 0);
    await root.evaluate((n) => (n.firstChild.style.overflow = "hidden"));
    await color(2);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.style.cssText =
        "position:absolute;left:128px;top:0;width:450px;height:220px;font:205px/220px monospace;color:transparent;-webkit-text-stroke:90px red";
      el.textContent = "██";
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.style.webkitTextStrokeColor = "lime"));
    await color(1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Stroke-first leaves the filled interior visible. With the default
    // order the wide stroke covers the same points.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;left:87px;top:0;width:510px;height:220px;font:205px/220px monospace;color:lime;-webkit-text-stroke:135px red";
      el.textContent = "█ █";
      n.prepend(el);
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.style.paintOrder = "stroke fill"));
    await color(1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.textContent = "█";
      el.style.cssText =
        "position:absolute;top:0;left:22px;writing-mode:vertical-lr;text-orientation:upright;width:214px;height:210px;text-align:center;font:205px/214px monospace;color:red;text-shadow:247px 0 lime";
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => {
      const el = n.firstChild;
      el.textContent = "";
      el.style.cssText = "position:absolute;inset:0";
      el.className = "shadow-label";
      const sheet = document.createElement("style");
      sheet.id = "shadow-label";
      sheet.textContent =
        '.shadow-label::before{content:"█";position:absolute;top:0;left:67px;width:510px;height:220px;font:205px/220px monospace;color:lime;text-shadow:247px 0 5px red}';
      document.head.append(sheet);
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("shadow-label").remove();
    });
    await color(2);
    // The sideways offset follows the glyph in Chromium and the box in WebKit.
    await root.evaluate((n) => {
      const el = document.createElement("div");
      el.style.cssText =
        "position:absolute;top:0;left:22px;writing-mode:vertical-lr;text-orientation:sideways;width:214px;height:210px;text-align:center;font:205px/214px monospace;color:lime;text-shadow:247px 0 blue,0 -247px red";
      el.textContent = "█";
      n.prepend(el);
    });
    await contrastingColors(1, engine.name() === "webkit" ? 2 : 0);
    await root.evaluate((n) => {
      const el = document.createElement("input");
      el.style.cssText =
        "position:absolute;appearance:none;left:0;top:0;padding:0 0 0 67px;border:none;box-sizing:border-box;background:none;width:600px;height:220px;font:205px/220px monospace;color:red;text-shadow:247px 0 lime";
      el.value = "█";
      n.firstChild.replaceWith(el);
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Canvas colors alone cannot tell "IV" from "VI". Inspect only the
    // actual text draws for these labels and also check both lens outputs.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "counter-labels";
      sheet.textContent = `
        @counter-style stamps {system:numeric;symbols:"0" "1";negative:"(" ")";range:-9 9;pad:5 "0";fallback:upper-roman;prefix:"〔";suffix:"〕 "}
        @counter-style coins {system:additive;additive-symbols:10 "X", 1 "I", 0 "Z";prefix:"〔";suffix:"〕 "}
        @counter-style slot {system:fixed 3;symbols:"left" "right";prefix:"〔";suffix:"〕 "}
        @counter-style pairs {system:alphabetic;symbols:"A" "B";prefix:"〔";suffix:"〕 "}
        @counter-style ticks {system:symbolic;symbols:"|" "-";prefix:"〔";suffix:"〕 "}
        @counter-style parity {system:cyclic;symbols:"odd" "even"}
        @media(min-width:1px){@counter-style cycle {system:extends parity;prefix:"〔";suffix:"〕 "}}
        .markers.stamps{list-style-type:stamps}
        .markers.coins{list-style-type:coins}
        .markers.cycle{list-style-type:cycle}
        .markers.stamps li::before{content:"Row " counter(list-item,stamps);font:12px/20px monospace}
        .markers{position:absolute;inset:0;margin:0;padding:0;list-style:decimal inside}
        .markers li{position:absolute;top:0;left:30px;font:80px/210px monospace;color:red}
        .markers li+li{left:280px;color:lime}
        .markers.custom li::marker{content:"████"}
        .chapters{position:absolute;inset:0;counter-reset:chapter 2}
        .chapters article{counter-increment:chapter}
        .chapters .nested,.chapters li{position:relative;height:0}
        .chapters ol{padding:0}
        .chapters .nested{counter-reset:chapter 3}
        .chapters .nested::before,.chapters li::after{position:absolute;top:0;width:245px;height:220px;font:20px/40px monospace}
        .chapters .nested::before{left:0;counter-increment:chapter;content:"Section " counters(chapter,".",upper-roman);background:red}
        .chapters li::after{left:260px;background:lime;content:"Row " counter(list-item,decimal-leading-zero) " / " counter(chapter,lower-alpha)}
      `;
      document.head.append(sheet);
      const layer = document.createElement("section");
      layer.className = "chapters";
      layer.innerHTML =
        '<article style="opacity:0"></article><article><div class="nested"></div></article><ol reversed start="9" style="margin:0;list-style:none"><li></li><li></li></ol>';
      n.prepend(layer);
      const proto = CanvasRenderingContext2D.prototype;
      const draw = proto.fillText;
      window.numbered = new Set();
      proto.fillText = function (text, ...args) {
        if (/^(Section |Row |〔|21\. |22\. )/.test(text)) window.numbered.add(text);
        return draw.call(this, text, ...args);
      };
      window.stopCounting = () => {
        proto.fillText = draw;
        delete window.numbered;
        delete window.stopCounting;
      };
    });
    try {
      const numbered = (...expected) =>
        page.waitForFunction((values) => values.every((v) => window.numbered.has(v)), expected);
      await splitColors(0, 1);
      await numbered("Section IV.IV", "Row 08 / d");
      await root.evaluate((n) => {
        window.numbered.clear();
        n.firstChild.firstChild.style.display = "none";
        n.querySelector("ol").prepend(document.createElement("li"));
      });
      await numbered("Section III.IV", "Row 07 / c");
      // The section label is unchanged by the next edit. A retained layer
      // can reuse its pixels without issuing another fillText command.
      const section = () =>
        page
          .getByTestId("lens")
          .locator("canvas[data-glass-renderer]")
          .evaluate((c) => c.toDataURL());
      const previousSection = await section();
      await root.evaluate((n) => {
        window.numbered.clear();
        n.firstChild.firstChild.style.display = "";
        n.firstChild.append(n.firstChild.firstChild);
        n.querySelector("ol").firstChild.value = 16;
      });
      await numbered("Row 14 / c");
      assert.ok((await section()) === previousSection, "Retained section changed after list edit");
      await root.evaluate((n) => {
        window.numbered.clear();
        const list = document.createElement("ol");
        list.start = 21;
        list.className = "markers";
        list.innerHTML = "<li></li><li></li>";
        n.firstChild.replaceWith(list);
      });
      await numbered("21. ", "22. ");
      // A custom marker decorates the number, while counter() only
      // contributes its digits. An out-of-range value uses Roman digits.
      await root.evaluate((n) => {
        window.numbered.clear();
        const list = n.firstChild;
        list.className = "markers stamps";
        list.start = -1;
        list.lastChild.value = 10;
      });
      await numbered("〔(001)〕 ", "〔X〕 ", "Row (001)", "Row X");
      await root.evaluate((n) => {
        window.numbered.clear();
        const list = n.firstChild;
        list.className = "markers coins";
        list.start = 12;
        list.lastChild.value = 0;
      });
      await numbered("〔XII〕 ", "〔Z〕 ");
      await root.evaluate((n) => {
        window.numbered.clear();
        const list = n.firstChild;
        list.className = "markers cycle";
        list.start = 3;
        list.lastChild.value = 4;
      });
      await numbered("〔odd〕 ", "〔even〕 ");
      // Editing the rule in <head> leaves the source DOM untouched.
      await page.evaluate(() => {
        window.numbered.clear();
        const sheet = document.getElementById("counter-labels");
        sheet.textContent = sheet.textContent.replace('"odd" "even"', '"first" "last"');
      });
      await numbered("〔first〕 ", "〔last〕 ");
      for (const [kind, a, b] of [
        ["slot", "left", "right"],
        ["pairs", "AA", "AB"],
        ["ticks", "||", "--"],
      ]) {
        await root.evaluate((n, kind) => {
          n.firstChild.style.listStyleType = kind;
        }, kind);
        await numbered("〔" + a + "〕 ", "〔" + b + "〕 ");
      }
      await root.evaluate((n) => {
        const list = n.firstChild;
        list.className = "markers";
        list.style.listStyleType = "";
        list.start = 21;
        list.lastChild.removeAttribute("value");
      });
      await root.evaluate((n) => n.firstChild.classList.add("custom"));
      await splitColors(0, 1);
      await root.evaluate((n) => {
        const list = n.firstChild;
        list.className = "markers";
        for (const [index, item] of [...list.children].entries()) {
          const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="210" height="180"><rect width="210" height="180" fill="' +
            (index ? "red" : "lime") +
            '"/></svg>';
          item.style.listStyleImage = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
        }
      });
      await splitColors(1, 0);
    } finally {
      await root.evaluate((n) => {
        window.stopCounting();
        n.firstChild.remove();
        document.getElementById("counter-labels").remove();
      });
    }
    await color(2);
    // Loading only the first URL, losing the text run, or painting the
    // accessibility alternative shifts the image away from the second lens.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "mixed-content";
      sheet.textContent = `
        .mixed-content{position:absolute;inset:0;counter-reset:scene 41}
        .mixed-content::before{position:absolute;top:0;left:0;width:500px;height:240px;font:20px/24px monospace;text-align:center;content:var(--left) " #" counter(scene) " " var(--right) / "This is only an accessibility label";white-space:nowrap}
        .mixed-content.swap::before{content:var(--right) " #" counter(scene) " " var(--left)}
        .mixed-content.wrap::before{content:"Long header" var(--left) var(--right);width:240px;white-space:normal}
        .mixed-content.text::before{font:74px/80px monospace;white-space:normal;content:var(--left) "████";color:lime}
      `;
      document.head.append(sheet);
      const layer = document.createElement("div");
      layer.className = "mixed-content";
      const picture = (color) =>
        'url("data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="214" height="140"><rect width="214" height="140" fill="' +
            color +
            '"/></svg>',
        ) +
        '")';
      layer.style.setProperty("--left", picture("red"));
      layer.style.setProperty("--right", picture("lime"));
      n.prepend(layer);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.direction = "rtl"));
    await splitColors(1, 0);
    await root.evaluate((n) => (n.firstChild.className = "mixed-content swap"));
    await splitColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.direction = "ltr"));
    await splitColors(1, 0);
    await root.evaluate((n) => {
      n.firstChild.style.direction = "ltr";
      n.firstChild.className = "mixed-content wrap";
    });
    await splitColors(0, 2);
    await root.evaluate((n) => (n.firstChild.className = "mixed-content text"));
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("mixed-content").remove();
    });
    await color(2);
    // A URL in ::before retains its intrinsic dimensions even in a wider
    // box. Check its transparent half, a replacement URL and the distinct
    // replaced-element sizing rules for content applied to a normal div.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "content-image-test";
      sheet.textContent = `
      .content-image::before {position:absolute;left:0;top:0;width:500px;height:220px;content:var(--first);background:lime}
      .content-image.reverse::before {content:var(--second);text-align:right}
      .content-image.gradient::before {content:linear-gradient(to right,lime 50%,red 50%)}
      `;
      document.head.append(sheet);
      const layer = document.createElement("div");
      layer.className = "content-image";
      layer.style.cssText = "position:absolute;inset:0";
      const picture = (w, color) =>
        'url("data:image/svg+xml,' +
        encodeURIComponent(
          '<svg xmlns="http://www.w3.org/2000/svg" width="' +
            w +
            '" height="220"><rect width="240" height="220" fill="' +
            color +
            '"/></svg>',
        ) +
        '")';
      layer.style.setProperty("--first", picture(500, "red"));
      layer.style.setProperty("--second", picture(240, "blue"));
      n.prepend(layer);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => (n.firstChild.className = "content-image reverse"));
    await splitColors(1, 2);
    await root.evaluate((n) => (n.firstChild.className = "content-image gradient"));
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const layer = n.firstChild;
      layer.className = "";
      n.style.background = "lime";
      layer.style.content = "var(--second)";
      layer.innerHTML = '<div style="position:absolute;inset:0;background:red"></div>';
    });
    await splitColors(2, 1);
    await root.evaluate((n) => {
      n.firstChild.style.width = "600px";
      n.firstChild.style.height = "240px";
    });
    await color(2);
    await root.evaluate((n) => (n.firstChild.style.content = "normal"));
    await color(0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("content-image-test").remove();
      n.style.background = "blue";
    });
    await color(2);
    // A one-line label can pass even if the second line is missing. Both
    // lens centers are under line two, with no colored box behind the text.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "wrapped-label";
      sheet.textContent = String.raw`
      .wrapped-label::before,.wrapped-label::after {position:absolute;top:0;width:240px;height:220px;font:76px/72px monospace;text-align:center;color:red}
      .wrapped-label::before{left:8px;content:"████ ████";white-space:normal}
      .wrapped-label::after{left:256px;content:"A\\B\"C\A ████";white-space:pre;color:lime}
      .wrapped-label.flip::before{position:static;display:block;height:auto;margin-left:8px;overflow:hidden;color:lime;word-break:break-all;content:"██████████"}
      .wrapped-label.flip::after{color:red;white-space:pre-line;content:"A\A   ████"}
      `;
      document.head.append(sheet);
      const label = document.createElement("div");
      label.className = "wrapped-label";
      label.style.cssText = "position:absolute;inset:0";
      n.prepend(label);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => n.firstChild.classList.add("flip"));
    await splitColors(1, 0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("wrapped-label").remove();
    });
    await color(2);
    // Inline paint is anchored to a real centered text run. Swapping
    // direction moves both generated labels without changing the DOM.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "inline-glass-test";
      sheet.textContent = `
      .inline-glass-test::before,.inline-glass-test::after {display:inline-block;width:260px;height:180px;content:"";vertical-align:baseline}
      .inline-glass-test::before{background:red}
      .inline-glass-test::after{background:lime}
      `;
      document.head.append(sheet);
      const line = document.createElement("div");
      line.style.cssText =
        "position:absolute;inset:10px 0 auto;height:200px;font:16px/180px sans-serif;text-align:center;white-space:nowrap";
      n.querySelector("[data-testid=lens]").style.top = "20px";
      line.className = "inline-glass-test";
      line.textContent = "Center";
      n.prepend(line);
    });
    await splitColors(0, 1);
    // Multiple spans can carry different inline metrics. Their exterior
    // fragments still locate the two generated labels in both directions.
    await root.evaluate((n) => {
      n.firstChild.innerHTML = "<span>Ce</span>nt<span>er</span>";
      n.firstChild.style.direction = "rtl";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      n.querySelector("[data-testid=lens]").style.top = "80px";
      n.firstChild.style.direction = "ltr";
      n.firstChild.textContent = "";
      n.firstChild.className = "inline-label";
      document.getElementById("inline-glass-test").textContent = `
        .inline-label::before{content:"Title";font:60px/180px sans-serif;padding:50px 196px;background:red;color:red}
      `;
    });
    await color(0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("inline-glass-test").remove();
    });
    await color(2);
    // Source order alone cannot distinguish a foreground overlay from a
    // later background. A move across the lens must change the sampled set.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "generated-glass-test";
      sheet.textContent = `
        .generated-glass-test::before{position:absolute;inset:0;content:"Label";background:red;color:white;border:3px solid white}
        .generated-glass-test::after{position:absolute;content:"";width:50%;height:100%;left:0;top:0;transform:translateX(100%);background:lime;z-index:1}
        .generated-glass-test > [data-testid=lens], .generated-glass-test > button{z-index:3!important}
      `;
      document.head.append(sheet);
      n.className = "generated-glass-test";
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const front = document.createElement("div");
      front.style.cssText = "position:absolute;inset:0;background:lime;z-index:4";
      n.prepend(front);
      const back = document.createElement("div");
      back.style.cssText = "position:absolute;inset:0;background:blue;z-index:2";
      n.append(back);
    });
    await color(2);
    await root.evaluate((n) => (n.lastElementChild.style.zIndex = "5"));
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.firstElementChild.remove();
      n.lastElementChild.remove();
      n.className = "";
      document.getElementById("generated-glass-test").remove();
      const grid = document.createElement("div");
      grid.style.cssText = "position:absolute;inset:0;display:grid";
      grid.innerHTML =
        '<div style="grid-area:1/1;order:2;background:red"></div><div style="grid-area:1/1;background:lime"></div>';
      n.prepend(grid);
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.firstChild.style.order = "-1"));
    await color(1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // Overlapping siblings need the lower completed tile and its foreground.
    // The top lens must follow text-layer edits without feeding back into it.
    await root.evaluate((n) => {
      const lower = n.querySelector("[data-testid=lens]");
      lower.style.left = "300px";
      const label = document.createElement("span");
      label.style.cssText = "position:absolute;inset:0;background:red";
      label.id = "lower-label";
      lower.append(label);
    });
    // At partial overlap the blur footprint spans red and blue.
    await page.waitForFunction(() => {
      const [lower, upper] = window.samples();
      return lower?.[2] > 200 && lower[0] < 180 && upper?.[0] > upper?.[1] + 50;
    });
    await root.evaluate((n) =>
      Object.assign(n.querySelector("[data-testid=lens]").style, {
        left: "180px",
        top: "8px",
        width: "400px",
        height: "224px",
      }),
    );
    await splitColors(2, 0);
    await root.evaluate((n) => (n.querySelector("#lower-label").style.background = "lime"));
    await splitColors(2, 1);
    await root.evaluate((n) => {
      n.querySelector("#lower-label").remove();
      Object.assign(n.querySelector("[data-testid=lens]").style, {
        left: "64px",
        top: "80px",
        width: "128px",
        height: "60px",
      });
    });
    await color(2);
    // The clip definition is outside the sampled subtree. Changing it
    // must invalidate a stationary HTML layer without an input event.
    await root.evaluate((n) => {
      const defs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      defs.id = "clip-library";
      defs.style.cssText = "position:absolute;width:0;height:0";
      defs.innerHTML =
        '<defs><rect id="clip-half" width="260" height="240"/><clipPath id="html-cut"><use href="#clip-half"/></clipPath><clipPath id="html-hole" clipPathUnits="objectBoundingBox"><path clip-rule="evenodd" d="M0 0H1V1H0Z M.03 .1H.54V.9H.03Z"/></clipPath></defs>';
      document.body.append(defs);
      const el = document.createElement("div");
      el.style.cssText = "position:absolute;inset:0;background:red;clip-path:url(#html-cut)";
      n.prepend(el);
    });
    await longInk(0, 0);
    await root.evaluate((n) =>
      n.ownerDocument.getElementById("clip-half").setAttribute("x", "290"),
    );
    await longInk(1, 0);
    await root.evaluate((n) => {
      n.firstChild.style.clipPath = "url(#html-hole)";
      n.firstChild.style.background = "lime";
    });
    await longInk(1, 1);
    await root.evaluate((n) => (n.firstChild.style.transform = "scaleX(-1)"));
    await longInk(0, 1);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("clip-library").remove();
    });
    await color(2);
    // SVG masks default to luminance. Switching to alpha makes black opaque.
    await root.evaluate((n) => {
      const defs = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      defs.id = "mask-library";
      defs.style.cssText = "position:absolute;width:0;height:0";
      defs.innerHTML =
        '<defs><mask id="html-mask" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="black"/><rect id="lit-half" width=".45" height="1" fill="white"/></mask></defs>';
      document.body.append(defs);
      const el = document.createElement("div");
      el.style.cssText = "position:absolute;inset:0;background:red;mask-image:url(#html-mask)";
      n.prepend(el);
    });
    await longInk(0, 0);
    await root.evaluate((n) => n.ownerDocument.getElementById("lit-half").setAttribute("x", ".46"));
    await longInk(1, 0);
    await root.evaluate((n) => (n.firstChild.style.maskMode = "alpha"));
    await color(0);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("mask-library").remove();
    });
    await color(2);
    // An SVG image needs a self-contained source when decoded as a new SVG.
    // Exercise both href spellings and replacement of an already loaded file.
    await root.evaluate(async (n) => {
      const canvas = document.createElement("canvas");
      canvas.width = 10;
      canvas.height = 4;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 10, 4);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML = '<image width="600" height="240"/>';
      const image = svg.firstChild;
      image.setAttribute("href", canvas.toDataURL());
      ctx.fillStyle = "lime";
      ctx.fillRect(0, 0, 10, 4);
      svg.dataset.blob = URL.createObjectURL(
        await new Promise((resolve) => canvas.toBlob(resolve)),
      );
      n.prepend(svg);
    });
    await color(0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.firstChild.removeAttribute("href");
      svg.firstChild.setAttributeNS("http://www.w3.org/1999/xlink", "xlink:href", svg.dataset.blob);
    });
    await color(1);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<defs><clipPath id="photo-clip"><rect width="260" height="240"/></clipPath></defs><image clip-path="url(#photo-clip)" width="600" height="240"/>';
      svg.lastChild.setAttribute("href", svg.dataset.blob);
    });
    await longInk(0, 1);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<defs><filter id="photo-filter" x="0" y="0" width="100%" height="100%"><feImage width="600" height="240"/></filter></defs><rect width="600" height="240" fill="red" filter="url(#photo-filter)"/>';
      svg.querySelector("feImage").setAttribute("href", svg.dataset.blob);
    });
    await color(1);
    // Resampling a large image must preserve its intrinsic geometry.
    await root.evaluate(async (n) => {
      const svg = n.firstChild;
      URL.revokeObjectURL(svg.dataset.blob);
      const canvas = document.createElement("canvas");
      canvas.width = 2400;
      canvas.height = 960;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 2400, 960);
      svg.dataset.blob = URL.createObjectURL(
        await new Promise((resolve) => canvas.toBlob(resolve)),
      );
      svg.innerHTML = '<image x="-1800"/>';
      svg.firstChild.setAttribute("href", svg.dataset.blob);
    });
    await color(0);
    await root.evaluate((n) => {
      URL.revokeObjectURL(n.firstChild.dataset.blob);
      n.firstChild.remove();
    });
    await color(2);
    // HTML labels belong inside the SVG paint order, under later marks.
    await root.evaluate((n) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML =
        '<foreignObject x="10" y="5" width="580" height="220"><div style="width:100%;height:100%;background:red"></div></foreignObject>';
      n.prepend(svg);
    });
    await color(0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.setAttribute("viewBox", "0 0 300 120");
      svg.innerHTML =
        '<defs><clipPath id="chart-cut"><rect width="285" height="115"/></clipPath></defs><g clip-path="url(#chart-cut)" transform="translate(10 5)"><foreignObject width="280" height="110"><div style="width:100%;height:100%;background:lime"></div></foreignObject><rect x="130" width="150" height="110" fill="red"/></g>';
    });
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.querySelector("g rect").remove();
      svg.querySelector("div").style.background = "linear-gradient(to right,red 45%,lime 45%)";
    });
    await contrastingColors(0, 1);
    await root.evaluate((n) =>
      n.firstChild
        .querySelector("foreignObject")
        .setAttribute("transform", "translate(280 110) rotate(180)"),
    );
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<foreignObject x="138" y="5" width="160" height="110"><div style="width:100%;height:100%;background:red"></div></foreignObject>';
    });
    await longInk(1, 0);
    await root.evaluate((n) => (n.firstChild.querySelector("div").style.background = "lime"));
    await longInk(1, 1);
    await root.evaluate((n) => {
      const label = n.firstChild.querySelector("div");
      label.style.cssText = "color:red;white-space:nowrap;font:96px/110px monospace";
      label.textContent = "████";
    });
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // SVG time changes do not mutate the DOM or appear in getAnimations().
    await root.evaluate((n) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML =
        '<rect width="260" height="240" fill="red"><animate attributeName="x" values="0;290;0" dur="4s" calcMode="discrete" repeatCount="indefinite"/><animate attributeName="fill" values="red;lime;lime" dur="4s" calcMode="discrete" repeatCount="indefinite"/></rect>';
      n.prepend(svg);
      svg.pauseAnimations();
      svg.setCurrentTime(0.3);
    });
    await longInk(0, 0);
    await root.evaluate((n) => n.firstChild.setCurrentTime(2));
    await longInk(1, 1);
    await root.evaluate((n) => n.firstChild.setCurrentTime(3.5));
    await longInk(0, 1);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<g><rect width="260" height="240" fill="red"/><animateTransform attributeName="transform" type="translate" values="0 0;290 0" dur="4s" calcMode="discrete" repeatCount="indefinite"/></g>';
      svg.setCurrentTime(3);
    });
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.setCurrentTime(0.1));
    await longInk(0, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    await root.evaluate((n) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML =
        '<g><rect width="260" height="240" fill="red"/><animateMotion path="M0 0 L290 0" dur="4s" fill="freeze"/></g>';
      n.prepend(svg);
      svg.pauseAnimations();
      svg.setCurrentTime(4.2);
    });
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.setCurrentTime(0));
    await longInk(0, 0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<polygon points="0,0 260,0 260,240 0,240" fill="lime"><animate attributeName="points" to="290,0 550,0 550,240 290,240" dur="4s" fill="freeze"/></polygon>';
      svg.setCurrentTime(4.2);
    });
    await longInk(1, 1);
    await root.evaluate((n) => n.firstChild.setCurrentTime(0));
    await longInk(0, 1);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<rect x="290" width="260" height="240" fill="red"/><animate attributeName="viewBox" from="0 0 600 240" to="290 0 600 240" dur="4s" fill="freeze"/>';
      svg.setCurrentTime(4.2);
    });
    await longInk(0, 0);
    await root.evaluate((n) => n.firstChild.setCurrentTime(0));
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // A continuously changing source must not outrun the decoder.
    await root.evaluate((n) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML =
        '<rect width="600" height="240"><animate attributeName="fill" values="red;lime;red" dur="2s" repeatCount="indefinite"/></rect>';
      n.prepend(svg);
      svg.pauseAnimations();
      svg.setCurrentTime(0);
    });
    await color(0);
    const samples = await root.evaluate(async (n) => {
      const svg = n.firstChild;
      const seen = [];
      svg.unpauseAnimations();
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        seen.push(window.samples().map((v) => v.slice(0, 2)));
      }
      svg.pauseAnimations();
      return seen;
    });
    assert.ok(
      samples.every((pair) => pair.length === 2),
      "both lenses must stay painted throughout SVG playback",
    );
    assert.ok(
      new Set(samples.map((pair) => pair[0].join(","))).size > 2,
      "continuous SVG playback must advance",
    );
    await root.evaluate((n) => n.firstChild.setCurrentTime(1));
    await color(1);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // CSS geometry and transforms can override SVG presentation attributes.
    // Check both direct paths and the standalone decoder used by charts.
    await root.evaluate((n) => {
      const sheet = document.createElement("style");
      sheet.id = "plot-style";
      sheet.textContent = `
        .styled-plot rect {x:var(--x, 290px); width:260px; height:100%}
        .styled-plot circle {cx:130px;cy:110px;r:95px}
        .styled-plot ellipse {cx:370px;cy:110px;rx:120px;ry:100px}
        .styled-plot g {transform:translateX(290px)}
      `;
      document.head.append(sheet);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "styled-plot");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML = '<rect x="0" width="200" height="60" fill="red"/>';
      n.prepend(svg);
    });
    await longInk(1, 0);
    await root.evaluate((n) => n.firstChild.style.setProperty("--x", "0px"));
    await longInk(0, 0);
    await root.evaluate(
      (n) => (n.firstChild.innerHTML = '<circle fill="lime"/><ellipse fill="red"/>'),
    );
    await contrastingColors(1, 0);
    await root.evaluate((n) => {
      n.firstChild.insertAdjacentHTML("afterbegin", "<defs></defs>");
      n.firstChild.querySelector("circle").setAttribute("fill", "red");
      n.firstChild.querySelector("ellipse").setAttribute("fill", "lime");
    });
    await contrastingColors(0, 1);
    await root.evaluate(
      (n) => (n.firstChild.innerHTML = '<defs></defs><g><rect fill="lime"/></g>'),
    );
    await longInk(1, 1);
    await root.evaluate((n) => {
      const group = n.firstChild.querySelector("g");
      const animation = group.animate(
        [{ transform: "translateX(290px)" }, { transform: "translateX(0px)" }],
        { duration: 1000, fill: "both" },
      );
      animation.pause();
      animation.currentTime = 1000;
    });
    await longInk(0, 1);
    await root.evaluate(
      (n) => (n.firstChild.querySelector("g").getAnimations()[0].currentTime = 0),
    );
    await longInk(1, 1);
    await root.evaluate((n) => (n.firstChild.style.transform = "rotate(180deg)"));
    await longInk(0, 1);
    await root.evaluate((n) => {
      n.firstChild.remove();
      document.getElementById("plot-style").remove();
    });
    await color(2);
    // A dashed chart path uses pathLength units. Shifting by one dash
    // swaps the painted interval without changing geometry.
    await root.evaluate((n) => {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
      svg.innerHTML =
        '<title>Progress</title><desc>Meter</desc><path d="M0 110 H600" fill="none" stroke="red" stroke-width="220" pathLength="100" stroke-dasharray="44 56"/>';
      n.prepend(svg);
    });
    await longInk(0, 0);
    await root.evaluate((n) => (n.firstChild.querySelector("path").style.strokeDashoffset = "-48"));
    await longInk(1, 0);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML =
        '<path d="M0 110 H600" fill="none" stroke="lime" stroke-width="220" stroke-dasharray="57% 100%"/>';
    });
    await longInk(0, 1);
    await root.evaluate(
      (n) => (n.firstChild.querySelector("path").style.strokeDashoffset = "-63%"),
    );
    await longInk(1, 1);
    await root.evaluate((n) => {
      const svg = n.firstChild;
      svg.innerHTML = '<path d="M0 0H260V240H0Z" fill="red"/>';
      svg.firstChild.style.setProperty("d", 'path("M290 0H550V240H290Z")');
    });
    // CSS d is optional. Match the geometry the browser actually paints.
    const pathSide = await root.evaluate((n) =>
      n.firstChild.querySelector("path").getBBox().x > 0 ? 1 : 0,
    );
    await longInk(pathSide, 0);
    await root.evaluate((n) => {
      n.firstChild.insertAdjacentHTML("afterbegin", "<defs></defs>");
      n.firstChild.querySelector("path").setAttribute("fill", "lime");
    });
    await longInk(pathSide, 1);
    await root.evaluate((n) => {
      n.firstChild.innerHTML =
        '<path d="M0 0H150" transform="scale(4)" stroke="red" stroke-width="100"/>';
    });
    await color(0);
    await root.evaluate((n) =>
      n.firstChild.firstChild.setAttribute("vector-effect", "non-scaling-stroke"),
    );
    await color(2);
    await root.evaluate((n) => {
      n.firstChild.innerHTML =
        '<rect width="600" height="240" stroke="lime" stroke-width="300" fill="red"/>';
    });
    await color(1);
    await root.evaluate((n) => n.firstChild.firstChild.setAttribute("paint-order", "stroke fill"));
    await color(0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    // No polling canvas here. A mutation inside a shadow tree must wake
    // the scene, and clips must preserve the blue layer underneath.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;inset:0";
      const shadow = host.attachShadow({ mode: "open" });
      shadow.innerHTML =
        '<div style="position:absolute;inset:0;background:red"><slot></slot></div>';
      n.prepend(host);
    });
    await color(0);
    await root.evaluate((n) => (n.firstChild.shadowRoot.firstChild.style.background = "lime"));
    await color(1);
    await root.evaluate((n) => {
      const layer = document.createElement("div");
      layer.style.cssText = "position:absolute;inset:0;background:red";
      n.firstChild.append(layer);
    });
    await color(0);
    for (const clip of [
      "inset(0 50% 0 0 round 12px)",
      "polygon(0 0, 50% 0, 50% 100%, 0 100%)",
      "circle(125px at 130px 110px)",
      "ellipse(130px 90px at 130px 110px)",
      'path("M0 0 H280 V240 H0 Z")',
    ]) {
      await root.evaluate((n, clip) => (n.firstChild.firstChild.style.clipPath = clip), clip);
      await splitColors(0, 1);
    }
    // Alternate the exposed side so a stale capture cannot pass. CSSOM
    // keeps mixed lengths as calc() and serializes rect/xywh as insets.
    for (const [index, clip] of [
      "inset(0 0 0 calc(50% - 40px) round 22% 0 / 50% 10%)",
      "xywh(0 0 calc(50% - 40px) 100% round 36px / 70px)",
      "rect(auto auto auto calc(50% - 30px) round 8%)",
      "polygon(0 0,calc(50% - 40px) 0,calc(50% - 40px) 100%,0 100%)",
      "circle(calc(20% + 20px) at right 225px bottom 130px)",
      "ellipse(calc(25% - 10px) 45% at calc(25% - 20px) center)",
      // CSS shape() uses a separate fill rule syntax and relative control
      // points. Each command sequence must repaint both live lenses.
      "shape(from 50% 0, line by 50% 0, line to bottom right, line to 50% 100%, close)",
      "shape(from 0 0, line to 40% 0, curve to 40% 100% with 55% 25% / 25% 75%, line to 0 100%, close)",
      "shape(from 50% 0, curve by 0 50% with -60px 35px, smooth by 0 50%, hline to right, vline to top, close)",
      "shape(from left top, hline by 40%, arc to 40% 100% of 55px 120px cw, hline to left, close)",
      "shape(evenodd from 0 0, hline to 100%, vline to 100%, hline to 0, close, move to 0 0, line to 50% 0, vline by 100%, hline to 0, close)",
      "shape(from 0 0, hline to 50%, curve by 0 100% with 10% 20% from start / -20px -20px from end, hline to 0, close)",
      "shape(from 50% 0, curve to 50% 50% with 20% 10% / 80% 30%, smooth to 50% 100% with 75% 90%, hline to 100%, vline to 0, close)",
      "shape(from 0 0, hline to calc(50% - 40px), vline to 100%, hline to 0, close)",
    ].entries()) {
      await root.evaluate((n, clip) => (n.firstChild.firstChild.style.clipPath = clip), clip);
      await splitColors(1 - (index % 2), index % 2);
    }
    await root.evaluate((n) => {
      const el = n.firstChild.firstChild;
      el.style.paddingLeft = "245px";
      el.style.borderRadius = "calc(10% + 2px) / calc(12% - 2px)";
      el.style.clipPath = "content-box";
    });
    await splitColors(1, 0);
    await root.evaluate(
      (n) => (n.firstChild.firstChild.style.clipPath = "inset(0 60% 0 0) padding-box"),
    );
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const el = n.firstChild.firstChild;
      el.style.paddingLeft = "";
      el.style.borderRadius = "";
      el.style.clipPath = "margin-box";
    });
    await color(0);
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.clipPath = "none";
      layer.style.maskImage = "linear-gradient(to right,transparent 45%,black 50%)";
    });
    await splitColors(1, 0);
    // A single mask cannot catch reversed Porter-Duff operands, incorrect
    // layer list repetition or one image decode replacing a different URL.
    for (const [operation, left, right] of [
      ["subtract", 0, 1],
      ["intersect", 1, 0],
      ["exclude", 0, 1],
      ["add", 0, 0],
    ]) {
      await root.evaluate((n, operation) => {
        const style = n.firstChild.firstChild.style;
        style.maskImage =
          "linear-gradient(black,black),linear-gradient(to right,transparent 45%,black 50%)";
        style.maskComposite = operation;
      }, operation);
      if (left === right) await color(left);
      else await splitColors(left, right);
    }
    await root.evaluate((n) => {
      const style = n.firstChild.firstChild.style;
      style.maskImage = "linear-gradient(to right,black 45%,white 50%)";
      style.maskMode = "luminance";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const style = n.firstChild.firstChild.style;
      style.mask = "linear-gradient(black,black) left center / 50% 100% no-repeat";
    });
    await splitColors(0, 1);
    await root.evaluate((n) => {
      const c = document.createElement("canvas");
      c.width = 20;
      c.height = 20;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "blue";
      ctx.fillRect(0, 0, 20, 20);
      const image = "url(" + c.toDataURL() + ")";
      ctx.clearRect(0, 0, 10, 20);
      const style = n.firstChild.firstChild.style;
      style.background =
        "linear-gradient(transparent,transparent), " + image + " center / 100% 100%";
      style.mask = "url(" + c.toDataURL() + ") center / 100% 100%";
    });
    await splitColors(1, 2);
    await root.evaluate((n) => {
      const style = n.firstChild.firstChild.style;
      style.background = "red";
      style.mask = "none";
    });
    await color(0);
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.maskImage = "none";
      layer.style.opacity = ".5";
      layer.innerHTML = '<div style="position:absolute;inset:0;background:blue"></div>';
    });
    await page.waitForFunction(
      () =>
        window.samples().length === 2 &&
        window.samples().every((p) => p[1] > p[0] + 20 && p[2] > p[0] + 20),
    );
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.cssText = "position:absolute;inset:0;background:lime;transform:rotate(180deg)";
      layer.firstChild.style.cssText = "width:50%;height:100%;background:red";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.transform = "scale(.9)";
      layer.firstChild.style.background = "blue";
    });
    await splitColors(2, 1);
    // Flat matrix3d layers still project to an affine rectangle. A mirrored
    // child distinguishes correct projection from painting untransformed.
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.transform = "translateZ(8px) rotateY(155deg)";
      layer.firstChild.style.background = "red";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const layer = n.firstChild.firstChild;
      layer.style.transform = "translate3d(0,0,4px)";
      layer.style.rotate = "x 20deg";
      layer.style.scale = "0.95 1 2";
      layer.firstChild.style.background = "blue";
    });
    await splitColors(2, 1);
    // The projected midpoint stays at x=300 while the bounding box's
    // midpoint moves past the second lens. Stretching a bitmap would fail.
    await root.evaluate((n) => {
      const host = document.createElement("div");
      host.style.cssText = "position:absolute;inset:0;background:lime";
      host.innerHTML =
        '<div style="position:absolute;inset:0;background:blue;transform:perspective(550px) rotateY(-30deg)"><div style="width:50%;height:100%;background:red"></div></div>';
      n.firstChild.replaceWith(host);
    });
    // Measure which side of the projected boundary each lens samples.
    // The glass scatters some red into the blue side near this boundary.
    await contrastingColors(0, 2);
    await root.evaluate((n) => {
      const host = n.firstChild;
      host.style.perspective = "650px";
      host.style.perspectiveOrigin = "45% 65%";
      host.firstChild.style.transform = "rotateY(155deg) translateZ(-12px)";
    });
    await splitColors(2, 0);
    await root.evaluate((n) => (n.firstChild.firstChild.style.backfaceVisibility = "hidden"));
    await color(1);
    await root.evaluate((n) => (n.firstChild.firstChild.style.transform = "rotateY(20deg)"));
    await splitColors(0, 2);
    // When both faces hide their backs, child visibility follows the
    // combined transforms rather than the local rotation in isolation.
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.style.cssText =
        "position:absolute;inset:0;transform-style:preserve-3d;transform:rotateY(165deg)";
      card.innerHTML =
        '<div style="position:absolute;inset:0;backface-visibility:hidden;background:red"></div><div style="position:absolute;inset:0;backface-visibility:hidden;transform:rotateY(180deg);background:blue"></div>';
    });
    await color(2);
    await root.evaluate((n) => (n.firstChild.firstChild.style.transform = "rotateY(15deg)"));
    await color(0);
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.style.transformStyle = "flat";
      card.innerHTML =
        '<svg width="600" height="240" viewBox="0 0 600 240"><rect width="300" height="240" fill="blue"/><rect x="300" width="300" height="240" fill="lime"/></svg>';
    });
    await splitColors(2, 1);
    // Neither DOM order nor a single depth per layer can paint both sides
    // of this intersection. The red face is closer only on the left.
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.style.cssText =
        "position:absolute;inset:0;transform-style:preserve-3d;transform:rotateX(12deg)";
      card.innerHTML =
        '<div style="position:absolute;inset:0;background:red;transform:rotateY(22deg)"></div><div style="position:absolute;inset:0;background:blue;transform:rotateY(-22deg)"></div>';
    });
    await contrastingColors(0, 2);
    await root.evaluate((n) => (n.firstChild.firstChild.firstChild.style.opacity = ".5"));
    await page.waitForFunction(() => {
      const [left, right] = window.samples();
      return (
        left?.[0] > left?.[1] + 25 && left?.[2] > left?.[1] + 25 && right?.[2] > right?.[0] + 40
      );
    });
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.firstChild.style.opacity = "1";
      card.firstChild.style.transform = "rotateY(-22deg)";
      card.lastChild.style.transform = "rotateY(22deg)";
    });
    await splitColors(2, 0);
    // A face can filter the other only where it is closer. Sampling a
    // single backdrop for both ranks would invert the wrong side.
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.firstChild.style.cssText =
        "position:absolute;inset:0;transform:rotateY(22deg);backdrop-filter:blur(2px) invert(1)";
      card.lastChild.style.cssText =
        "position:absolute;inset:0;transform:rotateY(-22deg);background:red";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => (n.firstChild.firstChild.lastChild.style.background = "blue"));
    await splitColors(0, 2);
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.firstChild.style.backdropFilter = "none";
      card.firstChild.style.background = "white";
      card.firstChild.style.mixBlendMode = "difference";
      card.firstChild.style.transform = "rotateY(-22deg)";
      card.lastChild.style.transform = "rotateY(22deg)";
    });
    await splitColors(2, 0);
    // Two noncommuting filters require a fresh backdrop for each rank.
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.firstChild.style.cssText =
        "position:absolute;inset:0;transform:rotateY(22deg);backdrop-filter:invert(1)";
      card.lastChild.style.cssText =
        "position:absolute;inset:0;transform:rotateY(-22deg);backdrop-filter:brightness(0)";
    });
    await page.waitForFunction(() => {
      const [left, right] = window.samples();
      return left && right && left.slice(0, 3).every((v, i) => v > right[i] + 80);
    });
    // A flat parent projects its own camera's result a second time.
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.style.cssText =
        "position:absolute;inset:0;transform:rotateX(18deg);perspective:580px;perspective-origin:30% 60%";
      card.innerHTML =
        '<div style="position:absolute;inset:0;background:linear-gradient(to right,red 50%,lime 50%);transform:rotateY(-18deg)"></div>';
    });
    await splitColors(0, 1);
    // A backdrop must be sampled at its screen position even when the
    // card reverses direction. Its own blend applies only after projection.
    await root.evaluate((n) => {
      const host = n.firstChild,
        card = host.firstChild;
      host.style.cssText =
        "position:absolute;inset:0;background:linear-gradient(to right,magenta 50%,cyan 50%)";
      card.replaceChildren();
      card.style.cssText =
        "position:absolute;inset:0;transform:perspective(640px) rotateY(160deg);backdrop-filter:blur(2px) invert(1)";
    });
    await splitColors(1, 0);
    await root.evaluate(
      (n) => (n.firstChild.style.background = "linear-gradient(to right,yellow 50%,magenta 50%)"),
    );
    await splitColors(2, 1);
    await root.evaluate((n) => {
      const host = n.firstChild,
        card = host.firstChild;
      host.style.background = "linear-gradient(to right,cyan 50%,yellow 50%)";
      card.style.backdropFilter = "none";
      card.style.background = "white";
      card.style.mixBlendMode = "difference";
    });
    await contrastingColors(0, 2);
    // The first plane extends far beyond the viewport. The second fits
    // visually but would require 72 million local pixels at full density.
    await root.evaluate((n) => {
      n.firstChild.firstChild.style.cssText =
        "position:absolute;width:12000px;height:500px;left:-5700px;top:-130px;transform:perspective(900px) rotateX(15deg);background:linear-gradient(to right,lime 50%,red 50%)";
    });
    await splitColors(1, 0);
    await root.evaluate((n) => {
      const card = n.firstChild.firstChild;
      card.style.height = "6000px";
      card.style.top = "-2880px";
      card.style.transform = "perspective(900px) rotateX(10deg) scale(.05)";
      card.style.background = "linear-gradient(to right,blue 50%,lime 50%)";
    });
    await splitColors(2, 1);
    // Both measured horizontal bounds fall to the right of the first lens,
    // but the part in front of the eye extends left to the viewport edge.
    await root.evaluate((n) => {
      const host = n.firstChild;
      host.style.background = "lime";
      host.firstChild.style.cssText =
        "position:absolute;inset:0;background:red;transform:perspective(100px) rotateY(70deg)";
    });
    await splitColors(0, 1);
    await root.evaluate(
      (n) => (n.firstChild.firstChild.style.transform = "perspective(100px) rotateY(-70deg)"),
    );
    await splitColors(1, 0);
    await root.evaluate((n) => n.firstChild.remove());
    await color(2);
    await root.evaluate(
      (n) => (n.style.background = "linear-gradient(to right, red 40%, lime 50%)"),
    );
    await page.waitForFunction(
      () => window.samples()[0]?.[0] > 200 && window.samples()[1]?.[1] > 200,
    );
    await root.evaluate((n) => {
      const c = document.createElement("canvas");
      c.width = 600;
      c.height = 240;
      c.style.cssText = "position:absolute;inset:0";
      const ctx = c.getContext("2d");
      ctx.fillStyle = "lime";
      ctx.fillRect(0, 0, 600, 240);
      n.prepend(c);
    });
    await color(1);
    await root.evaluate((n) => {
      const c = n.firstChild;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "red";
      ctx.fillRect(0, 0, 600, 240);
    });
    await color(0);
    await root.evaluate((n) => {
      const label = document.createElement("div");
      label.style.cssText = "position:absolute;inset:0;pointer-events:none";
      label.innerHTML =
        '<section style="overflow:hidden;border-radius:12px;border:1px solid white;box-shadow:0 2px 4px black;height:100%;background:blue"><b>Interleaved text</b><svg width="36" height="32"><circle cx="12" cy="12" r="8" fill="gold"/></svg></section>';
      n.firstChild.after(label);
    });
    await color(2);
    await root.evaluate((n) => (n.querySelector("section").style.background = "lime"));
    await color(1);
    await root.evaluate((n) => {
      const section = n.querySelector("section");
      section.style.position = "relative";
      const sheet = document.createElement("style");
      sheet.textContent =
        '[data-testid=background] section::before{content:"";position:absolute;inset:0;background:blue}';
      section.append(sheet);
    });
    await color(2);
    await root.evaluate((n) => {
      const section = n.querySelector("section");
      section.querySelector("style").remove();
      section.innerHTML =
        '<svg width="600" height="240"><rect width="600" height="240" fill="red"/></svg><div style="height:300px;background:blue"></div>';
      section.style.overflow = "auto";
    });
    await color(0);
    if (forceWebGL)
      assert.equal(
        await root.evaluate(
          (el) => el.querySelector("canvas[data-glass-renderer]")?.dataset.glassBackend,
        ),
        "webgl",
      );
    // Paint servers and local references need SVG layout. Verify both
    // sides of the clip and an inherited color change on the same SVG.
    await root.evaluate((n) => {
      const svg = n.querySelector("section svg");
      svg.style.color = "blue";
      svg.innerHTML = `<defs>
      <linearGradient id="paint"><stop stop-color="red" offset="40%"/><stop stop-color="currentColor" offset="52%"/></linearGradient>
      <clipPath id="cut"><rect width="580" height="225"/></clipPath>
      <rect id="swatch" width="600" height="240" fill="url(#paint)"/>
      </defs><use href="#swatch" clip-path="url(#cut)"/>`;
    });
    await splitColors(0, 2);
    await root.evaluate((n) => (n.querySelector("section svg").style.color = "lime"));
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.querySelector("section svg").style.color = "blue";
      n.querySelector("clipPath rect").setAttribute("width", "300");
      n.querySelector("section").style.background = "red";
    });
    await color(0);
    await root.evaluate((n) => {
      n.querySelector("section svg").innerHTML =
        `<defs><g id="tile"><rect width="300" height="240"/></g></defs>
        <use href="#tile" fill="blue"/><use href="#tile" x="300" fill="lime"/>`;
    });
    await splitColors(2, 1);
    // A symbol outside the sampled source has its own lifetime. Its nested
    // references and gradient stops must invalidate an already decoded tile.
    await root.evaluate((n) => {
      const sprite = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      sprite.id = "external-sprite";
      sprite.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
      sprite.innerHTML = `<defs>
        <linearGradient id="sprite-paint"><stop stop-color="red" offset="40%"/><stop stop-color="blue" offset="52%"/></linearGradient>
        <rect id="sprite-tile" width="600" height="240" fill="url(#sprite-paint)"/>
        <symbol id="sprite-symbol" viewBox="0 0 600 240"><use href="#sprite-tile"/></symbol>
        </defs>`;
      document.body.append(sprite);
      n.querySelector("section svg").innerHTML =
        '<use href="#sprite-symbol" width="600" height="240"/>';
    });
    await splitColors(0, 2);
    await page.evaluate(() =>
      document.querySelector("#sprite-paint stop:last-child").setAttribute("stop-color", "lime"),
    );
    await splitColors(0, 1);
    await root.evaluate((n) => {
      n.querySelector("section svg").innerHTML =
        '<rect width="600" height="240" fill="url(#sprite-paint)"/>';
      document.querySelector("#sprite-paint stop:first-child").setAttribute("stop-color", "blue");
    });
    await splitColors(2, 1);
    await page.evaluate(() => {
      window.sprite = document.getElementById("external-sprite");
      window.sprite.remove();
    });
    await color(0);
    await page.evaluate(() => {
      document.body.append(window.sprite);
      delete window.sprite;
    });
    await splitColors(2, 1);
    await root.evaluate((n) => (n.querySelector("section").scrollTop = 260));
    await page.evaluate(() => document.getElementById("external-sprite").remove());
    await color(2);
    await root.evaluate((n) => {
      const section = n.querySelector("section");
      section.replaceChildren();
      section.style.background = "transparent";
    });
    await color(0);
    await root.evaluate((n) => {
      const pen = n.firstChild.getContext("2d");
      pen.fillStyle = "blue";
      pen.fillRect(0, 0, 600, 240);
    });
    await color(2);
    await root.evaluate((n) => {
      const pen = n.firstChild.getContext("2d");
      pen.fillStyle = "red";
      pen.fillRect(0, 0, 600, 240);
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "");
      frame.srcdoc = "<body style='margin:0;background:blue'></body>";
      frame.style.cssText = "position:absolute;inset:0;width:100%;height:100%;border:0";
      n.querySelector("section").append(frame);
    });
    await page.waitForFunction(() => !window.samples().length);
    await root.evaluate(async (n) => {
      const next = document.createElement("iframe");
      next.style.cssText = n.querySelector("iframe").style.cssText;
      next.srcdoc =
        "<body style='margin:0;background:blue'><div style='height:100vh;background:lime'>Same origin</div></body>";
      const ready = new Promise((resolve) => (next.onload = resolve));
      n.querySelector("iframe").replaceWith(next);
      await ready;
    });
    await color(1);
    await root.evaluate(
      (n) =>
        (n.querySelector("iframe").contentDocument.querySelector("div").style.background = "blue"),
    );
    await color(2);
    await root.evaluate((n) => n.querySelector("iframe").remove());
    await color(0);
    await root.evaluate((n) => n.children[1].remove());
    await color(0);
    // Letterboxed content must reveal the element background. The canvas
    // remains at its CSS size while the intrinsic aspect ratio changes.
    await root.evaluate((n) => {
      const c = n.firstChild;
      c.style.cssText =
        "position:absolute;inset:0;width:600px;height:240px;box-sizing:border-box;padding:8px;border:4px solid white;object-fit:contain;object-position:left center;background:lime";
      c.width = c.height = 200;
      const pen = c.getContext("2d");
      pen.fillStyle = "red";
      pen.fillRect(0, 0, 200, 200);
    });
    await splitColors(0, 1);
    await root.evaluate((n) => (n.firstChild.style.objectPosition = "right 100px top 0px"));
    await splitColors(1, 0);
    await root.evaluate(
      (n) => (n.firstChild.style.cssText = "position:absolute;inset:0;width:600px;height:240px"),
    );
    await color(0);
    // Intrinsic pixels exceed the 8 Mi-pixel texture budget. A displayed
    // 600px plane can still supply both lenses, including subsequent edits.
    for (const [width, height, fill, channel] of [
      [4200, 2000, "blue", 2],
      [4200, 2000, "lime", 1],
      [600, 240, "red", 0],
    ]) {
      await root.evaluate(
        (n, [width, height, fill]) => {
          const canvas = n.firstChild;
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = fill;
          ctx.fillRect(0, 0, width, height);
        },
        [width, height, fill],
      );
      await color(channel);
    }
    await root.evaluate((n) => (n.firstChild.dataset.lensoBackdrop = "live"));
    await page.waitForFunction(() => !window.samples().length);
    await root.evaluate((n) => delete n.firstChild.dataset.lensoBackdrop);
    await color(0);
    await root.evaluate(async (n) => {
      const c = n.firstChild;
      const img = new Image();
      img.src = c.toDataURL();
      await img.decode();
      img.style.cssText = c.style.cssText;
      c.replaceWith(img);
    });
    await root.locator('[data-glass-renderer="texture-image"]').first().waitFor();
    await color(0);
    if (
      await page.evaluate(() => typeof HTMLCanvasElement.prototype.captureStream === "function")
    ) {
      await root.evaluate(async (n) => {
        const canvas = document.createElement("canvas");
        canvas.width = 600;
        canvas.height = 240;
        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.style.cssText = "position:absolute;inset:0;width:600px;height:240px";
        video.srcObject = canvas.captureStream(10);
        n.firstChild.replaceWith(video);
        const ctx = canvas.getContext("2d");
        // WebKit can attach after a single captureStream frame has passed.
        // Keep producing frames until play resolves, then verify a live edit.
        const frame = () => {
          ctx.fillStyle = video.frameColor;
          ctx.fillRect(0, 0, 600, 240);
        };
        video.frameColor = "blue";
        frame();
        const timer = setInterval(frame, 100);
        video.frameTimer = timer;
        let timeout;
        try {
          await Promise.race([
            video.play(),
            new Promise((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("No captureStream frame before playback timeout")),
                15000,
              );
            }),
          ]);
        } catch (error) {
          clearInterval(timer);
          throw error;
        } finally {
          clearTimeout(timeout);
        }
      });
      await root.locator('[data-glass-renderer="texture-video"]').first().waitFor();
      await color(2);
      await root.evaluate((n) => (n.firstChild.frameColor = "lime"));
      await color(1);
      await root.evaluate((n) => {
        const video = n.firstChild;
        clearInterval(video.frameTimer);
        video.srcObject.getTracks().forEach((t) => t.stop());
        video.srcObject = null;
      });
    }
    const button = root.getByRole("button", { name: "Continue" });
    await button.focus();
    await page.keyboard.press("Enter");
    assert.ok(await button.evaluate((n) => n === document.activeElement));
    await page.evaluate(() => window.endAuto());
    // Cross the uniform-array limit both ways. A texture upload that
    // premultiplies coordinates will displace even the stationary first row.
    await page.evaluate(async () => {
      const { mountLargeUnion } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10000";
      document.body.prepend(host);
      window.union = mountLargeUnion(host);
    });
    const union = page.getByTestId("large-union");
    let first;
    for (const count of [16, 20, 17, 16]) {
      await page.evaluate((n) => window.union.paint(n), count);
      await page.waitForFunction((n) => {
        const group = document.querySelector('[data-testid="large-union"]');
        const c = group?.querySelector("[data-lenso-glass-fusion] canvas[data-glass-renderer]");
        if (!c || c.hidden || group.querySelectorAll("[data-lenso-glass-fused]").length !== n)
          return false;
        const pixel = c.getContext("2d").getImageData(39, 38, 1, 1).data;
        return pixel[0] > 200 && pixel[3] === 255;
      }, count);
      const result = await union.evaluate(async (group) => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const c = group.querySelector("[data-lenso-glass-fusion] canvas[data-glass-renderer]");
        const ctx = c.getContext("2d");
        const pixels = ctx.getImageData(12, 12, 348, 44).data;
        return {
          backend: c.dataset.glassBackend,
          row: Array.from(pixels.filter((_, i) => i % 4 === 1)),
        };
      });
      first ??= result;
      if (forceWebGL) assert.equal(result.backend, "webgl");
      assert.equal(result.backend, first.backend);
      const error =
        result.row.reduce((sum, v, i) => sum + Math.abs(v - first.row[i]), 0) / result.row.length;
      assert.ok(error < 0.5, `stationary row changed by ${error} at ${count} members`);
    }
    // Coincident faces exchange visibility without changing the union's
    // geometry or material. Check both ownership and the actual silhouette.
    await union.evaluate((group) => {
      const members = group.querySelectorAll("[data-lenso-glass-fused]");
      for (const i of [2, 3]) {
        const face = members[i];
        face.dataset.face = String(i - 2);
        Object.assign(face.style, {
          left: "120px",
          borderRadius: "12px",
          backfaceVisibility: "hidden",
        });
      }
      const wrapper = document.createElement("div");
      wrapper.dataset.faceWrapper = "";
      wrapper.style.cssText = "position:absolute;inset:0";
      members[5].before(wrapper);
      wrapper.append(members[5]);
    });
    for (const [front, opacity] of [
      [0, 1],
      [1, 1],
      [0, 1],
      [0, 0],
      [1, 0],
      [1, 1],
    ]) {
      await union.evaluate(
        (group, [front, opacity]) => {
          group.querySelectorAll("[data-face]").forEach((face, i) => {
            face.style.transform = front === i ? "rotateY(0deg)" : "rotateY(180deg)";
          });
          group.querySelector("[data-face-wrapper]").style.opacity = String(opacity);
        },
        [front, opacity],
      );
      await page.waitForFunction(
        ([front, opacity]) => {
          const group = document.querySelector('[data-testid="large-union"]');
          const faces = group.querySelectorAll("[data-face]");
          const fused = "[data-lenso-glass-fused]";
          if (!faces[front].matches(fused) || faces[1 - front].matches(fused)) return false;
          const member = group.querySelector("[data-face-wrapper]").firstElementChild;
          if (member.matches(fused) !== Boolean(opacity)) return false;
          const surface = group.querySelector("[data-lenso-glass-fusion]");
          const id = surface.style.maskImage.match(/#([^"]+)/)?.[1];
          const path = document.getElementById(id)?.querySelector("path")?.getAttribute("d");
          const canvas = surface.querySelector("canvas[data-glass-renderer]");
          if (!path || !canvas || canvas.hidden) return false;
          const r = member.getBoundingClientRect(),
            s = surface.getBoundingClientRect();
          return (
            canvas
              .getContext("2d")
              .isPointInPath(
                new Path2D(path),
                r.x + r.width / 2 - s.x,
                r.y + r.height / 2 - s.y,
              ) === Boolean(opacity)
          );
        },
        [front, opacity],
      );
    }
    await union.evaluate((group) => {
      const wrapper = group.querySelector("[data-face-wrapper]");
      wrapper.replaceWith(wrapper.firstElementChild);
    });
    await page.evaluate(() => window.union.paint(2));
    await page.waitForFunction(
      () =>
        document.querySelectorAll("[data-testid=large-union] [data-lenso-glass-fused]").length ===
        2,
    );
    for (const [transform, dx, dy, depth] of [
      ["rotate(35deg)", 25, 17],
      ["rotate(-35deg)", 25, -17],
      ["skewX(35deg)", 52, 11],
      ["skewX(-35deg)", 52, -11],
      ["perspective(95px) rotateY(48deg)", 25, 20],
      ["perspective(95px) rotateY(-48deg)", -25, 20],
      ["rotateY(48deg)", 25, 20],
      ["rotateY(-48deg)", -25, 20],
      // The same pair of 24 degree rotations projects differently when
      // the wrapper flattens its child before applying perspective.
      ["rotateY(24deg)", 25, 22, "preserve-3d"],
      ["rotateY(24deg)", 25, 18, "flat"],
      ["rotateY(-24deg)", -25, 22, "preserve-3d"],
      ["rotateY(-24deg)", -25, 18, "flat"],
    ]) {
      await union.evaluate(
        (group, [transform, depth]) => {
          const [first, second] = group.querySelectorAll("[data-lenso-glass-fused]");
          let wrapper = group.querySelector("[data-projection-wrapper]");
          if (depth && !wrapper) {
            wrapper = document.createElement("div");
            wrapper.dataset.projectionWrapper = "";
            first.before(wrapper);
            wrapper.append(first);
          }
          if (wrapper)
            wrapper.style.cssText = `position:absolute;left:42px;top:35px;width:104px;height:34px;transform:perspective(95px) ${transform};transform-style:${depth}`;
          Object.assign((wrapper ?? first).parentElement.style, {
            perspective: !depth && transform.startsWith("rotateY") ? "95px" : "none",
            perspectiveOrigin: "94px 52px",
          });
          Object.assign(first.style, {
            width: "104px",
            height: "34px",
            left: depth ? "0px" : "42px",
            top: depth ? "0px" : "35px",
            borderRadius: "6px",
            transform,
          });
          Object.assign(second.style, {
            left: "132px",
            top: "35px",
            width: "62px",
            height: "34px",
          });
        },
        [transform, depth],
      );
      // Opposite angles have identical bounding boxes. Only the actual
      // contour can distinguish the two off-center probes.
      await page.waitForFunction(
        ([dx, dy, backend, horizontal, depth]) => {
          const group = document.querySelector('[data-testid="large-union"]');
          const member = group.querySelector("[data-lenso-glass-fused]");
          const surface = group.querySelector("[data-lenso-glass-fusion]");
          const canvas = surface?.querySelector("canvas[data-glass-renderer]");
          if (!member || !canvas || canvas.hidden || canvas.dataset.glassBackend !== backend)
            return false;
          const r = member.getBoundingClientRect(),
            s = surface.getBoundingClientRect();
          const id = surface.style.maskImage.match(/#([^"]+)/)?.[1];
          const data = document.getElementById(id)?.querySelector("path")?.getAttribute("d");
          if (!data) return false;
          const path = new Path2D(data);
          const ctx = canvas.getContext("2d");
          const x = r.x + r.width / 2 - s.x - dx,
            y = r.y + r.height / 2 - s.y;
          return (
            ctx.isPointInPath(path, x, y - dy) &&
            (depth !== "flat" || !ctx.isPointInPath(path, x, y - 22)) &&
            !ctx.isPointInPath(path, horizontal ? x + 2 * dx : x, horizontal ? y - dy : y + dy)
          );
        },
        [dx, dy, first.backend, transform.includes("rotateY"), depth],
      );
    }
    await union.evaluate((group) => {
      const wrapper = group.querySelector("[data-projection-wrapper]");
      wrapper.replaceWith(wrapper.firstElementChild);
    });
    // When the plane crosses the camera the DOM rect includes reflected
    // corners. Probe against the layout origin and verify actual scene pixels.
    const previousViewport = page.viewportSize();
    await page.setViewportSize({ width: 460, height: 300 });
    for (const [angle, z] of [
      [48, 0],
      [-48, 0],
      [-48, 35],
      [48, 35],
    ]) {
      await union.evaluate(
        (group, [angle, z]) => {
          Object.assign(group.style, { width: "100vw", height: "100vh" });
          const member = group.querySelector("[data-lenso-glass-fused]");
          Object.assign(member.style, {
            left: "42px",
            top: "35px",
            transform: `perspective(30px) translateZ(${z}px) rotateY(${angle}deg)`,
          });
        },
        [angle, z],
      );
      await page.waitForFunction(
        ([angle, z, backend]) => {
          const group = document.querySelector('[data-testid="large-union"]');
          const surface = group.querySelector("[data-lenso-glass-fusion]");
          const canvas = surface.querySelector("canvas[data-glass-renderer]");
          if (!canvas || canvas.hidden || canvas.dataset.glassBackend !== backend) return false;
          const r = surface.getBoundingClientRect(),
            root = surface.parentElement.getBoundingClientRect();
          if (r.width > innerWidth + 1 || r.height > innerHeight + 1) return false;
          const id = surface.style.maskImage.match(/#([^"]+)/)?.[1];
          const d = document.getElementById(id)?.querySelector("path")?.getAttribute("d");
          if (!d) return false;
          const path = new Path2D(d),
            ctx = canvas.getContext("2d");
          const x = root.x + 94 - r.x,
            y = root.y + 52 - r.y,
            dx = Math.sign(angle) * (z ? 65 : -65);
          if (
            !ctx.isPointInPath(path, x + dx, y - 30) ||
            ctx.isPointInPath(path, x - dx, y - 30) ||
            ctx.isPointInPath(path, x, y) !== (z === 0)
          )
            return false;
          const pixel = ctx.getImageData(
            ((x + dx) * canvas.width) / r.width,
            ((y - 30) * canvas.height) / r.height,
            1,
            1,
          ).data;
          return pixel[3] === 255 && pixel[0] > 200;
        },
        [angle, z, first.backend],
      );
    }
    await page.setViewportSize(previousViewport);
    await page.evaluate(() => window.union.stop());
    // A stale data-copy attribute suppresses CSS even after the last GPU
    // canvas disappears. Check the live material and keyboard activation.
    await page.addInitScript(() => {
      if (navigator.gpu) Object.defineProperty(navigator, "gpu", { value: undefined });
      const context = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...args) {
        if (type === "webgl2") {
          window.blocked = true;
          return null;
        }
        return context.call(this, type, ...args);
      };
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => document.querySelector("[data-lenso-magnifier]")?.style.translate,
    );
    await page.evaluate(async () => {
      const { mountAutomatic } = await import("/test/glass-scope-fixture.tsx");
      const host = document.createElement("div");
      host.style.cssText = "position:fixed;inset:0;z-index:10000";
      document.body.prepend(host);
      window.endAuto = mountAutomatic(host);
    });
    await root.waitFor();
    await page.waitForFunction(() => {
      const lens = document.querySelector('[data-testid="lens"]');
      const fusion = document.querySelector("[data-lenso-glass-fusion]");
      return (
        window.blocked &&
        lens &&
        fusion &&
        (getComputedStyle(lens).backdropFilter.includes("blur(") ||
          lens.hasAttribute("data-material-paints"))
      );
    });
    await root.evaluate((n) => {
      n.style.background = "blue";
      n.querySelector("button").addEventListener("click", () => (n.dataset.activated = "yes"));
    });
    await button.press("Enter");
    assert.equal(await root.getAttribute("data-activated"), "yes");
    assert.equal(await root.locator("canvas[data-glass-renderer], [data-copy]").count(), 0);
    assert.equal(
      await page.locator("[data-lenso-glass-fusion] canvas[data-glass-renderer]").count(),
      0,
    );
    await page.evaluate(() => window.endAuto());
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      forceWebGL ? "WebGL only" : "default",
      "automatic layers, scroll, SVG, media, fusion and native fallback passed",
    );
  } finally {
    await browser.close();
  }
}
