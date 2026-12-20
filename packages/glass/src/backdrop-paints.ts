import { createNativePreferences } from "./native-preferences.js";
import { toneCSS } from "./material-tone.js";
import * as stylex from "@stylexjs/stylex";
import { liquidMaterialStyles } from "@lenso/tokens/materials";
import { observeBackdrop } from "./backdrop-scheduler.js";
import { watchCopy } from "./backdrop.js";
let nextPaintId = 0;

/** Paint beside the isolated foreground, in its parent's original clipping/stacking scope. */
export function paintMaterialBackdrop(
  element: HTMLElement,
  liquid = false,
  clipMask = false,
  onReady?: () => void,
): () => void {
  return createMaterialBackdrop(element, liquid, clipMask, onReady);
}

// The menu's texture subscription is registered first. Run after its
// first write, including when geometry waits for this frame's transform.
// Once a native fallback is needed it handles subsequent coverage changes.
export function paintSceneFallback(
  element: HTMLElement,
  source: HTMLElement,
  panel?: (element: HTMLElement) => () => void,
) {
  const surface = panel ? element.parentElement : null;
  const hidden = () => surface?.style.getPropertyValue("--lg-menu-surface-opacity") === "0";
  let stopped = false;
  let release: (() => void) | undefined;
  const check = () => {
    if (stopped || release || element.hasAttribute("data-copy")) return;
    observer.disconnect();
    release = panel ? panel(element) : paintMaterialBackdrop(element, true);
  };
  const observer = new MutationObserver(() => {
    if (waiting) {
      if (!hidden()) first.invalidate();
    } else check();
  });
  let waiting = false;
  const first = observeBackdrop({
    element,
    source,
    prepare() {},
    read: () => () => {
      if (stopped) return;
      // Stacked children have no texture until the first visible pose.
      // Recheck after the producer writes that pose, even on a paused scene.
      if (surface && hidden() && !element.hasAttribute("data-copy")) {
        if (!waiting) observer.observe(surface, { attributes: true, attributeFilter: ["style"] });
        waiting = true;
        return;
      }
      waiting = false;
      observer.disconnect();
      first.stop();
      observer.observe(element, { attributes: true, attributeFilter: ["data-copy"] });
      check();
    },
  });
  return () => {
    stopped = true;
    first.stop();
    observer.disconnect();
    release?.();
  };
}

/** Moving surfaces use native paints while their fitted optics are deferred. */
export function paintMovingMaterialBackdrop(element: HTMLElement): () => void {
  return createMaterialBackdrop(element, true, false, undefined, createNativePreferences(element));
}

export function materialBackdropTone(
  style: CSSStyleDeclaration,
  size: { width: number; height: number },
  clarity?: number,
) {
  const value = (name: string) => style.getPropertyValue(name).trim();
  const amount = parseFloat(value("--lg-material-size"));
  return toneCSS({
    mode: value("--lenso-material-action-mode") === "dark" ? "dark" : "light",
    size: Math.max(
      0,
      Math.min(1, Number.isFinite(amount) ? amount : (Math.min(size.width, size.height) - 60) / 60),
    ),
    clarity:
      value("--apple-material-profile") === "clear"
        ? 1
        : (clarity ?? (Number(value("--lenso-glass-clarity")) || 0)),
  });
}

// A native popup and its ::backdrop live above ordinary DOM siblings. Keep its
// calibrated paint on the popup, above the modal dimmer.
function paintNativePopup(
  element: HTMLElement,
  onReady?: () => void,
  preference?: ReturnType<typeof createNativePreferences>,
) {
  const property = "--lenso-native-material-filter";
  const original = element.style.getPropertyValue(property);
  const priority = element.style.getPropertyPriority(property);
  const paintId = `material-${++nextPaintId}`;
  let previous = "";
  let notified = false;
  let stopped = false;
  const prepare = (style: CSSStyleDeclaration, size: { width: number; height: number }) => {
    const preferred = preference?.read(style);
    const blur = preferred?.blur ?? (style.getPropertyValue("--lg-blur").trim() || "15.3px");
    const opacity = style.getPropertyValue("--lenso-glass-face-opacity").trim() || "1";
    const filter = preferred?.opaque
      ? "none"
      : `blur(${blur}) ${materialBackdropTone(style, size, preferred?.clarity)} opacity(${opacity})`;
    return () => {
      if (stopped) return;
      preference?.apply(preferred);
      if (filter !== previous) {
        previous = filter;
        element.style.setProperty(property, filter);
      }
      if (element.getAttribute("data-material-paints") !== paintId)
        element.setAttribute("data-material-paints", paintId);
      if (!notified) {
        notified = true;
        onReady?.();
      }
    };
  };
  prepare(getComputedStyle(element), {
    width: element.offsetWidth,
    height: element.offsetHeight,
  })();
  const subscription = observeBackdrop({
    element,
    source: element,
    prepare() {},
    read(_change, reads) {
      return prepare(reads.style(element), reads.size(element));
    },
  });
  const stopVisibility = watchCopy(element, (active) => subscription.visible(active));
  return () => {
    stopped = true;
    stopVisibility();
    subscription.stop();
    preference?.destroy();
    if (element.getAttribute("data-material-paints") === paintId)
      element.removeAttribute("data-material-paints");
    if (original) element.style.setProperty(property, original, priority);
    else element.style.removeProperty(property);
  };
}

