import { sceneDiffusion, uniforms, type LensSample, type Tile } from "../scene-plan.js";
import type { CoreOptics } from "../core-optics.js";
import type { CaptureShape } from "../gpu-capture.js";

// Captured snapshots are already packed. Map each changed cell back to its
// source bounds and run the shared optical pass at the capture's density.
export async function createCoreBatch(shape: CaptureShape, optics: CoreOptics, lost: () => void) {
  if (!navigator.gpu) return (await import("./batch.js")).createCoreBatch(shape, optics, lost);
  const { acquireWebGPU } = await import("../scene-webgpu.js");
  const lease = acquireWebGPU(document);
  try {
    const stage = await lease.stage;
    const source = stage.allocate();
    const { width, height, margin, dpr } = shape;
    const w = Math.round(width * dpr),
      h = Math.round(height * dpr);
    const dark = optics.mode === "dark";
    stage.failed.add(lost);
    return {
      paint(
        change: {
          pixels: ImageData | { canvas: HTMLCanvasElement };
          indices: number[];
          columns: number;
        },
        targets: Array<CanvasRenderingContext2D | undefined>,
      ) {
        if (!("canvas" in change.pixels))
          throw Error("Analytic core requires opaque captured input");
        const { canvas } = change.pixels;
        if (
          canvas.width > stage.maximum ||
          canvas.height > stage.maximum ||
          canvas.width * canvas.height * 16 > 128 * 1024 * 1024
        )
          throw Error("Capture exceeds its resource budget");
        source.upload(canvas, canvas.width, canvas.height);
        const tiles: Tile[] = change.indices.map((index, at) => {
          const params: LensSample = {
            width: w,
            height: h,
            spanX: canvas.width,
            spanY: canvas.height,
            originX: ((at % change.columns) * (width + margin * 2 + 2) + margin) * dpr,
            originY: (Math.floor(at / change.columns) * (height + margin * 2 + 2) + margin) * dpr,
            radius: optics.radius * dpr,
            turn: Math.max(optics.radius, optics.bezel) * dpr,
            depth: optics.bezel * dpr,
            bend: optics.bezel * dpr * optics.level,
            split: 0.04,
            zoom: 1,
            scale: dpr,
            ...sceneDiffusion(shape.blur ?? 3, dpr, 1, dark),
            finest: 0,
            rim: false,
            size: optics.profile === "medium" ? 1 : 0,
            clarity: 0,
            dark,
            mac: false,
          };
          return {
            params,
            values: uniforms(params),
            texture: source,
            fail: lost,
            present(strip, x, y) {
              const ctx = targets[index];
              if (!ctx) return;
              ctx.clearRect(0, 0, w, h);
              ctx.drawImage(strip, x, y, w, h, 0, 0, w, h);
            },
          };
        });
        for (let i = 0; i < tiles.length; i += change.columns) {
          const row = tiles.slice(i, i + change.columns);
          stage.draw(row, w * row.length, h);
        }
      },
      dispose() {
        stage.failed.delete(lost);
        source.dispose();
        lease.release();
      },
    };
  } catch (error) {
    lease.release();
    throw error;
  }
}
