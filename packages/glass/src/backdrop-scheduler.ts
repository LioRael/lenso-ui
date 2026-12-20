// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Modified: shared invalidation, animation discovery and batched source reads.

import { hoverChange } from "./scene-hover.js";
import { edgePaintChange, scrollPaintAnimations } from "./motion/scroll-edge.js";
import { owners as sceneOwners } from "./scene-owner.js";

export class BackdropReads {
  private computed = new Map<Element, CSSStyleDeclaration>();
  sharedSource = false;
  private namedProperties = new Map<Element, Map<string, string>>();
  private selections = new Map<ReadonlySet<string>, Map<Element, Map<string, string>>>();
  private properties = new Map<Element, Map<string, string>>();
  private textFields = new Map<TextField, TextSnapshot>();
  private rectangles = new Map<Element, DOMRect>();
  private dimensions = new Map<HTMLElement, { width: number; height: number }>();

  style(element: Element): CSSStyleDeclaration {
    let value = this.computed.get(element);
    if (!value) this.computed.set(element, (value = getComputedStyle(element)));
    return value;
  }

  animationValues(element: Element, names: ReadonlySet<string>): Map<string, string> {
    let elements = this.selections.get(names);
    if (!elements) this.selections.set(names, (elements = new Map()));
    let selected = elements.get(element);
    if (!selected) elements.set(element, (selected = this.values(element, names)));
    return selected;
  }

  values(element: Element, names?: Iterable<string>): Map<string, string> {
    const all = this.properties.get(element);
    if (!names && all) return all;
    const computed = this.style(element);
    const values = new Map<string, string>();
    let named = this.namedProperties.get(element);
    if (names && !named) this.namedProperties.set(element, (named = new Map()));
    for (const name of names ?? computed) {
      const value = all?.get(name) ?? named?.get(name) ?? computed.getPropertyValue(name);
      values.set(name, value);
      if (names) named!.set(name, value);
    }
    if (!names) this.properties.set(element, values);
    return values;
  }

  text(field: TextField): TextSnapshot {
    let state = this.textFields.get(field);
    if (!state) this.textFields.set(field, (state = readText(field)));
    return state;
  }

  box(element: Element): DOMRect {
    let box = this.rectangles.get(element);
    if (!box) this.rectangles.set(element, (box = element.getBoundingClientRect()));
    return box;
  }

  /** Place a detached paint over its lens, including a leaning menu's four corners. */
  paintTransform(element: HTMLElement, x: number, y: number, width: number, height: number) {
    const size = this.size(element);
    const surface = element.parentElement;
    if (surface?.style.transform.includes("rotate(") && size.width && size.height) {
      const { a, b, c, d } = new DOMMatrixReadOnly(this.style(surface).transform);
      // The measured box encloses the rotated lens. Recover its transformed top-left
      // and account for any scale between the surface and the paint's coordinate system.
      const sx = width / (Math.abs(a) * size.width + Math.abs(c) * size.height);
      const sy = height / (Math.abs(b) * size.width + Math.abs(d) * size.height);
      const tx = x - sx * (Math.min(0, a * size.width) + Math.min(0, c * size.height));
      const ty = y - sy * (Math.min(0, b * size.width) + Math.min(0, d * size.height));
      return `matrix(${a * sx}, ${b * sy}, ${c * sx}, ${d * sy}, ${tx}, ${ty})`;
    }
    return `translate(${x}px, ${y}px) scale(${width / (size.width || 1)}, ${height / (size.height || 1)})`;
  }

  size(element: HTMLElement): { width: number; height: number } {
    let size = this.dimensions.get(element);
    if (!size)
      this.dimensions.set(
        element,
        (size = { width: element.offsetWidth, height: element.offsetHeight }),
      );
    return size;
  }
}

export interface BackdropChange {
  /** Absent for mixed, structural and global invalidations. */
  edits?: Set<Element>;
  colors?: Set<Element>;
  scroller?: Element;
  content: boolean;
  styles: boolean;
  /** Text nodes whose data changed in a batch without any structural edit. */
  texts?: ReadonlySet<Text>;
  animated: Map<Element, Set<string>>;
  paintOnly?: boolean;
  animationSetChanged?: boolean;
}

