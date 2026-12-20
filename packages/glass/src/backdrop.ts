// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Modified: StyleX copy layers, bounded Apple input and shared observation/reads.
import * as stylex from "@stylexjs/stylex";
import { glassStyles } from "@lenso/tokens/glass";
import {
  BackdropReads,
  type BackdropChange,
  isBackdropTextField,
  observeBackdrop,
  type TextField,
  type TextSnapshot,
} from "./backdrop-scheduler.js";
import { coversLens } from "./scene-coverage.js";
import { anchoredScene, owners } from "./scene-owner.js";
import { surfaceBezel } from "./optical-fields.js";
import { mirrorBackdropCanvas } from "./backdrop-canvas.js";
import { mirrorBackdropVideo } from "./backdrop-video.js";
import type { SharedBackdropRegistration } from "./gpu-backdrop.js";
import { watchNativeBackdropCandidate } from "./native-backdrop-candidate.js";

// After the trigger has loaded the optional renderer, bind the popup in
// the same paint. Even a cached dynamic import can miss its first frame.
let bindTexture: typeof import("./marked-texture.js").attachMarkedTexture | undefined;
const MARK = "data-lenso-backdrop";

const copyVisibility = new Map<
  HTMLElement,
  { listeners: Set<(active: boolean) => void>; visible?: boolean }
>();
let visibilityObserver: IntersectionObserver | undefined;
export function watchCopy(element: HTMLElement, update: (active: boolean) => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    update(true);
    return () => undefined;
  }
  // A partially scrolled scene still needs the complete set of siblings
  // to prove paint order. Otherwise one offscreen lens forces every visible
  // lens into a separate canvas. Keep independent visibility for overflow.
  const root = element.parentElement;
  if (
    !root ||
    !element.hasAttribute("data-lenso-glass-surface") ||
    !anchoredScene(element) ||
    !root.querySelector(":scope > [data-lenso-glass-surface] ~ [data-lenso-glass-surface]")
  )
    return watchVisibility(element, update);

  let nearLens = false,
    nearRoot = false,
    previous: boolean | undefined;
  const sync = () => {
    const visible = nearLens || nearRoot;
    if (visible === previous) return;
    previous = visible;
    update(visible);
  };
  const stopRoot = watchVisibility(root, (visible) => {
    nearRoot = visible;
    sync();
  });
  const stopLens = watchVisibility(element, (visible) => {
    nearLens = visible;
    sync();
  });
  return () => {
    stopLens();
    stopRoot();
  };
}

function watchVisibility(element: HTMLElement, update: (active: boolean) => void) {
  visibilityObserver ??= new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const state = copyVisibility.get(entry.target as HTMLElement);
        if (!state) continue;
        state.visible = entry.isIntersecting;
        for (const listener of state.listeners) listener(entry.isIntersecting);
      }
    },
    { rootMargin: "128px" },
  );
  let state = copyVisibility.get(element);
  if (!state) {
    copyVisibility.set(element, (state = { listeners: new Set() }));
    visibilityObserver.observe(element);
  }
  state.listeners.add(update);
  if (state.visible !== undefined) update(state.visible);
  return () => {
    state.listeners.delete(update);
    if (state.listeners.size) return;
    visibilityObserver?.unobserve(element);
    copyVisibility.delete(element);
    if (!copyVisibility.size) {
      visibilityObserver?.disconnect();
      visibilityObserver = undefined;
    }
  };
}

