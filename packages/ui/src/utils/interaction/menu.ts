// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted: UI SDK owns open state, dismissal, focus, selection and unmount actions.
import { useCallback, useLayoutEffect, useState, type Ref, type RefObject } from "react";
import { createSpring } from "@lenso/glass/motion";
import { createGlassContour } from "@lenso/glass";
import { presentMenuFeedback } from "./menu-feedback.js";
import { afterMenuPlacement } from "./menu-placement.js";
import { holdPopupExit, finishPopupExit, cancelPopupExit } from "./popup-exit.js";
import { assignRef } from "./ref.js";
import { finishMenuPose, sampleMenu, type MenuPose } from "./menu-shape.js";
import { createMenuTimeline } from "./menu-timeline.js";
import { iconMenuDurations, sampleIconMenu } from "./menu-icon-shape.js";

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const writeStyle = (node: HTMLElement, name: string, value: string) => {
  if (node.style.getPropertyValue(name) !== value) node.style.setProperty(name, value);
};
type PopupFamily = "menu" | "select";
// Two menus may share a toolbar while the previous menu is still closing.
const sourceMasks = new WeakMap<
  HTMLElement,
  { previousOpacity: string; previousTransform: string }
>();
const part = (card: HTMLElement, family: PopupFamily, name: string) =>
  card.querySelector<HTMLElement>(
    family === "select" && name === "list"
      ? "[data-select-content]"
      : `[data-lenso-slot="${family}-${name}"]`,
  );

