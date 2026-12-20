import { holdPopupExit, finishPopupExit, cancelPopupExit } from "./popup-exit.js";
import { useCallback, useLayoutEffect, useState, type Ref, type RefObject } from "react";
import { presentMenuFeedback } from "./menu-feedback.js";
import { afterMenuPlacement, retainMenuChild } from "./menu-placement.js";
import { presentCascadingSubmenu } from "./submenu-cascade.js";
import { assignRef } from "./ref.js";
import { createSpring } from "@lenso/glass/motion";

const clamp = (n: number) => Math.min(1, Math.max(0, n));

// Siblings can overlap while returning. Only the last child restores the parent.
const parents = new WeakMap<HTMLElement, ReturnType<typeof createParentMotion>>();
const parentScale = (progress: number) => 1 - 0.04 * progress;
function createParentMotion(surface: HTMLElement, content: HTMLElement) {
  const previous = {
    surfaceScale: surface.style.scale,
    contentScale: content.style.scale,
    opacity: content.style.opacity,
    pointer: content.style.pointerEvents,
    surfaceOrigin: surface.style.transformOrigin,
    contentOrigin: content.style.transformOrigin,
  };
  const children = new Map<object, number>();
  let applied: number | undefined;
  const paint = () => {
    const progress = Math.max(0, ...children.values());
    // Reversing siblings can repaint without changing the dominant scale.
    if (progress === applied) return;
    if (applied === undefined) {
      content.style.pointerEvents = "none";
      surface.style.transformOrigin = content.style.transformOrigin = "top center";
    }
    applied = progress;
    surface.style.scale = content.style.scale = String(parentScale(progress));
    content.style.opacity = String(1 - 0.55 * progress);
  };
  return {
    retain() {
      const child = {};
      children.set(child, 0);
      paint();
      let active = true;
      return {
        paint(progress: number) {
          if (!active) return 1;
          const before = parentScale(applied!);
          children.set(child, progress);
          paint();
          return parentScale(applied!) / before;
        },
        release() {
          if (!active) return;
          active = false;
          children.delete(child);
          if (children.size) return paint();
          surface.style.scale = previous.surfaceScale;
          content.style.scale = previous.contentScale;
          content.style.opacity = previous.opacity;
          content.style.pointerEvents = previous.pointer;
          surface.style.transformOrigin = previous.surfaceOrigin;
          content.style.transformOrigin = previous.contentOrigin;
          parents.delete(content);
        },
      };
    },
  };
}

function retainParentMotion(surface: HTMLElement, content: HTMLElement) {
  let motion = parents.get(content);
  if (!motion) {
    motion = createParentMotion(surface, content);
    parents.set(content, motion);
  }
  return motion.retain();
}

// A top-layer child does not move when its parent content scales about
// the top center. For custom transforms or inline popups measure after paint.
function scalePivot(
  parent: HTMLElement,
  content: HTMLElement,
  item: HTMLElement,
  child: HTMLElement,
) {
  if (
    content.parentElement !== parent ||
    item.parentElement !== content ||
    !("popover" in parent) ||
    !parent.matches(":popover-open") ||
    !child.matches(":popover-open")
  )
    return;
  const popup = getComputedStyle(parent);
  const body = getComputedStyle(content);
  if (
    (popup.transform !== "none" && popup.transform !== "matrix(1, 0, 0, 1, 0, 0)") ||
    popup.rotate !== "none" ||
    popup.perspective !== "none" ||
    body.transform !== "none" ||
    body.rotate !== "none" ||
    body.perspective !== "none" ||
    body.transformOrigin !== `${content.offsetWidth / 2}px 0px`
  )
    return;
  return content.getBoundingClientRect();
}