// The part of an element that can be seen, cut down by every ancestor that
// clips its overflow (a large image inside a small scroller shows only the scroller).
export function visibleBox(element: HTMLElement, reads?: BackdropReads): DOMRect {
  let { left, top, right, bottom } = reads?.box(element) ?? element.getBoundingClientRect();
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const style = reads?.style(node) ?? getComputedStyle(node);
    if (!/hidden|clip|auto|scroll/.test(`${style.overflow} ${style.overflowX} ${style.overflowY}`))
      continue;
    const clip = reads?.box(node) ?? node.getBoundingClientRect();
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

// The paired canvas and its direct foreground share every ancestor clip.
// Keep sampling the whole texture when a scroller clips both together.
// Portalled panels and unrelated sources still need visible coverage.
export function samplingBox(source: HTMLElement, element: HTMLElement, reads?: BackdropReads) {
  if (
    source instanceof HTMLCanvasElement &&
    source.nextElementSibling === element.parentElement &&
    owners.get(source)?.foreground === element.parentElement
  )
    return reads?.box(source) ?? source.getBoundingClientRect();
  return visibleBox(source, reads);
}

/** The marked content behind the glass: the closest one whose visible part it overlaps. */
export function findBackdrop(
  element: HTMLElement,
  from = element.parentElement,
  mediaOnly = false,
): HTMLElement | null {
  const ordinary = element.hasAttribute("data-lenso-live-glass");
  if ((ordinary || element.hasAttribute("data-lenso-glass-surface")) && markedSources?.length === 0)
    return null;
  const box = element.getBoundingClientRect();
  const behind = (candidate: HTMLElement) => {
    if (candidate.contains(element) || element.contains(candidate)) return false;
    const other = samplingBox(candidate, element);
    if (ordinary) return coversLens(other, element, box);
    return (
      other.left < box.right &&
      other.right > box.left &&
      other.top < box.bottom &&
      other.bottom > box.top
    );
  };
  for (let node = from; node; node = node.parentElement) {
    // Live page surfaces cannot be reconstructed by copying their translucent paint.
    if (node.getAttribute(MARK) === "live") return null;
    const scope = node;
    const bodyMedia = scope === document.body && !ordinary;
    if (bodyMedia && !element.hasAttribute("data-lenso-glass-surface")) break;
    const candidates = markedSources ?? scope.querySelectorAll<HTMLElement>(`[${MARK}]`);
    for (const candidate of candidates) {
      if (mediaOnly && !candidate.matches("canvas,video,img") && !candidate.querySelector("video"))
        continue;
      if (bodyMedia && !candidate.matches("canvas,video")) continue;
      if (scope.contains(candidate) && candidate.getAttribute(MARK) !== "live" && behind(candidate))
        return candidate;
    }
    if (scope === document.body || scope.hasAttribute("data-lenso-glass-scope")) break;
  }
  return null;
}

// Marker changes can arrive after hydration. All nearby ordinary glasses share one observer.
const markedListeners = new Set<() => void>();
let marks: MutationObserver | undefined;
let markedSources: HTMLElement[] | undefined;
let markFrame = 0;
let marksChanged = false;

function queueBackdropDiscovery() {
  if (markFrame) return;
  markFrame = requestAnimationFrame(() => {
    markFrame = 0;
    if (marksChanged) {
      markedSources = [...document.querySelectorAll<HTMLElement>(`[${MARK}]`)];
      marksChanged = false;
    }
    for (const listener of markedListeners) listener();
  });
}

export function watchBackdropMarks(update: () => void): () => void {
  markedListeners.add(update);
  if (!marks) {
    markedSources = [...document.querySelectorAll<HTMLElement>(`[${MARK}]`)];
    const marked = (node: Node) =>
      node instanceof Element && (node.hasAttribute(MARK) || !!node.querySelector(`[${MARK}]`));
    marks = new MutationObserver((records) => {
      if (
        records.some(
          (r) => r.type === "attributes" || [...r.addedNodes, ...r.removedNodes].some(marked),
        )
      ) {
        marksChanged = true;
        queueBackdropDiscovery();
      }
    });
    marks.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [MARK, "data-lenso-backend", "data-lenso-layers", "data-lenso-glass-scope"],
    });
    document.addEventListener("scroll", queueBackdropDiscovery, { capture: true, passive: true });
    window.addEventListener("resize", queueBackdropDiscovery);
  }
  update();
  return () => {
    markedListeners.delete(update);
    if (markedListeners.size) return;
    marks?.disconnect();
    marks = undefined;
    markedSources = undefined;
    marksChanged = false;
    document.removeEventListener("scroll", queueBackdropDiscovery, true);
    window.removeEventListener("resize", queueBackdropDiscovery);
    cancelAnimationFrame(markFrame);
    markFrame = 0;
  };
}

// A marked scene may contain whole applications. Only replay bounded, inert paint.
function canReplayRim(source: HTMLElement) {
  const nodes = source.ownerDocument.createTreeWalker(source, NodeFilter.SHOW_ELEMENT);
  let count = 0;
  do {
    const element = nodes.currentNode as Element;
    if (
      ++count > 256 ||
      element.localName.includes("-") ||
      element.shadowRoot ||
      element.matches(
        "script, style, link, iframe, object, embed, audio, canvas, input, select, textarea, [is], [contenteditable]",
      ) ||
      [...element.attributes].some((attribute) => attribute.name.startsWith("on"))
    )
      return false;
  } while (nodes.nextNode());
  return true;
}

// A copy never animates on its own (it follows the original instead), and its
// root is placed by the layer rather than where the original sits.
const STILL = /^(transition|animation|view-transition)/;
const PLACED: Record<string, string> = {
  position: "absolute",
  top: "0px",
  left: "0px",
  right: "auto",
  bottom: "auto",
  "margin-top": "0px",
  "margin-right": "0px",
  "margin-bottom": "0px",
  "margin-left": "0px",
  transform: "none",
  translate: "none",
  scale: "none",
  rotate: "none",
};