function present(
  card: HTMLElement,
  trigger: HTMLElement,
  unmount: () => void,
  family: PopupFamily,
  morph = true,
) {
  const surface = part(card, family, "surface")!;
  const glyph = part(card, family, "glyph")!;
  const content = part(card, family, family === "select" ? "list" : "content")!;
  const plate = part(card, family, "plate");
  if (!surface || !glyph || !content) return;
  const contour = createGlassContour(surface);
  const updateGlyph = () => {
    glyph.replaceChildren(...[...trigger.childNodes].map((node) => node.cloneNode(true)));
    for (const child of glyph.querySelectorAll("[id], [tabindex]")) {
      child.removeAttribute("id");
      child.removeAttribute("tabindex");
    }
    for (const decoration of glyph.querySelectorAll(
      '[data-material-paint], [data-material-lens], [data-lenso-slot="glass-press-highlight"], [hidden]',
    ))
      decoration.remove();
  };
  if (morph) updateGlyph();
  // The shell morphs inside the popup's layout box. The trigger moves independently.
  const source = trigger.getBoundingClientRect();
  const joined =
    trigger.closest('[data-lenso-glass-group]:not([data-lenso-glass-state="detached"])') !== null;
  const stableSource = trigger.matches('[data-lenso-slot="toolbar"]');
  const target = card.getBoundingClientRect();
  let measuredBox = target;
  const from = { width: source.width, height: source.height };
  const iconOnly =
    trigger.matches('[data-icon="only"]') ||
    (!trigger.textContent?.trim() && !!trigger.querySelector("svg"));
  const iconMenu =
    !morph ||
    (family === "menu" &&
      iconOnly &&
      Math.abs(source.width - source.height) <= 1 &&
      !trigger.querySelector('button, [role="button"]'));
  const circular = iconMenu && morph && !joined && !stableSource;
  if (iconMenu) card.setAttribute("data-menu-motion", morph ? "icon" : "anchored");
  const to = { width: card.offsetWidth, height: card.offsetHeight };
  const start = { x: source.x - target.x, y: source.y - target.y };
  const radius = parseFloat(getComputedStyle(card).borderTopLeftRadius);
  const contentScale =
    parseFloat(getComputedStyle(card).getPropertyValue("--lg-menu-content-start-scale")) || 0.5;
  surface.style.setProperty("--lg-map-radius", `${radius}px`);
  const origin = { x: 0, y: 0 };
  const updateOrigin = () => {
    const centered = family === "menu" || !morph;
    origin.x = centered ? to.width / 2 : start.x + from.width / 2;
    origin.y = centered ? to.height / 2 : start.y + from.height / 2;
    const value = `${origin.x}px ${origin.y}px`;
    card.style.setProperty("--lg-menu-origin", value);
    content.style.transformOrigin = value;
  };
  updateOrigin();
  const mask = {
    previousOpacity: sourceMasks.get(trigger)?.previousOpacity ?? trigger.style.opacity,
    previousTransform: sourceMasks.get(trigger)?.previousTransform ?? trigger.style.transform,
  };
  if (morph) {
    sourceMasks.set(trigger, mask);
    trigger.style.opacity = "var(--lg-menu-trigger-opacity, 1)";
  }
  let glyphBox: DOMRect;
  const measureGlyph = () => {
    const triggerStyle = getComputedStyle(trigger);
    for (const name of [
      "font-family",
      "font-size",
      "font-weight",
      "font-style",
      "line-height",
      "display",
      "box-sizing",
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "border-top-width",
      "border-right-width",
      "border-bottom-width",
      "border-left-width",
      "border-style",
      "align-items",
      "justify-content",
      "flex-direction",
      "flex-wrap",
      "grid-auto-flow",
      "column-gap",
      "row-gap",
      "white-space",
      "direction",
      "text-align",
    ])
      glyph.style.setProperty(name, triggerStyle.getPropertyValue(name));
    glyph.style.borderColor = "transparent";
    glyph.style.width = triggerStyle.width;
    glyph.style.height = triggerStyle.height;
    glyph.style.transformOrigin = "0 0";
    glyph.style.transform = "none";
    glyphBox = glyph.getBoundingClientRect();
    glyph.style.color = triggerStyle.color;
    glyph.style.letterSpacing = triggerStyle.letterSpacing;
  };
  if (morph) measureGlyph();
  let leaving = false;
  let returnScale = 1,
    returnLift = 0;
  const previousTransform = mask.previousTransform;
  const originalTransform =
    previousTransform ||
    (getComputedStyle(trigger).transform === "none" ? "" : getComputedStyle(trigger).transform);
  const measureAnchor = () => {
    const anchor = trigger.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    if (morph) {
      from.width = anchor.width / returnScale;
      from.height = anchor.height / (iconMenu ? returnScale : 1);
    } else {
      from.width = from.height = Math.min(44, anchor.width, anchor.height);
    }
    start.x = anchor.x + (anchor.width - from.width) / 2 - box.x;
    start.y = anchor.y + (anchor.height - from.height) / 2 - returnLift - box.y;
    if (box.width !== measuredBox.width || box.height !== measuredBox.height) {
      measuredBox = box;
      const width = card.offsetWidth;
      const height = card.offsetHeight;
      if (width > 0 && height > 0 && (width !== to.width || height !== to.height)) {
        to.width = width;
        to.height = height;
        updateOrigin();
      }
    }
  };
  // UI SDK waits for popup animations on external controlled closes. Keep its exit
  // pending until the geometry timeline finishes, without animating a CSS property.
  const paintShape = (value: number, liquid?: MenuPose, finished = false) => {
    const t = clamp(value),
      settled = liquid ? finished && !leaving : t === 1;
    const width = Math.max(0.01, liquid?.width ?? from.width + (to.width - from.width) * t);
    const height = Math.max(0.01, liquid?.height ?? from.height + (to.height - from.height) * t);
    const scale = Math.max(0.01, liquid?.zoom ?? contentScale + (1 - contentScale) * t);
    const left = liquid?.left ?? start.x * (1 - t),
      top = liquid?.top ?? start.y * (1 - t);
    const shiftX = iconMenu ? left + width / 2 - origin.x : 0;
    const shiftY = iconMenu
      ? top + height / 2 - origin.y
      : family === "menu"
        ? (top + height / 2 - to.height / 2) * 0.45
        : 0;
    const local = (edge: number, centre: number, shift = 0) =>
      centre + (edge - centre - shift) / scale;
    surface.toggleAttribute("data-material-hidden", leaving && liquid?.opacity === 0);
    const lean = liquid?.lean ?? 0;
    const rotate = lean ? ` rotate(${lean}deg)` : "";
    const surfaceTurn = lean
      ? ` translate(${width / 2}px, ${height / 2}px)${rotate} translate(${-width / 2}px, ${-height / 2}px)`
      : "";
    surface.style.transform = settled
      ? ""
      : `translate(${left}px, ${top}px)${surfaceTurn} scale(${width / to.width}, ${height / to.height})`;
    const corner = liquid?.corner ?? Math.min(radius, width / 2, height / 2);
    const rx = `${(corner * to.width) / width}px`,
      ry = `${(corner * to.height) / height}px`;
    surface.style.borderRadius = settled ? "" : `${rx} / ${ry}`;
    // Fade the lens itself: ancestor opacity cuts off Chromium backdrop input.
    writeStyle(surface, "--lg-menu-surface-opacity", String(liquid?.opacity ?? clamp(t / 0.2)));
    if (sourceMasks.get(trigger) === mask)
      writeStyle(
        trigger,
        "--lg-menu-trigger-opacity",
        String(
          liquid?.triggerOpacity ?? (family === "select" ? Number(t === 0) : 1 - clamp(t / 0.2)),
        ),
      );
    if (liquid && !joined && sourceMasks.get(trigger) === mask) {
      returnScale = Math.max(0.01, liquid.triggerScale);
      returnLift = liquid.triggerLift;
      if (returnScale !== 1 || returnLift !== 0)
        writeStyle(
          trigger,
          "transform",
          `${originalTransform} translateY(${returnLift}px) ${iconMenu ? "scale" : "scaleX"}(${returnScale})`,
        );
      else writeStyle(trigger, "transform", previousTransform);
    }
    const face = !morph
      ? 0
      : (liquid?.glyph ?? (family === "select" && t === 0 ? 0 : 1 - clamp(t / 0.45)));
    writeStyle(glyph, "opacity", String(face));
    // Return the unscaled selected label with its glass rather than above it.
    const glyphX = leaving || circular ? left + (width - from.width) / 2 : start.x;
    const glyphY = leaving || circular ? top + (height - from.height) / 2 : start.y;
    if (face > 0) {
      if (circular) {
        glyph.style.transformOrigin = "center";
        glyph.style.transform = `translate(${glyphX}px, ${glyphY}px)${rotate} scale(${width / glyphBox.width})`;
      } else {
        glyph.style.transform =
          family === "select" && leaving
            ? `translate(${glyphX}px, ${glyphY}px)`
            : `translate(${glyphX}px, ${glyphY}px) scale(${from.width / glyphBox.width}, ${from.height / glyphBox.height})`;
      }
      writeStyle(glyph, "filter", `blur(${4 * (1 - face)}px)`);
    }
    const items = liquid?.items ?? (leaving ? clamp((t - 0.55) / 0.45) : clamp((t - 0.15) / 0.6));
    writeStyle(content, "opacity", String(items));
    content.style.transform = settled
      ? ""
      : family === "menu" || !morph
        ? `translate(${shiftX}px, ${shiftY}px)${rotate} scale(${scale})`
        : `scale(${scale})`;
    writeStyle(
      content,
      "filter",
      settled || items <= 0 ? "" : `blur(${liquid?.blur ?? 6 * (1 - t)}px)`,
    );
    surface.toggleAttribute("data-material-resting", settled);
    contour.paint(width, height, corner, to);
    content.style.clipPath = settled
      ? ""
      : `inset(${local(top, origin.y, shiftY)}px ${to.width - local(left + width, origin.x, shiftX)}px ${to.height - local(top + height, origin.y, shiftY)}px ${local(left, origin.x, shiftX)}px round ${corner / scale}px)`;
    card.toggleAttribute("data-menu-morphing", liquid ? !finished : !settled && value !== 0);
    if (leaving && (liquid ? finished : value === 0)) {
      finishPopupExit(card);
      unmount();
    }
  };
  const shape = createMenuTimeline(
    (time, open) => {
      const source = { ...from, ...start };
      const pose = iconMenu
        ? sampleIconMenu(time, open, source, to, radius)
        : sampleMenu(
            time,
            open,
            source,
            to,
            radius,
            iconOnly || family === "select" || stableSource,
          );
      return family === "menu" ? finishMenuPose(pose, open, source, to, circular) : pose;
    },
    (pose, finished, open) => {
      leaving = !open;
      paintShape(pose.progress, pose, finished);
    },
    !morph || family === "select"
      ? { opening: iconMenuDurations.opening, closing: 299 }
      : iconMenu
        ? iconMenuDurations
        : undefined,
    measureAnchor,
  );
  const motion = {
    ...shape,
    set(target: number, instant = false) {
      leaving = target === 0;
      shape.set(target, instant);
    },
  };
  let opened: boolean | undefined;
  const sync = () => {
    const next = card.hasAttribute("data-open") && !card.hasAttribute("data-ending-style");
    if (!next && card.hasAttribute("data-menu-child-count")) return;
    if (next !== opened) {
      if (next) cancelPopupExit(card);
      else holdPopupExit(card);
      opened = next;
      if (!next && family === "select" && morph) {
        updateGlyph();
        measureGlyph();
      }
      motion.set(next ? 1 : 0);
    }
  };
  const observer = new MutationObserver(sync);
  observer.observe(card, {
    attributes: true,
    attributeFilter: ["data-open", "data-closed", "data-ending-style", "data-menu-child-count"],
  });
  sync();

  const disposeFeedback = presentMenuFeedback(card, family);
  return () => {
    observer.disconnect();
    card.removeAttribute("data-menu-plate-active");
    card.removeAttribute("data-menu-motion");
    shape.stop();
    contour.destroy();
    cancelPopupExit(card);
    surface.setAttribute("data-material-hidden", "");
    surface.removeAttribute("data-material-resting");
    if (sourceMasks.get(trigger) === mask) {
      sourceMasks.delete(trigger);
      trigger.style.removeProperty("--lg-menu-trigger-opacity");
      trigger.style.opacity = mask.previousOpacity;
      trigger.style.transform = previousTransform;
    }
    glyph.replaceChildren();
    glyph.removeAttribute("style");
    card.style.removeProperty("--lg-menu-origin");
    surface.style.removeProperty("--lg-map-radius");
    surface.style.removeProperty("--lg-menu-surface-opacity");
    for (const name of ["width", "height", "opacity", "transform", "border-radius"])
      surface.style.removeProperty(name);
    for (const name of ["transform-origin", "opacity", "transform", "filter", "clip-path"])
      content.style.removeProperty(name);
    card.removeAttribute("data-scrubbing");
    card.removeAttribute("data-pressed");
    if (plate) plate.style.opacity = "0";
    disposeFeedback();
  };
}

