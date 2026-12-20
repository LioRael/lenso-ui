import { graphemes } from "./scene-text-window.js";
import { corners, shadowList, paintShadows } from "./scene-shadow.js";
import { paintGradient } from "./scene-gradient.js";
import type { BackdropReads } from "./backdrop-scheduler.js";

type Corners = NonNullable<ReturnType<typeof corners>>;
type Shadows = NonNullable<ReturnType<typeof shadowList>>;
export interface BoxPaint {
  width: number;
  height: number;
  radii: Corners;
  shadows: Shadows;
  fill: string;
  image: string;
  inset: number;
  origin: number;
  stroke: string;
}
interface PaintNode {
  geometry?: { width: number; height: number; key: string; radii: Corners };
  shadow?: { value: string; layers: Shadows };
  paint?: BoxPaint;
}
// Keep computed values, never a live declaration. A CSS variable, inherited
// property or animation can change without a mutation on the sampled element.
const nodes = new WeakMap<Element, PaintNode>();
const frames = new WeakMap<BackdropReads, Map<Element, BoxPaint>>();
export function boxPaint(
  node: Element,
  style: CSSStyleDeclaration,
  box: DOMRect,
  reads: BackdropReads,
) {
  const { width, height } = box;
  let frame = frames.get(reads);
  const hit = frame?.get(node);
  if (hit && hit.width === width && hit.height === height) return hit;
  if (
    style.backgroundClip !== "border-box" ||
    style.borderImageSource !== "none" ||
    (style.backdropFilter && style.backdropFilter !== "none")
  )
    return;
  const inset = parseFloat(style.borderTopWidth);
  if (
    !(inset >= 0) ||
    style.borderWidth !== style.borderTopWidth ||
    (inset && (style.borderStyle !== "solid" || !CSS.supports("color", style.borderColor)))
  )
    return;
  const image = style.backgroundImage;
  if (
    image !== "none" &&
    (!image.startsWith("linear-gradient(") ||
      style.backgroundSize !== "auto" ||
      style.backgroundPosition !== "0% 0%" ||
      style.backgroundAttachment !== "scroll" ||
      style.backgroundBlendMode !== "normal" ||
      !["border-box", "padding-box"].includes(style.backgroundOrigin))
  )
    return;
  let state = nodes.get(node);
  if (!state) nodes.set(node, (state = {}));
  const key = [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ].join("|");
  if (
    !state.geometry ||
    state.geometry.key !== key ||
    state.geometry.width !== width ||
    state.geometry.height !== height
  ) {
    const radii = corners(style, box);
    if (!radii) return;
    state.geometry = { width, height, key, radii };
  }
  const value = style.boxShadow;
  if (state.shadow?.value !== value) {
    const layers = value === "none" ? [] : shadowList(value);
    if (!layers) return;
    state.shadow = { value, layers };
  }
  const radii = state.geometry.radii,
    shadows = state.shadow.layers;
  const fill = style.backgroundColor,
    stroke = inset ? style.borderColor : "";
  const origin = image !== "none" && style.backgroundOrigin === "padding-box" ? inset : 0;
  const old = state.paint;
  if (
    !old ||
    old.width !== width ||
    old.height !== height ||
    old.radii !== radii ||
    old.shadows !== shadows ||
    old.fill !== fill ||
    old.image !== image ||
    old.inset !== inset ||
    old.stroke !== stroke ||
    old.origin !== origin
  ) {
    state.paint = { width, height, radii, shadows, fill, image, inset, stroke, origin };
  }
  if (!frame) frames.set(reads, (frame = new Map()));
  frame.set(node, state.paint!);
  return state.paint;
}

export function paintBoxCommand(pen: CanvasRenderingContext2D, box: DOMRect, paint: BoxPaint) {
  const { radii, shadows, fill, image, inset, stroke, origin } = paint;
  pen.beginPath();
  pen.roundRect(box.x, box.y, box.width, box.height, radii);
  paintShadows(pen, shadows, box, radii, false);
  pen.save();
  if (fill !== "rgba(0, 0, 0, 0)") {
    pen.fillStyle = fill;
    pen.fill();
  }
  if (image !== "none") {
    const at = origin
      ? new DOMRect(
          box.x + origin,
          box.y + origin,
          Math.max(0, box.width - 2 * origin),
          Math.max(0, box.height - 2 * origin),
        )
      : box;
    if (at.width && at.height && !paintGradient(pen, image, at)) {
      pen.restore();
      return false;
    }
  }
  pen.restore();
  paintShadows(pen, shadows, box, radii, true);
  if (inset) {
    pen.save();
    pen.clip();
    pen.lineWidth = inset * 2;
    pen.strokeStyle = stroke;
    pen.stroke();
    pen.restore();
  }
  return true;
}

// Keep token offsets across scrolls. Layout belongs to the current read batch:
// a sibling can move a word without changing any style on its parent.
interface Word {
  text: string;
  start: number;
}
const words = new WeakMap<Text, { data: string; tokens: Word[] }>();
const layouts = new WeakMap<
  BackdropReads,
  WeakMap<Text, { text: string; boxes: { text: string; box: DOMRect; fragment?: boolean }[] }>
>();
export function textCommands(node: Text, reads: BackdropReads, from: number, to: number) {
  const data = node.data.slice(from, to);
  const whole = from === 0 && to === node.length;
  let frame = layouts.get(reads);
  const previous = whole && frame?.get(node);
  if (previous && previous.text === data) return previous.boxes;
  const cached = whole && words.get(node);
  let tokens: Word[];
  if (cached && cached.data === data) tokens = cached.tokens;
  else {
    tokens = Array.from(data.matchAll(/\S+/gu), (m) => ({ text: m[0], start: from + m.index }));
    if (whole) words.set(node, { data, tokens });
  }
  const range = node.ownerDocument.createRange();
  const boxes: { text: string; box: DOMRect; fragment?: boolean }[] = [];
  for (const { text, start } of tokens) {
    range.setStart(node, start);
    range.setEnd(node, start + text.length);
    const rects = range.getClientRects();
    if (rects.length > 1) {
      for (const { segment, index } of graphemes(text)) {
        range.setStart(node, start + index);
        range.setEnd(node, start + index + segment.length);
        boxes.push({ text: segment, box: range.getBoundingClientRect(), fragment: true });
      }
    } else if (rects[0]) boxes.push({ text, box: rects[0] });
  }
  if (whole) {
    if (!frame) layouts.set(reads, (frame = new WeakMap()));
    frame.set(node, { text: data, boxes });
  }
  return boxes;
}
