import { maskImage } from "./scene-css.js";
import type { BackdropReads } from "./backdrop-scheduler.js";
import type { Layer } from "./scene-layers.js";
import {
  type Stage,
  type Presentation,
  intersects,
  maxPixels,
  reservePixels,
} from "./scene-plan.js";

export const minGroup = 8;

// Leave foreground content in its original stacking context. In particular,
// a negative-z descendant could end up above a face it used to sit behind.
export function containedForeground(
  element: HTMLElement,
  output: HTMLCanvasElement,
  box: DOMRect,
  shared?: HTMLCanvasElement,
) {
  const inside = (b: DOMRect) =>
    b.left >= box.left && b.top >= box.top && b.right <= box.right && b.bottom <= box.bottom;
  for (const child of element.childNodes) {
    if (child === output || child === shared || child.nodeType === Node.COMMENT_NODE) continue;
    if (child.nodeType === Node.TEXT_NODE) {
      if (!child.textContent?.trim()) continue;
      const range = element.ownerDocument.createRange();
      range.selectNode(child);
      if (!inside(range.getBoundingClientRect())) return false;
      continue;
    }
    // Glass appends its live rim above the optical output at the same
    // z-index. The separation guard already reserves its one-pixel bleed.
    if (child instanceof HTMLCanvasElement && child.hasAttribute("data-lenso-live-rim")) {
      const rim = child.getBoundingClientRect();
      const css = getComputedStyle(child);
      if (
        css.position !== "absolute" ||
        css.zIndex !== "-1" ||
        css.mixBlendMode !== "normal" ||
        css.filter !== "none" ||
        rim.left < box.left - 1 ||
        rim.top < box.top - 1 ||
        rim.right > box.right + 1 ||
        rim.bottom > box.bottom + 1
      )
        return false;
      continue;
    }
    if (!(child instanceof Element) || !child.matches("span,svg,img,strong,em,b,i,small"))
      return false;
    const css = getComputedStyle(child);
    if (
      !inside(child.getBoundingClientRect()) ||
      css.mixBlendMode !== "normal" ||
      css.filter !== "none" ||
      Number(css.zIndex) < 0 ||
      css.position === "fixed" ||
      child.querySelector("canvas,video,iframe,[data-lenso-glass-surface]")
    )
      return false;
  }
  return true;
}

export function translation(transform: string) {
  if (transform === "none") return true;
  const m = new DOMMatrixReadOnly(transform);
  return m.is2D && m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1;
}

// Counter-scaled elliptical CSS radii must resolve to the same screen
// radius on both axes before replacing the browser clip.
function circularCorner(
  corner: string,
  rect: DOMRect,
  width: number,
  height: number,
  radius: number,
) {
  const [x, y = x] = corner.split(" ");
  if (!x?.endsWith("px") || !y?.endsWith("px")) return false;
  return (
    Math.abs((parseFloat(x) * rect.width) / width - radius) < 0.01 &&
    Math.abs((parseFloat(y) * rect.height) / height - radius) < 0.01
  );
}

export function eligible(
  { element, params, output }: Layer,
  rect: DOMRect,
  density: number,
  mode: "shared" | "direct" | "panel" | "trigger" = "shared",
  scale = 1,
  axes?: { x: number; y: number },
) {
  const css = getComputedStyle(element);
  const corner = css.borderTopLeftRadius;
  const width = element.offsetWidth,
    height = element.offsetHeight;
  const scaled = mode === "panel" && (scale !== 1 || !!axes);
  const matches = (actual: number, base: number, factor = scale) =>
    scaled ? Math.abs(actual - base * factor) < 0.001 : actual === base;
  const pixels = (size: number) =>
    scaled || mode === "trigger" ? Math.round(size * density) : size * density;
  const menuLens = mode === "panel";
  const trigger = mode === "trigger";
  return (
    element.firstChild === output &&
    output.style.opacity === "1" &&
    css.position === (trigger ? "relative" : "absolute") &&
    css.zIndex === (menuLens ? "-1" : "auto") &&
    (css.transform === "none" || (mode === "direct" && translation(css.transform))) &&
    css.rotate === "none" &&
    (css.scale === "none" || (trigger && css.scale === "1")) &&
    (css.translate === "none" || (trigger && css.translate === "0px")) &&
    (!trigger || !css.backdropFilter || css.backdropFilter === "none") &&
    css.filter === "none" &&
    css.contain === "none" &&
    css.perspective === "none" &&
    css.isolation === (menuLens ? "auto" : "isolate") &&
    css.opacity === "1" &&
    css.visibility === "visible" &&
    css.clipPath === "none" &&
    maskImage(css) === "none" &&
    css.overflow === "visible" &&
    css.mixBlendMode === "normal" &&
    css.borderWidth === "0px" &&
    css.backgroundColor === "rgba(0, 0, 0, 0)" &&
    css.backgroundImage.split(", ").every((v) => v === "none") &&
    (trigger ? Math.round(rect.width) === width : matches(rect.width, width, axes?.x)) &&
    (trigger ? Math.round(rect.height) === height : matches(rect.height, height, axes?.y)) &&
    pixels(rect.width) === params.width &&
    pixels(rect.height) === params.height &&
    params.radius >= 2 &&
    corner.endsWith("px") &&
    (!!axes || !corner.includes(" ")) &&
    css.borderTopRightRadius === corner &&
    css.borderBottomLeftRadius === corner &&
    css.borderBottomRightRadius === corner &&
    (axes
      ? circularCorner(corner, rect, width, height, params.radius / density)
      : matches(params.radius, Math.min(parseFloat(corner), width / 2, height / 2) * density))
  );
}

