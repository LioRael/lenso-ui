import { maskImage } from "./scene-css.js";
import type { Layer } from "./scene-layers.js";
import { containedForeground, eligible, translation } from "./scene-surface.js";
import { intersects } from "./scene-plan.js";

function transparent(style: CSSStyleDeclaration, popup = false, scale = 1) {
  return (
    style.backgroundColor === "rgba(0, 0, 0, 0)" &&
    style.backgroundImage === "none" &&
    style.opacity === "1" &&
    style.filter === "none" &&
    style.mixBlendMode === "normal" &&
    style.clipPath === "none" &&
    maskImage(style) === "none" &&
    style.perspective === "none" &&
    style.rotate === "none" &&
    (style.scale === "none" || (popup && Number(style.scale) === scale)) &&
    (style.translate === "none" || (popup && style.translate === "0px")) &&
    style.visibility === "visible" &&
    (!style.backdropFilter || style.backdropFilter === "none")
  );
}

function inactivePaint(node: Node | null) {
  return (
    node instanceof HTMLElement &&
    ((node.hasAttribute("data-material-local-paints") && node.style.display === "none") ||
      (node.hidden &&
        node.dataset["lensoSlot"] === "menu-popup" &&
        getComputedStyle(node).display === "none"))
  );
}

// The compositor may scroll the scene before dispatching any event, even
// without a change to scrollY during elastic overscroll. A fixed popup must
// carry its own pixels whenever its producer can scroll independently.
function scrollsIndependently(canvas: HTMLCanvasElement) {
  const doc = canvas.ownerDocument;
  for (let node = canvas.parentElement; node; node = node.parentElement) {
    const css = getComputedStyle(node);
    const root = node === doc.scrollingElement;
    const scrollable = (overflow: string) =>
      overflow === "auto" || overflow === "scroll" || (root && overflow === "visible");
    if (
      (scrollable(css.overflowY) && node.scrollHeight > node.clientHeight) ||
      (scrollable(css.overflowX) && node.scrollWidth > node.clientWidth)
    )
      return true;
    if (css.position === "fixed") break;
  }
  return false;
}

// A menu can be in the browser top layer while still being a DOM child
// of the granted foreground. Only flatten its optical underlay. The child
// stays above the parent content in its original stacking context.
function menuFace(root: HTMLElement, tile: Layer) {
  const lens = tile.element;
  const surface = lens.parentElement;
  const popup = surface?.parentElement;
  const trigger = root.firstElementChild;
  // Selecting an item closes the whole stack semantically. The parent
  // remains painted until the last nested popup finishes its exit.
  const morph =
    popup?.hasAttribute("data-menu-morphing") && !surface?.hasAttribute("data-material-resting");
  const held =
    popup?.matches("[data-closed][data-ending-style]") &&
    (morph || popup.hasAttribute("data-menu-child-count"));
  if (
    !lens.hasAttribute("data-material-lens") ||
    !surface?.matches('[data-lenso-slot="menu-surface"]:not([data-material-hidden])') ||
    !popup?.matches('[data-lenso-slot="menu-popup"]') ||
    (!morph && !surface.hasAttribute("data-material-resting")) ||
    (!held && !popup.hasAttribute("data-open")) ||
    popup.parentElement !== root ||
    !trigger?.matches('[data-lenso-slot="menu-trigger"]') ||
    trigger.getAttribute("aria-expanded") !== (held ? "false" : "true") ||
    !popup.id ||
    trigger.getAttribute("aria-controls") !== popup.id ||
    getComputedStyle(trigger).opacity !== "0" ||
    (popup.firstElementChild !== surface &&
      !(
        surface.previousElementSibling === popup.firstElementChild &&
        inactivePaint(popup.firstElementChild)
      )) ||
    Array.from(surface.children).some((child) => child !== lens && !child.hasAttribute("hidden")) ||
    Array.from(lens.childNodes).some(
      (node) =>
        node !== tile.output &&
        !(node instanceof HTMLCanvasElement && node.hasAttribute("data-lenso-live-rim")),
    )
  )
    return;
  const value = getComputedStyle(surface).scale;
  const scale = value === "none" ? 1 : Number(value);
  if (!(scale > 0 && scale <= 1)) return;
  if (scale !== 1 && !popup.hasAttribute("data-menu-child-count")) return;
  let axes;
  if (morph) {
    const transform = getComputedStyle(surface).transform;
    if (transform === "none" || scale !== 1) return;
    const matrix = new DOMMatrixReadOnly(transform);
    // A rotated lens cannot be represented by its axis-aligned bounds.
    if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0) return;
    axes = { x: matrix.a, y: matrix.d };
  }
  for (const node of [popup, surface]) {
    const css = getComputedStyle(node);
    if (
      !transparent(css, true, node === surface ? scale : 1) ||
      (!(axes && node === surface) && !translation(css.transform)) ||
      css.overflow !== "visible" ||
      css.borderWidth !== "0px" ||
      css.boxShadow !== "none"
    )
      return;
  }
  if (getComputedStyle(popup).position !== "fixed") return;
  return { popup, trigger, scale, axes };
}

function rootPanel(root: HTMLElement, tiles: Layer[]) {
  return tiles.find(
    (t) =>
      t.element.hasAttribute("data-material-lens") &&
      t.element.parentElement?.parentElement?.parentElement === root,
  );
}

// Reject fixed menus before resizing their output canvases invalidates layout.
// This is a veto only. Still validate the mounted tree before flattening it.
export function requiresLocalMenu(canvas: HTMLCanvasElement, root: HTMLElement, tiles: Layer[]) {
  return !!rootPanel(root, tiles) && scrollsIndependently(canvas);
}

