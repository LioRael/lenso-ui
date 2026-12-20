/** Overlapping blur bands, ordered from the clear edge toward the bar. */
export const softEdgeBands = [
  { radius: 0.2125, start: 12.5, end: 100 },
  { radius: 0.425, start: 7.5, end: 95 },
  { radius: 0.85, start: 5, end: 92.5 },
  { radius: 1.7, start: 2.5, end: 90 },
  { radius: 3.4, start: 0, end: 87.5 },
  // A separate bar shoulder strengthens the top without softening the middle.
  { radius: 4.2, start: 0, end: 25 },
].map(({ radius, start, end }, index, levels) => {
  // Successive filters sample earlier bands: Gaussian variances, not radii, add.
  const previous = levels[index - 1]?.radius ?? 0;
  return {
    blur: Math.sqrt(radius ** 2 - previous ** 2),
    mask: softEdgeMask(start, end),
    start,
    end,
  };
});

export function createSoftEdgeTintMask(fadeStart = 0) {
  return softEdgeMask(0, 100, 1.35, fadeStart);
}
export const softEdgeTintMask = createSoftEdgeTintMask();

/** Raised-cosine falloff has zero slope at both ends of each band. */
export function softEdgeMask(start = 0, end = 100, power = 1, fadeStart = 0) {
  const stops = Array.from({ length: 17 }, (_, index) => {
    const t = index / 16;
    const alpha = ((1 + Math.cos(Math.PI * t)) / 2) ** power;
    const position = start + (end - start) * t;
    const stop =
      fadeStart === 0
        ? `${position}%`
        : `calc(${fadeStart}px + (100% - ${fadeStart}px) * ${position / 100})`;
    return `rgb(0 0 0 / ${alpha.toFixed(5)}) ${stop}`;
  });
  const prefix = fadeStart ? "rgb(0 0 0 / 1) 0px, " : "";
  return `linear-gradient(var(--material-edge-direction), ${prefix}${stops.join(", ")})`;
}

export type ScrollEdgeSide = "top" | "bottom" | "inline-start" | "inline-end";

// Drive the individual native blur bands, never an opacity group around
// them. A grouped layer would isolate the backdrop they sample.
// Only compositor-owned bands write this output. A visibility change is
// not a change to the underlying document sampled by the navigation lenses.
const compositorEdges = new WeakSet<Element>();
export function edgePaintChange(record: MutationRecord) {
  const node = record.target;
  if (!(node instanceof HTMLElement) || !compositorEdges.has(node)) return false;
  if (record.attributeName === "data-scroll-active") return true;
  if (record.attributeName !== "style") return false;
  const withoutEdge = (value: string) =>
    value
      .replace(/(?:^|;)\s*--material-edge-visibility:[^;]*/g, "")
      .replace(/;\s*$/, "")
      .trim();
  return withoutEdge(record.oldValue ?? "") === withoutEdge(node.style.cssText);
}
export const scrollPaintAnimations = new WeakSet<Animation>();
function animateBands(
  root: HTMLElement,
  scroll: HTMLElement,
  edge: ScrollEdgeSide,
  interval: number,
) {
  const Timeline = (
    root.ownerDocument.defaultView as
      | (Window & {
          ScrollTimeline?: new (options: {
            source: HTMLElement;
            axis: string;
          }) => AnimationTimeline;
        })
      | null
  )?.ScrollTimeline;
  const effects: Animation[] = [];
  if (
    !Timeline ||
    root.dataset["variant"] !== "soft" ||
    root.children.length !== softEdgeBands.length + 1 ||
    !CSS.supports("animation-timeline", "scroll()") ||
    !CSS.supports("backdrop-filter", "blur(1px)") ||
    matchMedia("(prefers-reduced-transparency: reduce), (forced-colors: active)").matches ||
    root.closest('[data-contrast="increased"]')
  )
    return;
  const start = edge === "top" || edge === "inline-start";
  try {
    const timeline = new Timeline({
      source: scroll,
      axis: edge === "top" || edge === "bottom" ? "y" : "x",
    });
    for (const [i, band] of softEdgeBands.entries()) {
      const element = root.children[i]!;
      if (getComputedStyle(element).backdropFilter === "none") continue;
      const off = { backdropFilter: "blur(0px)" };
      const full = { backdropFilter: "blur(" + band.blur + "px)" };
      const frames = start
        ? [off, { ...full, offset: interval }, full]
        : [full, { ...full, offset: 1 - interval }, off];
      const effect = element.animate(frames, { timeline, fill: "both" });
      effects.push(effect);
      if (effect.timeline !== timeline) throw Error();
      scrollPaintAnimations.add(effect);
    }
    if (effects.length) compositorEdges.add(root);
    return () => {
      compositorEdges.delete(root);
      for (const effect of effects) effect.cancel();
    };
  } catch {
    for (const effect of effects) effect.cancel();
    return;
  }
}

