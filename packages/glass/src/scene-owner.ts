import type { Layer } from "./scene-layers.js";
import type { Stage } from "./scene-plan.js";

// Ownership changes independently of source selection (including context loss).
// A missing entry is an ordinary marked canvas. A null entry uses native paint.
export interface OwnedStage extends Omit<Stage, "draw"> {
  readonly foreground: HTMLElement;
  readonly attachTexture: typeof import("./marked-texture.js").attachMarkedTexture;
  bookPlacement(): void;
  deferReads(resume: () => void): boolean;
  compose(tiles: Layer[], dirty: boolean): void;
  forget(element: HTMLElement): void;
}

export function isIOSCanvas(canvas: HTMLCanvasElement) {
  const nav = canvas.ownerDocument.defaultView?.navigator;
  return (
    !!nav &&
    (/iP(ad|hone|od)/.test(nav.userAgent) ||
      (nav.platform === "MacIntel" && nav.maxTouchPoints > 1))
  );
}

// iOS Menu animations copy changing WebGL regions to both the lens and
// its rim. Request the same 2D backing hint for every panel in the stack.
export function outputContext(canvas: HTMLCanvasElement, menu: boolean) {
  return menu && isIOSCanvas(canvas)
    ? canvas.getContext("2d", { willReadFrequently: true })
    : canvas.getContext("2d");
}

export const owners = new WeakMap<HTMLElement, OwnedStage | null>();
export const ownershipChange = "lenso-glass-owner";

function menuAnchor(popup: HTMLElement | null) {
  const trigger = popup?.parentElement?.firstElementChild;
  if (
    !popup?.id ||
    !(trigger instanceof HTMLElement) ||
    trigger.dataset["lensoSlot"] !== "menu-trigger" ||
    trigger.getAttribute("aria-controls") !== popup.id
  )
    return null;
  return trigger;
}

export function bookMenuPlacement(popup: HTMLElement, initial = false) {
  if (popup.dataset["lensoSlot"] !== "menu-popup") return;
  const trigger = menuAnchor(popup);
  if (!trigger) return;
  const canvas = anchoredScene(trigger);
  if (!canvas) return;
  if (initial && isIOSCanvas(canvas)) return "defer";
  owners.get(canvas)?.bookPlacement();
  return "booked";
}

// A portalled panel may sample the producer only when its trigger belongs
// to the foreground explicitly paired with that canvas.
export function anchoredScene(anchor?: HTMLElement | null) {
  // A submenu trigger lives inside the parent popup's content. Follow
  // the popup chain back to the owning trigger without crossing a portal
  // or guessing ownership from whichever canvas happens to be nearby.
  if (anchor?.dataset["lensoSlot"] === "menu-submenu-trigger") {
    const selector = '[data-lenso-slot="menu-popup"]';
    let popup = anchor.closest<HTMLElement>(selector);
    while (popup?.hasAttribute("data-nested"))
      popup = popup.parentElement?.closest<HTMLElement>(selector) ?? null;
    anchor = menuAnchor(popup);
  }
  const root = anchor?.parentElement;
  const source = root?.previousElementSibling;
  return source instanceof HTMLCanvasElement && owners.get(source)?.foreground === root
    ? source
    : null;
}