// During placement the popover is already above the entire scene. It
// cannot interleave with the trigger's background and foreground. Keep
// compositing the lone trigger until a panel takes over or the trigger moves.
function placingPopup(trigger: HTMLElement) {
  const popup = trigger.nextElementSibling;
  if (
    trigger.getAttribute("aria-expanded") === "true" &&
    trigger.hasAttribute("data-open") &&
    popup?.id &&
    popup.id === trigger.getAttribute("aria-controls") &&
    popup.matches('[data-lenso-slot="menu-popup"][data-open]:not([data-menu-morphing])') &&
    "popover" in popup &&
    popup.matches(":popover-open")
  )
    return popup;
}

// Only collapse adjacent planes whose owner explicitly grants this paint order.
// A covering control, clipped viewport or unrelated sibling needs DOM output.
export function directFaces(canvas: HTMLCanvasElement, root: HTMLElement, tiles: Layer[]) {
  const density = Math.min(devicePixelRatio, 2);
  const panel = rootPanel(root, tiles);
  const menu = panel && menuFace(root, panel);
  if (menu) {
    if (scrollsIndependently(canvas)) return;
    // Only the bottom face may cross the DOM boundary. An overlapping
    // nested popup must still cover the parent's text and foreground.
    for (const t of tiles) {
      if (t === panel) continue;
      const child = t.element.closest('[data-lenso-slot="menu-popup"][data-nested]');
      if (!child || !menu.popup.contains(child)) return;
    }
    tiles = [panel];
  }
  const single = !menu && tiles.length === 1 ? tiles[0]!.element : undefined;
  const trigger = single?.dataset["lensoSlot"] === "menu-trigger" ? single : undefined;
  const placing = trigger && placingPopup(trigger);
  const isTrigger = !!trigger && (!!placing || trigger.hasAttribute("data-closed"));
  const elements = new Set<Node>(tiles.map((t) => t.element));
  if (
    !tiles.length ||
    !canvas.isConnected ||
    !canvas.parentElement ||
    canvas.nextElementSibling !== root ||
    (!menu && tiles.some((t) => t.element.parentElement !== root)) ||
    Array.from(root.childNodes).some((n) =>
      n.nodeType === Node.TEXT_NODE
        ? !!n.textContent?.trim()
        : n.nodeType !== Node.COMMENT_NODE &&
          n !== menu?.trigger &&
          n !== menu?.popup &&
          n !== placing &&
          !elements.has(n) &&
          !inactivePaint(n),
    )
  )
    return;
  const src = getComputedStyle(canvas),
    host = getComputedStyle(root);
  const box = canvas.getBoundingClientRect(),
    container = root.getBoundingClientRect();
  if (
    canvas.dataset["lensoLayers"] === "ordered" ||
    canvas.dataset["lensoBackdrop"] !== "frames" ||
    src.visibility !== "visible" ||
    src.display === "none" ||
    src.zIndex !== "auto" ||
    host.zIndex !== "auto" ||
    !transparent(host) ||
    !translation(host.transform) ||
    host.borderWidth !== "0px" ||
    src.opacity !== "1" ||
    src.mixBlendMode !== "normal" ||
    src.filter !== "none" ||
    src.transform !== "none" ||
    src.rotate !== "none" ||
    src.scale !== "none" ||
    src.translate !== "none" ||
    maskImage(src) !== "none" ||
    src.clipPath !== "none" ||
    src.borderRadius !== "0px" ||
    src.borderWidth !== "0px" ||
    src.padding !== "0px" ||
    src.objectFit !== "fill" ||
    canvas.width !== box.width * devicePixelRatio ||
    canvas.height !== box.height * devicePixelRatio ||
    !Number.isInteger(box.x * devicePixelRatio) ||
    !Number.isInteger(box.y * devicePixelRatio)
  )
    return;
  const bounds = tiles.map((t) => t.element.getBoundingClientRect());
  if (!menu && tiles.some((t, i) => !containedForeground(t.element, t.output, bounds[i]!))) return;
  const faces = tiles.filter((t, i) => {
    const r = bounds[i]!,
      p = t.params;
    if (
      !eligible(
        t,
        r,
        density,
        menu ? "panel" : isTrigger ? "trigger" : "direct",
        menu?.scale,
        menu?.axes,
      ) ||
      t.alpha !== "1" ||
      r.left < box.left ||
      r.right > box.right ||
      r.top < box.top ||
      r.bottom > box.bottom ||
      p.originX !== (r.left - box.left) * density ||
      p.originY !== (r.top - box.top) * density ||
      (!isTrigger &&
        (!menu || (!menu.axes && menu.scale === 1)) &&
        (!Number.isInteger(r.x * devicePixelRatio) ||
          !Number.isInteger(r.y * devicePixelRatio) ||
          !Number.isInteger(r.width * devicePixelRatio) ||
          !Number.isInteger(r.height * devicePixelRatio)))
    )
      return false;
    if (
      host.overflow !== "visible" &&
      (host.borderRadius !== "0px" ||
        r.left < container.left ||
        r.top < container.top ||
        r.right > container.left + root.clientWidth ||
        r.bottom > container.top + root.clientHeight)
    )
      return false;
    const guard = { left: r.left - 1, right: r.right + 1, top: r.top - 1, bottom: r.bottom + 1 };
    return !bounds.some((b, j) => i !== j && intersects(b, guard));
  });
  // Both menu paths validate a single face. Keep its fractional bounds
  // for this draw only, including when a nested popup is painted locally.
  return { faces, menuRect: menu || isTrigger ? bounds[0] : undefined };
}