function guarded(rect: DOMRect, density: number) {
  return {
    left: rect.left - 2 / density,
    top: rect.top - 2 / density,
    right: rect.right + 2 / density,
    bottom: rect.bottom + 2 / density,
  };
}

interface Surface {
  canvas: HTMLCanvasElement;
  matches(tiles: Layer[], offsets: { x: number; y: number }[], density: number): boolean;
  outside(tile: Layer, reads: BackdropReads): boolean;
  includes(output: HTMLCanvasElement): boolean;
  direct(stage: Stage, all: Layer[]): boolean;
  restore(): void;
  paint(): void;
  dispose(): void;
}

// Preserve DOM order. The first shared lens must paint below every other
// shared rim. Intersecting lenses retain their own outputs and depth order.
export function sharedSurface(
  all: Layer[],
  maxSide: number,
  previous?: Surface,
): Surface | undefined {
  const parent = all[0]!.element.parentElement;
  if (!parent || !CSS.supports("clip-path", 'path("M0 0H1V1Z")')) return;
  const members = new Map(all.map((t) => [t.element, t]));
  const ordered: Layer[] = [];
  for (const node of parent.childNodes) {
    const tile = node instanceof HTMLElement ? members.get(node) : undefined;
    if (tile) ordered.push(tile);
    else if (
      node instanceof HTMLElement &&
      node.hasAttribute("data-material-local-paints") &&
      node.style.display === "none"
    )
      continue;
    else if (
      node.nodeType !== Node.COMMENT_NODE &&
      (node.nodeType !== Node.TEXT_NODE || node.textContent?.trim())
    )
      return;
  }
  if (ordered.length !== all.length) return;
  const density = Math.min(devicePixelRatio, 2);
  const bounds = ordered.map((t) => t.element.getBoundingClientRect());
  const tiles: Layer[] = [],
    boxes: DOMRect[] = [];
  // During a drag, leave a crossed neighbour local until the transform
  // clears. Rebuilding the clip at every crossing can cost more than a draw.
  const moving =
    previous &&
    ordered.some(({ element }) => {
      const css = getComputedStyle(element);
      return css.transform !== "none" || css.translate !== "none";
    });
  let area = 0;
  for (const [i, tile] of ordered.entries()) {
    const rect = bounds[i]!;
    if (!containedForeground(tile.element, tile.output, rect, previous?.canvas)) return;
    if (moving && !previous.includes(tile.output)) continue;
    if (!eligible(tile, rect, density)) continue;
    const guard = guarded(rect, density);
    if (bounds.some((b, j) => j !== i && intersects(b, guard))) continue;
    tiles.push(tile);
    boxes.push(rect);
    area += tile.params.width * tile.params.height;
  }
  if (tiles.length < minGroup) return;
  const first = tiles[0]!.element;
  const left = Math.min(...boxes.map((b) => b.left)),
    top = Math.min(...boxes.map((b) => b.top));
  const width = (Math.max(...boxes.map((b) => b.right)) - left) * density,
    height = (Math.max(...boxes.map((b) => b.bottom)) - top) * density;
  if (width > maxSide || height > maxSide || width * height > Math.min(maxPixels, area * 3)) return;
  const offsets = boxes.map((b) => ({ x: b.left - left, y: b.top - top }));
  // Ignore common translations, including a scroll container's offset.
  if (offsets.some(({ x, y }) => !Number.isInteger(x * density) || !Number.isInteger(y * density)))
    return;
  if (previous?.matches(tiles, offsets, density)) return previous;
  previous?.dispose();
  const canvas = first.ownerDocument.createElement("canvas");
  const pen = canvas.getContext("2d");
  if (!pen) return;
  canvas.className = tiles[0]!.output.className;
  canvas.setAttribute("data-lenso-glass-optics", "");
  canvas.setAttribute("aria-hidden", "true");
  canvas.inert = true;
  const path = tiles
    .map(({ params }, i) => {
      const { x, y } = offsets[i]!,
        w = boxes[i]!.width,
        h = boxes[i]!.height,
        r = params.radius / density;
      const arc = `a${r} ${r} 0 0 1`;
      return [
        `M${x + r} ${y} h${w - 2 * r}`,
        `${arc} ${r} ${r}`,
        `v${h - 2 * r}`,
        `${arc} ${-r} ${r}`,
        `h${2 * r - w}`,
        `${arc} ${-r} ${-r}`,
        `v${2 * r - h}`,
        `${arc} ${r} ${-r} Z`,
      ].join(" ");
    })
    .join("");
  Object.assign(canvas.style, {
    left: left - boxes[0]!.left + "px",
    top: top - boxes[0]!.top + "px",
    width: width / density + "px",
    height: height / density + "px",
    right: "auto",
    bottom: "auto",
    borderRadius: "0",
    clipPath: 'path("' + path + '")',
  });
  if (!canvas.style.clipPath) return;
  const reserve = reservePixels(first.ownerDocument);
  if (!reserve(width * height)) return;
  canvas.width = width;
  canvas.height = height;
  let disposed = false;
  const locations = new Map(
    tiles.map((t, i) => [t.output, { x: offsets[i]!.x * density, y: offsets[i]!.y * density }]),
  );
  // The shared image owns the latest pixels until a split or partial
  // redraw. Avoid copying them to every hidden canvas on each frame.
  let sharedOnly = false;
  function restore() {
    if (!sharedOnly) return;
    for (const [image, at] of locations) {
      const context = image.getContext("2d")!;
      context.globalCompositeOperation = "copy";
      context.drawImage(
        canvas,
        at.x,
        at.y,
        image.width,
        image.height,
        0,
        0,
        image.width,
        image.height,
      );
    }
    sharedOnly = false;
  }
  first.insertBefore(canvas, tiles[0]!.output.nextSibling);
  for (const t of tiles) t.output.style.visibility = "hidden";
  return {
    canvas,
    includes: (output) => locations.has(output),
    // An independently transformed lens may keep moving outside the
    // shared faces. Unchanged members have already passed the box check.
    outside({ element, output }, reads) {
      if (locations.has(output) || canvas.parentElement !== first) return false;
      const css = reads.style(element);
      if (css.transform === "none" && css.translate === "none") return false;
      const rect = reads.box(element);
      const guard = guarded(rect, density);
      return (
        containedForeground(element, output, rect, canvas) &&
        !tiles.some((t) => intersects(reads.box(t.element), guard))
      );
    },
    matches(next, positions, scale) {
      return (
        canvas.parentElement === first &&
        density === scale &&
        next.length === tiles.length &&
        next.every((t, i) => {
          const old = tiles[i]!,
            at = positions[i]!,
            offset = offsets[i]!;
          return (
            t.output === old.output &&
            at.x === offset.x &&
            at.y === offset.y &&
            t.params.width === old.params.width &&
            t.params.height === old.params.height &&
            t.params.radius === old.params.radius
          );
        })
      );
    },
    restore,
    direct(stage, all) {
      if (stage.backend === "canvas2d") return false;
      // Shared lenses occupy their final positions. Put independent lenses
      // in a separate row below the image, beyond its clamp gutter.
      const positions: Presentation["positions"] = new Map();
      let row = 0,
        tall = 0;
      const pad = devicePixelRatio > density ? 1 : 0;
      for (const t of all) {
        const at = locations.get(t.output);
        if (at) {
          if (Math.max(t.params.width, t.params.height) + 2 * pad > stage.maximum) return false;
          positions.set(t, { ...at, pad });
        } else {
          positions.set(t, { x: row, y: height + pad, pad: 0 });
          row += t.params.width;
          tall = Math.max(tall, t.params.height);
        }
      }
      const w = Math.max(width, row),
        h = height + (row ? tall + pad : 0);
      if (w > stage.maximum || h > stage.maximum || w * h > maxPixels) return false;
      stage.draw(all, w, h, {
        positions,
        copy(source) {
          pen.globalCompositeOperation = "copy";
          pen.drawImage(source, 0, 0, width, height, 0, 0, width, height);
          pen.globalCompositeOperation = "source-over";
          sharedOnly = true;
          for (const t of all) {
            const at = positions.get(t)!;
            if (at.y >= height) t.present(source, at.x, at.y);
            else t.commit();
          }
        },
      });
      return true;
    },
    paint() {
      pen.clearRect(0, 0, width, height);
      for (let i = 0; i < tiles.length; i++) {
        const image = tiles[i]!.output;
        const x = offsets[i]!.x * density,
          y = offsets[i]!.y * density;
        const { width: w, height: h } = image;
        pen.drawImage(image, x, y);
        // Reproduce the edge clamping of a separately scaled canvas at 3x.
        if (devicePixelRatio > density) {
          if (y > 0) pen.drawImage(image, 0, 0, w, 1, x, y - 1, w, 1);
          if (x > 0) pen.drawImage(image, 0, 0, 1, h, x - 1, y, 1, h);
          if (y + h < height) pen.drawImage(image, 0, h - 1, w, 1, x, y + h, w, 1);
          if (x + w < width) pen.drawImage(image, w - 1, 0, 1, h, x + w, y, 1, h);
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      restore();
      canvas.remove();
      for (const t of tiles) t.output.style.visibility = "";
      reserve(0);
    },
  };
}