export type TextField = HTMLInputElement | HTMLTextAreaElement;
export interface TextSnapshot {
  value: string;
  left: number;
  top: number;
}

function readText(field: TextField): TextSnapshot {
  return { value: field.value, left: field.scrollLeft, top: field.scrollTop };
}

export function isBackdropTextField(node: EventTarget | null): node is TextField {
  return (
    node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement &&
      /^(text|search|url|tel|email|password|number)$/.test(node.type))
  );
}

interface Client {
  element: HTMLElement;
  source: HTMLElement;
  layer?: HTMLElement;
  active: boolean;
  dirty: boolean;
  geometry: boolean;
  pendingContent: boolean;
  deferGeometry?(reads: BackdropReads): boolean;
  pollInputs?(time: number): void;
  needsPoll?(): boolean;
  editText?(field: TextField, state: TextSnapshot): void;
  prepare(): void;
  read(change: BackdropChange, reads: BackdropReads, geometry: boolean): () => void;
}

interface Source extends BackdropChange {
  clients: Set<Client>;
  /** Characters edited since the last flush, when nothing structural changed. */
  texts: Set<Text>;
}

const pendingText = new Set<TextField>();
const sources = new Map<HTMLElement, Source>();
const clients = new Set<Client>();
export const idleReleases = new Set<() => void>();
const lensClients = new WeakMap<HTMLElement, Set<Client>>();
const newlyObserved = new WeakSet<HTMLElement>();
const copies = new WeakSet<Node>();
const sizes = new Map<Element, number>();
let observer: MutationObserver | undefined;
let resized: ResizeObserver | undefined;
let frame = 0;
let queued = false;
let scheme: MediaQueryList | undefined;
interface AnimationSnapshot {
  time: number | string | null;
  keyframes: ComputedKeyframe[];
  names: Set<string>;
  target: Element;
}
let animations = new Map<Animation, AnimationSnapshot>();
let spareAnimations = new Map<Animation, AnimationSnapshot>();
const polling = new Set<Client>();
let activeClients = 0;
function sameFrames(a: ComputedKeyframe[], b: ComputedKeyframe[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!,
      y = b[i]!;
    for (const k in x) if (!Object.is(x[k], y[k])) return false;
    for (const k in y) if (!(k in x)) return false;
  }
  return true;
}

export function isBackdropOutput(node: Node) {
  return (
    copies.has(node) ||
    (node instanceof HTMLCanvasElement && node.hasAttribute("data-lenso-live-rim")) ||
    (node instanceof Element && node.hasAttribute("data-lenso-glass-optics"))
  );
}

function isCopy(node: Node | null): boolean {
  for (let at = node; at; at = at.parentNode) if (isBackdropOutput(at)) return true;
  return false;
}

function restyle(source: Source, edit?: Element, scroll?: Element) {
  source.colors = undefined;
  if (edit && (!source.styles || source.edits)) {
    (source.edits ??= new Set()).add(edit);
  } else {
    source.edits = undefined;
    source.scroller = scroll && (!source.styles || source.scroller === scroll) ? scroll : undefined;
  }
  source.styles = true;
}

function invalidate(styles = false): void {
  for (const client of clients) client.dirty = client.geometry = true;
  if (styles) for (const source of sources.values()) restyle(source);
  schedule();
}

function anyClient(source: Source, predicate: (client: Client) => boolean) {
  for (const client of source.clients) if (predicate(client)) return true;
  return false;
}
function isActive(c: Client) {
  return c.active;
}
function isDirty(c: Client) {
  return c.active && c.dirty;
}
function hiddenLayer(c: Client) {
  return c.layer?.style.visibility === "hidden";
}
function simpleAnimation(source: Source) {
  if (!source.animated.size) return false;
  for (const names of source.animated.values())
    for (const name of names) if (!simplePaint.has(name)) return false;
  return true;
}
let pendingBoundary = false;

