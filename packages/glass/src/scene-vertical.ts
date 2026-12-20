import { paragraphs, type LineWindow } from "./scene-text.js";
import { textInk } from "./scene-ink.js";
import { localBox, type Projection } from "./scene-projection.js";
import { paintBox } from "./scene-transform.js";

let clusters: Intl.Segmenter | undefined;

const uprightGlyph =
  /[\p{Unified_Ideograph}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}\p{sc=Bopomofo}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uffef\u25a0-\u25ff]/u;

function turns(style: CSSStyleDeclaration, glyph: string) {
  return (
    style.writingMode.startsWith("sideways") ||
    style.textOrientation === "sideways" ||
    (style.textOrientation !== "upright" && !uprightGlyph.test(glyph))
  );
}
// Range exposes vertical line breaks and glyph positions. Canvas draws
// horizontally, so only the sideways runs need a quarter turn.
export function paintVerticalText(
  pen: CanvasRenderingContext2D,
  node: Text,
  style: CSSStyleDeclaration,
  from: number,
  to: number,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
  mask = false,
) {
  const mode = style.writingMode;
  const combined = style.textCombineUpright === "all" && mode.startsWith("vertical");
  const size = parseFloat(style.fontSize);
  const range = node.ownerDocument.createRange();
  const ink = textInk(pen, style, mask);
  const segments = (clusters ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
  pen.save();
  pen.textAlign = "center";
  pen.textBaseline = "alphabetic";
  pen.direction = style.direction === "rtl" ? "rtl" : "ltr";
  function draw(start: number, end: number, turn: boolean) {
    range.setStart(node, start);
    range.setEnd(node, end);
    const rects = range.getClientRects();
    if (!rects.length) return;
    const source = node.data.slice(start, end);
    if (!combined && rects.length > 1) {
      // A sideways word may be split across columns. Never split an emoji
      // sequence or combining mark away from its base character.
      for (const { segment, index } of segments.segment(source)) {
        if (segment.length === source.length) break;
        draw(start + index, start + index + segment.length, turn);
        if (index + segment.length === source.length) return;
      }
    }
    let rect = combined ? range.getBoundingClientRect() : rects[0]!;
    if (!rect.width || !rect.height) return;
    const value =
      style.textTransform === "uppercase"
        ? source.toUpperCase()
        : style.textTransform === "lowercase"
          ? source.toLowerCase()
          : source;
    pen.save();
    if (!turn) pen.letterSpacing = "0px";
    const metrics = pen.measureText(value);
    const ascent = metrics.fontBoundingBoxAscent || size * 0.8;
    const descent = metrics.fontBoundingBoxDescent || size * 0.2;
    const width = ascent + descent;
    const height = turn ? metrics.width : size;
    if (projection) rect = localBox(projection, rect, width, height, axes);
    const box = axes ? paintBox(pen, rect, axes, width, height) : rect;
    pen.translate(box.x + box.width / 2, box.y + box.height / 2);
    if (turn) pen.rotate(mode === "sideways-lr" ? -Math.PI / 2 : Math.PI / 2);
    ink.draw(
      value,
      0,
      (ascent - descent) / 2,
      combined ? box.width : undefined,
      turn ? (mode === "sideways-lr" ? -1 : 1) : 0,
    );
    pen.restore();
  }
  if (combined) draw(from, to, false);
  else {
    let start = -1;
    for (const { segment, index: local } of segments.segment(node.data.slice(from, to))) {
      const index = local + from;
      const space = !segment.trim();
      if (!space && turns(style, segment)) {
        if (start < 0) start = index;
        continue;
      }
      if (start >= 0) draw(start, index, true);
      start = -1;
      if (!space) draw(index, index + segment.length, false);
    }
    if (start >= 0) draw(start, to, true);
  }
  ink.finish();
  pen.restore();
  return true;
}

type Item = { value: string | HTMLImageElement; advance: number; turn: boolean };
type Column = { items: Item[]; width: number; height: number };

// Generated content and control values are not addressable with Range.
// Lay out lines along the physical Y axis and advance columns in block order.
export function verticalLayout(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  runs: (string | HTMLImageElement)[],
  limit: number,
  wrap = style.whiteSpace !== "pre" && !style.whiteSpace.includes("nowrap"),
  window?: LineWindow,
) {
  const mode = style.writingMode;
  const reverse = mode.endsWith("-rl");
  const bottomUp = (mode === "sideways-lr") !== (style.direction === "rtl");
  const size = parseFloat(style.fontSize);
  const line = parseFloat(style.lineHeight) || size * 1.2;
  const spacing = parseFloat(style.letterSpacing) || 0;
  const combined = style.textCombineUpright === "all" && mode.startsWith("vertical");
  const segments = (clusters ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
  const columns: Column[] = [];
  let column: Column = { items: [], width: line, height: 0 };
  let width = 0,
    height = 0;
  // Only text controls pass a window. Their columns have a fixed line width.
  let index = 0;
  const first = window?.first ?? 0;
  const end = window?.end ?? Infinity;
  function next() {
    if (index >= first && index < end) columns.push(column);
    index++;
    width += column.width;
    height = Math.max(height, column.height);
    column = { items: [], width: line, height: 0 };
  }
  function add(value: Item["value"], turn = false) {
    const image = typeof value !== "string";
    const advance = image
      ? value.naturalHeight
      : turn
        ? pen.measureText(value).width
        : size + spacing;
    if (wrap && column.height && column.height + advance > limit) next();
    if (index >= first && index < end) {
      if (window && typeof value === "string") budget -= value.length;
      if (budget >= 0) column.items.push({ value, turn, advance });
    }
    column.height += advance;
    if (image) column.width = Math.max(column.width, value.naturalWidth);
  }
  let budget = 32768;
  outer: for (const run of runs) {
    if (typeof run !== "string") {
      add(run);
      continue;
    }
    if (!window && (budget -= run.length) < 0) return;
    let newline = false;
    for (const text of paragraphs(run)) {
      if (newline) next();
      newline = true;
      if (index >= end) break outer;
      if (!wrap && index < first) continue;
      if (columns.length >= 512) return;
      if (!text) continue;
      if (combined) {
        add(text);
        continue;
      }
      let word = "";
      function flush() {
        if (!word) return;
        if (wrap && pen.measureText(word).width > limit) {
          for (const { segment } of segments.segment(word)) {
            if (index >= end || budget < 0 || columns.length >= 512) break;
            add(segment, true);
          }
        } else add(word, true);
        word = "";
      }
      for (const { segment } of segments.segment(text)) {
        if (index >= end) break outer;
        if (columns.length >= 512 || budget < 0) return;
        if (turns(style, segment) && segment.trim() && style.wordBreak !== "break-all")
          word += segment;
        else {
          flush();
          add(segment, turns(style, segment));
        }
      }
      flush();
    }
  }
  if (budget < 0) return;
  next();
  return {
    naturalWidth: width,
    naturalHeight: height,
    paint(
      ctx: CanvasRenderingContext2D,
      box: DOMRect,
      mask = false,
      left = 0,
      top = 0,
      single = false,
    ) {
      const ink = textInk(ctx, style, mask);
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const end =
        style.textAlign === "right" ||
        (style.textAlign === "start" && style.direction === "rtl") ||
        (style.textAlign === "end" && style.direction !== "rtl");
      const bottom = style.textAlign === "center" ? false : end !== (mode === "sideways-lr");
      let edge = (reverse ? box.right : box.left) - left + (reverse ? -1 : 1) * first * line;
      for (const col of columns) {
        const x = single ? box.left + box.width / 2 : edge + ((reverse ? -1 : 1) * col.width) / 2;
        edge += (reverse ? -1 : 1) * col.width;
        const gap = box.height - col.height;
        let y = box.top - top + (style.textAlign === "center" ? gap / 2 : bottom ? gap : 0);
        if (!mask && style.textDecorationLine && style.textDecorationLine !== "none")
          ink.decorate(new DOMRect(x - size / 2, y, size, col.height));
        for (const { value, turn, advance } of bottomUp ? [...col.items].reverse() : col.items) {
          if (typeof value !== "string") {
            if (!mask) ctx.drawImage(value, x - value.naturalWidth / 2, y);
          } else if (value.trim()) {
            ctx.save();
            ctx.translate(x, y + advance / 2);
            if (turn) ctx.rotate(mode === "sideways-lr" ? -Math.PI / 2 : Math.PI / 2);
            else ctx.letterSpacing = "0px";
            const metrics = ctx.measureText(value);
            const baseline =
              ((metrics.fontBoundingBoxAscent || size * 0.8) -
                (metrics.fontBoundingBoxDescent || size * 0.2)) /
              2;
            ink.draw(
              value,
              0,
              baseline,
              combined ? size : undefined,
              turn ? (mode === "sideways-lr" ? -1 : 1) : 0,
            );
            ctx.restore();
          }
          y += advance;
        }
      }
      ink.finish();
      ctx.restore();
    },
  };
}
