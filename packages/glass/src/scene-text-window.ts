import { inkReaches } from "./scene-ink.js";
import { intersects } from "./scene-plan.js";

interface Run {
  start: number;
  end: number;
}

let segmenter: Intl.Segmenter | undefined;

export function graphemes(text: string) {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return segmenter.segment(text);
}

// Query real layout instead of assuming monotonic rows. Columns, bidi text
// and transforms can put two distant parts of a node in the same capture.
export function textWindows(node: Text, style: CSSStyleDeclaration, area: DOMRect) {
  const pieces: Run[] = [];
  const range = node.ownerDocument.createRange();
  const size = parseFloat(style.fontSize);
  const target = new DOMRect(
    area.x - size,
    area.y - size,
    area.width + 2 * size,
    area.height + 2 * size,
  );
  const effects =
    style.textShadow !== "none" ||
    style.textDecorationLine !== "none" ||
    parseFloat(style.webkitTextStrokeWidth) > 0;
  const clusters = graphemes(node.data);
  let remaining = 32768;
  function visit(start: number, end: number): boolean {
    range.setStart(node, start);
    range.setEnd(node, end);
    const box = range.getBoundingClientRect();
    if (!intersects(box, target) && !(effects && inkReaches(style, box, target))) return true;
    if (end - start > 512) {
      const middle = clusters.containing(start + Math.floor((end - start) / 2))!.index;
      if (middle > start) return visit(start, middle) && visit(middle, end);
    }
    remaining -= end - start;
    if (remaining < 0) return false;
    const last = pieces.at(-1);
    if (last?.end === start) last.end = end;
    else pieces.push({ start, end });
    return true;
  }
  if (visit(0, node.length)) return pieces;
}