function flush(): void {
  queued = false;
  pendingBoundary = false;
  if (document.hidden) return;
  const reads = new BackdropReads();
  const work: (() => void)[] = [];
  let waiting: Set<HTMLElement> | undefined;
  for (const [node, source] of sources) {
    // Keep this source dirty until its same-frame scene callback or canvas
    // poll. Other sources can still flush without forcing an early layout.
    if (
      node instanceof HTMLCanvasElement &&
      (sceneOwners.get(node)?.deferReads(schedule) ||
        anyClient(source, (c) => c.active && c.dirty && c.geometry && !!c.deferGeometry?.(reads)))
    ) {
      (waiting ??= new Set()).add(node);
      continue;
    }
    // An isolated WAAPI transform can change which siblings intersect it.
    // Include clean peers in layout planning while reusing their pixels.
    if (
      (node.dataset["lensoLayers"] === "ordered" ||
        (node instanceof HTMLCanvasElement && anyClient(source, hiddenLayer))) &&
      anyClient(source, isDirty)
    ) {
      for (const c of source.clients) c.dirty = true;
    }
  }
  for (const client of clients)
    if (client.active && client.dirty && !waiting?.has(client.source)) client.prepare();
  for (const [node, source] of sources) {
    if (waiting?.has(node) || !anyClient(source, isActive)) continue;
    reads.sharedSource = source.clients.size > 1;
    const paintOnly = simpleAnimation(source);
    const texts = source.texts.size ? source.texts : undefined;
    for (const client of source.clients) {
      client.pendingContent ||= source.content;
      if (!client.active || !client.dirty) {
        // A paused consumer samples the edit through its next full copy.
        if (texts) client.pendingContent = true;
        continue;
      }
      client.dirty = false;
      work.push(
        client.read(
          { ...source, content: client.pendingContent, texts, paintOnly },
          reads,
          client.geometry,
        ),
      );
      if (client.pollInputs) {
        if (client.needsPoll?.() === false) polling.delete(client);
        else polling.add(client);
      }
      client.pendingContent = false;
      client.geometry = false;
    }
    source.content = source.styles = false;
    source.colors = source.scroller = source.edits = undefined;
    source.texts.clear();
    source.animationSetChanged = false;
    if (source.animated.size) source.animated = new Map();
  }
  // Source styles and all geometry are read before any attached copy is written.
  for (const write of work) write();
}

function schedule(): void {
  if (queued) return;
  queued = true;
  // A spring writes during rAF. Its mutation must reach the copy in the same
  // rendering update, rather than trailing it by one frame.
  queueMicrotask(flush);
}

const timing = new Set(["offset", "computedOffset", "easing", "composite"]);
const kebab = (name: string) =>
  name.startsWith("--") ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function animatedProperties(keyframes: ComputedKeyframe[]): Set<string> {
  const names = new Set<string>();
  for (const keyframe of keyframes)
    for (const key of Object.keys(keyframe)) if (!timing.has(key)) names.add(kebab(key));
  return names;
}

// Both properties can be explicitly inherited. Their resolved values are enough
// to reproduce the paint, unlike color which also feeds shadows, borders and SVG.
const simplePaint = new Set(["opacity", "background-color"]);

function addProperties(source: Source, target: Element, names: Set<string>): void {
  const previous = source.animated.get(target);
  if (!previous) source.animated.set(target, names);
  else if ([...names].some((name) => !previous.has(name)))
    source.animated.set(target, new Set([...previous, ...names]));
}

// A paused Web Animation can be sought or replaced after a container has
// stopped measuring. Reuse the document discovery pass, including removal.
const animationRoots = new WeakMap<Element, () => void>();
export function watchFusionMotion(root: Element, wake: () => void) {
  animationRoots.set(root, wake);
  return () => {
    if (animationRoots.get(root) === wake) animationRoots.delete(root);
  };
}

