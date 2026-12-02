// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's laid-out text capture and image positioning.
import type { BackdropReads } from "./backdrop-scheduler.js";

// Splits a CSS list at its top-level commas.
function split(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && !depth) {
      parts.push(list.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(list.slice(from).trim());
  return parts;
}

const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

// A computed linear-gradient() for a box, or null if it's anything else.
function gradient(
  pen: CanvasRenderingContext2D,
  value: string,
  box: DOMRect,
): CanvasGradient | null {
  const inner = /^linear-gradient\((.*)\)$/s.exec(value)?.[1];
  if (!inner) return null;
  const stops = split(inner);
  let angle = 180;
  const first = stops[0]!;
  if (/^-?[\d.]+deg$/.test(first)) {
    angle = parseFloat(first);
    stops.shift();
  } else if (first.startsWith("to ")) {
    const [a, b] = first.slice(3).split(" ");
    if (b === undefined) angle = SIDES[a!] ?? 180;
    else {
      // Towards a corner: square to the line between the two beside it.
      const across = a === "left" || b === "left" ? -1 : 1;
      const up = a === "top" || b === "top" ? 1 : -1;
      angle = (Math.atan2(across * box.height, up * box.width) * 180) / Math.PI;
    }
    stops.shift();
  }
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const half = (Math.abs(box.width * dx) + Math.abs(box.height * dy)) / 2;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const made = pen.createLinearGradient(
    cx - dx * half,
    cy - dy * half,
    cx + dx * half,
    cy + dy * half,
  );
  const placed = stops.map((stop) => {
    const at = /^(.*?)\s+(-?[\d.]+)(%|px)$/.exec(stop);
    return at
      ? {
          colour: at[1]!,
          at: at[3] === "%" ? parseFloat(at[2]!) / 100 : parseFloat(at[2]!) / (2 * half),
        }
      : { colour: stop, at: NaN };
  });
  if (placed.length < 2) return null;
  if (Number.isNaN(placed[0]!.at)) placed[0]!.at = 0;
  if (Number.isNaN(placed.at(-1)!.at)) placed.at(-1)!.at = 1;
  // Stops with no place are spread evenly between those that have one.
  for (let i = 1; i < placed.length; i++) {
    if (!Number.isNaN(placed[i]!.at)) continue;
    let next = i;
    while (Number.isNaN(placed[next]!.at)) next++;
    for (let k = i; k < next; k++)
      placed[k]!.at =
        placed[i - 1]!.at + ((placed[next]!.at - placed[i - 1]!.at) * (k - i + 1)) / (next - i + 1);
  }
  try {
    let last = 0;
    for (const stop of placed)
      made.addColorStop((last = Math.min(1, Math.max(stop.at, last, 0))), stop.colour);
  } catch {
    return null;
  }
  return made;
}

/** Browser text layout supplies wrapping, spacing and the position of each run. */
function paintText(pen: CanvasRenderingContext2D, node: Text, style: CSSStyleDeclaration) {
  if (!node.data.trim()) return;
  pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  pen.fillStyle = style.webkitTextFillColor || style.color;
  pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
  const metrics = pen.measureText("x");
  const range = document.createRange();
  for (const match of node.data.matchAll(/\S+/gu)) {
    const start = match.index;
    range.setStart(node, start);
    range.setEnd(node, start + match[0].length);
    const boxes = range.getClientRects();
    if (boxes.length !== 1) return false;
    const box = boxes[0]!;
    const baseline =
      box.y + (box.height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
    pen.fillText(match[0], box.x, baseline);
  }
  return true;
}

/** Return to native replay when the canvas painter cannot represent a source. */
export function captureMarkedDOM(source: HTMLElement, reads: BackdropReads, density: number) {
  const bounds = reads.box(source);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(bounds.width * density);
  canvas.height = Math.ceil(bounds.height * density);
  const context = canvas.getContext("2d");
  if (!context) return;
  const pen = context;
  pen.setTransform(density, 0, 0, density, -bounds.x * density, -bounds.y * density);
  let count = 0;
  function visit(node: Element): boolean {
    if (
      ++count > 256 ||
      !(node instanceof HTMLElement) ||
      !/^(DIV|SPAN|SECTION|ARTICLE|MAIN|P|H[1-6]|B|STRONG|EM|I|SMALL|LABEL|A|IMG)$/.test(
        node.tagName,
      ) ||
      node.shadowRoot
    )
      return false;
    const style = reads.style(node);
    if (style.display === "none") return true;
    if (
      style.boxShadow !== "none" ||
      style.textShadow !== "none" ||
      style.opacity !== "1" ||
      style.transform !== "none" ||
      style.rotate !== "none" ||
      style.scale !== "none" ||
      style.filter !== "none" ||
      style.backdropFilter !== "none" ||
      style.mixBlendMode !== "normal" ||
      style.clipPath !== "none" ||
      style.maskImage !== "none" ||
      style.zIndex !== "auto" ||
      style.textTransform !== "none" ||
      style.textDecorationLine !== "none" ||
      style.direction !== "ltr" ||
      style.writingMode !== "horizontal-tb" ||
      [
        style.borderTopWidth,
        style.borderBottomWidth,
        style.borderLeftWidth,
        style.borderRightWidth,
      ].some((n) => parseFloat(n) > 0) ||
      !["none", "normal"].includes(getComputedStyle(node, "::before").content) ||
      !["none", "normal"].includes(getComputedStyle(node, "::after").content)
    )
      return false;
    const box = reads.box(node);
    if (style.visibility === "visible" && box.width && box.height) {
      pen.fillStyle = style.backgroundColor;
      pen.beginPath();
      const radii = [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ];
      if (!radii.every((r) => /^\d+(?:\.\d+)?px$/.test(r))) return false;
      pen.roundRect(box.x, box.y, box.width, box.height, radii.map(parseFloat));
      pen.fill();
      if (style.backgroundImage !== "none") {
        const gradientFill = gradient(pen, style.backgroundImage, box);
        if (!gradientFill || !["auto", "auto auto", "100% 100%"].includes(style.backgroundSize))
          return false;
        pen.fillStyle = gradientFill;
        pen.fill();
      }
      if (node instanceof HTMLImageElement) {
        if (!node.complete || !node.naturalWidth || !canSampleImage(style)) return false;
        const placed = placedImage(node, style, box);
        pen.save();
        pen.clip();
        pen.drawImage(node, placed.x, placed.y, placed.width, placed.height);
        pen.restore();
      }
    }
    if (node.childNodes.length && (style.overflowX !== "visible" || style.overflowY !== "visible"))
      return false;
    for (const child of node.childNodes) {
      if (child instanceof Element && !visit(child)) return false;
      if (
        child instanceof Text &&
        style.visibility === "visible" &&
        paintText(pen, child, style) === false
      )
        return false;
    }
    return true;
  }
  if (visit(source)) return canvas;
}

export function canSampleImage(style: CSSStyleDeclaration) {
  return (
    [
      style.paddingLeft,
      style.paddingTop,
      style.paddingRight,
      style.paddingBottom,
      style.borderLeftWidth,
      style.borderRightWidth,
      style.borderTopWidth,
      style.borderBottomWidth,
    ].every((v) => parseFloat(v) === 0) &&
    style.objectPosition.split(" ").every((v) => /^-?[\d.]+(?:%|px)$/.test(v)) &&
    style.opacity === "1" &&
    style.filter === "none" &&
    style.mixBlendMode === "normal" &&
    style.maskImage === "none" &&
    style.clipPath === "none"
  );
}

export function placedImage(
  media: HTMLImageElement,
  style: CSSStyleDeclaration,
  box: DOMRect,
): DOMRect {
  const own = [media.naturalWidth, media.naturalHeight] as const;
  const fit = style.objectFit;
  if (fit === "fill" || !fit) return box;
  const across = box.width / own[0];
  const down = box.height / own[1];
  let scale =
    fit === "cover" ? Math.max(across, down) : fit === "contain" ? Math.min(across, down) : 1;
  // `none` shows the media at its own size, as the layout sizes it; a transform scales that too.
  if (fit === "none" || fit === "scale-down") {
    const laid = media.offsetWidth ? box.width / media.offsetWidth : 1;
    scale = fit === "none" ? laid : Math.min(laid, across, down);
  }
  const width = own[0] * scale;
  const height = own[1] * scale;
  const [x = "50%", y = "50%"] = style.objectPosition.split(" ");
  const along = (value: string, free: number, laid: number) =>
    value.endsWith("%") ? (free * parseFloat(value)) / 100 : (parseFloat(value) || 0) * laid;
  return new DOMRect(
    box.x + along(x, box.width - width, media.offsetWidth ? box.width / media.offsetWidth : 1),
    box.y + along(y, box.height - height, media.offsetHeight ? box.height / media.offsetHeight : 1),
    width,
    height,
  );
}
