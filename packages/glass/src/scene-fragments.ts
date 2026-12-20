import type { Projection } from "./scene-projection.js";
import { horizonBox, touchesHorizon } from "./scene-horizon.js";
// A projected line has no offsetWidth or offsetHeight. Each measured edge
// touches an extremal corner of the fragment. Multiply through by the
// perspective divisor to solve for the center and both half-extents.
function projectedFragment(map: DOMMatrixReadOnly, rect: DOMRect, axes?: DOMMatrixReadOnly) {
  function edge(a: number, b: number, t: number, value: number, sign: number) {
    const x = a - value * map.m14,
      y = b - value * map.m24;
    const u = axes ? x * axes.a + y * axes.b : x;
    const v = axes ? x * axes.c + y * axes.d : y;
    return { x, y, u: sign * Math.abs(u), v: sign * Math.abs(v), rhs: value * map.m44 - t };
  }
  const rows = [
    edge(map.a, map.c, map.e, rect.left, -1),
    edge(map.a, map.c, map.e, rect.right, 1),
    edge(map.b, map.d, map.f, rect.top, -1),
    edge(map.b, map.d, map.f, rect.bottom, 1),
  ];
  // DOMMatrix stores columns. The last two unknowns are geometric
  // lengths, so the solution must not be divided by its w component.
  const inverse = new DOMMatrixReadOnly([
    ...rows.map((r) => r.x),
    ...rows.map((r) => r.y),
    ...rows.map((r) => r.u),
    ...rows.map((r) => r.v),
  ]).inverse();
  const {
    x,
    y,
    z: w,
    w: h,
  } = inverse.transformPoint({
    x: rows[0]!.rhs,
    y: rows[1]!.rhs,
    z: rows[2]!.rhs,
    w: rows[3]!.rhs,
  });
  // A zero-width line break can have nonzero screen bounds after
  // rotation. Account for rounding of the serialized projection matrix.
  if (!Number.isFinite(x + y + w + h) || w < -0.0625 || h < -0.0625) return;
  if (w < 0.0625 || h < 0.0625)
    return new DOMRect(x - w, y - h, w < 0.0625 ? 0 : 2 * w, h < 0.0625 ? 0 : 2 * h);
  // The corner constraints above require all four points in front of
  // the camera. Don't extend an invalid strip across the entire layer.
  const dx = axes ? map.m14 * axes.a + map.m24 * axes.b : map.m14;
  const dy = axes ? map.m14 * axes.c + map.m24 * axes.d : map.m24;
  if (map.m14 * x + map.m24 * y + map.m44 <= Math.abs(dx) * w + Math.abs(dy) * h) return;
  return new DOMRect(x - w, y - h, 2 * w, 2 * h);
}