interface Copy {
  root: HTMLElement;
  /** Each element of the original, with its copy. */
  pairs: Map<Element, HTMLElement>;
  /** Each text node of the original, with its copy. */
  texts: Map<Text, Text>;
  sizes: Map<Element, { width: number; height: number }>;
  fields: [TextField, TextField][];
  media: [HTMLVideoElement | HTMLCanvasElement, HTMLCanvasElement][];
}

const scrolledFields = new WeakSet<TextField>();

function syncText(target: TextField, state: TextSnapshot): void {
  if (target.value !== state.value) target.value = state.value;
  if (state.left || state.top) {
    target.scrollTo(state.left, state.top);
    scrolledFields.add(target);
  } else if (scrolledFields.delete(target)) {
    target.scrollTo(0, 0);
  }
}

// In one scheduler flush, copies with the same inline declarations receive the
// same computed writes. Root placement and descendant styles have different rules.
const rootWrites = new WeakMap<Map<string, string>, Map<string, string>>();
const childWrites = new WeakMap<Map<string, string>, Map<string, string>>();

// WebKit can serialize logical and physical corners as shorthands that its
// parser drops on reassignment. Preserve the individual declarations and order.
function serializeDeclarations(style: CSSStyleDeclaration): string {
  let text = "";
  for (let index = 0; index < style.length; index++) {
    const name = style.item(index);
    const property = name.startsWith("--") ? CSS.escape(name) : name;
    const priority = style.getPropertyPriority(name);
    text += `${property}: ${style.getPropertyValue(name)}${priority ? " !important" : ""};`;
  }
  return text;
}

// Writes an element's computed style onto its copy: every property, or only
// the named ones.
function inline(
  original: Element,
  copy: HTMLElement,
  root: boolean,
  reads: BackdropReads,
  names?: ReadonlySet<string>,
  parentValues?: ReadonlyMap<string, string>,
): () => void {
  const values = names ? reads.animationValues(original, names) : reads.values(original);
  const size = root ? reads.size(original as HTMLElement) : undefined;
  const cache = root ? rootWrites : childWrites;
  let writes: Map<string, string> | undefined;
  // A custom element can run author code on each style attribute change.
  if (
    !names &&
    reads.sharedSource &&
    !original.localName.includes("-") &&
    !original.hasAttribute("is")
  ) {
    writes = cache.get(values);
    if (!writes) cache.set(values, (writes = new Map()));
  }
  return () => {
    const before = writes ? (copy.getAttribute("style") ?? "") : "";
    const after = writes?.get(before);
    if (after !== undefined) {
      if (before !== after) copy.setAttribute("style", after);
      return;
    }
    for (const [name, value] of values) {
      if (STILL.test(name) || (root && (name in PLACED || name === "width" || name === "height")))
        continue;
      const current = copy.style.getPropertyValue(name);
      if (current === value) continue;
      const inherit =
        (name === "opacity" || name === "background-color") && parentValues?.get(name) === value;
      const next = inherit ? "inherit" : value;
      if (current !== next)
        copy.style.setProperty(name, next, names ? copy.style.getPropertyPriority(name) : "");
    }
    if (size) {
      for (const [name, value] of Object.entries(PLACED))
        if (copy.style.getPropertyValue(name) !== value) copy.style.setProperty(name, value);
      if (copy.style.width !== `${size.width}px`) copy.style.width = `${size.width}px`;
      if (copy.style.height !== `${size.height}px`) copy.style.height = `${size.height}px`;
    }
    if (writes) {
      const after = copy.getAttribute("style") ?? "";
      writes.set(before, before === after ? before : serializeDeclarations(copy.style));
    }
  };
}

function animatedStyles(
  copy: Copy,
  source: HTMLElement,
  change: BackdropChange,
  reads: BackdropReads,
) {
  const writes: (() => void)[] = [];
  for (const [original, names] of change.animated) {
    const target = copy.pairs.get(original);
    if (!target) continue;
    const parent = original.parentElement;
    // Both nodes are sampled in this batch. A fixed child can coincide with
    // its parent for one frame, then switch back to its own literal value.
    const parentNames =
      parent && original !== source && !change.animationSetChanged
        ? change.animated.get(parent)
        : undefined;
    const parentValues =
      parent && parentNames && !original.localName.includes("-") && !original.hasAttribute("is")
        ? reads.animationValues(parent, parentNames)
        : undefined;
    writes.push(inline(original, target, original === source, reads, names, parentValues));
  }
  return writes;
}

