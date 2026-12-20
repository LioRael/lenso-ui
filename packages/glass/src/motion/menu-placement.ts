import { bookMenuPlacement } from "../scene-owner.js";

/** Wait for native collision/size placement before capturing a morph destination. */
export function afterMenuPlacement(element: HTMLElement, ready: (box: DOMRect) => void) {
  let frame = 0,
    previous = "",
    attempts = 0;
  const geometry = (box = element.getBoundingClientRect()) => {
    return box.width > 0 && box.height > 0
      ? [box.x, box.y, box.width, box.height, element.getAttribute("data-side")].join()
      : "";
  };
  let placement: MutationObserver | undefined;
  let cancelled = false;
  const measure = () => {
    placement?.disconnect();
    placement = undefined;
    const box = element.getBoundingClientRect();
    const next = geometry(box);
    if ((next && next === previous) || ++attempts >= 8) {
      ready(box);
      return;
    }
    previous = next;
    frame = requestAnimationFrame(measure);
    // Let the next placement check hide the trigger before the live
    // producer reads its geometry. Both callbacks run in the same frame.
    bookMenuPlacement(element);
  };
  frame = requestAnimationFrame(measure);
  if (element.dataset["menuMotion"] === "stacked") {
    // The parent's offset is applied after mount. Sample the first style
    // commit, then confirm the complete destination in the scheduled frame.
    placement = new MutationObserver(() => {
      placement?.disconnect();
      previous = geometry();
    });
    placement.observe(element, { attributes: true, attributeFilter: ["style"] });
  } else if (!element.hasAttribute("data-nested")) {
    const initial = bookMenuPlacement(element, true);
    if (initial === "defer") {
      // Let the iOS mount finish its layout writes before reading the popup.
      // The scheduled frame still checks the full box and collision side.
      queueMicrotask(() => {
        if (!cancelled && !attempts && bookMenuPlacement(element) === "booked")
          previous = geometry();
      });
    } else if (initial === "booked") previous = geometry();
  }
  return () => {
    cancelled = true;
    placement?.disconnect();
    cancelAnimationFrame(frame);
  };
}
