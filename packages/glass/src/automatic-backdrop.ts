// Discover a local paint stack, never a page-wide list of images. An unrelated
// video behind a modal, or an optical output, must not become its input.
import { maskImage } from "./scene-css.js";
import { composedParent, lensCoverage, viewportCoverage } from "./scene-coverage.js";
import { cardPlane, projectedCoverage } from "./scene-projection.js";
import { inkReaches } from "./scene-ink.js";
import { orientedAxes, layerMatrix, unboundedProjection } from "./scene-transform.js";
import { borderReaches } from "./scene-border-image.js";
import { corners, shadowReaches } from "./scene-shadow.js";
import { BackdropReads, isBackdropOutput } from "./backdrop-scheduler.js";
import { canSampleImage, mediaSize, placedImage, type MediaSource } from "./scene-media.js";
import { localStack, type BackdropLayer } from "./scene-stack.js";
const media = "canvas,video,img";
const mark = "data-lenso-backdrop";

// Fusion pads its optical fields outside the visible shape. These transparent
// margins are neither application canvases nor intervening content.
export function opticalLayer(node: Element) {
  return (
    isBackdropOutput(node) ||
    node.matches(
      "[data-lenso-glass-outline],[data-lenso-glass-union-light],[data-lenso-glass-material-base],[data-lenso-live-rim]",
    )
  );
}

function plain(css: CSSStyleDeclaration, node: HTMLElement, lens: DOMRect, ancestor = false) {
  if (css.visibility !== "visible" || (!ancestor && css.perspective !== "none")) return false;
  if (css.transform !== "none" || css.rotate !== "none" || css.scale !== "none") {
    const m = layerMatrix(css, true);
    // A projected card and its lenses paint together before projection.
    if (ancestor && m && !m.is2D) return true;
    // Ancestor paint can carry an affine frame. Direct media sources
    // still need to match the orientation of the sampled rectangle.
    if (
      !m ||
      Math.abs(m.a * m.d - m.b * m.c) < 1e-6 ||
      (!ancestor && (m.a <= 0 || m.d <= 0 || m.b || m.c)) ||
      m.m14 ||
      m.m24 ||
      m.m34 ||
      m.m44 !== 1 ||
      m.m13 ||
      m.m23 ||
      m.m31 ||
      m.m32
    )
      return false;
  }
  // Ancestor effects are applied by the browser to the completed card,
  // including the lens. Independent layers need those effects baked in.
  if (ancestor) return true;
  return (
    css.opacity === "1" &&
    css.filter === "none" &&
    css.mixBlendMode === "normal" &&
    css.clipPath === "none" &&
    maskImage(css) === "none" &&
    (!css.backdropFilter || css.backdropFilter === "none") &&
    ((css.overflow === "visible" &&
      css.backgroundImage === "none" &&
      css.backgroundColor === "rgba(0, 0, 0, 0)" &&
      !node.matches(media)) ||
      insideCorners(css, node, lens))
  );
}

function insideCorners(css: CSSStyleDeclaration, node: HTMLElement, lens: DOMRect) {
  if (css.borderRadius === "0px") return true;
  const box = node.getBoundingClientRect();
  const radii = corners(css, box);
  if (!radii) return false;
  return radii.every(({ x, y }, i) => {
    if (!x || !y) return true;
    const dx = i === 0 || i === 3 ? lens.left - box.left : box.right - lens.right;
    const dy = i < 2 ? lens.top - box.top : box.bottom - lens.bottom;
    const u = Math.max(0, 1 - dx / x),
      v = Math.max(0, 1 - dy / y);
    return u * u + v * v <= 1;
  });
}

export function generated(host: HTMLElement) {
  return ["::before", "::after"].some(
    (p) => !["none", "normal"].includes(getComputedStyle(host, p).content),
  );
}

