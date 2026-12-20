import { maskImage, dimensions, offset } from "./scene-css.js";
export type MediaSource = HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;
export function mediaSize(source: MediaSource) {
  if ("videoWidth" in source) return [source.videoWidth, source.videoHeight] as const;
  if ("naturalWidth" in source) return [source.naturalWidth, source.naturalHeight] as const;
  return [source.width, source.height] as const;
}

export function canSampleImage(style: CSSStyleDeclaration, composited = false) {
  if (style.objectFit !== "fill") {
    const at = dimensions(style.objectPosition);
    if (
      at.length !== 2 ||
      !at.every((x) => /^-?[\d.]+(?:%|px)$/.test(x) || /^calc\(-?[\d.]+% [+-] [\d.]+px\)$/.test(x))
    )
      return false;
  }
  return (
    composited ||
    ([
      style.paddingLeft,
      style.paddingTop,
      style.paddingRight,
      style.paddingBottom,
      style.borderLeftWidth,
      style.borderRightWidth,
      style.borderTopWidth,
      style.borderBottomWidth,
    ].every((v) => parseFloat(v) === 0) &&
      (!style.borderImageSource || style.borderImageSource === "none") &&
      style.opacity === "1" &&
      style.filter === "none" &&
      style.mixBlendMode === "normal" &&
      maskImage(style) === "none" &&
      style.clipPath === "none")
  );
}

export function placedImage(
  media: MediaSource,
  style: CSSStyleDeclaration,
  box: DOMRect,
  local = false,
): DOMRect {
  const own = mediaSize(media);
  const fit = style.objectFit;
  if (fit === "fill" || !fit) return box;
  const across = box.width / own[0];
  const down = box.height / own[1];
  let scale =
    fit === "cover" ? Math.max(across, down) : fit === "contain" ? Math.min(across, down) : 1;
  // `none` shows the media at its own size, as the layout sizes it; a transform scales that too.
  if (fit === "none" || fit === "scale-down") {
    const laid = !local && media.offsetWidth ? box.width / media.offsetWidth : 1;
    scale = fit === "none" ? laid : Math.min(laid, across, down);
  }
  const width = own[0] * scale;
  const height = own[1] * scale;
  const [x = "50%", y = "50%"] = dimensions(style.objectPosition);
  return new DOMRect(
    box.x +
      offset(x, box.width - width, !local && media.offsetWidth ? box.width / media.offsetWidth : 1),
    box.y +
      offset(
        y,
        box.height - height,
        !local && media.offsetHeight ? box.height / media.offsetHeight : 1,
      ),
    width,
    height,
  );
}

const imageLayers = new WeakMap<
  Element,
  Map<string, { url: string; image: HTMLImageElement; waiting: Set<() => void> }>
>();
export function loadImage(node: Element, key: string, url: string, refresh: () => void) {
  // A single element can fetch multiple images for paint and masks.
  // Cache by layer so a completed decode never evicts another input.
  let cache = imageLayers.get(node);
  if (!cache) imageLayers.set(node, (cache = new Map()));

  let entry = cache.get(key);
  if (entry?.url !== url) {
    const image = new Image();
    image.crossOrigin = "anonymous";
    const waiting = new Set<() => void>();
    entry = { url, image, waiting };
    cache.set(key, entry);
    image.onload = image.onerror = () => {
      for (const draw of waiting) draw();
      waiting.clear();
    };
    image.src = url;
  }
  const image = entry.image;
  if (!image.complete) {
    entry.waiting.add(refresh);
    return;
  }
  if (!image.naturalWidth) return;
  return image;
}
