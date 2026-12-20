import { peakTransmissionBend } from "./scene-scatter.js";

// Source coordinates in physical pixels. Output dimensions are independent of
// input density. These values also define the uniform layout of both shaders.
export interface LensSample {
  anchor?: readonly [number, number];
  perspective?: readonly [number, number];
  axes?: readonly [number, number, number, number];
  fusion?: import("./scene-fusion.js").SceneFusion;
  width: number;
  height: number;
  originX: number;
  originY: number;
  spanX: number;
  spanY: number;
  radius: number;
  turn: number;
  depth: number;
  bend: number;
  split: number;
  zoom: number;
  scale: number;
  soft: number;
  transmission: number;
  finest: number;
  rim: boolean;
  size: number;
  clarity: number;
  dark: boolean;
  mac: boolean;
}

// A single broad kernel erases the steep part of an iOS intensity step.
// Use the same pyramid for the narrow transmitted image and the scattered
// light. Keep the widest LOD in soft so damage and layer bounds include both.
export function sceneDiffusion(frost: number, scale: number, regular: number, dark: boolean) {
  const amount = frost > 0 ? Math.min(1, Math.max(0, regular)) : 0;
  const scatter = 1 + 3.2 * amount;
  return {
    soft: Math.log2(Math.max(1, 2.5 * frost * scale * scatter)),
    transmission: (dark ? 0.32 : 0.255) * amount,
  };
}

// The peak follows the configured bend. The distance over which it
// decays approaches a material limit, in layout pixels, on deep bevels.
export function transmissionProfile(
  p: Pick<LensSample, "depth" | "scale" | "soft" | "transmission" | "width" | "height" | "fusion">,
) {
  if (p.transmission <= 0) return { falloff: 1, detailLod: 0, spread: 0 };
  const depth = p.depth / p.scale;
  // Smooth minimum of the requested depth and 23.5 pt. Only the
  // transmitted ray uses this compressed coordinate, not the broad lobe.
  const falloff = (1 + (depth / 23.5) ** 10) ** 0.1;
  // Contrast keeps falling after the bevel has reached its depth cap.
  // Use layout size for the detail footprint and bound it by the broad
  // lobe so the existing damage halo covers both filters.
  const shortSide = p.fusion?.shortSide ?? Math.min(p.width, p.height) / p.scale;
  const radius = -13 * Math.expm1(-Math.max(0, shortSide - 65) / 60);
  const spread = Math.min(radius * p.scale, 2 ** p.soft - 1);
  const detailLod = Math.log2(Math.max(1, spread * 0.71));
  return { falloff, detailLod, spread };
}

