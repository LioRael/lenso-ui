export interface LineWindow {
  first: number;
  end: number;
  tail?: boolean;
}

// Avoid allocating every paragraph of a large textarea on each scroll.
export function* paragraphs(text: string) {
  let start = 0;
  for (;;) {
    const at = text.indexOf("\n", start);
    if (at < 0) {
      yield text.slice(start);
      return;
    }
    yield text.slice(start, at);
    start = at + 1;
  }
}

export function textLines(
  pen: CanvasRenderingContext2D,
  text: string,
  width: number,
  wrap: boolean,
  style?: CSSStyleDeclaration,
  window?: LineWindow,
) {
  if (!window && text.length > 32768) return;
  if (window?.tail && window.end - window.first > 512) return;
  const result: string[] = [];
  let clusters: Intl.Segmenter | undefined;
  let row = 0,
    budget = 32768;
  function keep(value: string) {
    if (window?.tail) {
      result.push(value);
      if (result.length > window.end - window.first) result.shift();
      return true;
    }
    if (row++ < (window?.first ?? 0)) return true;
    // A non-wrapping field paints a clipped native canvas run, with no
    // per-character layout. Preserve shaping and bidi order at either end.
    if ((wrap || !window) && (budget -= value.length) < 0) return false;
    result.push(value);
    return true;
  }
  for (const paragraph of paragraphs(text)) {
    if (window && row >= window.end) break;
    if (result.length >= 512 && !window?.tail) return;
    if (!wrap || pen.measureText(paragraph).width <= width) {
      if (!keep(paragraph)) return;
      continue;
    }
    // Search grapheme boundaries, keeping emoji sequences together even
    // when one word is wider than the available line.
    clusters ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const ends = [0];
    for (const { segment, index } of clusters.segment(paragraph)) ends.push(index + segment.length);
    for (let start = 0; start < ends.length - 1;) {
      if (window && row >= window.end) return result;
      if (result.length >= 512 && !window?.tail) return;
      let low = start + 1,
        high = Math.min(start + 16, ends.length - 1);
      // Search near the current row first. Measuring half the remaining
      // document per row makes wrapping a long paragraph quadratic.
      while (
        high < ends.length - 1 &&
        pen.measureText(paragraph.slice(ends[start], ends[high])).width <= width
      ) {
        low = high;
        high = Math.min(ends.length - 1, start + 2 * (high - start));
      }
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (pen.measureText(paragraph.slice(ends[start], ends[mid])).width <= width) low = mid;
        else high = mid - 1;
      }
      const collapse = style && !["pre", "pre-wrap", "break-spaces"].includes(style.whiteSpace);
      if (low < ends.length - 1 && style?.wordBreak !== "break-all") {
        const opportunity = (i: number) => {
          const prev = paragraph[ends[i]! - 1]!;
          if (!style) return /\s/u.test(prev);
          return (
            /[ \t\u200b]/u.test(prev) ||
            prev === "-" ||
            (style.wordBreak !== "keep-all" &&
              /[\p{Unified_Ideograph}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u.test(prev))
          );
        };
        let cut = low;
        if (collapse && paragraph[ends[low]!] === " ") cut++;
        else while (cut > start && !opportunity(cut)) cut--;
        if (cut > start) low = cut;
        else if (style && style.overflowWrap === "normal" && style.wordBreak !== "break-word") {
          // An unbreakable word overflows a normal CSS box. Textarea
          // wrapping and overflow-wrap may instead split at a grapheme.
          while (low < ends.length - 1 && !opportunity(low)) low++;
        }
      }
      const value = paragraph.slice(ends[start], ends[low]);
      if (!keep(collapse ? value.replace(/ +$/u, "") : value)) return;
      if (collapse) while (low < ends.length - 1 && paragraph[ends[low]!] === " ") low++;
      start = low;
    }
  }
  if (window?.tail && wrap && result.reduce((sum, row) => sum + row.length, 0) > 32768) return;
  return result;
}
