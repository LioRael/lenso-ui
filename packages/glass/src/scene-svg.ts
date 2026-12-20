// Complex SVG needs the browser's own paint servers and text layout.
// Keep ordinary icon paths synchronous in the canvas painter.
import type { BackdropReads } from "./backdrop-scheduler.js";
import { dimensions, offset } from "./scene-css.js";
import { loadImage } from "./scene-media.js";

// Standalone SVG images cannot fetch their nested resources. Freeze readable
// files once per decoded source, retaining the original SVG placement rules.
const embedded = new WeakMap<HTMLImageElement, string>();
function embedImage(from: Element, href: string, refresh: () => void) {
  if (href.length <= 1048576 && /^data:image\/(png|jpeg|webp|avif|gif);base64,/i.test(href))
    return href;
  let url: URL;
  try {
    url = new URL(href, from.baseURI);
  } catch {
    return;
  }
  if (!["https:", "http:", "data:", "blob:"].includes(url.protocol)) return;
  const image = loadImage(from, "svg", url.href, refresh);
  if (!image) return;
  const cached = embedded.get(image);
  if (cached) return cached;
  const canvas = from.ownerDocument.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = image.naturalWidth,
    h = image.naturalHeight;
  // Bound the scratch plane and adapt noisy photos to the XML budget.
  let scale = Math.min(1, 4096 / Math.max(w, h), Math.sqrt(1048576 / (w * h)));
  try {
    for (let i = 0; i < 3; i++) {
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL();
      if (!data.startsWith("data:image/png")) return;
      if (data.length <= 900000) {
        embedded.set(image, data);
        return data;
      }
      scale *= Math.sqrt(750000 / data.length);
    }
  } catch {
    // An unreadable canvas must never reach the shared scene.
    return;
  }
}

interface Frame {
  xml: string;
  previous?: HTMLImageElement;
  image: HTMLImageElement;
  waiting: Set<() => void>;
}
const frames = new WeakMap<SVGSVGElement, Frame>();
// A read batch can contain several lenses over the same chart. Freeze
// its computed styles and serialize once per matching layout and density.
interface Snapshot {
  frame: Frame;
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  cost: number;
  sprites: Set<SVGSVGElement | SVGAnimationElement>;
}
const snapshots = new WeakMap<BackdropReads, WeakMap<SVGSVGElement, Snapshot>>();

const properties = [
  "color",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stop-color",
  "stop-opacity",
  "flood-color",
  "flood-opacity",
  "opacity",
  "visibility",
  "display",
  "clip-path",
  "clip-rule",
  "mask-image",
  "filter",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "letter-spacing",
  "dominant-baseline",
  "paint-order",
  "vector-effect",
];

// CSS transforms (including transform-origin and individual properties)
// and SVG transforms all contribute to the same local matrix.
function localTransform(target: SVGElement) {
  const parent = target.parentElement;
  if (!("getScreenCTM" in target) || !parent || !("getScreenCTM" in parent)) return;
  const world = (target as SVGGraphicsElement).getScreenCTM();
  const base = (parent as unknown as SVGGraphicsElement).getScreenCTM();
  if (!world || !base) return;
  const m = DOMMatrixReadOnly.fromMatrix(base).inverse().multiply(world);
  if (!Number.isFinite(m.a)) return;
  return "matrix(" + [m.a, m.b, m.c, m.d, m.e, m.f].join(" ") + ")";
}

