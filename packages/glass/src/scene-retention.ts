import { idleReleases, type BackdropReads, type BackdropChange } from "./backdrop-scheduler.js";
import type { BackdropLayer } from "./scene-stack.js";
import { shadowList } from "./scene-shadow.js";
import { boxPaint } from "./scene-paint-tree.js";
import { damageRect, mergeDamage, type Region } from "./scene-plan.js";

type Entry = { node: HTMLElement; value: unknown; key: string; bounds: Region; shadow: boolean };
export type Retained = { entries: Entry[]; paper: unknown; scale: number; x: number; y: number };
export interface CaptureRegion {
  colors?: WeakMap<Element, string>;
  patch?: Region;
  planes?: Map<Element, HTMLCanvasElement>;
  reuse?: HTMLCanvasElement;
  shift?: number;
}
export type ScrollPlane = {
  shift: number;
  previous?: WeakRef<ScrollPlane>;
  canvas: HTMLCanvasElement;
  top: number;
  left: number;
  key: string;
  batch: WeakRef<BackdropReads>;
};
const planes = new Map<HTMLElement, ScrollPlane>();
const limit = 6 * 1024 * 1024;
let pixels = 0;
function drop(node: HTMLElement) {
  const canvas = planes.get(node)!.canvas;
  pixels -= canvas.width * canvas.height;
  canvas.width = 0;
  planes.delete(node);
}
function clear() {
  for (const node of planes.keys()) drop(node);
}

function plain(css: CSSStyleDeclaration) {
  return (
    css.transform === "none" &&
    css.translate === "none" &&
    css.rotate === "none" &&
    css.scale === "none" &&
    css.perspective === "none" &&
    css.filter === "none" &&
    (!css.backdropFilter || css.backdropFilter === "none") &&
    css.mixBlendMode === "normal" &&
    css.maskImage === "none" &&
    css.clipPath === "none" &&
    css.backgroundAttachment === "scroll" &&
    !css.backgroundImage.includes("url(") &&
    css.borderImageSource === "none" &&
    css.content === "normal" &&
    css.visibility === "visible" &&
    css.opacity === "1"
  );
}
function generated(n: Element) {
  return ["::before", "::after"].some(
    (part) => !["none", "normal"].includes(getComputedStyle(n, part).content),
  );
}
// A scroller can be translated as one transparent plane only when every
// descendant moves with it. Reject foreign content, effects and nested scroll.
function movable(node: HTMLElement, reads: BackdropReads) {
  if (node.shadowRoot || generated(node)) return false;
  const all = node.querySelectorAll("*");
  if (all.length > 1024) return false;
  for (const child of all) {
    if (
      !(child instanceof HTMLElement) ||
      child.shadowRoot ||
      !child.matches("article,div,section,span,strong,b,i,p,small,h1,h2,h3,h4,h5,h6,em,br") ||
      child.hasAttribute("data-glass") ||
      child.hasAttribute("data-lenso-glass-surface")
    )
      return false;
    const style = reads.style(child);
    if (
      !plain(style) ||
      !["static", "relative"].includes(style.position) ||
      style.overflow !== "visible" ||
      generated(child) ||
      style.animationName !== "none" ||
      style.contentVisibility === "auto"
    )
      return false;
  }
  return true;
}

export function scrollDamage(width: number, height: number, shift: number): Region | undefined {
  if (!Number.isInteger(shift) || !shift || Math.abs(shift) >= height) return;
  return {
    left: 0,
    right: width,
    top: shift < 0 ? height + shift : 0,
    bottom: shift < 0 ? height : shift,
  };
}

type PaintPlane = (
  node: HTMLElement,
  area: DOMRect,
  region: CaptureRegion,
) => HTMLCanvasElement | undefined;
// A sibling popup's compositor animation cannot change the scroll plane.
// Keep layout-affecting keyframes, inherited properties and descendant
// animations on the full capture path, including seeks and cancellation.
function independentMotion(node: HTMLElement, change: BackdropChange) {
  for (const [target, names] of change.animated) {
    if (node.contains(target) || target.contains(node)) return false;
    for (const name of names)
      if (!/^(opacity|box-shadow|transform|translate|rotate|scale|transform-origin)$/.test(name))
        return false;
  }
  return true;
}

function scrollPlane(
  node: HTMLElement,
  rect: DOMRect,
  scale: number,
  reads: BackdropReads,
  change: BackdropChange,
  paint: PaintPlane,
) {
  const width = rect.width * scale,
    height = rect.height * scale;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    !width ||
    !height ||
    width * height > limit / 2
  )
    return;
  const s = reads.style(node);
  if (
    s.backgroundColor !== "rgba(0, 0, 0, 0)" ||
    s.backgroundImage !== "none" ||
    s.boxShadow !== "none" ||
    s.borderWidth !== "0px" ||
    s.borderRadius !== "0px" ||
    node.clientWidth !== rect.width ||
    node.clientHeight !== rect.height ||
    s.overflowX === "visible" ||
    s.overflowY === "visible"
  )
    return;
  const top = node.scrollTop,
    left = node.scrollLeft;
  const key = [
    scale,
    width,
    height,
    node.scrollWidth,
    node.scrollHeight,
    s.direction,
    s.writingMode,
  ].join("|");
  const prev = planes.get(node);
  if (prev?.batch.deref() === reads && prev.key === key) return prev;
  const local =
    !change.styles ||
    change.scroller === node ||
    (change.edits && [...change.edits].every((n) => !n.contains(node) && !node.contains(n)));
  const reuse =
    prev &&
    local &&
    independentMotion(node, change) &&
    !change.texts &&
    !change.content &&
    prev.key === key &&
    prev.left === left;
  const shift = reuse ? (prev.top - top) * scale : 0;
  if (reuse && !shift) {
    prev.batch = new WeakRef(reads);
    return prev;
  }
  if (!reuse && !movable(node, reads)) return;
  const patch = scrollDamage(width, height, shift);
  if (prev && !patch) drop(node);
  if (!patch) {
    while (pixels + width * height > limit || planes.size >= 8) drop(planes.keys().next().value!);
  }
  const canvas = paint(node, rect, patch ? { reuse: prev!.canvas, shift, patch } : {});
  if (!canvas) {
    if (planes.has(node)) drop(node);
    return;
  }
  if (!patch) pixels += width * height;
  const plane: ScrollPlane = {
    shift: patch ? shift : 0,
    previous: patch ? new WeakRef(prev!) : undefined,
    canvas,
    top,
    left,
    key,
    batch: new WeakRef(reads),
  };
  planes.set(node, plane);
  idleReleases.add(clear);
  return plane;
}