function presentAnchored(card: HTMLElement, unmount: () => void, family: PopupFamily) {
  const surface = part(card, family, "surface")!;
  const content = part(card, family, family === "select" ? "list" : "content")!;
  const origin = getComputedStyle(card).getPropertyValue("--transform-origin") || "center";
  const contour = createGlassContour(surface);
  const layout = { width: surface.offsetWidth, height: surface.offsetHeight };
  const radius = parseFloat(getComputedStyle(surface).borderTopLeftRadius);
  surface.style.transformOrigin = origin;
  content.style.transformOrigin = origin;
  let leaving = false;
  const spring = createSpring(0, 600, 46, (value) => {
    if (leaving && card.hasAttribute("data-context-preview-motion")) {
      surface.style.transform = "";
      content.style.transform = "";
      content.style.filter = "";
      return;
    }
    const t = clamp(value);
    const transform = t === 1 ? "" : `scale(${0.5 + 0.5 * t})`;
    const scale = 0.5 + 0.5 * t;
    surface.toggleAttribute("data-material-hidden", leaving && value === 0);
    surface.style.transform = transform;
    surface.style.setProperty("--lg-menu-surface-opacity", String(clamp(t / 0.2)));
    content.style.transform = transform;
    content.style.opacity = String(leaving ? clamp((t - 0.55) / 0.45) : clamp((t - 0.15) / 0.6));
    content.style.filter = t === 1 ? "" : `blur(${6 * (1 - t)}px)`;
    surface.toggleAttribute("data-material-resting", t === 1);
    contour.paint(layout.width * scale, layout.height * scale, radius * scale, layout);
    card.toggleAttribute("data-menu-morphing", t !== 1 && value !== 0);
    if (leaving && value === 0) {
      finishPopupExit(card);
      unmount();
    }
  });
  spring.paint();
  let opened: boolean | undefined;
  const sync = () => {
    const next = card.hasAttribute("data-open") && !card.hasAttribute("data-ending-style");
    if (!next && card.hasAttribute("data-menu-child-count")) return;
    if (opened === next) return;
    if (next) cancelPopupExit(card);
    else holdPopupExit(card);
    opened = next;
    leaving = !next;
    spring.tune(leaving ? 900 : 600, leaving ? 57 : 46);
    spring.set(next ? 1 : 0);
  };
  const observer = new MutationObserver(sync);
  observer.observe(card, {
    attributes: true,
    attributeFilter: ["data-open", "data-closed", "data-ending-style", "data-menu-child-count"],
  });
  const stopFeedback = presentMenuFeedback(card, family);
  sync();
  return () => {
    observer.disconnect();
    spring.stop();
    contour.destroy();
    cancelPopupExit(card);
    stopFeedback();
    surface.style.removeProperty("--lg-menu-surface-opacity");
    for (const node of [surface, content])
      for (const property of ["transform", "transform-origin", "opacity", "filter"])
        node.style.removeProperty(property);
    card.removeAttribute("data-menu-morphing");
    surface.setAttribute("data-material-hidden", "");
    surface.removeAttribute("data-material-resting");
  };
}