function animationChanged(target: Element, names: Set<string>, restore = false): void {
  for (let root: Element | null = target; root; root = root.parentElement)
    animationRoots.get(root)?.();
  const paints = [...names].filter((name) => simplePaint.has(name));
  for (const [element, source] of sources) {
    if (element.contains(target)) {
      source.animationSetChanged ||= restore;
      if (
        (restore && (!names.size || paints.length !== names.size)) ||
        [...names].some((name) => name.startsWith("--"))
      ) {
        restyle(source);
      } else {
        addProperties(source, target, names);
        if (paints.length && target.childElementCount) {
          const inherited = new Set(paints);
          for (const child of target.querySelectorAll("*")) addProperties(source, child, inherited);
        }
      }
      for (const client of source.clients) {
        client.dirty = true;
        if (element === target) client.geometry = true;
      }
    } else if (target.contains(element)) {
      restyle(source);
      for (const client of source.clients) client.dirty = client.geometry = true;
    }
  }
  for (const client of clients)
    if (target.contains(client.element)) client.dirty = client.geometry = true;
  // Layout animations can move siblings without resizing the source itself.
  if (
    restore ||
    [...names].some((name) =>
      /^(width|height|margin|padding|inset|top|left|right|bottom|font|flex|grid|gap)/.test(name),
    )
  )
    for (const client of clients) client.dirty = client.geometry = true;
}

function tick(time: number): void {
  frame = 0;
  if (document.hidden || !activeClients) return;
  if (pendingBoundary) schedule();
  // Read after input handlers have normalized controlled values, before paint.
  if (pendingText.size) {
    for (const field of pendingText) editText(field);
    pendingText.clear();
  }
  for (const client of polling) if (client.active) client.pollInputs?.(time);
  // Programmatic WAAPI starts and paused seeks have no DOM event. Only the
  // discovery check and live input producers remain awake between edits.
  const running = document.getAnimations();
  if (!running.length && !animations.size) {
    frame = requestAnimationFrame(tick);
    return;
  }
  const next = spareAnimations;
  next.clear();
  let changed = false;
  // WAAPI has no document-wide start event. One shared discovery pass preserves
  // programmatic animations and paused seeks without polling every lens's box.
  for (const animation of running) {
    if (scrollPaintAnimations.has(animation)) continue;
    const effect = animation.effect;
    if (
      !(effect instanceof KeyframeEffect) ||
      !effect.target ||
      effect.pseudoElement ||
      isCopy(effect.target)
    )
      continue;
    const target = effect.target;
    const keyframes = effect.getKeyframes();
    // setKeyframes and paused seeks also have no mutation/start event.

    const current = animation.currentTime;
    const time = current === null || typeof current === "number" ? current : String(current);
    const previous = animations.get(animation);
    const replaced = previous !== undefined && !sameFrames(previous.keyframes, keyframes);
    const names = previous && !replaced ? previous.names : animatedProperties(keyframes);
    const same = previous && !replaced && previous.target === target;
    // Empty timing effects keep popup lifecycles alive without painting.
    // Still detect replacement, retargeting and the first/last sample.
    if (!same || (previous.time !== time && names.size > 0)) {
      if (previous && previous.target !== target)
        animationChanged(previous.target, previous.names, true);
      if (replaced) animationChanged(target, new Set([...previous.names, ...names]), true);
      else animationChanged(target, names);
      changed = true;
    }
    if (same) {
      previous.time = time;
      next.set(animation, previous);
    } else next.set(animation, { time, keyframes, names, target });
  }
  for (const [animation, previous] of animations)
    if (!next.has(animation)) {
      animationChanged(previous.target, previous.names, true);
      changed = true;
    }
  spareAnimations = animations;
  animations = next;
  spareAnimations.clear();
  if (changed) schedule();
  frame = requestAnimationFrame(tick);
}

function wake(): void {
  if (!frame && !document.hidden && activeClients) frame = requestAnimationFrame(tick);
  schedule();
}