// Track the actual ordered stack, not just the mutated target. A moving
// lens can cross another layer, or enter a shadow without crossing its box.
export function retainedLayers(
  source: HTMLElement,
  layers: BackdropLayer[],
  reads: BackdropReads,
  change: BackdropChange,
  scale: number,
  previous: Retained | undefined,
  paint: PaintPlane,
) {
  const box = reads.box(source),
    css = reads.style(source);
  const paper = boxPaint(source, css, box, reads);
  if (
    !plain(css) ||
    layers.length > 64 ||
    !paper ||
    source.offsetWidth !== box.width ||
    source.offsetHeight !== box.height
  )
    return;
  const width = Math.ceil(box.width * scale),
    height = Math.ceil(box.height * scale);
  const entries: Entry[] = [];
  let scroll: ScrollPlane | undefined;
  let overlayBounds: Region | undefined;
  const region: CaptureRegion = { planes: new Map() };
  let same =
    !!previous &&
    previous.paper === paper &&
    previous.scale === scale &&
    previous.x === box.x &&
    previous.y === box.y &&
    previous.entries.length === layers.length &&
    !change.content &&
    !change.texts &&
    !!(change.edits || change.scroller || (!change.styles && change.animated.size));
  for (const layer of layers) {
    const shadow = "shadowOnly" in layer;
    const node = shadow ? layer.host : layer;
    if (!(node instanceof HTMLElement)) return;
    if (same && !independentMotion(node, change)) same = false;
    const rect = reads.box(node),
      style = reads.style(node);
    const x = (rect.x - box.x) * scale,
      y = (rect.y - box.y) * scale;
    let value: unknown;
    let extra = "";
    let pad = 2;
    if (shadow) {
      const shadows = shadowList(style.boxShadow);
      if (!shadows) return;
      for (const sh of shadows)
        pad = Math.max(
          pad,
          Math.ceil(
            (Math.max(Math.abs(sh.x), Math.abs(sh.y)) + Math.abs(sh.spread) + sh.blur * 3 + 2) *
              scale,
          ),
        );
      value = style.boxShadow;
      extra = [
        style.opacity,
        style.borderRadius,
        style.transform,
        style.translate,
        style.rotate,
        style.scale,
      ].join("|");
    } else {
      if (
        !plain(style) ||
        node.shadowRoot ||
        !node.matches("section,article,div,aside,main,header,footer,nav") ||
        node.hasAttribute("data-glass") ||
        node.hasAttribute("data-lenso-glass-surface")
      )
        return;
      if (/^(auto|scroll)$/.test(style.overflowY)) {
        if (region.planes!.size) return;
        if (!Number.isInteger(x) || !Number.isInteger(y)) return;
        const plane = scrollPlane(node, rect, scale, reads, change, paint);
        if (!plane) return;
        value = plane;
        if (
          !entries.length &&
          !x &&
          !y &&
          plane.canvas.width === width &&
          plane.canvas.height === height &&
          css.borderRadius === "0px" &&
          css.borderWidth === "0px"
        )
          scroll = plane;
        region.planes!.set(node, plane.canvas);
      } else {
        if (node.childNodes.length || generated(node)) return;
        const command = boxPaint(node, style, rect, reads);
        if (!command) return;
        value = command;
        for (const sh of command.shadows)
          pad = Math.max(
            pad,
            Math.ceil(
              (Math.max(Math.abs(sh.x), Math.abs(sh.y)) + Math.abs(sh.spread) + sh.blur * 3 + 2) *
                scale,
            ),
          );
      }
    }
    const bounds = damageRect(
      {
        x: x - pad,
        y: y - pad,
        width: rect.width * scale + 2 * pad,
        height: rect.height * scale + 2 * pad,
      },
      width,
      height,
    );
    if (!bounds) return;
    if (scroll && entries.length)
      overlayBounds = overlayBounds ? mergeDamage(overlayBounds, bounds) : bounds;
    const key = [x, y, rect.width, rect.height, shadow, extra].join("|");
    const old = previous?.entries[entries.length];
    if (!old || old.node !== node || old.shadow !== shadow) same = false;
    else if (old.value !== value || old.key !== key) {
      if (
        region.planes!.has(node) ||
        (shadow &&
          (!/^none$|^matrix\(1, 0, 0, 1,/.test(style.transform) ||
            style.rotate !== "none" ||
            style.scale !== "none"))
      )
        same = false;
      else {
        const damage = mergeDamage(old.bounds, bounds)!;
        region.patch = region.patch ? mergeDamage(region.patch, damage) : damage;
      }
    }
    entries.push({ node, key, value, bounds, shadow });
  }
  if (!same) region.patch = undefined;
  return {
    state: { entries, paper, scale, x: box.x, y: box.y },
    paper,
    scroll,
    overlayBounds,
    region,
    unchanged: same && !region.patch,
  };
}
