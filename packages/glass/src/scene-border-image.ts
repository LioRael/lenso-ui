import { dimensions, offset } from "./scene-css.js";
import { paintGradient } from "./scene-gradient.js";

function sides(value: string, resolve: (part: string, index: number) => number) {
  const parts = dimensions(value);
  return [0, 1, 2, 3].map((i) => resolve(parts[i] ?? parts[i % 2] ?? parts[0]!, i));
}

function widths(css: CSSStyleDeclaration) {
  return [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth].map(
    (v) => parseFloat(v),
  );
}

function area(css: CSSStyleDeclaration, box: DOMRect, border: number[]) {
  const out = sides(css.borderImageOutset, (v, i) =>
    offset(v, 0, v.endsWith("px") ? 1 : border[i]!),
  );
  return new DOMRect(
    box.x - out[3]!,
    box.y - out[0]!,
    box.width + out[1]! + out[3]!,
    box.height + out[0]! + out[2]!,
  );
}

export function borderReaches(css: CSSStyleDeclaration, box: DOMRect, lens: DOMRect) {
  if (!css.borderImageSource || css.borderImageSource === "none" || css.borderImageOutset === "0")
    return false;
  if (css.transform !== "none" || css.rotate !== "none" || css.scale !== "none") return true;
  const outer = area(css, box, widths(css));
  return (
    outer.left < lens.right &&
    outer.top < lens.bottom &&
    outer.right > lens.left &&
    outer.bottom > lens.top
  );
}

// Repeat is centered. Space distributes the remainder on both ends as
// well as between tiles, unlike background-repeat.
function axis(mode: string, span: number, size: number) {
  if (mode === "round") {
    const count = Math.max(1, Math.round(span / size));
    return { start: 0, count, size: span / count, step: span / count };
  }
  if (mode === "repeat") {
    const count = 1 + 2 * Math.ceil((span / size - 1) / 2);
    return { start: (span - count * size) / 2, count, size, step: size };
  }
  if (mode === "space") {
    const count = Math.floor(span / size);
    const gap = (span - count * size) / (count + 1);
    return { start: gap, count, size, step: size + gap };
  }
  return { start: 0, count: 1, size: span, step: span };
}

export function paintBorderImage(
  pen: CanvasRenderingContext2D,
  css: CSSStyleDeclaration,
  box: DOMRect,
  image: HTMLImageElement | string,
) {
  const border = widths(css);
  const outer = area(css, box, border);
  const { width: w, height: h } = outer;
  if (!(w > 0 && h > 0)) return false;
  let source: HTMLImageElement | HTMLCanvasElement;
  let sw = w,
    sh = h;
  if (typeof image === "string") {
    source = document.createElement("canvas");
    const density = Math.min(1, 4096 / w, 4096 / h, Math.sqrt(4194304 / (w * h)));
    source.width = Math.ceil(w * density);
    source.height = Math.ceil(h * density);
    const ctx = source.getContext("2d");
    if (!ctx) return false;
    ctx.scale(source.width / w, source.height / h);
    ctx.rect(0, 0, w, h);
    if (!paintGradient(ctx, image, new DOMRect(0, 0, w, h))) return false;
  } else {
    source = image;
    sw = image.naturalWidth;
    sh = image.naturalHeight;
  }
  const slice = sides(css.borderImageSlice.replace(/\bfill\b/, "").trim(), (v, i) => {
    const extent = i % 2 ? sw : sh;
    return Math.min(extent, offset(v, extent));
  });
  const dest = sides(css.borderImageWidth, (v, i) =>
    v === "auto" ? slice[i]! : offset(v, i % 2 ? w : h, /^[\d.]+$/.test(v) ? border[i]! : 1),
  );
  const factor = Math.min(1, w / (dest[1]! + dest[3]!), h / (dest[0]! + dest[2]!));
  if (![...slice, ...dest, factor].every(Number.isFinite)) return false;
  const [t, r, b, l] = dest.map((v) => v * factor) as [number, number, number, number];
  const [top, right, bottom, left] = slice as [number, number, number, number];
  const sx = [0, left, sw - right, sw],
    sy = [0, top, sh - bottom, sh];
  const dx = [0, l, w - r, w],
    dy = [0, t, h - b, h];
  const [horizontal, vertical = horizontal] = css.borderImageRepeat.split(" ");
  const scaleX = source.width / sw,
    scaleY = source.height / sh;
  let budget = 4096;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      if (row === 1 && col === 1 && !css.borderImageSlice.includes("fill")) continue;
      const x = outer.x + dx[col]!,
        y = outer.y + dy[row]!;
      const dw = dx[col + 1]! - dx[col]!,
        dh = dy[row + 1]! - dy[row]!;
      const iw = sx[col + 1]! - sx[col]!,
        ih = sy[row + 1]! - sy[row]!;
      if (!(dw > 0 && dh > 0 && iw > 0 && ih > 0)) continue;
      // Center tiles inherit the scale of the top and left strips when present.
      const rx = row !== 1 ? dh / ih : top && t ? t / top : bottom && b ? b / bottom : 1;
      const ry = col !== 1 ? dw / iw : left && l ? l / left : right && r ? r / right : 1;
      const xs = axis(col === 1 ? horizontal! : "stretch", dw, iw * rx);
      const ys = axis(row === 1 ? vertical! : "stretch", dh, ih * ry);
      if (!Number.isFinite(xs.count * ys.count) || (budget -= xs.count * ys.count) < 0)
        return false;
      if (!xs.count || !ys.count) continue;
      const path = new Path2D();
      path.rect(x, y, dw, dh);
      pen.save();
      pen.clip(path);
      for (let j = 0; j < ys.count; j++)
        for (let i = 0; i < xs.count; i++) {
          pen.drawImage(
            source,
            sx[col]! * scaleX,
            sy[row]! * scaleY,
            iw * scaleX,
            ih * scaleY,
            x + xs.start + i * xs.step,
            y + ys.start + j * ys.step,
            xs.size,
            ys.size,
          );
        }
      pen.restore();
    }
  }
  return true;
}