function geometry(event: Event): void {
  if (isBackdropTextField(event.target)) {
    if (!isCopy(event.target)) pendingText.add(event.target);
  }
  const target = event.target;
  if (target instanceof Element)
    for (const [root, source] of sources) {
      if (root.contains(target)) restyle(source, undefined, target);
    }
  invalidate();
}
function styles(): void {
  invalidate(true);
}
function interaction(event: Event): void {
  const target = event.target;
  if (!(target instanceof Node) || isCopy(target)) return;
  // A transition within the same backdrop also fires pointerover. Let that
  // event refresh both hover states once, without dropping exits to another root.
  const next =
    event.type === "pointerout" && event instanceof PointerEvent ? event.relatedTarget : null;
  let hover: ReturnType<typeof hoverChange> | undefined;
  // Foreground hover/press can change lens geometry, but does not restyle an
  // unrelated sibling backdrop. Only events within its source refresh its CSS.
  for (const [element, source] of sources) {
    if (!element.contains(target) && !target.contains(element)) continue;
    if (next instanceof Element && element.contains(next) && !isCopy(next)) continue;
    if (
      (event.type === "pointerover" || event.type === "pointerout") &&
      !(hover ??= hoverChange(event))
    )
      continue;
    if (hover instanceof Set && (!source.styles || source.colors)) {
      source.styles = true;
      for (const node of hover) (source.colors ??= new Set()).add(node);
    } else restyle(source);
    if ((event.type === "input" || event.type === "change") && isBackdropTextField(target))
      pendingText.add(target);
  }
  // A boundary pair precedes scroll in the same rendering update. Do
  // not consume the previous hover damage with the new scroll offset
  // between out and over. The shared tick covers a missing second event.
  if (next instanceof Element && frame) {
    for (const client of clients) client.dirty = client.geometry = true;
    pendingBoundary = true;
  } else invalidate();
}
// Text values are live DOM properties. Editing one produces no mutation to
// rebuild from, and only copies of its marked source need the new value.
function editText(field: TextField): void {
  if (isCopy(field)) return;
  let state: TextSnapshot | undefined;
  for (const [element, source] of sources) {
    if (!element.contains(field)) continue;
    state ??= readText(field);
    for (const client of source.clients) if (client.active) client.editText?.(field, state);
  }
}

function reset(event: Event): void {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  // The reset event precedes the browser's cancelable default action.
  setTimeout(() => {
    if (!event.defaultPrevented)
      for (const field of form.elements) if (isBackdropTextField(field)) editText(field);
  }, 0);
}

function loaded(event: Event): void {
  if (event.target instanceof HTMLLinkElement) {
    // Router module preloads do not participate in the cascade.
    if (stylesheet(event.target)) styles();
  } else interaction(event);
}
function visibility(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!document.hidden) {
    invalidate(true);
    wake();
  }
}
const styleEvents = [
  "pointerover",
  "pointerout",
  "pointerdown",
  "pointerup",
  "focusin",
  "focusout",
  "input",
  "change",
];

const pressProperties =
  /--lg-(?:press-(?:scale|translate)|light-(?:x|y|radius|label)|x|y):[^;]*(?:;|$)/g;

// A translation confined to one lens leaves its siblings' optical
// parameters intact. Still read their boxes and recheck intersections.
function localTranslation(lens: HTMLElement, before: string, after: string) {
  const translation = /(^|;\s*)transform:\s*translate[XY]?\([^;()]+\);?$/;
  if (
    !translation.test(after) ||
    before.replace(translation, "$1").trim() !== after.replace(translation, "$1").trim()
  )
    return false;
  for (const client of lensClients.get(lens)!) {
    const group = sources.get(client.source);
    if (
      client.source instanceof HTMLCanvasElement &&
      group &&
      [...group.clients].some((c) => c.layer?.style.visibility === "hidden")
    )
      return true;
  }
  return false;
}

function observeDocument(rootIsLens: boolean): void {
  observer?.observe(document.documentElement, {
    attributes: true,
    attributeOldValue: rootIsLens,
    childList: true,
    characterData: true,
    subtree: true,
  });
}

