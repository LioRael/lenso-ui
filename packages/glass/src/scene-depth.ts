import { DepthEffects, type Face, type DepthEffect } from "./scene-depth-effects.js";
// A projected plane has linear screen-space depth. Two planes may change
// order inside one lens, so a single sort of DOM nodes cannot represent them.
export class DepthStack {
  readonly faces: Face[] = [];
  private area = 0;
  constructor(
    readonly pen: CanvasRenderingContext2D,
    readonly frame?: DOMMatrixReadOnly,
  ) {}

  insert(
    index: number,
    box: DOMRect,
    depth: DOMMatrixReadOnly,
    blend: string,
    paint: ImageData | DepthEffect,
  ) {
    const { left, top, width, height } = box;
    this.area += width * height;
    if (this.area > 16777216) return false;
    this.faces.splice(index, 0, {
      width,
      height,
      blend,
      ...(typeof paint === "function" ? { filter: paint } : { pixels: paint }),
      left,
      top,
      dx: depth.m13,
      dy: depth.m23,
      origin: depth.m43,
    });
    return true;
  }

  paint() {
    const { faces, pen } = this;
    if (!faces.length) return true;
    const left = Math.min(...faces.map((f) => f.left)),
      top = Math.min(...faces.map((f) => f.top));
    const width = Math.max(...faces.map((f) => f.left + f.width)) - left;
    const height = Math.max(...faces.map((f) => f.top + f.height)) - top;
    if (width * height > 4194304) return false;
    const layer = document.createElement("canvas");
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext("2d");
    if (!ctx) return false;
    const effects = faces.some((f) => f.filter || f.blend !== "normal")
      ? new DepthEffects()
      : undefined;
    const image = effects ? undefined : ctx.createImageData(width, height);
    const dst = image?.data;
    // Cull at tile granularity. Reuse the same scratch arrays for every
    // sample and retain paint order for coincident faces.
    const sorted = new Int32Array(faces.length);
    const depths = new Float64Array(faces.length);
    const offsets = new Int32Array(faces.length);
    // Effects clip to whole horizontal spans. Only a face boundary or a
    // depth crossing can change the order on the current scanline.
    const step = effects ? width : 32;
    for (let y0 = top; y0 < top + height; y0 += 32) {
      const bottom = Math.min(top + height, y0 + 32);
      const row = faces.filter((f) => f.top < bottom && f.top + f.height > y0);
      for (let x0 = left; x0 < left + width; x0 += step) {
        const right = Math.min(left + width, x0 + step);
        const tile = row.filter((f) => f.left < right && f.left + f.width > x0);
        if (!tile.length) continue;
        for (let y = y0; y < bottom; y++)
          for (let x = x0; x < right; x++) {
            let count = 0,
              end = right;
            for (let i = 0; i < tile.length; i++) {
              const f = tile[i]!,
                u = x - f.left,
                v = y - f.top;
              if (v < 0 || v >= f.height || u >= f.width) continue;
              if (u < 0) {
                if (effects) end = Math.min(end, f.left);
                continue;
              }
              if (effects) end = Math.min(end, f.left + f.width);
              const offset = (v * f.width + u) * 4;
              if (!effects && !f.pixels!.data[offset + 3]) continue;
              offsets[i] = offset;
              const z = f.dx * (x + 0.5) + f.dy * (y + 0.5) + f.origin;
              depths[i] = z;
              let at = count++;
              while (at > 0 && depths[sorted[at - 1]!]! > z + 1e-6) {
                sorted[at] = sorted[at - 1]!;
                at--;
              }
              sorted[at] = i;
            }
            if (effects) {
              for (let rank = 1; rank < count; rank++) {
                const lower = sorted[rank - 1]!,
                  upper = sorted[rank]!;
                const speed = tile[lower]!.dx - tile[upper]!.dx;
                if (speed <= 0) continue;
                const gap = depths[upper]! - depths[lower]!;
                const until = (gap + (lower < upper ? 1e-6 : -1e-6)) / speed;
                end = Math.min(
                  end,
                  x + Math.max(1, lower < upper ? Math.floor(until) + 1 : Math.ceil(until)),
                );
              }
              for (let rank = 0; rank < count; rank++)
                effects.cover(rank, tile[sorted[rank]!]!, x - left, y - top, end - x);
              x = end - 1;
              continue;
            }
            if (!count) continue;
            let red = 0,
              green = 0,
              blue = 0,
              alpha = 0;
            // Front-to-back coverage also handles translucent intersections.
            while (count && alpha < 1) {
              const i = sorted[--count]!,
                src = tile[i]!.pixels!.data,
                p = offsets[i]!;
              const weight = ((1 - alpha) * src[p + 3]!) / 255;
              red += weight * src[p]!;
              green += weight * src[p + 1]!;
              blue += weight * src[p + 2]!;
              alpha += weight;
            }
            const d = ((y - top) * width + x - left) * 4;
            dst![d] = red / alpha;
            dst![d + 1] = green / alpha;
            dst![d + 2] = blue / alpha;
            dst![d + 3] = alpha * 255;
          }
      }
    }
    if (image) ctx.putImageData(image, 0, 0);
    else if (!effects!.paint(pen, ctx, left, top)) return false;
    pen.save();
    pen.resetTransform();
    pen.drawImage(layer, left, top);
    pen.restore();
    return true;
  }
}