// Keep ordinary edits local. If text reflows an ancestor, siblings can stretch
// or redistribute space too, even when the source's outer size stays fixed.
function textWrites(
  copy: Copy,
  source: HTMLElement,
  texts: ReadonlySet<Text>,
  reads: BackdropReads,
  inlineAncestors: boolean,
): (() => void)[] {
  const writes: (() => void)[] = [];
  const ancestors = new Set<HTMLElement>();
  for (const text of texts) {
    const target = copy.texts.get(text);
    if (!target) continue;
    const value = text.data;
    if (target.data !== value) writes.push(() => (target.data = value));
    if (!inlineAncestors) continue;
    // The original already reflowed; its used values reflect the new text.
    for (let node = text.parentElement; node && source.contains(node); node = node.parentElement)
      ancestors.add(node);
  }
  const layoutChanged = [...ancestors].some((original) => {
    const before = copy.sizes.get(original);
    const after = reads.box(original);
    return !before || before.width !== after.width || before.height !== after.height;
  });
  for (const original of layoutChanged ? copy.pairs.keys() : ancestors) {
    const target = copy.pairs.get(original);
    if (target) {
      writes.push(inline(original, target, original === source, reads));
      copy.sizes.set(original, reads.box(original));
    }
  }
  return writes;
}

// A deep copy that renders like the original wherever it's placed: each
// element carries its computed style inline, minus anything that would animate
// it or tie it to the original.
const templates = new WeakMap<BackdropReads, Map<HTMLElement, Copy | null>>();
// Skip media subtrees while cloning so autoplay and audio stay with the original.
function cloneBackdrop(node: Node): Node {
  if (node instanceof HTMLVideoElement) return node.ownerDocument.createElement("canvas");
  if (!(node instanceof Element) || !node.querySelector("video")) return node.cloneNode(true);
  const copy = node.cloneNode(false);
  for (const child of node.childNodes) copy.appendChild(cloneBackdrop(child));
  return copy;
}

function copyOf(source: HTMLElement, reads: BackdropReads): Copy {
  const template = templates.get(reads)?.get(source);
  const root = (template ? template.root.cloneNode(true) : cloneBackdrop(source)) as HTMLElement;
  let originals = template ? [...template.pairs.keys()] : [source, ...source.querySelectorAll("*")];
  const copies = [root, ...root.querySelectorAll<HTMLElement>("*")];
  // Video fallback children (source, track, etc.) have no corresponding canvas nodes.
  if (!template && originals.length !== copies.length) {
    originals = originals.filter(
      (node) => node === source || !node.parentElement?.closest("video"),
    );
  }
  const pairs = new Map<Element, HTMLElement>();
  const fields: Copy["fields"] = [];
  const media: Copy["media"] = [];
  originals.forEach((original, index) => {
    const copy = copies[index];
    if (!copy) return;
    pairs.set(original, copy);
    if (isBackdropTextField(original) && isBackdropTextField(copy)) fields.push([original, copy]);
    if (
      (original instanceof HTMLVideoElement || original instanceof HTMLCanvasElement) &&
      copy instanceof HTMLCanvasElement
    )
      media.push([original, copy]);
    if (template) return;
    copy.removeAttribute("id");
    copy.removeAttribute("data-testid");
    copy.removeAttribute(MARK);
    // Detached, a lazy image would never load.
    if (copy instanceof HTMLImageElement) copy.loading = "eager";
    copy.style.transition = copy.style.animation = "none";
    copy.style.setProperty("view-transition-name", "none");
    inline(original, copy, original === source, reads)();
  });
  root.removeAttribute(MARK);
  // Clones preserve child order, so each text node pairs by its parent's index.
  const texts = new Map<Text, Text>();
  for (const [original, target] of pairs) {
    if (original.childNodes.length !== target.childNodes.length) continue;
    for (let index = 0; index < original.childNodes.length; index++) {
      const from = original.childNodes[index];
      const to = target.childNodes[index];
      if (from?.nodeType === 3 && to?.nodeType === 3) texts.set(from as Text, to as Text);
    }
  }
  const sizes = new Map([...pairs.keys()].map((original) => [original, reads.box(original)]));
  const result = { root, pairs, texts, sizes, fields, media };
  // Only share the detached, fully styled recipe for this read batch. A custom
  // element can change its own light DOM during construction or attribute updates.
  if (
    !template &&
    reads.sharedSource &&
    originals.every(
      (node) =>
        !node.localName.includes("-") &&
        !node.hasAttribute("is") &&
        !node.shadowRoot &&
        !["script", "iframe", "object", "embed"].includes(node.localName),
    )
  ) {
    let group = templates.get(reads);
    if (!group) templates.set(reads, (group = new Map()));
    // The first copy populated the declaration cache. The second already has
    // the individual serialized longhands that WebKit needs when cloning styles.
    group.set(source, group.has(source) ? result : null);
  }
  return result;
}

