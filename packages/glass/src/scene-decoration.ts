import { shadows, blurCaster } from "./scene-text-shadow.js";
import type { BackdropReads } from "./backdrop-scheduler.js";
import { offset } from "./scene-css.js";
import { localBox, type Projection } from "./scene-projection.js";
import { paintBox } from "./scene-transform.js";

function thickness(style: CSSStyleDeclaration) {
  const size = parseFloat(style.fontSize);
  const value = offset(style.textDecorationThickness, size);
  return Number.isFinite(value) ? Math.max(0, value) : Math.max(1, size / 16);
}

export function decorationExtent(style: CSSStyleDeclaration) {
  if (!style.textDecorationLine || style.textDecorationLine === "none") return 0;
  const size = parseFloat(style.fontSize);
  return size + 4 * thickness(style) + Math.abs(offset(style.textUnderlineOffset, size) || 0);
}

function rule(
  pen: CanvasRenderingContext2D,
  length: number,
  y: number,
  width: number,
  kind: string,
) {
  if (!width || length <= 0) return;
  if (kind === "solid" || kind === "double") {
    pen.fillRect(0, y - width / 2, length, width);
    if (kind === "double") pen.fillRect(0, y + 1.5 * width, length, width);
    return;
  }
  const path = new Path2D();
  pen.lineWidth = width;
  const step = Math.max(1, width);
  if (kind === "wavy") {
    const waves = Math.min(4096, Math.max(1, Math.round(length / Math.max(3, step * 2))));
    const half = length / waves;
    path.moveTo(0, y);
    for (let i = 0; i < waves; i++) {
      const x = i * half;
      path.quadraticCurveTo(x + half / 2, y + (i % 2 ? -1 : 1) * half, x + half, y);
    }
  } else {
    const dot = kind === "dotted";
    pen.lineCap = dot ? "round" : "butt";
    pen.setLineDash(dot ? [0, 2 * step] : [3 * step, 2 * step]);
    path.moveTo(0, y);
    path.lineTo(length, y);
  }
  pen.stroke(path);
}

// Decorations propagate through inline children, even when the child has
// its own color or resets text-decoration. Atomic inlines start a new line context.
function sources(node: Text, style: CSSStyleDeclaration, reads: BackdropReads) {
  const result: CSSStyleDeclaration[] = [];
  let parent = node.assignedSlot ?? node.parentElement;
  while (parent) {
    if (style.textDecorationLine && style.textDecorationLine !== "none") result.push(style);
    if (style.display !== "inline" && style.display !== "contents") break;
    parent = parent.assignedSlot ?? parent.parentElement;
    if (parent) style = reads.style(parent);
  }
  return result.reverse();
}

// Resolve the inline advance from the larger projection of its axis. This
// also works for quarter turns, where the horizontal scale can be zero.
function fragment(
  pen: CanvasRenderingContext2D,
  rect: DOMRect,
  vertical: boolean,
  cross: number,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
  advance?: number,
) {
  if (!axes && !projection) return rect;
  let length = advance ?? (vertical ? rect.height : rect.width);
  if (axes && advance === undefined) {
    const { a, b, c, d } = axes;
    const [x, y, u, v] = vertical ? ([c, d, a, b] as const) : ([a, b, c, d] as const);
    if (!x && !y) return;
    length =
      Math.abs(x) > Math.abs(y)
        ? (rect.width - cross * Math.abs(u)) / Math.abs(x)
        : (rect.height - cross * Math.abs(v)) / Math.abs(y);
  }
  if (length <= 0) return;
  const width = vertical ? cross : length,
    height = vertical ? length : cross;
  if (projection) rect = localBox(projection, rect, width, height, axes);
  return axes ? paintBox(pen, rect, axes, width, height) : rect;
}

export function decorationPainter(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  rules: CSSStyleDeclaration[],
  rects: Iterable<DOMRect>,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
  advance?: number,
) {
  pen.save();
  pen.textBaseline = "alphabetic";
  const metrics = pen.measureText("x");
  pen.restore();
  const ascent = metrics.fontBoundingBoxAscent,
    descent = metrics.fontBoundingBoxDescent;
  const vertical = style.writingMode !== "horizontal-tb";
  const shift = offset(style.textUnderlineOffset, parseFloat(style.fontSize));
  const position = style.textUnderlinePosition || "auto";
  const right = position.includes("right") || style.writingMode === "sideways-lr";
  const layers = style.textShadow && style.textShadow !== "none" ? shadows(style) : [];
  function paint(strike: boolean, shadow?: (typeof layers)[number]) {
    for (const origin of rules) {
      const width = thickness(origin);
      const gap = Number.isFinite(shift) ? shift : Math.max(1, parseFloat(origin.fontSize) / 16);
      for (const line of origin.textDecorationLine.split(" ")) {
        if (!shadow && (line === "line-through") !== strike) continue;
        for (const source of rects) {
          if (!source.width || !source.height) continue;
          pen.save();
          const rect = fragment(pen, source, vertical, ascent + descent, axes, projection, advance);
          if (rect) {
            if (shadow) pen.translate(shadow.x, shadow.y);
            const span = vertical ? rect.width : rect.height;
            if (vertical) {
              pen.translate(rect.right, rect.top);
              pen.rotate(Math.PI / 2);
              if (right) {
                pen.translate(0, span);
                pen.scale(1, -1);
              }
            } else pen.translate(rect.left, rect.top);
            const baseline = (span + ascent - descent) / 2;
            let center;
            if (line === "line-through")
              center = vertical ? span / 2 : baseline - metrics.actualBoundingBoxAscent / 2;
            else if (line === "overline") {
              pen.scale(1, -1);
              center = width / 2;
            } else
              center = (vertical || position.includes("under") ? span : baseline) + gap + width / 2;
            pen.strokeStyle = pen.fillStyle = shadow
              ? shadow.blur
                ? "black"
                : shadow.color
              : origin.textDecorationColor || origin.color;
            if (shadow?.blur)
              blurCaster(
                pen,
                shadow,
                0,
                center,
                (vertical ? rect.height : rect.width) + width * 4 + 8,
              );
            rule(
              pen,
              vertical ? rect.height : rect.width,
              center,
              width,
              origin.textDecorationStyle,
            );
          }
          pen.restore();
        }
      }
    }
  }
  return (strike: boolean) => {
    if (!strike) for (const layer of layers) paint(false, layer);
    paint(strike);
  };
}

// Use complete browser line fragments so a space, a bidi run or a soft
// wrap doesn't create a decoration spanning the empty end of a line.
export function textDecoration(
  pen: CanvasRenderingContext2D,
  node: Text,
  style: CSSStyleDeclaration,
  reads: BackdropReads,
  from: number,
  to: number,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
) {
  const rules = sources(node, style, reads);
  if (!rules.length) return;
  const range = node.ownerDocument.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  const rects = range.getClientRects();
  return decorationPainter(
    pen,
    style,
    rules,
    rects,
    axes,
    projection,
    projection && rects.length === 1 ? pen.measureText(node.data.slice(from, to)).width : undefined,
  );
}
