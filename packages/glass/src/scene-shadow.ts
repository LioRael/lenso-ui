import { rounded, staticShadows } from "./paint-descriptors.js";
import { split, dimensions, offset } from "./scene-css.js";
type Corner = { x: number; y: number };
type Shadow = { color: string; x: number; y: number; blur: number; spread: number; inset: boolean };

export function corners(style: CSSStyleDeclaration, box: DOMRect) {
  // Validate resolved corners after theme, cascade, overrides and layout.
  // CSS overlap scaling and mixed/elliptical corners use the ordinary parser.
  const value = style.borderTopLeftRadius;
  const token = rounded[value];
  if (
    token &&
    value === style.borderTopRightRadius &&
    value === style.borderBottomLeftRadius &&
    value === style.borderBottomRightRadius &&
    token[0]!.x * 2 <= Math.min(box.width, box.height)
  )
    return token;
  const result: Corner[] = [];
  for (const radius of [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ]) {
    const [h, v = h] = dimensions(radius);
    if (!h || !v) return;
    const x = offset(h, box.width),
      y = offset(v, box.height);
    if (!Number.isFinite(x + y)) return;
    result.push({ x: Math.max(0, x), y: Math.max(0, y) });
  }
  // Resolve overlapping radii before deriving the padding edge or
  // shadow spread so discovery and every paint layer use the same arcs.
  const [tl, tr, br, bl] = result;
  const ratio = (span: number, sum: number) => (sum ? span / sum : 1);
  const scale = Math.min(
    1,
    ratio(box.width, tl!.x + tr!.x),
    ratio(box.width, bl!.x + br!.x),
    ratio(box.height, tl!.y + bl!.y),
    ratio(box.height, tr!.y + br!.y),
  );
  if (scale < 1)
    for (const r of result) {
      r.x *= scale;
      r.y *= scale;
    }
  return result;
}

export function shadowList(list: string) {
  const layers = staticShadows[list];
  if (layers) return layers;
  const values = split(list);
  if (values.length > 32) return;
  const result: Shadow[] = [];
  for (const value of values.reverse()) {
    const match = /^(.+?) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px (-?[\d.]+)px$/.exec(
      value.replace(/\binset\b/, "").trim(),
    );
    if (!match || !CSS.supports("color", match[1]!)) return;
    result.push({
      color: match[1]!,
      x: Number(match[2]),
      y: Number(match[3]),
      blur: Number(match[4]),
      spread: Number(match[5]),
      inset: value.includes("inset"),
    });
  }
  return result;
}

export function paintShadows(
  pen: CanvasRenderingContext2D,
  shadows: Shadow[],
  box: DOMRect,
  radii: Corner[],
  inset: boolean,
) {
  for (const shadow of shadows) {
    if (shadow.inset !== inset) continue;
    const { x, y, blur, color } = shadow;
    const spread = inset ? -shadow.spread : shadow.spread;
    const width = box.width + 2 * spread,
      height = box.height + 2 * spread;
    if (!inset && (width <= 0 || height <= 0)) continue;
    const margin = Math.abs(x) + Math.abs(y) + Math.abs(spread) + blur * 3 + 2;
    const clip = new Path2D();
    const cast = new Path2D();
    // Even-odd clipping cuts the original silhouette out of an outer
    // shadow, including when the surface itself is transparent.
    (inset ? cast : clip).rect(
      box.x - margin,
      box.y - margin,
      box.width + 2 * margin,
      box.height + 2 * margin,
    );
    clip.roundRect(box.x, box.y, box.width, box.height, radii);
    if (width > 0 && height > 0)
      cast.roundRect(
        box.x + x - spread,
        box.y + y - spread,
        width,
        height,
        radii.map((r) => ({
          x: r.x ? Math.max(0, r.x + spread) : 0,
          y: r.y ? Math.max(0, r.y + spread) : 0,
        })),
      );
    pen.save();
    pen.clip(clip, "evenodd");
    if (blur) {
      // Move the opaque caster outside the tile in device coordinates.
      // Only its blurred shadow should reach the clipped destination.
      const m = pen.getTransform();
      const scale = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      const distance = pen.canvas.width + scale * (box.width + box.height + 2 * margin) + 1;
      m.e -= distance;
      pen.setTransform(m);
      pen.shadowOffsetX = distance;
      pen.shadowColor = color;
      pen.shadowBlur = blur * scale;
      pen.fillStyle = "black";
    } else pen.fillStyle = color;
    pen.fill(cast, "evenodd");
    pen.restore();
  }
}

// The element can miss the lens entirely while its cast shadow reaches it.
export function shadowReaches(css: CSSStyleDeclaration, rect: DOMRect, lens: DOMRect) {
  if (css.boxShadow === "none" || !rect.width || !rect.height) return false;
  const shadows = shadowList(css.boxShadow);
  if (!shadows) return true;
  return shadows.some(({ x, y, blur, spread, inset }) => {
    if (inset) return false;
    if (
      css.transform !== "none" ||
      css.rotate !== "none" ||
      (css.scale !== "none" && css.scale !== "1")
    )
      return true;
    const pad = blur * 2 + spread;
    return (
      rect.left + x - pad < lens.right &&
      rect.right + x + pad > lens.left &&
      rect.top + y - pad < lens.bottom &&
      rect.bottom + y + pad > lens.top
    );
  });
}