// Computed sRGB colors with alpha use rgba(). Other color spaces use
// a slash for the optional alpha channel.
function opaqueColor(value: string) {
  return (
    value.startsWith("rgb(") ||
    (!value.includes("/") && /^(?:color|oklch|oklab|lch|lab)\(/.test(value))
  );
}
export function opaquePaint(css: CSSStyleDeclaration) {
  if (css.backgroundClip.split(", ").some((mode) => mode !== "border-box")) return false;
  return (
    opaqueColor(css.backgroundColor) ||
    (css.backgroundImage.includes("gradient(") &&
      !css.backgroundImage.includes("rgba(") &&
      !css.backgroundImage.includes("/") &&
      !css.backgroundImage.includes("url(") &&
      (css.backgroundRepeat === "repeat" || !css.backgroundPosition.includes("px")) &&
      ["auto", "auto auto", "100% 100%", "cover"].includes(css.backgroundSize))
  );
}

// Detailed color stops, placement and repetition are resolved by the painter.
function background(css: CSSStyleDeclaration) {
  if (
    css.backgroundClip
      .split(", ")
      .some((mode) => !["border-box", "padding-box", "content-box"].includes(mode))
  )
    return false;
  if (css.backgroundImage === "none") return opaqueColor(css.backgroundColor);
  return /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|url)\(/.test(css.backgroundImage);
}

// Layout boxes can have overflowing children (including absolutely positioned
// controls in a zero-height row). Check their actual bounds before skipping them.
export function intrudes(
  node: HTMLElement,
  box: DOMRect,
  budget: { remaining: number },
  style = getComputedStyle(node),
  rect?: DOMRect,
): boolean {
  if (
    (style.borderImageSource &&
      style.borderImageSource !== "none" &&
      borderReaches(style, rect ?? node.getBoundingClientRect(), box)) ||
    unboundedProjection(node, style)
  )
    return true;
  if (
    node.matches('[data-lenso-glass-surface],[data-glass="true"]') ||
    /^(hidden|clip|scroll|auto)$/.test(style.overflow)
  )
    return false;
  if (
    ((style.textShadow && style.textShadow !== "none") ||
      parseFloat(style.webkitTextStrokeWidth) > 0 ||
      (style.textDecorationLine && style.textDecorationLine !== "none")) &&
    inkReaches(style, rect ?? node.getBoundingClientRect(), box)
  )
    return true;
  if (node.shadowRoot || node.localName === "slot") return true;
  if (!node.childElementCount) return false;
  for (const child of node.children) {
    if (--budget.remaining < 0) return true;
    if (opticalLayer(child)) continue;
    const r = child.getBoundingClientRect();
    if (r.right > box.left && r.bottom > box.top && r.left < box.right && r.top < box.bottom)
      return true;
    if (
      child instanceof HTMLElement &&
      (shadowReaches(getComputedStyle(child), r, box) || intrudes(child, box, budget))
    )
      return true;
  }
  return false;
}

// Nested surfaces subscribe to completed parent frames, without polling.
export const parentFrames = new WeakMap<HTMLCanvasElement, Set<() => void>>();
export function completedFace(node: Element) {
  if (node.getAttribute("data-copy") !== "image") return;
  const face = node.querySelector<HTMLCanvasElement>(":scope > canvas[data-glass-renderer]");
  return face &&
    parentFrames.has(face) &&
    !face.hidden &&
    !face.style.visibility &&
    face.width &&
    face.height
    ? face
    : undefined;
}
// Two lenses in the same host can have different intervening layers.
export const localLayers = new WeakMap<HTMLElement, BackdropLayer[]>();

// Share a card's single media layer across its lenses. Intervening
// siblings make the local paint stack specific to each lens.
export function layerOwner(element: HTMLElement) {
  const layers = localLayers.get(element);
  if (!layers) return;
  const layer = layers[0];
  return layers.length === 1 &&
    (layer instanceof HTMLCanvasElement ||
      layer instanceof HTMLImageElement ||
      layer instanceof HTMLVideoElement)
    ? layer
    : element;
}

// Discovery and texture upload can run in either order on a mutation frame.
// A changed stack must invalidate a capture even when its host is unchanged.
export const invalidateLayers = new WeakMap<HTMLElement, () => void>();

function sameLayer(a: BackdropLayer, b: BackdropLayer): boolean {
  if (a === b) return true;
  if ("nodeType" in a || "nodeType" in b || a.host !== b.host) return false;
  if ("shadowOnly" in a) return "shadowOnly" in b;
  if ("pseudo" in a) return "pseudo" in b && a.pseudo === b.pseudo;
  return (
    "below" in b &&
    a.below.length === b.below.length &&
    a.below.every((layer, i) => sameLayer(layer, b.below[i]!))
  );
}

function paintChildren(host: HTMLElement) {
  if (host instanceof HTMLSlotElement) {
    const assigned = host.assignedNodes();
    if (assigned.length) return assigned;
  }
  return (host.shadowRoot ?? host).childNodes;
}

// A covering photo can terminate the stack even on a painted card. Never
// infer opacity from the URL. Bound the one-time check and discard its pixels.
const photos = new WeakMap<HTMLImageElement, { url: string; opaque: boolean }>();
function opaquePhoto(node: HTMLImageElement) {
  const { naturalWidth: w, naturalHeight: h, currentSrc: url } = node;
  if (!node.complete || !w || !h || !url || w * h > 2097152 || !/[.]jpe?g(?:[?#]|$)/i.test(url))
    return false;
  const previous = photos.get(node);
  if (previous?.url === url) return previous.opaque;
  const canvas = node.ownerDocument.createElement("canvas");
  let opaque = false;
  try {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(node, 0, 0, w, h);
    const bytes = ctx.getImageData(0, 0, w, h).data;
    opaque = true;
    for (let i = 3; i < bytes.length; i += 4)
      if (bytes[i] !== 255) {
        opaque = false;
        break;
      }
  } catch {
    opaque = false;
  } finally {
    canvas.width = 0;
  }
  photos.set(node, { url, opaque });
  if (!previous) node.addEventListener("load", () => photos.delete(node), { once: true });
  return opaque;
}

function automaticBackdrop(
  element: HTMLElement,
  visit: (root: HTMLElement) => void,
  anchor?: HTMLElement | null,
): HTMLElement | null {
  localLayers.delete(element);
  if (element.closest('[data-lenso-backdrop="live"]')) return null;
  const reads = new BackdropReads();
  const lens = cardPlane(element, reads);
  const rect = reads.box(element);
  let box = viewportCoverage(element, lens ? projectedCoverage(lens, rect) : rect);

  // Inspect layout separately from the bounded paint list. A row outside
  // the lens can still contain a positioned child or cast a shadow.
  const budget = { remaining: 32768 };
  // A material lens is the backmost decorative child. Its own labels,
  // selection indicator and tab items are foreground, never background input.
  let foreground = element;
  if (element.hasAttribute("data-lenso-glass-fusion") && element.parentElement) {
    const root = element.parentElement;
    visit(root);
    const css = reads.style(root);
    if (background(css) && plain(css, root, box) && !generated(root)) return root;
    foreground = root;
  }
  if (element.hasAttribute("data-material-lens")) {
    const surface = element.parentElement;
    if (surface) {
      foreground = surface;
      const track = surface.parentElement;
      // WebKit can prepend a local paint while the first frame is pending.
      // Identify the track by its role, independent of that temporary sibling.
      if (
        track?.matches(
          '[data-tab-bar-group],[data-lenso-slot="tabs-list"],[data-lenso-slot="notification"]',
        )
      )
        foreground = track;
    }
  }
  // Portals inherit the trigger paint stack, but sample at the panel bounds.
  if (anchor?.isConnected && anchor.ownerDocument === element.ownerDocument) foreground = anchor;
  let inner: BackdropLayer[] = [];
  let foregroundStyle = reads.style(foreground);
  let nearest: { source: HTMLElement; layers: BackdropLayer[] } | undefined;
  function finish(source: HTMLElement, layers: BackdropLayer[]) {
    if (layers.length) localLayers.set(element, layers);
    return source;
  }
  function stop() {
    return nearest ? finish(nearest.source, nearest.layers) : null;
  }
  for (
    let host = composedParent(foreground);
    host && host !== document.documentElement;
    host = composedParent(host)
  ) {
    // Do not turn a usable local plane into a full-document capture.
    if (host === document.body && nearest) return stop();
    visit(host);
    const contents = paintChildren(host);
    if (
      !box.width ||
      !box.height ||
      host.hasAttribute(mark) ||
      contents.length > budget.remaining ||
      (host.shadowRoot && foreground.parentNode !== host.shadowRoot)
    )
      return stop();
    budget.remaining -= contents.length;
    const css = reads.style(host);
    if (css.overflowX !== "visible" || css.overflowY !== "visible") {
      box = lensCoverage(element, box, reads, host);
      if (!box.width || !box.height) return stop();
    }
    // A nested lens fully inside a parent can reuse its completed face.
    // Sibling faces require a separate ordered composite below.
    if (
      !inner.length &&
      host.dataset["copy"] === "image" &&
      (css.overflow === "hidden" || css.overflow === "clip" || insideCorners(css, host, box))
    ) {
      const face = host.querySelector<HTMLCanvasElement>(":scope > canvas[data-glass-renderer]");
      if (face && parentFrames.has(face) && !face.hidden && !face.style.visibility) {
        const at = face.getBoundingClientRect();
        if (
          at.left <= box.left &&
          at.right >= box.right &&
          at.top <= box.top &&
          at.bottom >= box.bottom
        )
          return face;
      }
    }
    if (!plain(css, host, box, true)) return stop();
    const stack = localStack(css, host);
    stack.generated(host, "::before");
    for (const node of contents) {
      if (node === foreground) {
        stack.add(node, foregroundStyle);
        continue;
      }
      if (
        node.nodeType === Node.COMMENT_NODE ||
        (node.nodeType === Node.TEXT_NODE && !node.textContent?.trim())
      )
        continue;
      if (node instanceof Element && opticalLayer(node)) continue;
      if (node instanceof Text) {
        stack.add(node);
        continue;
      }
      if (!(node instanceof HTMLElement || node instanceof SVGSVGElement)) return stop();
      const bounds = node.getBoundingClientRect();
      if (
        bounds.right <= box.left ||
        bounds.bottom <= box.top ||
        bounds.left >= box.right ||
        bounds.top >= box.bottom
      ) {
        if (!(node instanceof HTMLElement)) continue;
        const css = getComputedStyle(node);
        if (!intrudes(node, box, budget, css, bounds)) {
          // A neighboring glass face can cast a shadow without its content
          // intersecting the lens. Never subscribe to that face for a shadow.
          if (
            css.visibility === "visible" &&
            css.opacity !== "0" &&
            shadowReaches(css, bounds, box)
          )
            stack.add({ host: node, shadowOnly: true }, css);
          continue;
        }
      }
      const paint = getComputedStyle(node);
      if (
        paint.opacity === "0" ||
        (paint.visibility === "hidden" && !node.childElementCount && !node.shadowRoot)
      )
        continue;
      stack.add(node, paint);
    }
    stack.generated(host, "::after");
    const layers = stack.sorted(foreground);
    let raw: HTMLElement | undefined;
    for (const node of layers) {
      if (!(node instanceof Element)) continue;
      if (
        node.matches('[data-lenso-backdrop="live"]') ||
        (node.hasAttribute(mark) && node.matches(media))
      )
        return stop();
      if (node.matches('[data-lenso-glass-surface],[data-glass="true"]')) {
        // Only permit edges to a lower direct sibling in this exact stack.
        if (foreground !== element || !completedFace(node)) return stop();
        continue;
      }
      if (layers.length !== 1 || inner.length || !(node instanceof HTMLElement)) continue;
      // A sibling rectangle no longer describes the source plane.
      if (lens !== undefined || css.perspective !== "none") continue;
      const paint = getComputedStyle(node);
      if (paint.content !== "normal" && paint.content !== "none") continue;
      // The raw texture cannot describe letterboxing, padding or a painted
      // border. Capture these as a layer over the local background instead.
      const bounds = node.getBoundingClientRect();
      if (node.matches(media)) {
        if (
          // Raw textures have no screen-space orientation. Paint the media
          // into the transformed card together with its other layers.
          orientedAxes(element, reads) ||
          !canSampleImage(paint) ||
          paint.backgroundImage !== "none" ||
          paint.backgroundColor !== "rgba(0, 0, 0, 0)"
        )
          continue;
        const input = node as MediaSource;
        if (paint.objectFit !== "fill" && mediaSize(input).every((size) => size > 0)) {
          const placed = placedImage(input, paint, bounds);
          if (
            placed.left > box.left + 1 ||
            placed.top > box.top + 1 ||
            placed.right < box.right - 1 ||
            placed.bottom < box.bottom - 1
          )
            continue;
        }
      }
      if (
        (node.matches(media) ||
          (!node.shadowRoot &&
            !node.childNodes.length &&
            !generated(node) &&
            background(paint) &&
            opaquePaint(paint))) &&
        plain(paint, node, box) &&
        !(node instanceof HTMLVideoElement && node.controls) &&
        bounds.left <= box.left &&
        bounds.top <= box.top &&
        bounds.right >= box.right &&
        bounds.bottom >= box.bottom
      ) {
        if (!node.matches(media)) return node;
        // Coverage says nothing about alpha. Preserve the direct source
        // only if discovery finds no underlying paint to composite.
        if (node instanceof HTMLImageElement && opaquePhoto(node)) return node;
        raw = node;
      }
    }
    layers.push(...inner);
    const scope = host.hasAttribute("data-lenso-glass-scope") || host === document.body;
    const painted =
      css.boxShadow.includes("inset") ||
      (css.borderImageSource && css.borderImageSource !== "none") ||
      css.backgroundImage !== "none" ||
      css.backgroundColor !== "rgba(0, 0, 0, 0)";
    const filtered = css.backdropFilter && css.backdropFilter !== "none";
    if (raw && !painted && !filtered) {
      if (scope) return raw;
      nearest ??= { source: raw, layers: [] };
    }
    if (painted || filtered || layers.length) {
      const bounds = reads.box(host);
      const covers =
        bounds.left <= box.left &&
        bounds.top <= box.top &&
        bounds.right >= box.right &&
        bounds.bottom >= box.bottom;
      if (covers && !filtered && (layers.length || background(css))) {
        // An opaque local source terminates the walk. A transparent one
        // remains usable if an outer boundary cannot be traversed.
        // A rounded opaque card can expose the layer underneath. Keep
        // walking until that layer is available to the local compositor.
        if (scope || (opaquePaint(css) && insideCorners(css, host, box)))
          return finish(host, layers);
        nearest ??= { source: host, layers };
      }
      if (scope || (!covers && css.overflow !== "visible")) return stop();
      if (
        painted ||
        filtered ||
        css.transform !== "none" ||
        css.scale !== "none" ||
        css.rotate !== "none" ||
        css.overflow !== "visible" ||
        parseFloat(css.borderWidth) > 0
      )
        inner = [{ host, below: layers }];
      else inner = layers;
    } else if (scope) return stop();
    // A plain in-flow wrapper does not isolate an absolutely positioned lens.
    // Carry its stacking level outward so a positioned scroller behind the
    // wrapper is not sorted above the lens. Stop at a real stacking context.
    if (
      stack.level(css) ||
      css.contain !== "none" ||
      css.willChange !== "auto" ||
      css.containerType !== "normal" ||
      css.zIndex !== "auto" ||
      foregroundStyle.position === "static"
    )
      foregroundStyle = css;
    foreground = host;
  }
  return stop();
}

// Share observation between controls in a local stack. Don't observe the
// contents of controls: presenting a texture must not schedule another read.
const scopes = new WeakMap<HTMLElement, { listeners: Set<() => void>; stop: () => void }>();
function observeScope(root: HTMLElement, update: () => void) {
  let scope = scopes.get(root);
  if (!scope) {
    const listeners = new Set<() => void>();
    let frame = 0;
    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          for (const listener of listeners) listener();
        });
    };
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    const observer = new MutationObserver((records) => {
      if (
        records.some(
          (r) => r.type === "childList" && (r.target === root || r.target === root.shadowRoot),
        )
      )
        bind();
      schedule();
    });
    function bind() {
      observer.disconnect();
      resize?.disconnect();
      const attributes = {
        attributes: true,
        attributeFilter: [
          "class",
          "style",
          "hidden",
          "data-copy",
          mark,
          "controls",
          "src",
          "srcset",
          "width",
          "height",
        ],
      };
      observer.observe(root, { ...attributes, childList: true });
      resize?.observe(root);
      if (root.shadowRoot) observer.observe(root.shadowRoot, { childList: true });
      const contents = paintChildren(root);
      if (contents.length > 32768) return;
      for (const child of contents) {
        if (!(child instanceof Element)) continue;
        if (opticalLayer(child)) continue;
        observer.observe(child, {
          ...attributes,
          childList:
            child.matches("div,section,span") &&
            !child.matches("[data-lenso-glass-surface],[data-glass]"),
        });
        resize?.observe(child);
      }
    }
    function assigned() {
      bind();
      schedule();
    }
    if (root instanceof HTMLSlotElement) root.addEventListener("slotchange", assigned);
    bind();
    // Intrinsic dimensions can change without resizing a fixed CSS box.
    const events = ["load", "loadedmetadata", "resize"];
    for (const event of events) root.addEventListener(event, schedule, true);
    scope = {
      listeners,
      stop() {
        if (root instanceof HTMLSlotElement) root.removeEventListener("slotchange", assigned);
        for (const event of events) root.removeEventListener(event, schedule, true);
        observer.disconnect();
        resize?.disconnect();
        cancelAnimationFrame(frame);
        scopes.delete(root);
      },
    };
    scopes.set(root, scope);
  }
  scope.listeners.add(update);
  return () => {
    scope.listeners.delete(update);
    if (!scope.listeners.size) scope.stop();
  };
}

// Keep only the scopes visited on the last lookup. A nearby opaque source
// isolates its controls from unrelated changes further up the application.
export function watchAutomaticBackdrop(
  element: HTMLElement,
  update: () => void,
  anchor?: HTMLElement | null,
) {
  const subscriptions = new Map<HTMLElement, () => void>();
  return {
    read() {
      const previous = localLayers.get(element);
      const stale = new Set(subscriptions.keys());
      const source = automaticBackdrop(
        element,
        (root) => {
          if (!stale.delete(root))
            subscriptions.set(
              root,
              observeScope(root, () => {
                update();
                // Document mutation observers do not cross shadow boundaries.
                if (root.shadowRoot || root.getRootNode() instanceof ShadowRoot)
                  invalidateLayers.get(element)?.();
              }),
            );
        },
        anchor,
      );
      const next = localLayers.get(element);
      if (
        previous &&
        next &&
        (previous.length !== next.length ||
          previous.some((layer, i) => !sameLayer(layer, next[i]!)))
      )
        invalidateLayers.get(element)?.();
      for (const root of stale) {
        subscriptions.get(root)!();
        subscriptions.delete(root);
      }
      return source;
    },
    stop() {
      localLayers.delete(element);
      for (const stop of subscriptions.values()) stop();
      subscriptions.clear();
    },
  };
}

// Fusion owns the sampled plane while joined. Retiring the member copies
// also returns their texture reservations before the group is uploaded.
export const fusionSubscriptions = new WeakMap<HTMLElement, () => void>();
export function setFused(member: HTMLElement, joined: boolean) {
  if (member.hasAttribute("data-lenso-glass-fused") === joined) return;
  member.toggleAttribute("data-lenso-glass-fused", joined);
  fusionSubscriptions.get(member)?.();
}