export function svgPathData(node: Element, css: CSSStyleDeclaration) {
  const value = css.getPropertyValue("d");
  if (value === "none") return "";
  return /^path\(["'](.*)["']\)$/.exec(value)?.[1] ?? node.getAttribute("d") ?? "";
}

export function paintSVGPath(
  pen: CanvasRenderingContext2D,
  node: SVGGeometryElement,
  css: CSSStyleDeclaration,
  path: Path2D,
  matrix: DOMMatrixReadOnly,
) {
  const alpha = pen.globalAlpha;
  function fill() {
    if (css.fill === "none") return;
    pen.save();
    pen.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    pen.fillStyle = css.fill;
    pen.globalAlpha = alpha * Number(css.fillOpacity);
    pen.fill(path, css.fillRule === "evenodd" ? "evenodd" : "nonzero");
    pen.restore();
  }
  function stroke() {
    if (css.stroke === "none") return;
    // SVG stroke percentages refer to the normalized viewport diagonal.
    // pathLength calibrates dash distances, but not the stroke thickness.
    let extent = 0;
    const viewport = node.ownerSVGElement;
    if (viewport && (css.strokeWidth + css.strokeDasharray + css.strokeDashoffset).includes("%")) {
      const box = viewport.viewBox.animVal;
      extent =
        Math.hypot(box.width || viewport.clientWidth, box.height || viewport.clientHeight) /
        Math.SQRT2;
    }
    const width = offset(css.strokeWidth, extent);
    if (!(width > 0)) return;
    pen.save();
    let outline = path;
    if (css.vectorEffect === "non-scaling-stroke") {
      outline = new Path2D();
      outline.addPath(path, matrix);
    } else pen.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    pen.strokeStyle = css.stroke;
    pen.globalAlpha = alpha * Number(css.strokeOpacity);
    pen.lineWidth = width;
    pen.lineCap = css.strokeLinecap as CanvasLineCap;
    pen.lineJoin = css.strokeLinejoin as CanvasLineJoin;
    pen.miterLimit = Number(css.strokeMiterlimit);
    if (css.strokeDasharray !== "none") {
      const length = node.pathLength?.animVal;
      const scale = length && length > 0 ? node.getTotalLength() / length : 1;
      const dash = dimensions(css.strokeDasharray.replaceAll(",", " ")).map(
        (v) => offset(v, extent) * scale,
      );
      pen.setLineDash(dash);
      pen.lineDashOffset = offset(css.strokeDashoffset, extent) * scale;
    }
    pen.stroke(outline);
    pen.restore();
  }
  if (css.paintOrder.startsWith("stroke") || css.paintOrder.startsWith("markers stroke")) {
    stroke();
    fill();
  } else {
    fill();
    stroke();
  }
}

const geometry = new Map([
  ["rect", ["x", "y", "width", "height", "rx", "ry"]],
  ["circle", ["cx", "cy", "r"]],
  ["ellipse", ["cx", "cy", "rx", "ry"]],
  ["use", ["x", "y", "width", "height"]],
]);

function freezeGeometry(from: SVGElement, to: SVGElement, css: CSSStyleDeclaration) {
  if (from.localName === "path") {
    to.setAttribute("d", svgPathData(from, css));
    to.style.removeProperty("d");
  }
  for (const name of geometry.get(from.localName) ?? []) {
    const value = css.getPropertyValue(name);
    if (!value || value === "auto") continue;
    if (!from.hasAttribute(name) && value === "0px") continue;
    to.setAttribute(name, value);
    to.style.removeProperty(name);
  }
  if (
    from.localName === "svg" ||
    from.localName === "foreignObject" ||
    (css.transform === "none" &&
      css.translate === "none" &&
      css.rotate === "none" &&
      css.scale === "none")
  )
    return;
  const transform = localTransform(from);
  if (!transform) return;
  to.setAttribute("transform", transform);
  for (const name of ["transform", "transform-origin", "translate", "scale", "rotate"])
    to.style.removeProperty(name);
}

// SMIL is absent from document.getAnimations(), and a paused SVG can
// seek without a DOM mutation. Observe the result, not the ticking clock.
const lengths = new Set([
  "x",
  "y",
  "width",
  "height",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x1",
  "x2",
  "y1",
  "y2",
  "fx",
  "fy",
  "fr",
  "offset",
]);
export function svgAnimationValue(animation: SVGAnimationElement): string | undefined {
  const target = animation.targetElement;
  if (!target) return;
  const name = animation.getAttribute("attributeName");
  if (name === "transform" || animation.localName === "animateMotion") {
    return localTransform(target);
  }
  if (!name) return;
  if (name === "viewBox" && "viewBox" in target) {
    const box = (target as SVGSVGElement).viewBox.animVal;
    if (box.width && box.height) return [box.x, box.y, box.width, box.height].join(" ");
    return "";
  }
  if (name === "points" && "animatedPoints" in target) {
    const points = (target as SVGPolygonElement).animatedPoints;
    if (points.length > 65536) return;
    return Array.from(points, (p) => p.x + "," + p.y).join(" ");
  }
  if (lengths.has(name)) {
    const attr = (target as unknown as Record<string, SVGAnimatedLength | SVGAnimatedNumber>)[name];
    const value = attr?.animVal;
    if (typeof value === "number") return String(value);
    if (value?.valueAsString) return value.valueAsString;
  }
  if (properties.includes(name) || name === "d")
    return getComputedStyle(target).getPropertyValue(name);
}

// Avoid repeating an entire computed stylesheet on every chart mark.
// Only omit inherited values if the same parent survives in the copy.
// Presentation attributes and local declarations still need an explicit
// override when a page stylesheet wins the cascade.
const inheritedPaint = new Set([
  "color",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "visibility",
  "clip-rule",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "text-anchor",
  "letter-spacing",
  "paint-order",
]);
const initialPaint = new Map([
  ["opacity", "1"],
  ["clip-path", "none"],
  ["mask-image", "none"],
  ["filter", "none"],
  ["vector-effect", "none"],
  ["flood-opacity", "1"],
  ["stop-opacity", "1"],
  ["stop-color", "rgb(0, 0, 0)"],
  ["flood-color", "rgb(0, 0, 0)"],
]);

// Each clipped or masked box needs its own decode cache. Two differently sized
// consumers of the same definition must not evict each other's frames.
const surfaces = new WeakMap<Element, Map<string, SVGSVGElement>>();

export function svgSurface(owner: Element, value: string, slot: string, mode?: string) {
  const doc = owner.ownerDocument;
  const url = /^url\(["']?([^"')]+)["']?\)$/.exec(value)?.[1];
  if (!url) return;
  const page = doc.URL.split("#")[0]!;
  const id = url.startsWith(page + "#") ? url.slice(page.length) : url;
  const scope = owner.getRootNode() as Document | ShadowRoot;
  if (!id.startsWith("#")) return;
  const target = scope.getElementById?.(id.slice(1));
  if (target?.localName !== (mode === undefined ? "clipPath" : "mask")) return;
  let layers = surfaces.get(owner);
  if (!layers) surfaces.set(owner, (layers = new Map()));
  let svg = layers.get(slot);
  if (!svg) {
    svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
    layers.set(slot, svg);
  }
  return { svg, scope, id, mode, target };
}

export function paintSVG(
  pen: CanvasRenderingContext2D,
  node: SVGSVGElement,
  reads: BackdropReads,
  density: number,
  refresh: () => void,
  budget: number,
  track?: (sprite: SVGSVGElement | SVGAnimationElement) => void,
  rect = reads.box(node),
  surface?: ReturnType<typeof svgSurface>,
  paintHTML?: (host: SVGForeignObjectElement, box: DOMRect) => string | undefined,
) {
  if (!rect.width || !rect.height) return 0;
  const width = Math.ceil(rect.width * density),
    height = Math.ceil(rect.height * density);
  if (width * height > 4194304 || width > 8192 || height > 8192) return;
  function draw({ frame, cost, sprites }: Snapshot) {
    if (cost > budget) return;
    for (const sprite of sprites) track?.(sprite);
    let ready = frame.image;
    if (!ready.complete) {
      frame.waiting.add(refresh);
      if (!frame.previous) return;
      ready = frame.previous;
    }
    if (!ready.naturalWidth) return;
    pen.drawImage(ready, rect.x, rect.y, rect.width, rect.height);
    return cost;
  }
  let batch = snapshots.get(reads);
  if (!batch) snapshots.set(reads, (batch = new WeakMap()));
  const cached = batch.get(node);
  if (
    cached &&
    cached.width === width &&
    cached.height === height &&
    cached.cssWidth === rect.width &&
    cached.cssHeight === rect.height
  )
    return draw(cached);
  const sprites = new Set<SVGSVGElement | SVGAnimationElement>();
  const scope = surface?.scope ?? node.getRootNode();
  if (!("getElementById" in scope)) return;
  const root = scope as Document | ShadowRoot;
  const page = node.ownerDocument.URL.split("#")[0]!;
  const templates = new Set<Element>();
  const pairs = new Map<Element, SVGElement>();
  const defs = node.ownerDocument.createElementNS(node.namespaceURI!, "defs");
  function collect(source: SVGElement) {
    const nodes = source.getElementsByTagName("*");
    if (
      nodes.length + pairs.size > budget ||
      source.matches("foreignObject,script,iframe,animate,animateTransform,set") ||
      source.querySelector("script,iframe")
    )
      return;
    if (source.querySelector("foreignObject")) {
      if (!paintHTML || source !== node) return;
      // Never clone live HTML (custom elements, media, etc.) into the
      // decoder document. Preserve each HTML island's SVG paint position.
      const copy = source.cloneNode(false) as SVGElement;
      pairs.set(source, copy);
      const queue = [source];
      for (const parent of queue) {
        const container = pairs.get(parent)!;
        for (const child of parent.childNodes) {
          if (child.nodeType !== Node.ELEMENT_NODE) {
            container.append(child.cloneNode(false));
            continue;
          }
          const element = child as SVGElement;
          if (element.namespaceURI !== node.namespaceURI) return;
          const html = element.localName === "foreignObject";
          const clone = html
            ? node.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "image")
            : (element.cloneNode(false) as SVGElement);
          if (!html) queue.push(element);
          pairs.set(element, clone);
          container.append(clone);
        }
      }
      return copy;
    }
    const copy = source.cloneNode(true) as SVGElement;
    pairs.set(source, copy);
    const children = copy.getElementsByTagName("*");
    for (let i = 0; i < nodes.length; i++) pairs.set(nodes[i]!, children[i]! as SVGElement);
    return copy;
  }
  const copy = surface ? (node.cloneNode(false) as SVGSVGElement) : collect(node);
  if (!copy) return;
  // A sprite often lives outside the sampled stack. Import only the
  // referenced definitions in this document or shadow tree, never a URL.
  function reference(id: string, instance = false) {
    if (!id.startsWith("#") || id.length < 2) return false;
    const target: Element | null = root.getElementById(id.slice(1));
    // Missing fragments are valid in a standalone SVG. The decoder will
    // paint the declared fallback color or leave the shape transparent.
    if (!target) return true;
    if (!(target instanceof node.ownerDocument.defaultView!.SVGElement)) return false;
    if (instance) templates.add(target);
    if (pairs.has(target)) return true;
    const sprite = target.ownerSVGElement;
    if (!sprite || target.contains(node)) return false;
    const definition = collect(target);
    if (!definition) return false;
    defs.append(definition);
    sprites.add(sprite);
    return true;
  }
  if (surface) {
    if (!reference(surface.id)) return;
    const face = node.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "rect");
    face.setAttribute("width", String(rect.width));
    face.setAttribute("height", String(rect.height));
    const property = surface.mode === undefined ? "clip-path" : "mask";
    face.style.setProperty(property, 'url("' + surface.id + '")');
    if (!face.style.getPropertyValue(property)) return;
    if (surface.mode !== undefined) {
      const mode =
        surface.mode === "match-source"
          ? reads.style(surface.target).getPropertyValue("mask-type")
          : surface.mode;
      if (mode) pairs.get(surface.target)?.style.setProperty("mask-type", mode);
    }
    copy.append(face);
  }
  // Map iteration includes newly discovered nested references.
  for (const use of node.querySelectorAll("use"))
    if (pairs.has(use) && !reference(use.href.baseVal, true)) return;
  let pending = false;
  const animations: SVGAnimationElement[] = [];
  let bytes = 0;
  for (const [from, to] of pairs) {
    if ("targetElement" in from && "getStartTime" in from) {
      // The decoder has its own timeline. Remove playback instructions
      // and freeze their targets after all paint and references are copied.
      animations.push(from as SVGAnimationElement);
      sprites.add(from as SVGAnimationElement);
      to.remove();
      continue;
    }
    if (from.localName === "foreignObject") {
      const host = from as SVGForeignObjectElement;
      const style = reads.style(host);
      if (style.display === "none") {
        to.remove();
        continue;
      }
      const box = host.getBBox();
      if (!box.width || !box.height) {
        to.remove();
        continue;
      }
      const data = paintHTML?.(host, box);
      if (!data) return;
      bytes += data.length;
      if (bytes > 1048576) return;
      if (host.id) to.id = host.id;
      // WebKit reports a local zero origin for foreignObject.getBBox().
      // Its computed x and y retain the actual offset in the SVG viewport.
      for (const key of ["x", "y"] as const)
        to.setAttribute(key, style.getPropertyValue(key) || String(host[key].baseVal.value));
      to.setAttribute("width", String(box.width));
      to.setAttribute("height", String(box.height));
      const transform = host.getAttribute("transform");
      if (transform) to.setAttribute("transform", transform);
      else if (style.transform !== "none") {
        to.style.transform = style.transform;
        to.style.transformOrigin = style.transformOrigin;
        to.style.transformBox = style.transformBox;
      }
      to.setAttribute("href", data);
      to.setAttribute("preserveAspectRatio", "none");
    }
    const href =
      from.getAttribute("href") ?? from.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (
      href &&
      (from.localName === "image" || (from.localName === "feImage" && !href.startsWith("#")))
    ) {
      const data = embedImage(from, href, refresh);
      if (!data) {
        pending = true;
        continue;
      }
      bytes += data.length;
      if (bytes > 1048576) return;
      to.removeAttributeNS("http://www.w3.org/1999/xlink", "href");
      to.setAttribute("href", data);
      // A smaller bitmap must not move the edges of an auto-sized image.
      // WebKit can report zero computed width even with a nonzero SVG box.
      if (from.localName === "image" && !from.closest("defs,pattern,mask,symbol")) {
        const box = (from as SVGImageElement).getBBox();
        if (box.width && box.height) {
          to.style.width = box.width + "px";
          to.style.height = box.height + "px";
          to.style.setProperty("x", box.x + "px");
          to.style.setProperty("y", box.y + "px");
        }
      }
    } else if (href && !reference(href, from.localName === "use")) return;
    const css = reads.style(from);
    freezeGeometry(from as SVGElement, to, css);
    // A referenced shape inherits paint from each use instance. Baking
    // the default black fill into the definition would override all uses.
    const inherited =
      templates.has(from) && from.parentElement ? reads.style(from.parentElement) : undefined;
    if (inherited) for (const child of from.children) templates.add(child);
    // Style rules outside the SVG are absent in a standalone image. Freeze
    // computed paint, including inherited currentColor and CSS variables.
    const parent = from.parentElement;
    const copyParent = parent && pairs.get(parent);
    const parentStyle =
      parent && copyParent && to.parentNode === copyParent && !inherited
        ? reads.style(parent)
        : undefined;
    for (const name of properties) {
      let value = css.getPropertyValue(name);
      if (
        inherited &&
        (name === "fill" || name === "stroke" || name === "color" || name === "stroke-width") &&
        !from.hasAttribute(name) &&
        !to.style.getPropertyValue(name) &&
        inherited.getPropertyValue(name) === value
      )
        continue;
      if (inherited && from.getAttribute(name)?.toLowerCase() === "currentcolor") continue;
      if (!value) continue;
      if (
        parentStyle &&
        !from.hasAttribute(name) &&
        !to.style.getPropertyValue(name) &&
        (initialPaint.get(name) === value ||
          (inheritedPaint.has(name) && parentStyle.getPropertyValue(name) === value))
      )
        continue;
      if (value.includes("url(")) {
        value = value.replaceAll(page + "#", "#");
        if (/url\((?!["']?#)/.test(value)) return;
        for (const match of value.matchAll(/url\(["']?(#[^"')]+)["']?\)/g))
          if (!reference(match[1]!)) return;
      }
      to.style.setProperty(name, value);
    }
  }
  if (pending) return;
  for (const animation of animations) {
    const target = animation.targetElement;
    if (!target) continue;
    const dest = pairs.get(target);
    if (!dest) continue;
    const value = svgAnimationValue(animation);
    if (value === undefined) return;
    const name =
      animation.localName === "animateMotion"
        ? "transform"
        : animation.getAttribute("attributeName")!;
    if (name === "viewBox" && !value) {
      dest.removeAttribute(name);
    } else if (name === "transform") {
      dest.style.removeProperty(name);
      dest.setAttribute(name, value);
    } else if (name === "d") {
      if (!value) return;
      dest.style.setProperty("d", value);
    } else if (!properties.includes(name)) {
      dest.setAttribute(name, value);
      dest.style.removeProperty(name);
    }
  }
  if (defs.childElementCount) copy.prepend(defs);
  for (const sheet of copy.querySelectorAll("style")) sheet.remove();
  if (!copy.hasAttribute("viewBox"))
    copy.setAttribute("viewBox", "0 0 " + rect.width + " " + rect.height);
  copy.style.width = width + "px";
  copy.style.height = height + "px";
  copy.style.transform = "none";
  copy.style.translate = copy.style.rotate = copy.style.scale = "none";
  copy.setAttribute("width", String(width));
  copy.setAttribute("height", String(height));
  const xml = new XMLSerializer().serializeToString(copy);
  if (xml.length > 1048576) return;
  let frame = frames.get(node);
  // Keep a single decode in flight. A changing chart must still present
  // its last complete frame while the next sample is being decoded.
  if (frame?.xml !== xml && (!frame || frame.image.complete)) {
    const previous =
      frame?.image.naturalWidth === width && frame.image.naturalHeight === height
        ? frame.image
        : undefined;
    const image = new Image();
    const waiting = new Set<() => void>();
    frame = { xml, image, waiting, previous };
    frames.set(node, frame);
    const current = frame;
    image.onload = image.onerror = () => {
      current.previous = undefined;
      for (const update of waiting) update();
      waiting.clear();
    };
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  }
  const snapshot = {
    frame,
    cost: surface ? pairs.size : pairs.size - 1,
    width,
    height,
    cssWidth: rect.width,
    cssHeight: rect.height,
    sprites,
  };
  batch.set(node, snapshot);
  return draw(snapshot);
}