function observeLensStyle(element: HTMLElement, active: boolean): void {
  // Only the press comparison needs old style text. Optical copies can carry
  // hundreds of declarations, all of which would otherwise be serialized per write.
  if (active) {
    // Already queued document records predate the lens registration and can lack its old value.
    const owners = lensClients.get(element);
    newlyObserved.add(element);
    queueMicrotask(() => {
      if (lensClients.get(element) === owners) newlyObserved.delete(element);
    });
  }
  // An empty filter retires this registration without dropping other lenses' queued records.
  if (element === document.documentElement) observeDocument(active);
  else
    observer?.observe(element, {
      attributes: true,
      attributeFilter: active ? ["style"] : [],
      attributeOldValue: active,
    });
}

function stylesheet(node: Node) {
  return (
    node instanceof HTMLStyleElement ||
    (node instanceof HTMLLinkElement && node.relList.contains("stylesheet"))
  );
}

function start(): void {
  observer = new MutationObserver((records) => {
    let rulesChanged = false;
    const targets = new Map<Node, boolean>();
    const texts = new Set<Text>();
    const inline = new Set<Element>();
    const lensStyles = new Map<HTMLElement, string>();
    const local = new Set<HTMLElement>();
    for (const record of records) {
      const target = record.target;
      // A morph writes multiple inline styles per surface. Once a full
      // invalidation is queued, another style record cannot upgrade it.
      // Local press/translation edits alone never enter targets.
      if (record.attributeName === "style" && targets.has(target)) continue;
      if (isCopy(target) || edgePaintChange(record)) continue;
      // A stylesheet can change generated paint without changing any
      // element inside the observed source (for example @counter-style).
      if (!rulesChanged)
        rulesChanged =
          stylesheet(target) ||
          (record.type === "characterData" &&
            target.parentNode !== null &&
            stylesheet(target.parentNode)) ||
          (record.type === "childList" &&
            ([...record.addedNodes].some(stylesheet) || [...record.removedNodes].some(stylesheet)));
      if (
        record.type === "childList" &&
        [...record.addedNodes, ...record.removedNodes].every(isCopy)
      )
        continue;
      // Characters carry no structure: copies synchronize the mapped text node
      // instead of re-cloning and re-inlining the whole background tree.
      if (record.type === "characterData") {
        texts.add(target as Text);
        continue;
      }
      const lens = target as HTMLElement;
      if (
        record.attributeName === "style" &&
        lensClients.has(lens) &&
        (record.oldValue !== null || !newlyObserved.has(lens))
      ) {
        let style = lensStyles.get(lens);
        if (style === undefined) {
          style = lens.style.cssText.replace(pressProperties, "").trim();
          lensStyles.set(lens, style);
        }
        const before = (record.oldValue ?? "").replace(pressProperties, "").trim();
        if (before === style || localTranslation(lens, before, style)) {
          local.add(lens);
          continue;
        }
      }
      // A later style edit must not downgrade an earlier content edit on the same node.
      const content =
        record.type !== "attributes" || !["style", "class", "id"].includes(record.attributeName!);
      if (record.attributeName === "style" && target instanceof Element && !targets.has(target))
        inline.add(target);
      else if (target instanceof Element) inline.delete(target);
      targets.set(target, content || targets.get(target) === true);
    }
    if (rulesChanged || targets.size || texts.size) {
      for (const [element, source] of sources) {
        if (rulesChanged) restyle(source);
        for (const [target, content] of targets) {
          if (element.contains(target)) {
            restyle(source, target instanceof Element && inline.has(target) ? target : undefined);
            source.content ||= content;
          } else if (target.contains(element)) restyle(source);
        }
        // A structural edit in the same batch already samples the latest text
        // through the full copy, and keeps the whole batch on that path.
        if (!source.content)
          for (const text of texts) if (element.contains(text)) source.texts.add(text);
      }
      invalidate();
    } else if (local.size) {
      // Native paint and copied optics can share the same moving lens.
      for (const lens of local)
        for (const client of lensClients.get(lens)!) client.dirty = client.geometry = true;
      schedule();
    }
  });
  observeDocument(false);
  resized = new ResizeObserver((entries) => {
    // A moving fusion surface is an absolutely positioned output. Its box
    // can affect sampling coordinates (including scrollbars), but it cannot
    // change the paint of an unrelated backdrop. A real source resize in
    // the same delivery still needs the full layout and style invalidation.
    for (const { target } of entries) {
      if (
        !(target instanceof HTMLElement) ||
        !target.hasAttribute("data-lenso-glass-fusion") ||
        !lensClients.has(target) ||
        sources.has(target) ||
        getComputedStyle(target).position !== "absolute"
      ) {
        invalidate(true);
        return;
      }
    }
    for (const { target } of entries)
      for (const [root, source] of sources)
        if (root.contains(target) || target.contains(root)) restyle(source);
    invalidate(!entries.length);
  });
  document.addEventListener("scroll", geometry, { capture: true, passive: true });
  window.addEventListener("resize", styles);
  document.addEventListener("visibilitychange", visibility);
  for (const name of styleEvents) document.addEventListener(name, interaction, true);
  document.addEventListener("reset", reset, true);
  document.addEventListener("load", loaded, true);
  document.fonts.addEventListener("loadingdone", styles);
  scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", styles);
}

