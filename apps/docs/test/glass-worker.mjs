// A live scene can bypass the field worker entirely. Compare its packaged
// output with the software path and detect silent rejection of valid groups.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";

export async function verifyFusionWorker(page) {
  const assets = await readdir(new URL("../out/assets/", import.meta.url));
  const entry = assets.find((name) => /^fusion-worker-.*\.js$/.test(name));
  assert.ok(entry);
  const result = await page.evaluate(async (entry) => {
    const url = new URL("/assets/" + entry, location.href).href;
    const load = (software) => {
      const src = `
        if (${software}) Object.defineProperty(navigator,"gpu",{value:undefined});
        const get = OffscreenCanvas.prototype.getContext;
        OffscreenCanvas.prototype.getContext = function(kind,...args){
          if(kind==="webgl2")postMessage({error:"Unexpected WebGL fusion context"});
          return get.call(this,kind,...args);
        };
        importScripts(${JSON.stringify(url)});
      `;
      const blob = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
      const worker = new Worker(blob);
      return {
        render(input) {
          return new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data);
            worker.onerror = (e) => reject(new Error(e.message));
            worker.postMessage({ id: 1, plane: 1, input });
          });
        },
        close() {
          worker.terminate();
          URL.revokeObjectURL(blob);
        },
      };
    };
    const gpu = load(false),
      cpu = load(true);
    async function decode(source) {
      const img = await createImageBitmap(await (await fetch(source)).blob());
      const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d");
      ctx.drawImage(img, 0, 0);
      img.close();
      return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
    }
    let accelerated = 0;
    // Establish acceleration with a conventional pair before changing geometry.
    let supported;
    try {
      for (const count of [3, 2, 16, 20, 17, 16, 4, 18, 19, 5, 21, 22, 6, 23, 7, 24]) {
        const input = {
          width: count * 24 + 2.5,
          height: 55.25,
          spacing: 18,
          grouped: count !== 17 && count !== 3,
          unified: true,
          shapes: Array.from({ length: count }, (_, i) => ({
            x: i * 24 + 0.125,
            y: (i % 2) + 0.25,
            width: 25.25,
            height: 52 - (i % 3),
            radius: 10,
            ...(count === 4 || count === 18 || count === 19
              ? { axes: i % 2 && count !== 19 ? [0.8, 0.6, 0.6, -0.8] : [0.8, 0.6, -0.6, 0.8] }
              : {}),
            ...(count === 5 || count === 21 || count === 22
              ? { axes: i % 2 && count !== 22 ? [0.8, 0.6, 0, -1] : [1, 0, 0.6, 0.8] }
              : {}),
            ...(count === 6 || count === 23
              ? { axes: i % 2 ? [0.8, 0.6, -0.6, 0.8] : [1, 0, 0, 1], perspective: [0.009, -0.005] }
              : {}),
            ...(count === 7 || count === 24
              ? { axes: [1, 0, 0, 1], perspective: [0.056, -0.002], anchor: [12.625, 0] }
              : {}),
            ...(count === 3 || count === 5
              ? {}
              : { corners: [19, 5, 7, 4], cornersY: [10, 11, 8, 15] }),
          })),
          shape: {
            anchorEdge: count === 17,
            edgeStrength: 1.7,
            appleMode: "light",
            materialSurface: "group",
            zoom: 1,
            saturation: 1,
            dispersion: 0,
            level: 1,
            lightAngle: 45,
          },
        };
        const [actual, expected] = await Promise.all([gpu.render(input), cpu.render(input)]);
        supported ??= Boolean(actual.fields.accelerated);
        if (supported && !actual.fields.accelerated)
          throw new Error("Worker rejected " + count + " members");
        if (actual.fields.accelerated) accelerated++;
        const a = await decode(actual.fields.displacement),
          b = await decode(expected.fields.displacement);
        if (
          expected.fields.accelerated ||
          actual.fields.scale !== expected.fields.scale ||
          a.length !== b.length ||
          a.some((v, i) => v !== b[i])
        )
          throw new Error("Worker field mismatch for " + count + " members");
      }
      return accelerated;
    } finally {
      gpu.close();
      cpu.close();
    }
  }, entry);
  console.log("Fusion worker", result, "accelerated comparisons");
  return result;
}
