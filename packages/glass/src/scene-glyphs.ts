import { idleReleases } from "./backdrop-scheduler.js";

type Tile = { image: HTMLCanvasElement; left: number; top: number };
const cache = new Map<string, Tile>();
const seen = new Set<string>();
let pixels = 0;
const capacity = 1024 * 1024;
function evict(key: string) {
  const { image } = cache.get(key)!;
  cache.delete(key);
  pixels -= image.width * image.height;
  image.width = 0;
}
function clear() {
  for (const key of cache.keys()) evict(key);
  seen.clear();
}
function release() {
  clear();
  for (const event of ["loading", "loadingdone", "loadingerror"])
    document.fonts.removeEventListener(event, clear);
}
// Cache complete shaped runs, preserving subpixel placement. Keep the original
// context for masks, strokes, effects, rotations and compressed lines.
export function paintRun(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
  if (
    !text ||
    text.length > 256 ||
    typeof document === "undefined" ||
    ctx.canvas.ownerDocument !== document ||
    document.fonts?.status !== "loaded" ||
    typeof ctx.fillStyle !== "string" ||
    ctx.globalAlpha !== 1 ||
    ctx.globalCompositeOperation !== "source-over" ||
    ctx.shadowBlur ||
    ctx.shadowOffsetX ||
    ctx.shadowOffsetY ||
    (ctx.filter && ctx.filter !== "none")
  )
    return false;
  const { a, b, c, d, e, f } = ctx.getTransform();
  if (b || c || a !== d || a <= 0 || a > 4) return false;
  const dx = x * a + e,
    dy = y * d + f,
    ix = Math.floor(dx),
    iy = Math.floor(dy);
  const fx = dx - ix,
    fy = dy - iy;
  // Inherited language and bidi direction can change glyph selection and
  // alignment even when the text and CSS font string are identical.
  const lang = (ctx as { lang?: string }).lang;
  const inherited =
    ctx.canvas.closest("[lang]")?.getAttribute("lang") ?? document.documentElement.lang;
  const direction =
    ctx.direction === "inherit"
      ? ctx.canvas.isConnected
        ? getComputedStyle(ctx.canvas).direction
        : ctx.canvas.dir || "ltr"
      : ctx.direction;
  if (direction !== "ltr" && direction !== "rtl") return false;
  const key = [
    a,
    fx,
    fy,
    ctx.font,
    ctx.fontKerning,
    ctx.fontStretch,
    ctx.fontVariantCaps,
    direction,
    ctx.textAlign,
    ctx.textBaseline,
    ctx.textRendering,
    ctx.letterSpacing,
    ctx.wordSpacing,
    ctx.fillStyle,
    inherited,
    lang,
    text,
  ].join("\0");
  let hit = cache.get(key);
  if (!hit) {
    if (!idleReleases.has(release)) {
      idleReleases.add(release);
      for (const event of ["loading", "loadingdone", "loadingerror"])
        document.fonts.addEventListener(event, clear);
    }
    if (!seen.has(key)) {
      if (seen.size >= 2048) seen.clear();
      seen.add(key);
      return false;
    }
    const metrics = ctx.measureText(text);
    const left = Math.floor(fx - metrics.actualBoundingBoxLeft * a) - 3;
    const top = Math.floor(fy - metrics.actualBoundingBoxAscent * a) - 3;
    const w = Math.ceil(fx + metrics.actualBoundingBoxRight * a) - left + 3;
    const h = Math.ceil(fy + metrics.actualBoundingBoxDescent * a) - top + 3;
    if (!(w > 6 && h > 6 && w * h <= 131072 && w <= 4096)) return false;
    while (cache.size >= 512 || pixels + w * h > capacity) evict(cache.keys().next().value!);
    const image = document.createElement("canvas");
    image.lang = inherited;
    image.width = w;
    image.height = h;
    const pen = image.getContext("2d");
    if (!pen) return false;
    pen.font = ctx.font;
    pen.fontKerning = ctx.fontKerning;
    pen.fontStretch = ctx.fontStretch;
    pen.fontVariantCaps = ctx.fontVariantCaps;
    pen.textAlign = ctx.textAlign;
    pen.direction = direction;
    if (lang) (pen as { lang?: string }).lang = lang;
    pen.textBaseline = ctx.textBaseline;
    pen.textRendering = ctx.textRendering;
    pen.letterSpacing = ctx.letterSpacing;
    pen.wordSpacing = ctx.wordSpacing;
    pen.fillStyle = ctx.fillStyle;
    pen.setTransform(a, 0, 0, d, fx - left, fy - top);
    pen.fillText(text, 0, 0);
    hit = { image, left, top };
    cache.set(key, hit);
    pixels += w * h;
  } else {
    cache.delete(key);
    cache.set(key, hit);
  }
  ctx.save();
  ctx.resetTransform();
  ctx.drawImage(hit.image, ix + hit.left, iy + hit.top);
  ctx.restore();
  return true;
}
