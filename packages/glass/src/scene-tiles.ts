// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's image positioning.
import { dimensions, offset } from "./scene-css.js";
import { paintGradient } from "./scene-gradient.js";

function axis(mode: string, start: number, extent: number, size: number) {
  if (mode === "space") {
    const count = Math.floor(extent / size);
    if (count >= 2) {
      let gap = (extent - count * size) / (count - 1);
      // WebKit snaps the gap before repeating it. Even a fractional
      // pixel otherwise moves the last tile several columns out of phase.
      if (
        /AppleWebKit\//.test(navigator.userAgent) &&
        !/Chrom(?:e|ium)\//.test(navigator.userAgent)
      )
        gap = Math.round(gap * devicePixelRatio) / devicePixelRatio;
      const step = size + gap;
      return { start: 0, step, count: Math.ceil(extent / step) };
    }
    mode = "no-repeat";
  }

  if (mode === "no-repeat") return { start, step: size, count: 1 };
  const first = start + Math.floor(-start / size) * size;
  return { start: first, step: size, count: Math.ceil((extent - first) / size) };
}

// Background images and masks use the same CSS tile placement algorithm.
export function paintTiles(
  pen: CanvasRenderingContext2D,
  source: HTMLImageElement | string,
  box: DOMRect,
  size: string,
  position: string,
  repeat: string,
) {
  if (!box.width || !box.height) return true;
  const image = typeof source === "string" ? undefined : source;
  const [a = "auto", b = "auto"] = dimensions(size);
  let w = image?.naturalWidth ?? box.width,
    h = image?.naturalHeight ?? box.height;
  const ratio = w / h;
  if (size === "cover" || size === "contain") {
    const scale = (size === "cover" ? Math.max : Math.min)(box.width / w, box.height / h);
    w *= scale;
    h *= scale;
  } else {
    if (a !== "auto") w = offset(a, box.width);
    if (b !== "auto") h = offset(b, box.height);
    if (image && a === "auto" && b !== "auto") w = h * ratio;
    if (image && b === "auto" && a !== "auto") h = w / ratio;
  }
  if (w === 0 || h === 0) return true;
  if (!(w > 0 && h > 0)) return false;
  const [across = "repeat", down = across] =
    repeat === "repeat-x"
      ? ["repeat", "no-repeat"]
      : repeat === "repeat-y"
        ? ["no-repeat", "repeat"]
        : repeat.split(" ");
  // Position is resolved against the requested size before rounding.
  const [x = "0%", y = "0%"] = dimensions(position);
  const startX = offset(x, box.width - w),
    startY = offset(y, box.height - h);
  if (across === "round") w = box.width / Math.max(1, Math.round(box.width / w));
  if (down === "round") h = box.height / Math.max(1, Math.round(box.height / h));
  if (image && across === "round" && down !== "round" && b === "auto") h = w / ratio;
  if (image && down === "round" && across !== "round" && a === "auto") w = h * ratio;
  const cols = axis(across, startX, box.width, w),
    rows = axis(down, startY, box.height, h);
  const left = box.x + cols.start,
    top = box.y + rows.start;
  if (!Number.isFinite(left + top + cols.count + rows.count)) return false;
  const count = cols.count * rows.count;
  if (
    count === 1 &&
    left === box.x &&
    top === box.y &&
    w === box.width &&
    h === box.height &&
    typeof source === "string"
  )
    return paintGradient(pen, source, box);

  // Use the original image for ordinary repeats. A dense grid or a
  // spaced pattern needs only one rasterized cell, including its gap.
  const spaced = cols.step !== w || rows.step !== h;
  if (count > 32 || (image && count > 1 && !spaced)) {
    const mode = cols.count > 1 ? (rows.count > 1 ? "repeat" : "repeat-x") : "repeat-y";
    let tile: HTMLCanvasElement | HTMLImageElement;
    if (image && !spaced) tile = image;
    else {
      const m = pen.getTransform();
      const width = Math.max(1, Math.ceil(cols.step * Math.hypot(m.a, m.b)));
      const height = Math.max(1, Math.ceil(rows.step * Math.hypot(m.c, m.d)));
      if (width * height > 4194304 || width > 8192 || height > 8192) return false;
      tile = document.createElement("canvas");
      tile.width = width;
      tile.height = height;
      const ctx = tile.getContext("2d");
      if (!ctx) return false;
      ctx.scale(width / cols.step, height / rows.step);
      ctx.rect(0, 0, w, h);
      if (typeof source === "string") {
        if (!paintGradient(ctx, source, new DOMRect(0, 0, w, h))) return false;
      } else ctx.drawImage(source, 0, 0, w, h);
    }
    const pattern = pen.createPattern(tile, mode);
    if (!pattern) return false;
    pattern.setTransform(
      new DOMMatrix().translate(left, top).scale(cols.step / tile.width, rows.step / tile.height),
    );
    pen.fillStyle = pattern;
    pen.fill();
    return true;
  }
  pen.save();
  pen.clip();
  for (let row = 0; row < rows.count; row++)
    for (let col = 0; col < cols.count; col++) {
      const tile = new DOMRect(left + col * cols.step, top + row * rows.step, w, h);
      if (typeof source === "string") {
        const path = new Path2D();
        path.rect(tile.x, tile.y, w, h);
        if (!paintGradient(pen, source, tile, path)) return false;
      } else pen.drawImage(source, tile.x, tile.y, w, h);
    }
  pen.restore();
  return true;
}