function createMaterialBackdrop(
  element: HTMLElement,
  liquid: boolean,
  clipMask: boolean,
  onReady?: () => void,
  preference?: ReturnType<typeof createNativePreferences>,
): () => void {
  if (
    liquid &&
    element.matches("[popover], dialog") &&
    ["medium", "large"].includes(
      getComputedStyle(element).getPropertyValue("--apple-material-profile").trim(),
    )
  )
    return paintNativePopup(element, onReady, preference);
  const foreground =
    liquid && element.hasAttribute("data-material-lens") ? element.parentElement! : element;
  let anchor = foreground;
  let branch = foreground;
  const target = element.getBoundingClientRect();
  for (
    let node = foreground.parentElement;
    node && node !== document.body;
    branch = node, node = node.parentElement
  ) {
    const style = getComputedStyle(node);
    // Keep paints inside the clipping owner; hoisting across an isolated
    // scroller places them beneath its content.
    if (style.overflowX !== "visible" || style.overflowY !== "visible") break;
    // A painted ancestor supplies the blend backdrop. Transparent positioning
    // scopes (notably Toast.Viewport) must not isolate it again.
    if (
      style.backgroundImage !== "none" ||
      !["transparent", "rgba(0, 0, 0, 0)"].includes(style.backgroundColor)
    )
      break;
    let painted = false;
    for (
      let sibling = branch.previousElementSibling;
      sibling;
      sibling = sibling.previousElementSibling
    ) {
      if (sibling.hasAttribute("data-material-local-paints")) continue;
      const paint = getComputedStyle(sibling);
      if (
        paint.backgroundImage === "none" &&
        ["transparent", "rgba(0, 0, 0, 0)"].includes(paint.backgroundColor) &&
        !["IMG", "VIDEO", "CANVAS", "SVG"].includes(sibling.tagName.toUpperCase())
      )
        continue;
      const box = sibling.getBoundingClientRect();
      if (
        box.left <= target.left &&
        box.top <= target.top &&
        box.right >= target.right &&
        box.bottom >= target.bottom
      ) {
        painted = true;
        break;
      }
    }
    if (painted) break;
    if (
      style.isolation === "isolate" ||
      style.zIndex !== "auto" ||
      ["fixed", "sticky"].includes(style.position) ||
      style.transform !== "none" ||
      Number(style.opacity) !== 1 ||
      style.filter !== "none"
    )
      anchor = node;
  }
  const container = document.createElement("div");
  const paintId = `material-${++nextPaintId}`;
  container.setAttribute("aria-hidden", "true");
  container.setAttribute("inert", "");
  container.setAttribute("data-material-local-paints", paintId);
  container.className = stylex.props(liquidMaterialStyles.livePaintContainer).className ?? "";
  // Keep floating paints in their positioning owner so Safari's browser chrome
  // and compositor scrolling move the paint and controls together, without a JS handoff.
  const fixed = ["fixed", "sticky"].includes(getComputedStyle(anchor).position);
  const anchored = anchor !== foreground && fixed;
  const createLayer = () => {
    const layer = document.createElement("div");
    layer.className =
      stylex.props(
        fixed && !anchored ? liquidMaterialStyles.livePaint : liquidMaterialStyles.localPaint,
      ).className ?? "";
    container.append(layer);
    return layer;
  };
  const layers = [createLayer()];
  if (anchored) anchor.prepend(container);
  else anchor.before(container);
  let previous = "";
  let stopped = false;
  let notified = false;
  const subscription = observeBackdrop({
    element,
    source: foreground,
    layer: container,
    prepare() {},
    read(_change, reads) {
      // A copied photo owns the face only while it still covers this lens.
      // Keep the live-page material ready for fixed controls scrolling past it.
      if (element.hasAttribute("data-copy"))
        return () => {
          if (stopped) return;
          container.style.display = "none";
          if (element.getAttribute("data-material-paints") === paintId)
            element.removeAttribute("data-material-paints");
          previous = "";
        };
      const style = reads.style(element);
      const preferred = preference?.read(style);
      if (preferred?.opaque)
        return () => {
          if (stopped) return;
          preference!.apply(preferred);
          if (element.getAttribute("data-material-paints") !== paintId)
            element.setAttribute("data-material-paints", paintId);
          for (const layer of layers)
            if (layer.style.display !== "none") layer.style.display = "none";
          previous = "";
        };
      const rootStyle = reads.style(foreground);
      // A masked menu trigger still receives source changes while its popup is open.
      if (
        parseFloat(rootStyle.opacity) === 0 ||
        (liquid && foreground !== element && parseFloat(style.opacity) === 0)
      )
        return () => {
          if (stopped) return;
          container.style.display = "none";
          preference?.apply(preferred);
          if (element.getAttribute("data-material-paints") !== paintId)
            element.setAttribute("data-material-paints", paintId);
          previous = "";
          if (!notified) {
            notified = true;
            onReady?.();
          }
        };
      const anchorStyle = reads.style(anchor);
      const value = (name: string) => style.getPropertyValue(name).trim();
      const profile = value("--apple-material-profile");
      let paints = !liquid
        ? [
            [value("--material-upper"), value("--lenso-material-upper-blend")],
            [value("--material-lower"), value("--material-lower-blend")],
          ]
        : profile === "small"
          ? value("--lenso-material-action-mode") === "dark"
            ? [["rgb(153 153 153 / .17)", "luminosity"]]
            : [
                // Fused black 25%, white 25%, then #444 Linear Dodge 60%.
                ["rgb(238.9714285714 238.9714285714 238.9714285714 / .4375)", "normal"],
                ["rgb(248 248 248 / .2)", "luminosity"],
              ]
          : profile === "clear"
            ? [
                [value("--lenso-clear-paint-1"), "luminosity"],
                [value("--lenso-clear-paint-2"), "plus-lighter"],
              ]
            : [1, 2, 3].map((index) => [
                value(`--lenso-panel-paint-${index}`),
                value(`--lenso-panel-blend-${index}`),
              ]);
      const box = reads.box(element);
      const size = reads.size(element);
      const calibrated =
        liquid &&
        !profile.includes("knob") &&
        element.dataset["variant"] !== "prominent" &&
        element.dataset["variant"] !== "filled";
      const tone = calibrated ? materialBackdropTone(style, size, preferred?.clarity) : "";
      if (calibrated && profile !== "small") paints = [];
      else if (calibrated) {
        // A native filter transforms the live backdrop but supplies no backing
        // paint of its own. Retain the material recipe when a photo copy retires.
        const clarity =
          profile === "clear"
            ? 1
            : (preferred?.clarity ?? (Number(value("--lenso-glass-clarity")) || 0));
        paints = paints.map(([color, blend]) => [
          `color-mix(in srgb, ${color} ${(1 - clarity) * 100}%, transparent)`,
          blend ?? "normal",
        ]);
      }

      let parent = layers[0]!.offsetParent as HTMLElement | null;
      if (parent === document.body) {
        const body = reads.style(parent);
        if (body.position === "static" && body.transform === "none" && body.filter === "none")
          parent = null;
      }
      const parentBox = parent ? reads.box(parent) : null;
      const parentSize = parent ? reads.size(parent) : null;
      const sx = parentBox && parentSize?.width ? parentBox.width / parentSize.width : 1;
      const sy = parentBox && parentSize?.height ? parentBox.height / parentSize.height : 1;
      const x =
        parent && parentBox
          ? (box.left - parentBox.left) / sx + parent.scrollLeft - parent.clientLeft
          : box.left + (fixed && !anchored ? 0 : window.scrollX);
      const y =
        parent && parentBox
          ? (box.top - parentBox.top) / sy + parent.scrollTop - parent.clientTop
          : box.top + (fixed && !anchored ? 0 : window.scrollY);
      const transform = reads.paintTransform(element, x, y, box.width / sx, box.height / sy);
      const blur = preferred?.blur ?? value(liquid ? "--lg-blur" : "--material-blur");
      let opacity =
        Number(rootStyle.opacity) * (liquid && foreground !== element ? Number(style.opacity) : 1);
      if (liquid)
        opacity *=
          Number(style.getPropertyValue("--lenso-glass-face-opacity").trim() || 1) *
          Number(style.getPropertyValue("--lenso-fusion-opacity").trim() || 1);
      let top = box.top,
        left = box.left,
        right = box.right,
        bottom = box.bottom;
      for (
        let node = foreground.parentElement;
        node && node !== anchor.parentElement;
        node = node.parentElement
      ) {
        const ancestorStyle = reads.style(node);
        opacity *= Number(ancestorStyle.opacity);
        const clip = reads.box(node);
        if (ancestorStyle.overflowX !== "visible") {
          left = Math.max(left, clip.left);
          right = Math.min(right, clip.right);
        }
        if (ancestorStyle.overflowY !== "visible") {
          top = Math.max(top, clip.top);
          bottom = Math.min(bottom, clip.bottom);
        }
      }
      const clipX = box.width / (size.width || 1) || 1;
      const clipY = box.height / (size.height || 1) || 1;
      const vectorClip = clipMask && style.clipPath !== "none";
      const clipped =
        top !== box.top || right !== box.right || bottom !== box.bottom || left !== box.left;
      const values = {
        width: `${size.width}px`,
        height: `${size.height}px`,
        transform,
        "border-radius": style.borderRadius,
        "mask-image":
          vectorClip && clipped
            ? "linear-gradient(white, white)"
            : clipMask
              ? style.maskImage
              : "none",
        "mask-position":
          vectorClip && clipped
            ? `${(left - box.left) / clipX}px ${(top - box.top) / clipY}px`
            : "0 0",
        "mask-size":
          vectorClip && clipped
            ? `${Math.max(0, right - left) / clipX}px ${Math.max(0, bottom - top) / clipY}px`
            : "auto",
        "mask-repeat": "no-repeat",
        "color-scheme": style.colorScheme,
        "z-index": anchored ? "-1" : clipMask ? rootStyle.zIndex : anchorStyle.zIndex,
        "clip-path": vectorClip
          ? style.clipPath
          : !clipped
            ? "none"
            : `inset(${Math.max(0, top - box.top) / clipY}px ${Math.max(0, box.right - right) / clipX}px ${Math.max(0, box.bottom - bottom) / clipY}px ${Math.max(0, left - box.left) / clipX}px)`,
        opacity: String(opacity),
        visibility: style.visibility,
      };
      const signature = JSON.stringify([paints, blur, tone, values]);
      return () => {
        if (stopped) return;
        container.style.display = "";
        preference?.apply(preferred);
        if (signature === previous) return;
        previous = signature;
        if (element.getAttribute("data-material-paints") !== paintId)
          element.setAttribute("data-material-paints", paintId);
        while (layers.length > paints.length + 1) layers.pop()!.remove();
        while (layers.length < paints.length + 1) layers.push(createLayer());
        layers.forEach((layer, index) => {
          const paint = paints[index - 1];
          const properties = {
            ...values,
            display: index === 0 || paint ? "block" : "none",
            "background-color": paint?.[0] || "transparent",
            "mix-blend-mode": paint?.[1] || "normal",
            "backdrop-filter": index === 0 ? `blur(${blur || "0px"}) ${tone}` : "none",
          };
          for (const [name, value] of Object.entries(properties))
            if (layer.style.getPropertyValue(name) !== value) layer.style.setProperty(name, value);
        });
        if (!notified) {
          notified = true;
          onReady?.();
        }
      };
    },
  });
  const stopVisibility = watchCopy(element, (active) => {
    subscription.visible(active);
    // Empty paint layers still blend their own backgrounds when only their contents are hidden.
    if (!active) container.style.display = "none";
    else if (container.style.display === "none") {
      container.style.removeProperty("display");
      subscription.invalidate();
    }
  });
  return () => {
    stopped = true;
    stopVisibility();
    subscription.stop();
    preference?.destroy();
    container.remove();
    element.removeAttribute("data-material-paints");
  };
}
