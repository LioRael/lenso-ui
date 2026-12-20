import { textInk } from "./scene-ink.js";
import { textLines } from "./scene-text.js";

type Run = string | HTMLImageElement;
type Part = { run: Run; width: number };
type Row = { parts: Part[]; width: number; baseline: number };

// An inline image sits on the alphabetic baseline. Its ascent can raise
// the entire line, including text that comes before it.
export function mixedLayout(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  runs: Run[],
  width: number,
) {
  const metrics = pen.measureText("M");
  const font = parseFloat(style.fontSize);
  const ascent = metrics.fontBoundingBoxAscent || font * 0.8;
  const descent = metrics.fontBoundingBoxDescent || font * 0.2;
  const line = parseFloat(style.lineHeight) || ascent + descent;
  const leading = (line - ascent - descent) / 2;
  const rtl = style.direction === "rtl";
  const wrap = style.whiteSpace !== "pre" && !style.whiteSpace.includes("nowrap");
  const collapse = !["pre", "pre-wrap", "break-spaces"].includes(style.whiteSpace);
  const rows: Row[] = [];
  let parts: Part[] = [];
  let used = 0,
    top = 0,
    widest = 0,
    rise = ascent + leading;
  let clusters: Intl.Segmenter | undefined;
  function next() {
    if (collapse && parts.at(-1)?.run === " ") used -= parts.pop()!.width;
    rows.push({ parts, width: used, baseline: top + rise });
    top += rise + descent + leading;
    widest = Math.max(widest, used);
    used = 0;
    rise = ascent + leading;
    parts = [];
  }
  function add(run: Run, w: number) {
    if (wrap && used && used + w > width) next();
    if (typeof run !== "string") rise = Math.max(rise, run.naturalHeight);
    parts.push({ run, width: w });
    used += w;
  }
  for (const run of runs) {
    if (rows.length >= 512) return;
    if (typeof run !== "string") {
      add(run, run.naturalWidth);
      continue;
    }
    const paragraphs = run.split("\n");
    for (const [i, paragraph] of paragraphs.entries()) {
      if (i) next();
      if (rows.length >= 512) return;
      if (!paragraph) continue;
      const chunks = wrap || collapse ? (paragraph.match(/[^ \t]+|[ \t]+/gu) ?? []) : [paragraph];
      for (const chunk of chunks) {
        if (rows.length >= 512) return;
        const spaces = collapse && chunk === " ";
        if (spaces && !used) continue;
        const w = pen.measureText(chunk).width;
        if (spaces && wrap && used + w > width) {
          next();
          continue;
        }
        const breakable =
          style.wordBreak === "break-all" ||
          (style.wordBreak !== "keep-all" &&
            /^[\p{Unified_Ideograph}\p{sc=Katakana}\p{sc=Hiragana}\p{sc=Hangul}]+$/u.test(chunk));
        if (wrap && used + w > width && breakable) {
          clusters ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
          for (const { segment } of clusters.segment(chunk)) {
            if (rows.length >= 512) return;
            add(segment, pen.measureText(segment).width);
          }
        } else if (
          wrap &&
          w > width &&
          (style.wordBreak === "break-word" || style.overflowWrap !== "normal")
        ) {
          const lines = textLines(pen, chunk, width, true, style);
          if (!lines) return;
          for (const part of lines) add(part, pen.measureText(part).width);
        } else add(chunk, w);
      }
    }
  }
  next();
  const baseline = rows.at(-1)!.baseline;
  return {
    naturalWidth: widest,
    naturalHeight: top,
    baseline,
    paint(ctx: CanvasRenderingContext2D, box: DOMRect, mask = false) {
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = mask ? "black" : style.webkitTextFillColor || style.color;
      const right =
        style.textAlign === "right" ||
        (style.textAlign === "start" && rtl) ||
        (style.textAlign === "end" && !rtl);
      const ink = textInk(ctx, style, mask);
      for (const row of rows) {
        const remaining = box.width - row.width;
        let x = box.x + (style.textAlign === "center" ? remaining / 2 : right ? remaining : 0);
        const y = box.y + row.baseline;
        for (const { run, width } of rtl ? [...row.parts].reverse() : row.parts) {
          if (typeof run === "string") ink.label(run, x, y);
          else if (!mask) ctx.drawImage(run, x, y - run.naturalHeight);
          x += width;
        }
      }
      ink.finish();
    },
  };
}
