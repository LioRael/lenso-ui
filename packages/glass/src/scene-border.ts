import { corners } from "./scene-shadow.js";

// Leave the current canvas path intact: callers still use it to clip content.
export function paintBorder(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  box: DOMRect,
) {
  const t = parseFloat(style.borderTopWidth),
    r = parseFloat(style.borderRightWidth),
    b = parseFloat(style.borderBottomWidth),
    l = parseFloat(style.borderLeftWidth);
  if (!(t || r || b || l)) return true;
  const uniform =
    style.borderStyle &&
    !style.borderStyle.includes(" ") &&
    t === r &&
    r === b &&
    b === l &&
    CSS.supports("color", style.borderColor);
  if (uniform && style.borderStyle === "solid") {
    pen.save();
    pen.clip();
    pen.lineWidth = t * 2;
    pen.strokeStyle = style.borderColor;
    pen.stroke();
    pen.restore();
    return true;
  }
  const radii = corners(style, box);
  if (!radii) return false;
  const { left, top, right, bottom, width, height } = box;
  if (!width || !height) return true;
  const scale = Math.min(
    1,
    width / (radii[0]!.x + radii[1]!.x),
    width / (radii[2]!.x + radii[3]!.x),
    height / (radii[0]!.y + radii[3]!.y),
    height / (radii[1]!.y + radii[2]!.y),
  );
  // Contours at fractions of each side's width also describe double lines
  // and the two shaded bands of a raised or recessed edge.
  function contour(path: Path2D, f: number) {
    const w = width - f * (l + r),
      h = height - f * (t + b);
    if (w <= 0 || h <= 0) return;
    path.roundRect(
      left + f * l,
      top + f * t,
      w,
      h,
      radii!.map(({ x, y }, i) => ({
        x: Math.max(0, x * scale - f * (i === 0 || i === 3 ? l : r)),
        y: Math.max(0, y * scale - f * (i < 2 ? t : b)),
      })),
    );
  }
  function band(start: number, end: number) {
    const path = new Path2D();
    contour(path, start);
    contour(path, end);
    return path;
  }
  const ring = band(0, 1);
  const rounded = radii.some((c) => c.x && c.y);
  const vertices = [
    [left, top, l, t],
    [right, top, -r, t],
    [right, bottom, -r, -b],
    [left, bottom, l, -b],
  ] as const;
  for (const [i, side, weight] of [
    [0, "top", t],
    [1, "right", r],
    [2, "bottom", b],
    [3, "left", l],
  ] as const) {
    if (!weight) continue;
    const kind = style.getPropertyValue("border-" + side + "-style");
    const color = style.getPropertyValue("border-" + side + "-color");
    const pattern = kind === "dashed" || kind === "dotted";
    const whole = uniform && (kind === "double" || (pattern && rounded));
    pen.save();
    if (!whole) {
      // Continue the corner bisectors through the curved inner edge so
      // adjoining sides with different widths meet without square gaps.
      const [x, y, dx, dy] = vertices[i]!,
        [u, v, du, dv] = vertices[(i + 1) % 4]!;
      const reach = Math.min(width / (l + r), height / (t + b));
      const wedge = new Path2D();
      wedge.moveTo(x, y);
      wedge.lineTo(u, v);
      wedge.lineTo(u + du * reach, v + dv * reach);
      wedge.lineTo(x + dx * reach, y + dy * reach);
      wedge.closePath();
      pen.clip(wedge);
    }
    pen.fillStyle = color;
    if (pattern) {
      pen.clip(ring, "evenodd");
      const path = new Path2D();
      const dot = kind === "dotted";
      let pitch = weight * (dot ? 2 : 6);
      if (rounded) {
        contour(path, 0.5);
      } else {
        const horizontal = i % 2 === 0;
        const length = horizontal ? width : height;
        const start = dot ? Math.min(weight, length) / 2 : 0;
        const span = length - 2 * start;
        if (span > 0) pitch = span / Math.max(1, Math.round(span / pitch));
        const x = horizontal ? left + start : i === 1 ? right - weight / 2 : left + weight / 2;
        const y = horizontal ? (i === 0 ? top + weight / 2 : bottom - weight / 2) : top + start;
        path.moveTo(x, y);
        path.lineTo(horizontal ? right - start : x, horizontal ? y : bottom - start);
      }
      pen.strokeStyle = color;
      pen.lineWidth = weight;
      pen.lineCap = dot ? "round" : "butt";
      pen.setLineDash(dot ? [0, pitch] : [pitch / 2, pitch / 2]);
      pen.lineDashOffset = dot ? 0 : pitch / 4;
      pen.stroke(path);
    } else if (kind === "double" && weight >= 3) {
      const line = Math.round(weight / 3) / weight;
      pen.fill(band(0, line), "evenodd");
      pen.fill(band(1 - line, 1), "evenodd");
    } else {
      pen.fill(ring, "evenodd");
      if (kind === "inset" || kind === "outset" || kind === "ridge" || kind === "groove") {
        const dark = (kind === "inset" || kind === "groove") === (i === 0 || i === 3);
        const split = kind === "ridge" || kind === "groove";
        const shade = (dim: boolean) => (dim ? "rgba(0,0,0,.25)" : "rgba(255,255,255,.25)");
        pen.fillStyle = shade(dark);
        pen.fill(split ? band(0, 0.5) : ring, "evenodd");
        if (split) {
          pen.fillStyle = shade(!dark);
          pen.fill(band(0.5, 1), "evenodd");
        }
      }
    }
    pen.restore();
    if (whole) break;
  }
  return true;
}
