import { textInk } from "./scene-ink.js";
import { mixedLayout } from "./scene-mixed.js";
import { counterText } from "./scene-counters.js";
import { textLines } from "./scene-text.js";
import type { BackdropReads } from "./backdrop-scheduler.js";

import { decodeString } from "./scene-css.js";

// Only a single image replaces the contents of an ordinary element.
// Accessibility text after the slash does not contribute any pixels.
export function contentImage(content: string) {
  const quoted = /^url\("((?:[^"\\]|\\.)*)"\)(?:\s*\/.*)?$/.exec(content);
  if (quoted) return { url: decodeString(quoted[1]!) };
  if (/^(?:repeating-)?(?:linear|radial|conic)-gradient\(/.test(content)) {
    const gradient = content.replace(/\s+\/\s+".*"$/, "");
    let depth = 0;
    for (let i = 0; i < gradient.length; i++) {
      if (gradient[i] === "(") depth++;
      if (gradient[i] === ")") {
        depth--;
        if (depth === 0 && i !== gradient.length - 1) return;
      }
    }
    if (!depth) return { gradient };
  }
}

// Computed content retains counter functions between quoted strings.
export function generatedContent(
  style: CSSStyleDeclaration,
  reads: BackdropReads,
  node: HTMLElement,
  side: "::before" | "::after" | "::marker",
  load: (url: string, index: number) => HTMLImageElement | undefined,
) {
  const content = style.content;
  if (content.length > 1048576) return;
  const runs: (string | HTMLImageElement)[] = [];
  const image = /url\("((?:[^"\\]|\\.)*)"\)\s*/gy;
  let pending = false,
    images = 0,
    total = 0;
  let value = "";
  const quoted = /"((?:[^"\\]|\\.)*)"\s*/gy;
  const counter = /(counters?)\(\s*([-\w]+)(?:,\s*"((?:[^"\\]|\\.)*)")?(?:,\s*([-\w]+))?\s*\)\s*/gy;
  while (quoted.lastIndex < content.length) {
    if (total + value.length > 32768) return;
    if (content[quoted.lastIndex] === "u") {
      if (images >= 32) return;
      image.lastIndex = quoted.lastIndex;
      const item = image.exec(content);
      if (!item) return;
      total += value.length;
      if (value) runs.push(normalize(value, style));
      value = "";
      const graphic = load(decodeString(item[1]!), images++);
      if (graphic) runs.push(graphic);
      else pending = true;
      quoted.lastIndex = image.lastIndex;
      continue;
    }
    if (content[quoted.lastIndex] === "c") {
      counter.lastIndex = quoted.lastIndex;
      const token = counter.exec(content);
      if (!token || (token[1] === "counters") !== (token[3] !== undefined)) return;
      const label = counterText(
        reads,
        node,
        side,
        token[2]!,
        token[3] === undefined ? undefined : decodeString(token[3]),
        token[4],
      );
      if (label === undefined || value.length + label.length > 32768) return;
      value += label;
      quoted.lastIndex = counter.lastIndex;
      continue;
    }
    if (content[quoted.lastIndex] === "/" && quoted.lastIndex) break;
    const match = quoted.exec(content);
    if (!match) return;
    value += decodeString(match[1]!);
  }
  if (pending || total + value.length > 32768) return;
  if (!images) return normalize(value, style);
  if (value) runs.push(normalize(value, style));
  return runs;
}
function normalize(value: string, style: CSSStyleDeclaration) {
  if (style.textTransform === "uppercase") value = value.toUpperCase();
  if (style.textTransform === "lowercase") value = value.toLowerCase();
  if (style.whiteSpace === "pre-line")
    return value.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n");
  if (["pre", "pre-wrap", "break-spaces"].includes(style.whiteSpace)) return value;
  return value.replace(/[ \n\t\r\f]+/g, " ");
}