// Compare the last committed sample, never the last requested one. Every
// transform tuple belongs to its sample. Fusion storage can be recycled,
// so compare its generation separately from its packed coordinates.
function sameTuple(a?: readonly number[], b?: readonly number[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
export function sameLens(a: LensSample | undefined, b: LensSample) {
  return (
    !!a &&
    a.fusion?.revision === b.fusion?.revision &&
    a.fusion?.shortSide === b.fusion?.shortSide &&
    sameTuple(a.axes, b.axes) &&
    sameTuple(a.anchor, b.anchor) &&
    sameTuple(a.perspective, b.perspective) &&
    a.width === b.width &&
    a.height === b.height &&
    a.originX === b.originX &&
    a.originY === b.originY &&
    a.spanX === b.spanX &&
    a.spanY === b.spanY &&
    a.radius === b.radius &&
    a.turn === b.turn &&
    a.depth === b.depth &&
    a.bend === b.bend &&
    a.split === b.split &&
    a.zoom === b.zoom &&
    a.soft === b.soft &&
    a.finest === b.finest &&
    a.rim === b.rim &&
    a.size === b.size &&
    a.clarity === b.clarity &&
    a.dark === b.dark &&
    a.mac === b.mac &&
    a.transmission === b.transmission &&
    a.scale === b.scale
  );
}
export function uniforms(p: LensSample, result = new Float32Array(32)) {
  const { falloff, detailLod, spread } = transmissionProfile(p);
  result[0] = p.width;
  result[1] = p.height;
  result[2] = p.originX;
  result[3] = p.originY;
  result[4] = p.spanX;
  result[5] = p.spanY;
  result[6] = p.radius;
  result[7] = p.turn;
  result[8] = p.depth;
  result[9] = p.bend;
  result[10] = p.split;
  result[11] = p.zoom;
  result[12] = p.soft;
  result[13] = p.finest;
  result[14] = +p.rim;
  result[15] = p.size;
  result[16] = p.clarity;
  result[17] = +p.dark;
  result[18] = +p.mac;
  result[19] = p.transmission;
  result[20] = p.scale;
  result[21] = falloff;
  result[22] = detailLod;
  result[23] = spread;
  result[24] = p.axes?.[0] ?? 1;
  result[25] = p.axes?.[1] ?? 0;
  result[26] = p.axes?.[2] ?? 0;
  result[27] = p.axes?.[3] ?? 1;
  result[28] = p.perspective?.[0] ?? 0;
  result[29] = p.perspective?.[1] ?? 0;
  result[30] = p.anchor?.[0] ?? 0;
  result[31] = p.anchor?.[1] ?? 0;
  return result;
}

export type Region = { left: number; top: number; right: number; bottom: number };
export function footprint(p: LensSample, w: number, h: number, regularCrop = false) {
  const sx = w / p.spanX,
    sy = h / p.spanY;
  // Dispersion and direct transmission sample separate paths.
  const bend =
    Math.abs(p.bend) *
    Math.max(1 + Math.abs(p.split), p.transmission > 0 ? peakTransmissionBend : 1);
  const extent = Math.max(1, 1 / p.zoom);
  // Include trilinear interpolation, the nine-tap blur and dispersion probes.
  const lod = p.finest + Math.max(p.soft, Math.log2(Math.max(1, Math.abs(p.bend * p.split) / 3)));
  // The rotated 5x5 kernel reaches 14 * .4 / sqrt(29) grid steps.
  // At large regular lobes the narrower transmission has <=26 physical
  // pixels of spread. Allow two full texels at the coarsest trilinear LOD.
  // Keep conservative damage bounds for every other sampler.
  const halo =
    regularCrop &&
    p.transmission > 0 &&
    !p.rim &&
    lod >= 7 &&
    p.scale <= 2 &&
    !p.axes &&
    !p.perspective
      ? Math.ceil(1.05 * 2 ** lod) + 2 * 2 ** Math.ceil(lod - 2.25)
      : 3 * 2 ** Math.max(0, Math.ceil(lod));
  const [a, b, c, d] = p.axes ?? [1, 0, 0, 1];
  const halfWidth = (Math.abs(a) * p.width + Math.abs(c) * p.height) / 2;
  const halfHeight = (Math.abs(b) * p.width + Math.abs(d) * p.height) / 2;
  // Bound the smallest divisor over the lens and over all refracted
  // taps. A footprint crossing the horizon can reach any source pixel.
  const kx = Math.abs(p.perspective?.[0] ?? 0),
    ky = Math.abs(p.perspective?.[1] ?? 0);
  const tilt = (kx * p.width + ky * p.height) / 2;
  const edge = Math.max(0, 1 - tilt);
  const ray = Math.max(0, 1 - tilt * extent - bend * Math.hypot(kx, ky));
  if (p.anchor || !ray || !edge) {
    const full = { left: 0, top: 0, right: w, bottom: h };
    return { read: full, write: full };
  }
  const dx = ((bend * Math.hypot(a, c) + extent * halfWidth) / ray) * sx + halo;
  const dy = ((bend * Math.hypot(b, d) + extent * halfHeight) / ray) * sy + halo;
  const x = p.originX + p.width / 2,
    y = p.originY + p.height / 2;
  const write = {
    left: Math.floor((x - halfWidth / edge) * sx),
    top: Math.floor((y - halfHeight / edge) * sy),
    right: Math.ceil((x + halfWidth / edge) * sx),
    bottom: Math.ceil((y + halfHeight / edge) * sy),
  };
  const read = {
    left: Math.max(0, Math.floor(x * sx - dx)),
    top: Math.max(0, Math.floor(y * sy - dy)),
    right: Math.min(w, Math.ceil(x * sx + dx)),
    bottom: Math.min(h, Math.ceil(y * sy + dy)),
  };
  return { read, write };
}
// Missing bounds mean a full repaint. Never let a later hint narrow it.
export function mergeDamage(a: Region | undefined, b: Region | undefined): Region | undefined {
  if (!a || !b) return;
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

export function intersects(a: Region, b: Region) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export function planLayers<T extends { read: Region; write: Region }>(layers: T[]) {
  const batches: T[][] = [];
  let active: T[] = [];
  for (const layer of layers) {
    if (!active.length || active.some((prev) => intersects(prev.write, layer.read))) {
      active = [];
      batches.push(active);
    }
    active.push(layer);
  }
  return batches;
}

export const maxPixels = 8_388_608;
// The backing store rounds both dimensions up independently. When the
// natural scale overflows, solve (width*s+1)*(height*s+1) <= budget.
export function fitDensity(
  box: Pick<DOMRect, "width" | "height">,
  requested: number,
  maximum: number,
  budget = maxPixels,
) {
  const { width, height } = box;
  const extent = Math.max(width, height, 1);
  const scale = Math.min(requested, maximum / extent);
  if (
    Math.ceil(extent * scale) <= maximum &&
    Math.ceil(width * scale) * Math.ceil(height * scale) <= budget
  )
    return scale;
  const bound =
    (2 * (budget - 1)) /
    (width + height + Math.sqrt((width - height) ** 2 + 4 * width * height * budget));
  return Math.min(scale, (maximum - 0.5) / extent, bound);
}
export type Pixels = HTMLCanvasElement | HTMLVideoElement | HTMLImageElement;
export interface SceneTexture {
  composite?(draw: import("./scene-plane-gpu.js").PlaneDraw): boolean;
  upload(input: Pixels, width: number, height: number): boolean;
  patchSource(canvas: HTMLCanvasElement, region: Region): void;
  patch(canvas: HTMLCanvasElement, x: number, y: number): void;
  dispose(): void;
}
export interface Tile {
  texture: SceneTexture;
  params: LensSample;
  values: ReturnType<typeof uniforms>;
  present(canvas: HTMLCanvasElement, x: number, y: number): void;
  fail(): void;
}
export interface Presentation {
  positions: Map<Tile, { x: number; y: number; pad: number }>;
  copy(canvas: HTMLCanvasElement): void;
}
export interface Stage {
  backend: "webgl" | "webgpu" | "canvas2d";
  maximum: number;
  failed: Set<() => void>;
  allocate(): SceneTexture | undefined;
  draw(tiles: Tile[], width: number, height: number, presentation?: Presentation): void;
}

// Bound the live source, mip chain and local outputs in addition to the
// per-strip cap. Keep space for the largest shared strip and a patch.
const allocations = new WeakMap<Document, number>();
export function reservePixels(doc: Document) {
  let held = 0;
  return (pixels: number) => {
    const total = (allocations.get(doc) ?? 0) - held + pixels;
    if (pixels > 0 && total > maxPixels * 4) return false;
    allocations.set(doc, total);
    held = pixels;
    return true;
  };
}
export function damageRect(value: unknown, w: number, h: number): Region | undefined {
  if (!value || typeof value !== "object") return;
  const { x, y, width, height } = value as DOMRectReadOnly;
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
  const left = Math.max(0, Math.floor(x)),
    top = Math.max(0, Math.floor(y));
  const right = Math.min(w, Math.ceil(x + width)),
    bottom = Math.min(h, Math.ceil(y + height));
  if (right > left && bottom > top) return { left, right, top, bottom };
}
