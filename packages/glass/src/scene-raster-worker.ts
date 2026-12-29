import { primitive } from "./scene-primitives.js";
import type { RasterRequest, RasterReply } from "./scene-raster-jobs.js";
import { paintBoxCommand } from "./scene-paint-tree.js";
function raster({ width, height, scale, left, top, paint }: RasterRequest) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(scale, 0, 0, scale, left, top);
  const box = new DOMRect(0, 0, paint.width, paint.height);
  // The command uses only the path, shadow and gradient APIs common to both contexts.
  if (!paintBoxCommand(ctx as unknown as CanvasRenderingContext2D, box, paint)) return;
  return canvas.transferToImageBitmap();
}
self.onmessage = async ({ data }: MessageEvent<RasterRequest & { id: number }>) => {
  const reply: RasterReply = { id: data.id };
  try {
    let native: ImageBitmap | undefined;
    try {
      native = await primitive(data);
    } catch {
      /* WebGPU initialization or drawing rejected. */
    }
    const bitmap = native ?? raster(data);
    if (bitmap) {
      reply.bitmap = bitmap;
      reply.backend = native ? "gpu" : "2d";
    }
  } catch {
    /* A per-command paint failure leaves synchronous paint active. */
  }
  self.postMessage(reply, { transfer: reply.bitmap ? [reply.bitmap] : [] });
};