// An inline fragmented by wrapping is decorated as a single strip (slice)
// or as independent boxes (clone). The DOM rectangles are in flow order.
export function paintFragments(
  pen: CanvasRenderingContext2D,
  node: HTMLElement,
  style: CSSStyleDeclaration,
  box: DOMRect,
  paint: (part: DOMRect) => boolean,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
) {
  // Text runs get their geometry from Range in the foreground pass.
  // A transparent span needs no extra layout read for decoration.
  if (
    style.backgroundImage === "none" &&
    style.backgroundColor === "rgba(0, 0, 0, 0)" &&
    style.borderStyle === "none" &&
    style.borderImageSource === "none" &&
    style.boxShadow === "none" &&
    (!style.backdropFilter || style.backdropFilter === "none")
  )
    return true;
  const rects = node.getClientRects();
  if (rects.length <= 1) return paint(box);
  if (rects.length > 32768) return false;
  const vertical = style.writingMode !== "horizontal-tb";
  const reverse = (style.direction === "rtl") !== (style.writingMode === "sideways-lr");
  const clone =
    (style.boxDecorationBreak || style.getPropertyValue("-webkit-box-decoration-break")) ===
    "clone";
  const parts: DOMRect[] = [];
  let total = 0;
  const inverse = axes?.inverse();
  let thickness: number | undefined;
  function lineThickness() {
    if (thickness !== undefined) return thickness;
    pen.save();
    pen.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    const metrics = pen.measureText("M");
    pen.restore();
    const size =
      metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent || parseFloat(style.fontSize);
    const edges = vertical
      ? [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
      : [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
    thickness = edges.reduce((sum, v) => sum + parseFloat(v), size);
    return thickness;
  }
  const map = projection?.map;
  let lines: string[] | undefined;
  function hint(index: number) {
    if (
      !projection ||
      axes ||
      vertical ||
      reverse ||
      style.whiteSpace !== "pre" ||
      node.offsetParent !== projection.node ||
      node.childNodes.length !== 1 ||
      node.firstChild?.nodeType !== Node.TEXT_NODE
    )
      return;
    const text = node.firstChild.textContent;
    if (!text || text.length > 32768) return;
    lines ??= text.split("\n");
    // Some engines expose a separate zero-width rectangle for each break.
    const breaks = rects.length === 2 * lines.length - 1;
    if (!breaks && rects.length !== lines.length) return;
    const line = lines[breaks ? index >> 1 : index];
    if (!line || line.includes("\t")) return;
    pen.save();
    pen.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
    pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
    const length = pen.measureText(line).width;
    pen.restore();
    const start = node.offsetLeft + projection.node.clientLeft;
    return breaks && index % 2 ? { start: start + length, length: 0 } : { start, length };
  }
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]!;
    if (!rect.width || !rect.height) continue;
    const local =
      map && projection && touchesHorizon(projection.inverse, rect)
        ? horizonBox(map, rect, axes, vertical, lineThickness(), undefined, hint(index))
        : map
          ? projectedFragment(map, rect, axes)
          : rect;
    if (!local) return paint(box);
    if (map && (local.width < 0.125 || local.height < 0.125)) continue;
    let part = local;
    if (axes && inverse) {
      // Undo paintBox's center-relative transform. The browser exposes
      // axis-aligned bounds, whose extents are |A| times the local size.
      const a = Math.abs(axes.a),
        b = Math.abs(axes.b),
        c = Math.abs(axes.c),
        d = Math.abs(axes.d);
      const det = a * d - b * c;
      let w = local.width,
        h = local.height;
      if (!map) {
        if (Math.abs(det) < 1e-5 * (a * d + b * c)) {
          // Diagonal rotations make the two extents dependent. Estimate
          // the block dimension from the font box and solve along the line.
          if (vertical) {
            w = lineThickness();
            h = (c * (rect.width - a * w) + d * (rect.height - b * w)) / (c * c + d * d);
          } else {
            h = lineThickness();
            w = (a * (rect.width - c * h) + b * (rect.height - d * h)) / (a * a + b * b);
          }
        } else {
          w = (d * rect.width - c * rect.height) / det;
          h = (a * rect.height - b * rect.width) / det;
        }
        if (!Number.isFinite(w + h)) return paint(box);
      }
      const x = local.x + local.width / 2 - box.x - box.width / 2;
      const y = local.y + local.height / 2 - box.y - box.height / 2;
      part = new DOMRect(
        box.x + (box.width - w) / 2 + inverse.a * x + inverse.c * y,
        box.y + (box.height - h) / 2 + inverse.b * x + inverse.d * y,
        w,
        h,
      );
    }
    if (part.width <= 0 || part.height <= 0) continue;
    parts.push(part);
    total += vertical ? part.height : part.width;
  }
  const matrix = pen.getTransform();
  const simple =
    !matrix.b && !matrix.c && style.boxShadow === "none" && style.borderImageSource === "none";
  let offset = 0,
    visible = 0;
  for (const part of parts) {
    const length = vertical ? part.height : part.width;
    const start = reverse ? total - offset - length : offset;
    offset += length;
    if (simple) {
      const x = matrix.a * part.x + matrix.e,
        y = matrix.d * part.y + matrix.f;
      const right = x + matrix.a * part.width,
        bottom = y + matrix.d * part.height;
      if (
        Math.max(x, right) < 0 ||
        Math.min(x, right) > pen.canvas.width ||
        Math.max(y, bottom) < 0 ||
        Math.min(y, bottom) > pen.canvas.height
      )
        continue;
    }
    if (++visible > 512) return false;
    if (clone) {
      if (!paint(part)) return false;
      continue;
    }
    // Only the two break edges cut through the decoration. Keep the
    // unbroken edges open for shadows and border-image outsets.
    const strip = vertical
      ? new DOMRect(part.x, part.y - start, part.width, total)
      : new DOMRect(part.x - start, part.y, total, part.height);
    const clip = new Path2D();
    const extent = pen.canvas.width + pen.canvas.height + box.width + box.height;
    const before = start < 0.001 ? extent : 0;
    const after = total - start - length < 0.001 ? extent : 0;
    if (vertical)
      clip.rect(part.x - extent, part.y - before, part.width + 2 * extent, length + before + after);
    else
      clip.rect(
        part.x - before,
        part.y - extent,
        length + before + after,
        part.height + 2 * extent,
      );
    pen.save();
    pen.clip(clip);
    const ok = paint(strip);
    pen.restore();
    if (!ok) return false;
  }
  return true;
}
