import { paintRun } from "./scene-glyphs.js";
import { decorationExtent, decorationPainter } from "./scene-decoration.js";
import { shadows, blurCaster } from "./scene-text-shadow.js";

// Blink rotates the shadow vector with sideways glyphs. WebKit keeps
// offsets in the element's physical coordinate system.
function rotatesShadow(style: CSSStyleDeclaration) {
  return style.writingMode !== "horizontal-tb" && /Chrom(?:e|ium)\//.test(navigator.userAgent);
}
// Keep the originating glyphs in the paint list even when only their
// shadow or stroke intersects a lens. The normal overflow clip still applies.
export function inkReaches(style: CSSStyleDeclaration, rect: DOMRect, lens: DOMRect) {
  const stroke = Math.max(
    (parseFloat(style.webkitTextStrokeWidth) || 0) / 2,
    decorationExtent(style),
  );
  if (style.transform !== "none" || style.rotate !== "none" || style.scale !== "none") return true;
  const hit = (x: number, y: number, pad: number) =>
    rect.left + x - pad < lens.right &&
    rect.right + x + pad > lens.left &&
    rect.top + y - pad < lens.bottom &&
    rect.bottom + y + pad > lens.top;
  if (stroke > 0 && hit(0, 0, stroke)) return true;
  if (!style.textShadow || style.textShadow === "none") return false;
  const turn = rotatesShadow(style) ? (style.writingMode === "sideways-lr" ? -1 : 1) : 0;
  return shadows(style).some(
    ({ x, y, blur }) =>
      hit(x, y, stroke + blur * 2) || (turn !== 0 && hit(-turn * y, turn * x, stroke + blur * 2)),
  );
}

type Glyph = {
  text: string;
  x: number;
  y: number;
  limit?: number;
  matrix: DOMMatrix;
  spacing: string;
  turn: number;
};

// Keep a text node's shadows behind all its runs, even when a later word
// casts a shadow across the preceding word. Ordinary fills draw immediately.
export function textInk(ctx: CanvasRenderingContext2D, style: CSSStyleDeclaration, mask = false) {
  const width = mask ? 0 : parseFloat(style.webkitTextStrokeWidth) || 0;
  const layers = !mask && style.textShadow && style.textShadow !== "none" ? shadows(style) : [];
  const glyphs: Glyph[] = [];
  function fill(text: string, x: number, y: number, limit?: number) {
    if (limit === undefined) ctx.fillText(text, x, y);
    else ctx.fillText(text, x, y, limit);
  }
  function stroke(text: string, x: number, y: number, limit?: number) {
    if (limit === undefined) ctx.strokeText(text, x, y);
    else ctx.strokeText(text, x, y, limit);
  }
  function foreground(text: string, x: number, y: number, limit?: number) {
    if (!width) return fill(text, x, y, limit);
    ctx.save();
    ctx.lineWidth = width;
    ctx.strokeStyle = style.webkitTextStrokeColor || style.color;
    const first = style.paintOrder?.startsWith("stroke");
    if (first) stroke(text, x, y, limit);
    fill(text, x, y, limit);
    if (!first) stroke(text, x, y, limit);
    ctx.restore();
  }
  function draw(text: string, x: number, y: number, limit?: number, turn = 0) {
    if (!layers.length) {
      if (!mask && !width && !turn && limit === undefined && paintRun(ctx, text, x, y)) return;
      return foreground(text, x, y, limit);
    }
    glyphs.push({
      text,
      x,
      y,
      limit,
      matrix: ctx.getTransform(),
      spacing: ctx.letterSpacing,
      turn,
    });
  }
  // Pseudo-elements and form values have no DOM Range. Track their
  // measured lines and keep strike-throughs above the final glyph fills.
  const lines: DOMRect[] = [];
  function decorate(rect: DOMRect) {
    if (mask || !style.textDecorationLine || style.textDecorationLine === "none") return;
    decorationPainter(ctx, style, [style], [rect])(false);
    lines.push(rect);
  }
  function label(text: string, x: number, y: number) {
    if (!mask && style.textDecorationLine && style.textDecorationLine !== "none") {
      const m = ctx.measureText(text);
      const left =
        x - (ctx.textAlign === "right" ? m.width : ctx.textAlign === "center" ? m.width / 2 : 0);
      decorate(
        new DOMRect(
          left,
          y - m.fontBoundingBoxAscent,
          m.width,
          m.fontBoundingBoxAscent + m.fontBoundingBoxDescent,
        ),
      );
    }
    draw(text, x, y);
  }
  function flush() {
    if (!glyphs.length) return;
    ctx.save();
    const size = parseFloat(style.fontSize);
    const rotate = rotatesShadow(style);
    for (const layer of layers) {
      ctx.save();
      ctx.fillStyle = ctx.strokeStyle = layer.blur ? "black" : layer.color;
      if (width) ctx.lineWidth = width;
      for (const { text, x, y, limit, matrix, spacing, turn } of glyphs) {
        // Undo the glyph rotation for physical shadow offsets.
        const dx = turn && !rotate ? turn * layer.y : layer.x,
          dy = turn && !rotate ? -turn * layer.x : layer.y;
        ctx.letterSpacing = spacing;
        ctx.setTransform(matrix);
        ctx.translate(dx, dy);
        if (layer.blur) {
          blurCaster(ctx, layer, x, y, (limit ?? ctx.measureText(text).width) + size * 3 + width);
        }
        if (width) stroke(text, x, y, limit);
        fill(text, x, y, limit);
      }
      ctx.restore();
    }
    for (const { text, x, y, limit, matrix, spacing } of glyphs) {
      ctx.setTransform(matrix);
      ctx.letterSpacing = spacing;
      foreground(text, x, y, limit);
    }
    ctx.restore();
  }
  function finish() {
    flush();
    if (lines.length) decorationPainter(ctx, style, [style], lines)(true);
  }
  return { draw, label, decorate, finish };
}