export function bindScrollEdge(root: HTMLElement, scroll: HTMLElement, edge: ScrollEdgeSide) {
  let frame = 0;
  let previous = "";
  let stopBands: (() => void) | undefined;
  let extentKey = "";
  const measure = () => {
    frame = 0;
    const vertical = edge === "top" || edge === "bottom";
    const maximum = Math.max(
      0,
      vertical
        ? scroll.scrollHeight - scroll.clientHeight
        : scroll.scrollWidth - scroll.clientWidth,
    );
    // Modern engines use negative scrollLeft from the RTL inline start.
    const position = Math.min(
      maximum,
      Math.max(0, vertical ? scroll.scrollTop : Math.abs(scroll.scrollLeft)),
    );
    const distance = edge === "top" || edge === "inline-start" ? position : maximum - position;
    const extent = vertical ? root.clientHeight : root.clientWidth;
    const key = [
      maximum,
      extent,
      root.closest('[data-contrast="increased"]') !== null,
      preferences.matches,
    ].join("|");
    if (key !== extentKey) {
      extentKey = key;
      stopBands?.();
      stopBands =
        maximum > 1
          ? animateBands(
              root,
              scroll,
              edge,
              Math.min(1, Math.max(1, Math.min(24, extent * 0.4)) / maximum),
            )
          : undefined;
    }
    const progress =
      maximum <= 1 ? 0 : Math.min(1, distance / Math.max(1, Math.min(24, extent * 0.4)));
    const value = progress.toFixed(3);
    if (value === previous) return;
    previous = value;
    root.style.setProperty("--material-edge-visibility", value);
    root.toggleAttribute("data-scroll-active", progress > 0.001);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(measure);
  };
  const preferences = matchMedia("(prefers-reduced-transparency: reduce), (forced-colors: active)");
  preferences.addEventListener("change", schedule);
  const resize = new ResizeObserver(schedule);
  const observed = new Set<Element>();
  const observe = () => {
    const next = new Set([scroll, root, ...scroll.children]);
    for (const node of observed) {
      if (!next.has(node)) {
        resize.unobserve(node);
        observed.delete(node);
      }
    }
    for (const node of next) {
      if (!observed.has(node)) {
        resize.observe(node);
        observed.add(node);
      }
    }
  };
  const mutation = new MutationObserver(() => {
    observe();
    schedule();
  });
  mutation.observe(scroll, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "style", "dir"],
  });
  observe();
  measure();
  const scrollEvents =
    scroll === scroll.ownerDocument.scrollingElement ? scroll.ownerDocument : scroll;
  scrollEvents.addEventListener("scroll", schedule, { passive: true });
  scroll.addEventListener("load", schedule, true);
  return () => {
    cancelAnimationFrame(frame);
    preferences.removeEventListener("change", schedule);
    stopBands?.();
    resize.disconnect();
    mutation.disconnect();
    scrollEvents.removeEventListener("scroll", schedule);
    scroll.removeEventListener("load", schedule, true);
    root.style.removeProperty("--material-edge-visibility");
    root.removeAttribute("data-scroll-active");
  };
}
