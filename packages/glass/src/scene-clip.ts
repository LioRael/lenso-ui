import { dimensions, offset } from "./scene-css.js";
import { shapePath } from "./scene-shape.js";
import { corners } from "./scene-shadow.js";

export function area(style: CSSStyleDeclaration, box: DOMRect, kind: string) {
  if (kind === "margin-box") {
    const left = parseFloat(style.marginLeft) || 0,
      top = parseFloat(style.marginTop) || 0;
    return new DOMRect(
      box.x - left,
      box.y - top,
      Math.max(0, box.width + left + (parseFloat(style.marginRight) || 0)),
      Math.max(0, box.height + top + (parseFloat(style.marginBottom) || 0)),
    );
  }
  const pad = kind === "content-box";
  if (!pad && kind !== "padding-box") return box;
  const l = parseFloat(style.borderLeftWidth) + (pad ? parseFloat(style.paddingLeft) : 0);
  const t = parseFloat(style.borderTopWidth) + (pad ? parseFloat(style.paddingTop) : 0);
  const r = parseFloat(style.borderRightWidth) + (pad ? parseFloat(style.paddingRight) : 0);
  const b = parseFloat(style.borderBottomWidth) + (pad ? parseFloat(style.paddingBottom) : 0);
  return new DOMRect(
    box.x + l,
    box.y + t,
    Math.max(0, box.width - l - r),
    Math.max(0, box.height - t - b),
  );
}

// Background clips and standalone geometry boxes follow the same
// border curves, adjusted independently for the four inset edges.
export function clipBox(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  box: DOMRect,
  inner: DOMRect,
) {
  const radii = corners(style, box);
  if (!radii) return false;
  const path = new Path2D();
  if (inner.width && inner.height)
    path.roundRect(
      inner.x,
      inner.y,
      inner.width,
      inner.height,
      radii.map((r, i) => ({
        x:
          r.x &&
          Math.max(0, r.x - (i === 0 || i === 3 ? inner.left - box.left : box.right - inner.right)),
        y: r.y && Math.max(0, r.y - (i < 2 ? inner.top - box.top : box.bottom - inner.bottom)),
      })),
    );
  pen.clip(path);
  return true;
}

function length(value: string | undefined, span: number) {
  return value ? offset(value, span) : NaN;
}
function quad(value: string) {
  const [a, b = a, c = a, d = b] = dimensions(value);
  return [a, b, c, d] as const;
}

// CSSOM resolves rect() and xywh() to inset(). Keep each calc() intact
// until the local reference box and axis are known.
export function applyClip(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  border: DOMRect,
) {
  const value = style.clipPath;
  // SVG references clip the isolated group in composite().
  if (value === "none" || value.startsWith("url(")) return true;
  const ref = /(?:^| )((?:margin|padding|content|border|fill|stroke|view)-box)$/.exec(value);
  const kind = ref?.[1] === "fill-box" ? "content-box" : (ref?.[1] ?? "border-box");
  const box = area(style, border, kind);
  const geometry = ref ? value.slice(0, ref.index) : value;
  if (!geometry) return clipBox(pen, style, border, box);
  const match = /^(circle|ellipse|inset|polygon|path|shape)\((.*)\)$/.exec(geometry);
  if (!match) return false;
  const { x, y, width: w, height: h } = box;
  const args = match[2]!;
  const path = new Path2D();
  const rule = /^(?:evenodd,|evenodd from )/.test(args) ? "evenodd" : "nonzero";
  const shape = args.replace(/^(?:evenodd|nonzero)(?:,\s*| (?=from ))/, "");
  if (match[1] === "shape") {
    const contour = shapePath(shape, box);
    if (!contour) return false;
    path.addPath(contour, new DOMMatrix().translate(x, y));
  } else if (match[1] === "polygon") {
    const points = shape.split(",");
    if (points.length < 3 || points.length > 1024) return false;
    for (const [i, point] of points.entries()) {
      const [a, b] = dimensions(point.trim());
      const u = x + length(a, w),
        v = y + length(b, h);
      if (!Number.isFinite(u + v)) return false;
      if (i === 0) path.moveTo(u, v);
      else path.lineTo(u, v);
    }
    path.closePath();
  } else if (match[1] === "path") {
    if (!/^".*"$/.test(shape)) return false;
    path.addPath(new Path2D(shape.slice(1, -1)), new DOMMatrix().translate(x, y));
  } else if (match[1] === "inset") {
    const [padding, round = "0px"] = shape.split(" round ");
    const [a, b, c, d] = quad(padding!);
    const top = length(a, h),
      right = length(b, w),
      bottom = length(c, h),
      left = length(d, w);
    const width = w - left - right,
      height = h - top - bottom;
    const [horizontal, vertical = horizontal] = round.split(/\s*\/\s*/);
    const ry = quad(vertical!);
    // Percentages resolve against the reference box before the insets.
    // Canvas then scales overlapping corners to fit the smaller rectangle.
    const r = quad(horizontal!).map((v, i) => ({
      x: Math.max(0, length(v, w)),
      y: Math.max(0, length(ry[i], h)),
    }));
    if (!Number.isFinite(width + height) || r.some((p) => !Number.isFinite(p.x + p.y)))
      return false;
    if (width > 0 && height > 0) path.roundRect(x + left, y + top, width, height, r);
  } else {
    const [radii, center = "50% 50%"] = shape.split(/(?:^| )at /);
    const [a, b] = dimensions(center);
    const cx = length(a, w),
      cy = length(b, h);
    const [rx, ry] = dimensions(radii!);
    const radius = (v: string | undefined, span: number, near: number, far: number) =>
      !v || v === "closest-side" ? near : v === "farthest-side" ? far : length(v, span);
    const dx = Math.abs(w - cx),
      dy = Math.abs(h - cy);
    const circle = match[1] === "circle";
    const u = circle
      ? radius(
          rx,
          Math.hypot(w, h) / Math.SQRT2,
          Math.min(Math.abs(cx), dx, Math.abs(cy), dy),
          Math.max(Math.abs(cx), dx, Math.abs(cy), dy),
        )
      : radius(rx, w, Math.min(Math.abs(cx), dx), Math.max(Math.abs(cx), dx));
    const v = circle ? u : radius(ry, h, Math.min(Math.abs(cy), dy), Math.max(Math.abs(cy), dy));
    if (!Number.isFinite(cx + cy + u + v) || u < 0 || v < 0) return false;
    path.ellipse(x + cx, y + cy, u, v, 0, 0, 2 * Math.PI);
  }
  pen.clip(path, rule);
  return true;
}