// Where the live backdrop can't be filtered, a copy of the marked content is
// filtered instead, in a layer laid just behind the glass and matched to its
// box. The glass then paints its tint, rim and shadows over it, as it would
// over the live backdrop.
// Feather the displaced rim into live page paint. A hard inner clip leaves a visible seam
// over text because the browser and the replayed material compose their frost differently.
export function rimMask(width: number, height: number, radius: number, edge: number) {
  const inset = Math.min(edge * 0.55, width / 2, height / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
    <filter id="f" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><feGaussianBlur stdDeviation="${edge * 0.16}"/></filter>
    <mask id="m"><rect width="100%" height="100%" fill="white"/><rect x="${inset}" y="${inset}" width="${width - 2 * inset}" height="${height - 2 * inset}" rx="${Math.max(0, radius - inset)}" filter="url(#f)"/></mask>
    <rect width="100%" height="100%" mask="url(#m)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export interface BackdropOverlay {
  node: SVGSVGElement;
  source: SVGSVGElement;
  destroy(): void;
}

export function copyBackdrop(
  element: HTMLElement,
  source: HTMLElement,
  clipMask = false,
  onReady?: () => void,
  fadeIn = 0,
  nativeFallback = false,
  inputOverlay?: () => BackdropOverlay,
): () => void {
  const media = source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement;
  const rimOnly =
    element.hasAttribute("data-lenso-live-glass") &&
    !source.matches("img, canvas, video") &&
    !source.querySelector("video");
  const attach = () =>
    createBackdropCopy(
      element,
      source,
      clipMask,
      onReady,
      fadeIn,
      nativeFallback,
      inputOverlay,
      rimOnly,
    );
  if (
    (!nativeFallback || media || element.hasAttribute("data-lenso-glass-surface")) &&
    !clipMask &&
    !inputOverlay &&
    !onReady &&
    (media ||
      element.hasAttribute("data-lenso-glass-surface") ||
      (element.hasAttribute("data-lenso-live-glass") &&
        (source instanceof HTMLImageElement || rimOnly)))
  ) {
    return attachBackdropTexture(
      element,
      source,
      media || nativeFallback ? undefined : attach,
      false,
    );
  }
  return nativeFallback ? watchNativeBackdropCandidate(element, attach) : attach();
}

export function attachBackdropTexture(
  element: HTMLElement,
  source: HTMLElement,
  fallback: () => () => void = () => () => {},
  automatic = true,
) {
  let disposed = false;
  let release: (() => void) | undefined;
  // The stage selects a shader or software backend for all subscribers.
  // Never recreate a full-resolution canvas or decoder for each lens.

  // An explicit GPU scene ships its lens renderer with the producer. A
  // popup can open before the trigger has even received a visibility event.
  const attach = bindTexture ?? owners.get(source)?.attachTexture;
  if (attach) return attach(element, source, fallback, automatic);
  void import("./marked-texture.js").then(
    ({ attachMarkedTexture }) => {
      bindTexture = attachMarkedTexture;
      if (!disposed) release = attachMarkedTexture(element, source, fallback, automatic);
    },
    () => {
      if (!disposed) release = fallback();
    },
  );
  return () => {
    disposed = true;
    release?.();
  };
}

function createBackdropCopy(
  element: HTMLElement,
  source: HTMLElement,
  clipMask: boolean,
  onReady: (() => void) | undefined,
  fadeIn: number,
  nativeFallback: boolean,
  inputOverlay: (() => BackdropOverlay) | undefined,
  rimOnly: boolean,
): () => void {
  const layer = document.createElement("div");
  const frame = document.createElement("div");
  frame.className = stylex.props(glassStyles.copyFrame).className ?? "";
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("inert", "");
  const apple = getComputedStyle(element).getPropertyValue("--lg-material").trim() === "apple";
  const viewport = apple ? document.createElement("div") : undefined;
  const optics = viewport ? document.createElement("div") : layer;
  const overlay = viewport ? inputOverlay?.() : undefined;
  layer.className =
    stylex.props(
      viewport ? glassStyles.copyOutput : glassStyles.copyLayer,
      rimOnly && glassStyles.copyRim,
    ).className ?? "";
  if (viewport) {
    // Composite the finished pixels, outside the SVG filter. Promoting an input
    // or the filtered element itself drops prominent faces in system Safari.
    optics.className = stylex.props(glassStyles.copyLayer, glassStyles.copySurface).className ?? "";
    viewport.className = stylex.props(glassStyles.copyViewport).className ?? "";
    viewport.append(frame);
    if (overlay) viewport.append(overlay.node);
    optics.append(viewport);
    layer.append(optics);
  } else layer.append(frame);
  if (rimOnly) element.prepend(layer);
  else element.before(layer);
  if (nativeFallback) optics.style.display = "none";

  let styled = "";
  let maskGeometry = "";
  let notified = false;
  let fusionHidden = false;
  let fade: ReturnType<typeof setTimeout> | undefined;
  let placed = "";
  let shift = { x: 0, y: 0 };
  let active = true;
  let copy: Copy | undefined;
  let candidate: Copy | undefined;
  let ready: Copy | undefined;
  let stale = false;
  let stopped = false;
  let decoding = false;
  let replayable: boolean | undefined = rimOnly ? undefined : true;
  let pendingTexts: Set<Text> | undefined;
  let version = 0;
  let shared: SharedBackdropRegistration | undefined;
  let nativeStylesStale = false;
  let sourceVisible = true;
  let wasHidden = false;

  let playingCopy: Copy | undefined;
  let mediaStops: (() => void)[] = [];
  const showMedia = (next?: Copy) => {
    if (!next?.media.length) next = undefined;
    if (playingCopy === next) return;
    for (const stop of mediaStops) stop();
    playingCopy = next;
    mediaStops =
      next?.media.map(([input, canvas]) => {
        let release: (() => void) | undefined;
        const unwatch = watchCopy(canvas, (visible) => {
          if (visible)
            release ??=
              input instanceof HTMLCanvasElement
                ? mirrorBackdropCanvas(input, canvas)
                : mirrorBackdropVideo(input, canvas);
          else {
            release?.();
            release = undefined;
          }
        });
        return () => {
          unwatch();
          release?.();
        };
      }) ?? [];
  };

  const subscription = observeBackdrop({
    element,
    source,
    layer,
    editText(field, state) {
      const target = copy?.pairs.get(field);
      if (target && isBackdropTextField(target)) syncText(target, state);
    },
    prepare() {
      wasHidden = layer.style.display === "none";
      if (layer.style.display) layer.style.display = "";
    },
    read(change, reads, geometry) {
      if (stopped) return () => {};
      if (rimOnly && (replayable === undefined || change.content))
        replayable = canReplayRim(source);
      if (!nativeFallback && (geometry || change.styles || !sourceVisible || rimOnly)) {
        const box = reads.box(element);
        const visible = visibleBox(source, reads);
        const covered = coversLens(visible, element, box, reads);
        if (!covered || !replayable) {
          stale ||= change.content || change.styles || !!change.texts?.size;
          nativeStylesStale ||= change.animated.size > 0;
          return () => {
            if (stopped) return;
            if (sourceVisible) shared?.visible(false);
            showMedia();
            sourceVisible = false;
            layer.style.display = "none";
            element.removeAttribute("data-copy");
          };
        }
      }
      if (!geometry && !change.content && !change.styles && !change.texts?.size) {
        const updateSource = shared?.updateSource(change, reads);
        if (typeof updateSource === "function") {
          nativeStylesStale = true;
          return updateSource;
        }
        if (
          (!shared || updateSource === "native") &&
          change.paintOnly &&
          copy?.root.parentElement === frame &&
          !ready &&
          !stale &&
          !nativeStylesStale &&
          !fusionHidden &&
          !wasHidden &&
          sourceVisible &&
          !overlay
        ) {
          const writes = animatedStyles(copy, source, change, reads);
          return () => {
            if (!active || stopped) return;
            for (const write of writes) write();
          };
        }
      }
      const style = reads.style(element);
      if (style.getPropertyValue("--lenso-fusion-opacity").trim() === "0")
        return () => {
          clearTimeout(fade);
          showMedia();
          fusionHidden = true;
          stale ||= change.content || !!change.texts?.size;
          nativeStylesStale ||= change.styles || change.animated.size > 0;
          styled = "";
          layer.style.transition = "none";
          layer.style.opacity = "0";
        };
      const blur = style.getPropertyValue("--lg-blur").trim() || "3px";
      const filter =
        style.getPropertyValue("--lenso-fusion-filter").trim() ||
        style.getPropertyValue("--lg-filter").trim() ||
        "saturate(1.5)";
      const presentation = [
        `blur(${blur}) ${filter}`,
        style.borderRadius,
        String(
          Number(style.opacity) *
            Number(style.getPropertyValue("--lenso-glass-face-opacity").trim() || 1) *
            Number(style.getPropertyValue("--lenso-fusion-opacity").trim() || 1),
        ),
        style.visibility,
        style.zIndex,
        clipMask ? style.maskImage : "none",
        clipMask ? style.clipPath : "none",
      ];
      const material = style.getPropertyValue("--lg-material").trim() === "apple";
      const { width, height } = reads.size(element);
      const sourceSize = reads.size(source);
      if (!width || !height || !sourceSize.width || !sourceSize.height)
        return () => {
          layer.style.display = "none";
        };
      const box = reads.box(element);
      const from = reads.box(source);
      const at = reads.box(layer);
      const sx = box.width / width;
      const sy = box.height / height;
      // The output is a sibling of the lens, so its containing block may
      // already carry the menu morph. Convert viewport distances to that
      // block once; applying the total lens scale again shrinks the copy twice.
      const parent = layer.offsetParent as HTMLElement | null;
      const parentBox = parent ? reads.box(parent) : null;
      const parentSize = parent ? reads.size(parent) : null;
      const parentScaleX = parentBox && parentSize?.width ? parentBox.width / parentSize.width : 1;
      const parentScaleY =
        parentBox && parentSize?.height ? parentBox.height / parentSize.height : 1;
      const x = (box.left - at.left) / (parentScaleX || 1) + shift.x;
      const y = (box.top - at.top) / (parentScaleY || 1) + shift.y;
      const margin = viewport
        ? Math.ceil(
            (parseFloat(
              style.getPropertyValue("--lenso-fusion-source-reach") ||
                style.getPropertyValue("--lg-source-reach"),
            ) || 0) +
              (parseFloat(blur) || 3) * 3 +
              1,
          )
        : 0;
      const transform = `translate(${x}px, ${y}px) scale(${sx / (parentScaleX || 1)}, ${sy / (parentScaleY || 1)})`;
      const inputTransform = `translate(${(from.left - box.left) / sx + margin}px, ${(from.top - box.top) / sy + margin}px) scale(${from.width / sourceSize.width / sx}, ${from.height / sourceSize.height / sy})`;
      // Match the edge width used by the displacement map, in lens-local CSS pixels.
      const edge = rimOnly ? surfaceBezel(style, Math.min(width, height)) : 0;
      const corner = style.borderTopLeftRadius;
      const radius = Math.min(
        width / 2,
        height / 2,
        (parseFloat(corner) || 0) * (corner.endsWith("%") ? Math.min(width, height) / 100 : 1),
      );
      const maskKey = rimOnly ? [width, height, radius, edge].join("|") : "";
      const position = [width, height, margin, transform, inputTransform].join("|");
      const overlayBox = overlay ? reads.box(overlay.source) : undefined;
      const updateShared = shared?.read(change, reads, margin);
      const updates: (() => void)[] = [];
      if (!nativeFallback && (!updateShared || updateShared.native)) {
        const promoted = !!ready;
        if (ready) {
          copy = ready;
          ready = undefined;
        }
        const install = copy && !copy.root.isConnected;
        let freshlyStyled = false;
        // One candidate may decode at a time. Edits that arrive meanwhile only
        // mark the latest content, sampled once after it settles.
        const wanted = !copy || change.content || stale;
        // Decoding only gates copies that still contain images. Once the latest
        // source drops them, its copy can land without waiting for stale decodes.
        const awaitingImages =
          decoding &&
          wanted &&
          (source instanceof HTMLImageElement || source.querySelector("img") !== null);
        if (awaitingImages) {
          stale = true;
        } else if (wanted) {
          stale = false;
          pendingTexts = undefined;
          // Any previous attempt is superseded; its late result must not touch
          // this attempt's decoder state.
          decoding = false;
          candidate = copyOf(source, reads);
          const attempt = candidate;
          const id = ++version;
          // Keep the previous view while replacement images decode. Text and SVG
          // edits can be installed in the same write as the rest of this batch.
          const images = copy ? [...attempt.root.querySelectorAll("img")] : [];
          if (copy && attempt.root instanceof HTMLImageElement) images.push(attempt.root);
          if (images.length) {
            decoding = true;
            void Promise.all(images.map((image) => image.decode().catch(() => undefined))).then(
              () => {
                if (candidate !== attempt) return;
                candidate = undefined;
                decoding = false;
                if (stopped || id !== version) return;
                // A newer edit superseded this candidate; derive the latest once
                // instead of presenting an obsolete frame.
                if (stale) return void subscription.invalidate();
                ready = attempt;
                subscription.invalidate();
              },
            );
          } else {
            copy = attempt;
            candidate = undefined;
            freshlyStyled = true;
          }
        }
        const texts = new Set(change.texts);
        // The promoted candidate predates edits made while it decoded.
        if (promoted) for (const text of pendingTexts ?? []) texts.add(text);
        if (promoted) pendingTexts = undefined;
        if (decoding) {
          pendingTexts ??= new Set();
          for (const text of change.texts ?? []) pendingTexts.add(text);
        }
        const styleAll = !!(change.styles || install || nativeStylesStale);
        if (copy && (freshlyStyled || styleAll)) {
          // Detached controls cannot scroll. Restore their view after insertion.
          for (const [field, target] of copy.fields) {
            const state = reads.text(field);
            updates.push(() => syncText(target, state));
          }
        }
        if (copy && !freshlyStyled) {
          if (styleAll) {
            for (const [original, target] of copy.pairs) {
              updates.push(inline(original, target, original === source, reads));
              copy.sizes.set(original, reads.box(original));
            }
          } else {
            for (const write of animatedStyles(copy, source, change, reads)) updates.push(write);
          }
          if (!change.content && texts.size)
            for (const write of textWrites(copy, source, texts, reads, !styleAll))
              updates.push(write);
        }
        nativeStylesStale = false;
      } else {
        nativeStylesStale = true;
        if (change.content || change.texts?.size) stale = true;
      }
      const currentCopy = copy;
      return () => {
        if (!active || stopped) return;
        if (!sourceVisible) shared?.visible(true);
        sourceVisible = true;
        if (currentCopy && currentCopy.root.parentElement !== frame)
          frame.replaceChildren(currentCopy.root);
        showMedia(updateShared?.native === false ? undefined : currentCopy);
        for (const update of updates) update();
        if (overlay && overlayBox) {
          overlay.node.style.left = `${(overlayBox.left - box.left) / sx + margin}px`;
          overlay.node.style.top = `${(overlayBox.top - box.top) / sy + margin}px`;
          overlay.node.style.width = `${overlayBox.width / sx}px`;
          overlay.node.style.height = `${overlayBox.height / sy}px`;
        }
        if (fusionHidden) {
          fusionHidden = false;
          layer.style.transition = fadeIn ? `opacity ${fadeIn}ms linear` : "";
          if (fadeIn)
            fade = setTimeout(() => {
              if (!stopped) layer.style.transition = "";
            }, fadeIn);
        }
        if (presentation.join("|") !== styled) {
          styled = presentation.join("|");
          if (material) optics.style.overflow = "visible";
          optics.style.filter = presentation[0]!;
          optics.style.borderRadius = presentation[1]!;
          optics.style.clipPath = `inset(0 round ${presentation[1]})`;
          layer.style.opacity = presentation[2]!;
          layer.style.visibility = presentation[3]!;
          if (!rimOnly) layer.style.zIndex = presentation[4]!;
          if (rimOnly) layer.style.borderRadius = presentation[1]!;
          else layer.style.maskImage = presentation[5]!;
          layer.style.clipPath = presentation[6]!;
        }
        updateShared?.write();
        if (rimOnly && maskKey !== maskGeometry) {
          maskGeometry = maskKey;
          layer.style.maskImage = rimMask(width, height, radius, edge);
        }
        if (position !== placed) {
          placed = position;
          shift = { x, y };
          if (viewport) {
            viewport.style.left = viewport.style.top = `${-margin}px`;
            viewport.style.width = `${width + margin * 2}px`;
            viewport.style.height = `${height + margin * 2}px`;
          }
          layer.style.width = `${width}px`;
          layer.style.height = `${height}px`;
          layer.style.transform = transform;
          frame.style.transform = inputTransform;
        }
        if (currentCopy || updateShared?.native === false) {
          if (!nativeFallback && !element.hasAttribute("data-copy"))
            element.setAttribute("data-copy", rimOnly ? "rim" : "");
          if (!notified) {
            notified = true;
            onReady?.();
          }
        }
      };
    },
  });
  // A framework may replace a Glass element's textContent while keeping its ref.
  // Restore the decorative child after the owner has committed its foreground.
  const foreground = rimOnly
    ? new MutationObserver(() => {
        if (!stopped && layer.parentElement !== element) {
          element.prepend(layer);
          subscription.invalidate();
        }
      })
    : undefined;
  foreground?.observe(element, { childList: true });
  if (viewport && !overlay && !rimOnly) {
    void import("./gpu-backdrop.js")
      .then(({ registerSharedBackdrop }) => {
        if (stopped) return;
        shared = registerSharedBackdrop(
          element,
          source,
          layer,
          optics,
          subscription.invalidate,
          nativeFallback,
        );
        shared?.visible(active && sourceVisible);
        subscription.invalidate();
      })
      .catch(() => {
        /* The complete native copy remains mounted if the optional backend cannot load. */
      });
  }
  const stopVisibility = viewport
    ? watchCopy(element, (visible) => {
        if (active === visible) return;
        active = visible;
        // The viewport already clips this sibling output. Pause its updates,
        // retaining decoded input and paint until an actual source edit arrives.
        shared?.visible(visible && sourceVisible);
        subscription.visible(visible);
      })
    : undefined;

  return () => {
    stopped = true;
    clearTimeout(fade);
    version++;
    decoding = false;
    pendingTexts = undefined;
    candidate = undefined;
    copy = ready = undefined;
    showMedia();
    stopVisibility?.();
    foreground?.disconnect();
    shared?.stop();
    overlay?.destroy();
    subscription.stop();
    layer.remove();
    element.removeAttribute("data-copy");
  };
}