function observeSize(element: Element, delta: number): void {
  const count = (sizes.get(element) ?? 0) + delta;
  if (count === 1 && delta === 1) resized?.observe(element);
  if (count) sizes.set(element, count);
  else {
    sizes.delete(element);
    resized?.unobserve(element);
  }
}

export function observeBackdrop(
  entry: Omit<Client, "active" | "dirty" | "geometry" | "pendingContent">,
): {
  invalidate(): void;
  repaint(): void;
  visible(active: boolean): void;
  stop(): void;
} {
  if (!clients.size) start();
  if (entry.layer) copies.add(entry.layer);
  const client: Client = {
    ...entry,
    active: true,
    dirty: true,
    geometry: true,
    pendingContent: false,
  };
  clients.add(client);
  activeClients++;
  let owners = lensClients.get(entry.element);
  if (!owners) {
    lensClients.set(entry.element, (owners = new Set()));
    observeLensStyle(entry.element, true);
  }
  owners.add(client);
  let source = sources.get(entry.source);
  if (!source) {
    source = {
      clients: new Set(),
      content: false,
      styles: true,
      texts: new Set(),
      animated: new Map(),
    };
    sources.set(entry.source, source);
  }
  source.clients.add(client);
  observeSize(entry.source, 1);
  observeSize(entry.element, 1);
  wake();
  return {
    invalidate() {
      client.dirty = client.geometry = true;
      schedule();
    },
    repaint() {
      // A producer frame must not clear an earlier layout invalidation.
      client.dirty = true;
      schedule();
    },
    visible(active) {
      // Registration already schedules the first paint. IntersectionObserver can
      // confirm it immediately for every lens over the same marked source.
      if (client.active === active) return;
      activeClients += active ? 1 : -1;
      client.active = active;
      client.dirty = client.geometry = true;
      if (active) restyle(source);
      wake();
    },
    stop() {
      if (!clients.delete(client)) return;
      if (client.active) activeClients--;
      polling.delete(client);
      owners.delete(client);
      if (!owners.size) {
        lensClients.delete(entry.element);
        observeLensStyle(entry.element, false);
      }
      source.clients.delete(client);
      if (!source.clients.size) sources.delete(entry.source);
      observeSize(entry.source, -1);
      observeSize(entry.element, -1);
      if (clients.size) return;
      for (const release of idleReleases) release();
      idleReleases.clear();
      observer?.disconnect();
      resized?.disconnect();
      observer = resized = undefined;
      pendingText.clear();
      pendingBoundary = false;
      animations.clear();
      cancelAnimationFrame(frame);
      frame = 0;
      document.removeEventListener("scroll", geometry, { capture: true });
      window.removeEventListener("resize", styles);
      document.removeEventListener("visibilitychange", visibility);
      for (const name of styleEvents) document.removeEventListener(name, interaction, true);
      document.removeEventListener("reset", reset, true);
      document.removeEventListener("load", loaded, true);
      document.fonts.removeEventListener("loadingdone", styles);
      scheme?.removeEventListener("change", styles);
      scheme = undefined;
    },
  };
}
