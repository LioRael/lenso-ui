import { scheduleRaster, releaseJobs } from "./scene-raster-jobs.js";
import { idleReleases } from "./backdrop-scheduler.js";
import { paintBoxCommand, type BoxPaint } from "./scene-paint-tree.js";

// Retain only self-contained paint. Compositing opacity, masks, clipping and
// transforms remain on the destination. Fractional origins are part of the
// raster key to avoid resampling hairlines while the lens moves.
const budget = 6 * 1024 * 1024;
type Tile = {
  canvas?: HTMLCanvasElement | ImageBitmap;
  scale: number;
  x: number;
  y: number;
  pixels: number;
  pending: boolean;
};
const tiles = new Map<BoxPaint, Tile>();
let pixels = 0;
function drop(paint: BoxPaint) {
  const old = tiles.get(paint);
  if (!old) return;
  tiles.delete(paint);
  pixels -= old.pixels;
  if (old.canvas) {
    if ("close" in old.canvas) old.canvas.close();
    else old.canvas.width = 0;
  }
}
export function releaseRasters() {
  releaseJobs();
  for (const paint of tiles.keys()) drop(paint);
}
export function rasterBox(pen: CanvasRenderingContext2D, box: DOMRect, paint: BoxPaint) {
  if (
    (!paint.shadows.length &&
      paint.image === "none" &&
      !paint.inset &&
      (paint.fill === "rgba(0, 0, 0, 0)" || box.width * box.height < 4096)) ||
    pen.globalAlpha !== 1 ||
    pen.globalCompositeOperation !== "source-over"
  )
    return paintBoxCommand(pen, box, paint);
  const { a: scale, b, c, d, e, f } = pen.getTransform();
  if (b || c || scale !== d || scale <= 0) return paintBoxCommand(pen, box, paint);
  const left = scale * box.x + e,
    top = scale * box.y + f;
  const x = left - Math.floor(left),
    y = top - Math.floor(top);
  let tile = tiles.get(paint);
  let pad = 1;
  for (const shadow of paint.shadows)
    pad = Math.max(
      pad,
      Math.ceil(
        (Math.max(Math.abs(shadow.x), Math.abs(shadow.y)) +
          Math.abs(shadow.spread) +
          shadow.blur * 2 +
          2) *
          scale,
      ),
    );
  const width = Math.ceil(x + box.width * scale) + 2 * pad,
    height = Math.ceil(y + box.height * scale) + 2 * pad;
  if (width > 4096 || height > 4096 || width * height > budget / 4)
    return paintBoxCommand(pen, box, paint);
  if (!tile || tile.scale !== scale || tile.x !== x || tile.y !== y) {
    drop(paint);
    while (pixels + width * height > budget || tiles.size >= 128) drop(tiles.keys().next().value!);
    const entry: Tile = { scale, x, y, pixels: width * height, pending: false };
    tile = entry;
    pixels += entry.pixels;
    idleReleases.add(releaseRasters);
    entry.pending = scheduleRaster(
      { paint, width, height, scale, left: pad + x, top: pad + y },
      (bitmap) => {
        if (tiles.get(paint) !== entry) {
          bitmap?.close();
          return;
        }
        entry.pending = false;
        if (bitmap) entry.canvas = bitmap;
      },
    );
  }
  tiles.delete(paint);
  tiles.set(paint, tile);
  if (tile.pending) return paintBoxCommand(pen, box, paint);
  if (!tile.canvas) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return paintBoxCommand(pen, box, paint);
    ctx.setTransform(scale, 0, 0, scale, pad + x, pad + y);
    if (!paintBoxCommand(ctx, new DOMRect(0, 0, box.width, box.height), paint)) return false;
    tile.canvas = canvas;
  }
  pen.save();
  pen.resetTransform();
  pen.drawImage(tile.canvas, Math.floor(left) - pad, Math.floor(top) - pad);
  pen.restore();
  // The caller clips descendants against this path after painting the box.
  pen.beginPath();
  pen.roundRect(box.x, box.y, box.width, box.height, paint.radii);
  return true;
}
