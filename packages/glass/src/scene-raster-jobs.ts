import type { BoxPaint } from "./scene-paint-tree.js";

export interface RasterRequest {
  paint: BoxPaint;
  width: number;
  height: number;
  scale: number;
  left: number;
  top: number;
}
export type RasterReply = { id: number; bitmap?: ImageBitmap; backend?: "gpu" | "2d" };

let worker: Worker | undefined;
let serial = 0;
let failed = false;
const pending = new Map<number, { pixels: number; finish: (bitmap?: ImageBitmap) => void }>();
let queued = 0;
export function releaseJobs() {
  worker?.terminate();
  worker = undefined;
  pending.clear();
  queued = 0;
  failed = false;
}
function fail() {
  const entries = [...pending.values()];
  releaseJobs();
  failed = true;
  for (const job of entries) job.finish();
}

// Submit only cache misses. Never queue an entire scene or wait for a reply
// to show a first frame. Limit both transferred pixels and worker backlog.
export function scheduleRaster(request: RasterRequest, finish: (bitmap?: ImageBitmap) => void) {
  const pixels = request.width * request.height;
  if (
    failed ||
    pending.size >= 12 ||
    queued + pixels > 2097152 ||
    typeof Worker === "undefined" ||
    typeof OffscreenCanvas === "undefined" ||
    !OffscreenCanvas.prototype.transferToImageBitmap
  )
    return false;
  try {
    if (!worker) {
      worker = new Worker(new URL("./scene-raster-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<RasterReply>) => {
        const job = pending.get(data.id);
        if (!job) {
          data.bitmap?.close();
          return;
        }
        pending.delete(data.id);
        queued -= job.pixels;
        job.finish(data.bitmap);
      };
      worker.onerror = (event) => {
        event.preventDefault();
        fail();
      };
      worker.onmessageerror = fail;
    }
    const id = ++serial;
    worker.postMessage({ id, ...request });
    queued += pixels;
    pending.set(id, { pixels, finish });
    return true;
  } catch {
    fail();
    return false;
  }
}