export function useMenuPopupRef(
  ref: Ref<HTMLDivElement> | undefined,
  popup: RefObject<HTMLElement | null>,
  trigger: RefObject<HTMLElement | null>,
  unmount: () => void,
  morph: boolean,
  feedback = false,
  family: PopupFamily = "menu",
) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!element || element.getAttribute("data-presentation") === "sheet") return;
    if (!morph && !feedback) return;
    const labelledBy = element.getAttribute("aria-labelledby")?.split(" ")[0];
    const owner =
      trigger.current ?? (labelledBy ? element.ownerDocument.getElementById(labelledBy) : null);
    if (morph && !owner) return;
    let cleanup: (() => void) | undefined;
    let cancelPlacement = () => {};
    const start = () => {
      cancelPlacement();
      cleanup?.();
      const content = part(element, family, family === "select" ? "list" : "content");
      const surface = part(element, family, "surface");
      if (content) content.style.opacity = "0";
      if (surface) {
        surface.style.setProperty("--lg-menu-surface-opacity", "0");
        surface.setAttribute("data-material-hidden", "");
      }
      cancelPlacement = afterMenuPlacement(element, () => {
        cleanup = owner
          ? present(element, owner, unmount, family, morph)
          : presentAnchored(element, unmount, family);
      });
    };
    // Select retains closed items for label resolution; remeasure each opening.
    let opened = element.hasAttribute("data-open");
    if (family === "menu" || opened) start();
    const reopen =
      family === "select"
        ? new MutationObserver(() => {
            const next = element.hasAttribute("data-open");
            if (next && !opened && !element.hasAttribute("data-menu-morphing")) start();
            opened = next;
          })
        : null;
    reopen?.observe(element, { attributes: true, attributeFilter: ["data-open", "data-closed"] });
    return () => {
      reopen?.disconnect();
      cancelPlacement();
      cleanup?.();
    };
  }, [element, trigger, unmount, morph, feedback, family]);
  return useCallback(
    (node: HTMLDivElement | null) => {
      setElement(node);
      const own = assignRef(popup, node),
        caller = assignRef(ref, node);
      return () => {
        setElement(null);
        own();
        caller();
      };
    },
    [popup, ref],
  );
}
