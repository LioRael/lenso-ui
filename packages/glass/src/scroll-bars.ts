import * as stylex from "@stylexjs/stylex";
import { scrollBarStyles } from "@lenso/tokens/materials";
import { createScrollBarFilter } from "./scroll-bar-filter.js";

// Safari samples the page through four masked backdrops. The enclosing bar
// stays sharp, as does everything beyond its measured height.
function backdrop(bar: HTMLElement, bottom: boolean) {
  const bands = [
    [0.2, 100],
    [0.4, 92],
    [0.6, 82],
    [1, 70],
  ] as const;
  const layers = bands.map(([share, end]) => {
    const layer = bar.ownerDocument.createElement("span");
    const compiled = stylex.props(scrollBarStyles.layer(share, end, bottom));
    layer.className = compiled.className ?? "";
    for (const [key, value] of Object.entries(compiled.style ?? {}))
      layer.style.setProperty(key, String(value));
    layer.setAttribute("aria-hidden", "true");
    bar.append(layer);
    return layer;
  });
  // A framework may replace a text-only bar's children when its label changes.
  const contents = new MutationObserver(() => {
    for (const layer of layers) if (layer.parentNode !== bar) bar.append(layer);
  });
  contents.observe(bar, { childList: true });
  return () => {
    contents.disconnect();
    layers.forEach((layer) => layer.remove());
    bar.style.removeProperty("--bar-scroll-progress");
    bar.style.removeProperty("--bar-blur");
  };
}

export function bindScrollBars(body: HTMLElement, family: "sheet" | "sidebar") {
  const parent = body.parentElement;
  if (!parent) return;
  const view = body.ownerDocument.defaultView!;
  const webkit =
    /AppleWebKit\//.test(view.navigator.userAgent) &&
    !/Chrom(?:e|ium)\//.test(view.navigator.userAgent);
  const accessible = view.matchMedia(
    "(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)",
  );
  let top: HTMLElement | null = null,
    bottom: HTMLElement | null = null;
  let releaseTop: (() => void) | undefined, releaseBottom: (() => void) | undefined;
  let filter: ReturnType<typeof createScrollBarFilter> | undefined;
  let frame = 0;
  let maximum = 0;
  function progress() {
    if (!webkit) return;

    const set = (bar: HTMLElement | null, distance: number) => {
      const value = String(Math.min(1, Math.max(0, distance / 24)));
      if (bar && value !== bar.style.getPropertyValue("--bar-scroll-progress"))
        bar.style.setProperty("--bar-scroll-progress", value);
    };
    set(top, body.scrollTop);
    set(bottom, maximum - body.scrollTop);
  }
  function measure() {
    frame = 0;
    maximum = body.scrollHeight - body.clientHeight;
    const enabled =
      body.clientHeight > 0 &&
      maximum > 1 &&
      !accessible.matches &&
      !body.closest('[data-contrast="increased"]');
    // Negative margins may extend under an adjacent bar, never across pinned content.
    const bar = (side: "header" | "footer") => {
      if (!enabled) return null;
      const sibling = side === "header" ? "previousElementSibling" : "nextElementSibling";
      for (let node = body[sibling]; node; node = node[sibling]) {
        const style = view.getComputedStyle(node);
        if (style.display === "none" || style.position === "absolute" || style.position === "fixed")
          continue;
        return node instanceof HTMLElement &&
          node.getAttribute("data-lenso-slot") === `${family}-${side}` &&
          node.offsetHeight
          ? node
          : null;
      }
      return null;
    };
    const header = bar("header"),
      footer = bar("footer");
    if (header !== top) {
      releaseTop?.();
      top = header;
      releaseTop = webkit && top ? backdrop(top, false) : undefined;
    }
    if (footer !== bottom) {
      releaseBottom?.();
      bottom = footer;
      releaseBottom = webkit && bottom ? backdrop(bottom, true) : undefined;
    }
    if (!top && !bottom) {
      body.removeAttribute("data-scroll-bars");
      for (const name of ["top", "bottom", "top-inset", "bottom-inset"])
        body.style.removeProperty("--bar-" + name);
      filter?.dispose();
      filter = undefined;
      return;
    }
    const h = top?.offsetHeight ?? 0,
      f = bottom?.offsetHeight ?? 0;
    const gap = parseFloat(view.getComputedStyle(body.parentElement!).rowGap) || 0;
    for (const [name, value] of Object.entries({
      top: h + "px",
      bottom: f + "px",
      "top-inset": (h ? h + gap : 0) + "px",
      "bottom-inset": (f ? f + gap : 0) + "px",
    })) {
      if (body.style.getPropertyValue("--bar-" + name) !== value)
        body.style.setProperty("--bar-" + name, value);
    }
    body.setAttribute("data-scroll-bars", webkit ? "backdrop" : "filter");
    if (webkit) {
      top?.style.setProperty("--bar-blur", Math.min(12, h * 0.25) + "px");
      bottom?.style.setProperty("--bar-blur", Math.min(12, f * 0.25) + "px");
      progress();
    } else {
      filter ??= createScrollBarFilter(body);
      filter.fit(h, f, body.offsetHeight);
    }
  }
  function schedule() {
    if (!frame) frame = view.requestAnimationFrame(measure);
  }
  const resized = new ResizeObserver(schedule);
  const observe = () => {
    resized.disconnect();
    resized.observe(body);
    for (const node of [...parent.children, ...body.children])
      if (node instanceof HTMLElement) resized.observe(node);
    schedule();
  };
  const changed = new MutationObserver(observe);
  changed.observe(parent, { childList: true });
  changed.observe(body, { childList: true, subtree: true, characterData: true });
  const contrast = new MutationObserver(schedule);
  for (let node: HTMLElement | null = parent; node; node = node.parentElement)
    contrast.observe(node, { attributes: true, attributeFilter: ["data-contrast"] });
  observe();
  accessible.addEventListener("change", schedule);
  if (webkit) body.addEventListener("scroll", progress, { passive: true });
  return () => {
    changed.disconnect();
    resized.disconnect();
    contrast.disconnect();
    view.cancelAnimationFrame(frame);
    body.removeEventListener("scroll", progress);
    accessible.removeEventListener("change", schedule);
    releaseTop?.();
    releaseBottom?.();
    filter?.dispose();
    body.removeAttribute("data-scroll-bars");
    for (const name of ["top", "bottom", "top-inset", "bottom-inset"])
      body.style.removeProperty("--bar-" + name);
  };
}
