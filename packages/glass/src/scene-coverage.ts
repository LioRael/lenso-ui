import type { BackdropReads } from "./backdrop-scheduler.js";

export function composedParent(node: HTMLElement) {
  if (node.assignedSlot) return node.assignedSlot;
  const parent = node.parentNode;
  if (parent instanceof ShadowRoot && parent.mode === "open" && parent.host instanceof HTMLElement)
    return parent.host;
  return node.parentElement;
}

// Only the visible part needs a source. Leave the original box intact
// for the shader, including its center, rim radius and texture origin.
export function viewportCoverage(element: HTMLElement, rect: DOMRect) {
  const view = element.ownerDocument.defaultView;
  if (!view) return rect;
  const left = Math.max(0, rect.left),
    top = Math.max(0, rect.top);
  const right = Math.min(rect.right, view.innerWidth),
    bottom = Math.min(rect.bottom, view.innerHeight);
  if (left === rect.left && top === rect.top && right === rect.right && bottom === rect.bottom)
    return rect;
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

export function lensCoverage(
  element: HTMLElement,
  rect: DOMRect,
  reads?: BackdropReads,
  until?: HTMLElement,
) {
  const viewport = viewportCoverage(element, rect);
  let { left, top, right, bottom } = viewport;
  let child = element;
  for (let host = composedParent(child); host; host = composedParent(child)) {
    const placement = (reads?.style(child) ?? getComputedStyle(child)).position;
    // Positioned children may escape a scroller between the child and
    // its containing block. Never infer a clip from that scroller.
    if (placement === "absolute" || placement === "fixed") {
      const block = child.offsetParent;
      if (!(block instanceof HTMLElement)) break;
      if (until && block !== until && block.contains(until)) break;
      host = block;
    }
    const css = reads?.style(host) ?? getComputedStyle(host);
    const clips = (v: string) =>
      v === "hidden" ||
      v === "auto" ||
      v === "scroll" ||
      (v === "clip" && !parseFloat(css.overflowClipMargin));
    const x = clips(css.overflowX),
      y = clips(css.overflowY);
    if (x || y) {
      const box = reads?.box(host) ?? host.getBoundingClientRect();
      if (x) {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (y) {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    }
    if (host === until || host === element.ownerDocument.body) break;
    child = host;
  }
  return new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

function covers(box: DOMRect, lens: DOMRect) {
  return (
    box.left <= lens.left + 1 &&
    box.top <= lens.top + 1 &&
    box.right >= lens.right - 1 &&
    box.bottom >= lens.bottom - 1
  );
}

// Most sources cover the entire control. Avoid walking the containing
// block chain until the source or its clip actually misses an edge.
export function coversLens(
  box: DOMRect,
  element: HTMLElement,
  rect: DOMRect,
  reads?: BackdropReads,
) {
  if (!rect.width || !rect.height) return false;
  if (covers(box, rect)) return true;
  const required = lensCoverage(element, rect, reads);
  return required.width > 0 && required.height > 0 && covers(box, required);
}