/** A shared item becomes the child panel's title; native Menu still owns focus. */
export function useSubmenuPopupRef(
  ref: Ref<HTMLDivElement>,
  trigger: RefObject<HTMLElement | null> | undefined,
  unmount: (() => void) | undefined,
  stacked: boolean,
) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const item = trigger?.current;
    const parent = item?.closest<HTMLElement>('[data-lenso-slot="menu-popup"]');
    if (
      !element ||
      !item ||
      !parent ||
      !unmount ||
      element.getAttribute("data-presentation") === "sheet"
    )
      return;
    if (!stacked) return presentCascadingSubmenu(element, item, parent, unmount);
    element.setAttribute("data-menu-motion", "stacked");
    let release = retainMenuChild(parent);
    let retained = true;
    const surface = element.querySelector<HTMLElement>('[data-lenso-slot="menu-surface"]')!;
    const heading = element.querySelector<HTMLElement>('[data-lenso-slot="menu-submenu-heading"]')!;
    const body = element.querySelector<HTMLElement>('[data-lenso-slot="menu-submenu-body"]')!;
    const parentSurface = parent.querySelector<HTMLElement>('[data-lenso-slot="menu-surface"]')!;
    const parentContent = parent.querySelector<HTMLElement>('[data-lenso-slot="menu-content"]')!;
    const previousItemOpacity = item.style.opacity;
    // Measure feedback before parent motion changes both layers' transforms.
    const disposeFeedback = presentMenuFeedback(element);
    let parentMotion = retainParentMotion(parentSurface, parentContent);
    const content = heading.parentElement!;
    const titlePrevious = {
      opacity: heading.style.opacity,
      transform: heading.style.transform,
      origin: heading.style.transformOrigin,
      weight: heading.style.fontWeight,
      chevron: heading.style.getPropertyValue("--lg-submenu-chevron-rotation"),
      overflow: content.style.overflow,
    };
    heading.style.transformOrigin = "0 0";
    surface.style.setProperty("--lg-menu-surface-opacity", "0");
    body.style.opacity = heading.style.opacity = "0";
    let spring: ReturnType<typeof createSpring> | undefined;
    let observer: MutationObserver | undefined;
    const cancelPlacement = afterMenuPlacement(element, (placed) => {
      // A pointer-opened submenu can leave focus on the covered parent row in
      // WebKit. The next Escape then dismisses the parent along with its child.
      let popupBox = placed;
      if (element.hasAttribute("data-open") && element.ownerDocument.activeElement === item) {
        heading.focus({ preventScroll: true });
        // Focus handlers may have changed the popup layout since placement.
        popupBox = element.getBoundingClientRect();
      }
      const titleBox = heading.getBoundingClientRect();
      const initialScaleX = popupBox.width / element.offsetWidth || 1;
      const initialScaleY = popupBox.height / element.offsetHeight || 1;
      const titleLayout = {
        x: (titleBox.x - popupBox.x) / initialScaleX,
        y: (titleBox.y - popupBox.y) / initialScaleY,
      };
      const target = surface.getBoundingClientRect();

      const width = surface.offsetWidth,
        height = surface.offsetHeight;
      const sourceWeight = parseFloat(getComputedStyle(item).fontWeight) || 400;
      const titleWeight = parseFloat(getComputedStyle(heading).fontWeight) || 600;
      const radius = getComputedStyle(element).borderTopLeftRadius;
      let leaving = !element.hasAttribute("data-open");
      const paint = (value: number, initial = false) => {
        const t = clamp(value);
        // At rest neither transform depends on the row. Reading it after
        // scaling the parent would force layout just to discard both boxes.
        if (t === 1) {
          parentMotion.paint(t);
          surface.style.transform = "";
          heading.style.transform = titlePrevious.transform;
        } else {
          const pivot = initial ? undefined : scalePivot(parent, parentContent, item, element);
          if (!pivot) parentMotion.paint(t);
          const from = item.getBoundingClientRect();
          // The retained parent is already at progress zero. Use the placement
          // snapshot only for this synchronous paint, never for a later reversal.
          const now = initial ? popupBox : element.getBoundingClientRect();
          // Read the popup and row before writing either child transform.
          const scaleX = initial ? initialScaleX : now.width / element.offsetWidth || 1;
          const scaleY = initial ? initialScaleY : now.height / element.offsetHeight || 1;
          const titleX = now.x + titleLayout.x * scaleX;
          const titleY = now.y + titleLayout.y * scaleY;
          // Match the parent's current scale, not its row width: stretching the
          // entire row also stretches glyphs when child and parent widths differ.
          const rowWidth = item.offsetWidth * scaleX;
          const rowHeight = item.offsetHeight * scaleY;
          if (pivot) {
            // Finish all reads before changing scale. Use the effective ratio
            // since a reversing sibling may still control the parent's scale.
            const ratio = parentMotion.paint(t);
            const x = pivot.x + pivot.width / 2;
            from.x = x + (from.x - x) * ratio;
            from.y = pivot.y + (from.y - pivot.y) * ratio;
            from.width *= ratio;
            from.height *= ratio;
          }
          const fromScaleX = from.width / rowWidth || 1;
          const fromScaleY = from.height / rowHeight || 1;
          const dx = now.x - popupBox.x,
            dy = now.y - popupBox.y;
          if (initial) surface.style.setProperty("--lg-map-radius", radius);
          surface.style.transform = `translate(${(from.x - target.x - dx) * (1 - t)}px, ${(from.y - target.y - dy) * (1 - t)}px) scale(${(from.width + (width - from.width) * t) / width}, ${(from.height + (height - from.height) * t) / height})`;
          heading.style.transform = `translate(${((from.x - titleX) * (1 - t)) / scaleX}px, ${((from.y - titleY) * (1 - t)) / scaleY}px) scale(${fromScaleX + (1 - fromScaleX) * t}, ${fromScaleY + (1 - fromScaleY) * t})`;
        }
        const opacity = String(clamp(t / 0.2));
        if (surface.style.getPropertyValue("--lg-menu-surface-opacity") !== opacity)
          surface.style.setProperty("--lg-menu-surface-opacity", opacity);
        // Move the actual title to its own unscaled layout; no glyph swap at rest.
        if (heading.style.opacity !== "1") heading.style.opacity = "1";
        const weightProgress = t * t * (3 - 2 * t);
        const weight = String(
          Math.round(sourceWeight + (titleWeight - sourceWeight) * weightProgress),
        );
        if (heading.style.fontWeight !== weight) heading.style.fontWeight = weight;
        heading.style.setProperty("--lg-submenu-chevron-rotation", `${90 * t}deg`);
        const overflow = t === 1 ? titlePrevious.overflow : "visible";
        if (content.style.overflow !== overflow) content.style.overflow = overflow;
        if (item.style.opacity !== "0") item.style.opacity = "0";
        body.style.opacity = String(clamp((t - 0.2) / 0.8));
        body.style.transform = t === 1 ? "" : `translateY(${8 * (1 - t)}px)`;
        if (leaving && value === 0) {
          item.style.opacity = previousItemOpacity;
          heading.style.opacity = "0";
          parentMotion.release();
          release();
          retained = false;
          finishPopupExit(element);
          unmount();
        }
      };
      spring = createSpring(0, 600, 2 * Math.sqrt(600), paint);
      paint(0, true);
      const sync = () => {
        const closing = !element.hasAttribute("data-open") || !parent.hasAttribute("data-open");
        if (closing && element.hasAttribute("data-menu-child-count")) return;
        if (closing) holdPopupExit(element);
        else cancelPopupExit(element);
        leaving = closing;
        if (!leaving) {
          if (!retained) {
            release = retainMenuChild(parent);
            parentMotion = retainParentMotion(parentSurface, parentContent);
            retained = true;
          }
          item.style.setProperty("opacity", "0");
        }
        const stiffness = leaving ? 900 : 600;
        spring!.tune(stiffness, 2 * Math.sqrt(stiffness));
        spring!.set(leaving ? 0 : 1);
      };
      observer = new MutationObserver(sync);
      observer.observe(element, {
        attributes: true,
        attributeFilter: ["data-open", "data-menu-child-count"],
      });
      observer.observe(parent, { attributes: true, attributeFilter: ["data-open"] });
      sync();
    });
    return () => {
      cancelPlacement();
      observer?.disconnect();
      element.removeAttribute("data-menu-motion");
      spring?.stop();
      cancelPopupExit(element);
      disposeFeedback();
      heading.style.opacity = titlePrevious.opacity;
      heading.style.transform = titlePrevious.transform;
      heading.style.transformOrigin = titlePrevious.origin;
      heading.style.fontWeight = titlePrevious.weight;
      if (titlePrevious.chevron)
        heading.style.setProperty("--lg-submenu-chevron-rotation", titlePrevious.chevron);
      else heading.style.removeProperty("--lg-submenu-chevron-rotation");
      content.style.overflow = titlePrevious.overflow;
      item.style.opacity = previousItemOpacity;
      parentMotion.release();
      release();
    };
  }, [element, trigger, unmount, stacked]);
  return useCallback(
    (node: HTMLDivElement | null) => {
      setElement(node);
      const cleanup = assignRef(ref, node);
      return () => {
        setElement(null);
        cleanup();
      };
    },
    [ref],
  );
}