export function generatedLines(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  value: string,
  width: number,
) {
  const wrap = style.whiteSpace !== "pre" && !style.whiteSpace.includes("nowrap");
  return textLines(pen, value, width, wrap, style);
}

export function generatedFont(pen: CanvasRenderingContext2D, style: CSSStyleDeclaration) {
  pen.font =
    style.font || [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(" ");
  pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
  pen.wordSpacing = style.wordSpacing === "normal" ? "0px" : style.wordSpacing;
  pen.direction = style.direction === "rtl" ? "rtl" : "ltr";
}

// Pseudo-elements have no DOM Range. Anchor inline labels to the nearest
// fragment that the browser laid out, even when the middle spans wrap.
export function generatedBox(
  pen: CanvasRenderingContext2D,
  node: HTMLElement,
  which: "::before" | "::after",
  parent: DOMRect,
  reads: BackdropReads,
  style: CSSStyleDeclaration,
  value: string,
  image?: { naturalWidth: number; naturalHeight: number; baseline?: number },
) {
  const host = reads.style(node);
  const content = style.boxSizing === "content-box";
  const horizontal =
    parseFloat(style.paddingLeft) +
    parseFloat(style.paddingRight) +
    parseFloat(style.borderLeftWidth) +
    parseFloat(style.borderRightWidth);
  const vertical =
    parseFloat(style.paddingTop) +
    parseFloat(style.paddingBottom) +
    parseFloat(style.borderTopWidth) +
    parseFloat(style.borderBottomWidth);
  let width = parseFloat(style.width) + (content ? horizontal : 0);
  let height = parseFloat(style.height) + (content ? vertical : 0);
  const ml = parseFloat(style.marginLeft),
    mr = parseFloat(style.marginRight);
  let x = parent.left + node.clientLeft + ml - node.scrollLeft;
  let y = parent.top + node.clientTop + parseFloat(style.marginTop) - node.scrollTop;
  if (style.position === "absolute") {
    if (host.position === "static" && host.transform === "none") return;
    x += parseFloat(style.left);
    y += parseFloat(style.top);
  } else {
    if (
      style.position !== "static" ||
      !["inline", "inline-block", "block"].includes(style.display) ||
      host.display.includes("flex") ||
      host.display.includes("grid") ||
      style.float !== "none" ||
      style.verticalAlign !== "baseline" ||
      node.childNodes.length > 256
    )
      return;
    generatedFont(pen, style);
    const measure = pen.measureText(value);
    const fontHeight =
      measure.fontBoundingBoxAscent + measure.fontBoundingBoxDescent || parseFloat(style.fontSize);
    const line = parseFloat(style.lineHeight) || fontHeight;
    const pl = parseFloat(host.paddingLeft);
    const space = node.clientWidth - pl - parseFloat(host.paddingRight) - ml - mr;
    if (image && style.display === "inline") {
      width = image.naturalWidth + horizontal;
      height = image.naturalHeight + vertical;
    } else if (style.width === "auto") {
      width = (image?.naturalWidth ?? measure.width) + horizontal;
      if (style.display === "block") width = space;
      else if (style.display === "inline-block") width = Math.min(width, space);
    }
    let rows = 1;
    if (
      value &&
      style.display !== "inline" &&
      (style.height === "auto" || style.display === "inline-block")
    ) {
      const lines = generatedLines(pen, style, value, width - horizontal);
      if (!lines) return;
      rows = lines.length;
    }
    if (style.height === "auto")
      height =
        (image?.naturalHeight ??
          (style.display === "inline" ? fontHeight : value ? line * rows : 0)) + vertical;
    const rtl = host.direction === "rtl";
    const before = which === "::before";
    const onLeft = before !== rtl;
    const children = [...node.childNodes].filter((n) => {
      if (n.nodeType === Node.TEXT_NODE) return n.textContent?.trim();
      if (n.nodeType !== Node.ELEMENT_NODE) return false;
      const css = reads.style(n as Element);
      return css.display !== "none" && !["absolute", "fixed"].includes(css.position);
    });
    const text = before ? children[0] : children.at(-1);
    if (host.writingMode !== "horizontal-tb") {
      const reverse = host.writingMode.endsWith("-rl");
      const bottomUp = rtl !== (host.writingMode === "sideways-lr");
      const mt = parseFloat(style.marginTop),
        mb = parseFloat(style.marginBottom);
      const pt = parseFloat(host.paddingTop),
        pb = parseFloat(host.paddingBottom);
      if (style.width === "auto" || style.display === "inline")
        width = (image?.naturalWidth ?? line) + horizontal;
      if (style.height === "auto" || style.display === "inline")
        height =
          style.display === "block"
            ? node.clientHeight - pt - pb - mt - mb
            : (image?.naturalHeight ?? measure.width) + vertical;
      if (text) {
        if (style.display === "block" || host.transform !== "none") return;
        const range = node.ownerDocument.createRange();
        range.selectNodeContents(text);
        const rects = range.getClientRects();
        const rect = rects[before ? 0 : rects.length - 1];
        if (!rect) return;
        y = before !== bottomUp ? rect.top - mb - height : rect.bottom + mt;
        x = rect.left + (rect.width - width) / 2;
        if (y < parent.top - 1 || y + height > parent.bottom + 1) return;
      } else {
        const opposite = getComputedStyle(node, before ? "::after" : "::before");
        if (
          !["none", "normal"].includes(opposite.content) &&
          opposite.position !== "absolute" &&
          opposite.display !== "none"
        )
          return;
        x += pl + (reverse ? space - width : 0);
        const gap = node.clientHeight - pt - pb - mt - mb - height;
        const end =
          host.textAlign === "right" ||
          (host.textAlign === "start" && rtl) ||
          (host.textAlign === "end" && !rtl);
        y +=
          pt +
          (style.display === "block"
            ? 0
            : host.textAlign === "center"
              ? gap / 2
              : end !== (host.writingMode === "sideways-lr")
                ? gap
                : 0);
      }
      return Number.isFinite(x + y + width + height) ? new DOMRect(x, y, width, height) : undefined;
    }
    if (text) {
      if (
        style.display === "block" ||
        (text.nodeType !== Node.TEXT_NODE &&
          !reads.style(text as Element).display.startsWith("inline")) ||
        host.transform !== "none"
      )
        return;
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(text);
      const rects =
        text.nodeType === Node.TEXT_NODE
          ? range.getClientRects()
          : (text as Element).getClientRects();
      if (!rects.length) return;
      const rect = rects[before ? 0 : rects.length - 1]!;
      x = onLeft ? rect.left - mr - width : rect.right + ml;
      // An empty inline-block aligns its bottom margin edge to the
      // text baseline. A text-bearing box aligns its own last baseline.
      generatedFont(pen, text.nodeType === Node.TEXT_NODE ? host : reads.style(text as Element));
      const anchor = pen.measureText("M");
      const baseline = rect.top + (anchor.fontBoundingBoxAscent || rect.height * 0.8);
      if (image || (style.display === "inline-block" && (!value || style.overflow !== "visible")))
        y =
          image?.baseline !== undefined && style.overflow === "visible"
            ? baseline -
              image.baseline -
              parseFloat(style.paddingTop) -
              parseFloat(style.borderTopWidth)
            : baseline - height - parseFloat(style.marginBottom);
      else {
        const ascent = measure.fontBoundingBoxAscent || fontHeight * 0.8;
        const leading = style.display === "inline" ? 0 : (line - fontHeight) / 2;
        y =
          baseline -
          ascent -
          leading -
          (rows - 1) * line -
          parseFloat(style.paddingTop) -
          parseFloat(style.borderTopWidth);
      }
      if (x < parent.left - 1 || x + width > parent.right + 1) return;
    } else {
      const opposite = getComputedStyle(node, before ? "::after" : "::before");
      if (
        !["none", "normal"].includes(opposite.content) &&
        opposite.position !== "absolute" &&
        opposite.display !== "none"
      )
        return;
      const available = space - width;
      if (available < -1) return;
      const right =
        host.textAlign === "right" ||
        (host.textAlign === "start" && rtl) ||
        (host.textAlign === "end" && !rtl);
      x +=
        pl +
        (style.display === "block"
          ? 0
          : host.textAlign === "center"
            ? available / 2
            : right
              ? available
              : 0);
      y += parseFloat(host.paddingTop);
      if (!image && style.display === "inline") y += (line - height) / 2;
    }
  }
  if (!Number.isFinite(x + y + width + height)) return;
  return new DOMRect(x, y, width, height);
}

// List markers have no text node. The browser already positions the real
// children past an inside marker, so draw only the marker at the line edge.
export function paintMarker(
  pen: CanvasRenderingContext2D,
  node: HTMLElement,
  host: CSSStyleDeclaration,
  box: DOMRect,
  reads: BackdropReads,
  load: (url: string, index: number) => HTMLImageElement | undefined,
) {
  const style = getComputedStyle(node, "::marker");
  const content = style.content;
  if (content === "none" || style.visibility !== "visible") return true;
  const kind = host.listStyleType;
  const inside = host.listStylePosition === "inside";
  const rtl = host.direction === "rtl";
  const size = parseFloat(style.fontSize);
  const line = parseFloat(host.lineHeight) || parseFloat(host.fontSize) * 1.2;
  const x = rtl ? box.right : box.left;
  const y = box.top + line / 2;
  const normal = content === "normal";
  const source = normal ? host.listStyleImage : content;
  if (source.startsWith("url(") && contentImage(source)?.url) {
    const url = contentImage(source)?.url;
    const image = url && load(url, 0);
    if (!image) return false;
    const top = box.top + Math.max(0, (line - size) / 2 + size * 0.8 - image.naturalHeight);
    pen.drawImage(image, inside !== rtl ? x : x - image.naturalWidth, top);
    return true;
  }
  if (normal && source !== "none") return false;
  if (normal && kind === "none") return true;
  pen.save();
  pen.fillStyle = style.webkitTextFillColor || style.color;
  if (normal && ["disc", "circle", "square"].includes(kind)) {
    const cx = x + (inside !== rtl ? 1 : -1) * size * (inside ? 0.22 : 0.55);
    const radius = size * 0.16;
    const path = new Path2D();
    if (kind === "square") path.rect(cx - radius, y - radius, 2 * radius, 2 * radius);
    else path.arc(cx, y, radius, 0, Math.PI * 2);
    if (kind === "circle") {
      pen.lineWidth = Math.max(1, size / 20);
      pen.strokeStyle = pen.fillStyle;
      pen.stroke(path);
    } else pen.fill(path);
  } else {
    let value;
    if (!normal) value = generatedContent(style, reads, node, "::marker", load);
    else if (kind.startsWith('"')) value = decodeString(kind.slice(1, -1));
    else {
      value = counterText(reads, node, "::marker", "list-item", undefined, kind, true);
    }
    if (value === undefined) {
      pen.restore();
      return false;
    }
    generatedFont(pen, style);
    pen.textAlign = inside !== rtl ? "left" : "right";
    pen.textBaseline = "middle";
    if (typeof value === "string") {
      const ink = textInk(pen, style);
      ink.label(value, x, y);
      ink.finish();
    } else {
      const layout = mixedLayout(pen, style, value, box.width);
      if (!layout) {
        pen.restore();
        return false;
      }
      layout.paint(
        pen,
        new DOMRect(
          inside !== rtl ? x : x - layout.naturalWidth,
          box.top,
          layout.naturalWidth,
          layout.naturalHeight,
        ),
      );
    }
  }
  pen.restore();
  return true;
}
