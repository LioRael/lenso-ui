/**
 * Adapted from onlymoein/liquidglass, internal/refraction.ts at 89f8b736.
 * Copyright (c) 2026 Kelvin Zhang and Moein Saharkhiz. SPDX-License-Identifier: MIT.
 * Modified: fitted host contour, shared optical lifetime, independent foreground paint and pixel-area coverage.
 */
import { encodePanelImage } from "./canvas.js";
import type { GeometrySampler, Shape } from "./optical-fields.js";

const depth = 24;

export function hasForegroundRim(shape: Shape): boolean {
  return (
    shape.appleMode !== undefined &&
    !shape.materialTint &&
    shape.materialSurface !== "group" &&
    shape.materialProfile !== "toggle-knob" &&
    shape.materialProfile !== "slider-knob"
  );
}

export function foregroundRimShadow(size = 0) {
  return `0 ${4 + 4 * size}px ${8 + 13 * size}px rgb(0 0 0 / ${0.016 + 0.054 * size})`;
}

export interface ForegroundRimRows {
  readonly image: { width: number; height: number; data: Uint8ClampedArray<ArrayBuffer> };
  readonly done: boolean;
  /** Rasterize at most `rows` scanlines and return how many were processed. */
  advance(rows?: number): number;
}

/**
 * The scanline iterator behind {@link foregroundRimPixels}. Callers that cannot
 * block a frame (a Worker-free fusion contour) advance a bounded number of rows
 * per slice and receive the same bytes as the one-shot function.
 */
export function createForegroundRimRows(
  width: number,
  height: number,
  radius: number,
  shape: Shape,
  geometry?: GeometrySampler,
): ForegroundRimRows {
  const density = 2;
  const columns = Math.ceil((width + 2) * density),
    rows = Math.ceil((height + 2) * density);
  const image = { width: columns, height: rows, data: new Uint8ClampedArray(columns * rows * 4) };
  const pitchX = (width + 2) / image.width,
    pitchY = (height + 2) / image.height;
  const shine = Math.max(0, (shape.lightIntensity ?? 0.25) / 0.25);
  const clear = shape.materialProfile === "clear" ? 1 : (shape.materialClarity ?? 0);
  const classic = shape.materialRim === "classic";
  const lightPanel = shape.appleMode === "light" && shape.materialProfile === "medium";
  const angle = (shape.lightAngle * Math.PI) / 180;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const innerWidth = width / 2 - (depth + 0.5),
    innerHeight = height / 2 - (depth + 0.5);
  const innerRadius = Math.max(0, radius - (depth + 0.5));
  const halfDiagonal = Math.hypot(pitchX, pitchY) / 2;
  // Accumulate premultiplied samples directly; the crest can need 256 per pixel.
  let premult = 0,
    alpha = 0;
  const sample = (px: number, py: number) => {
    const qx = Math.abs(px) - (width / 2 - radius),
      qy = Math.abs(py) - (height / 2 - radius);
    const ox = Math.max(qx, 0),
      oy = Math.max(qy, 0),
      length = Math.sqrt(ox * ox + oy * oy);
    const point = geometry?.(px + width / 2, py + height / 2);
    const distance = point?.distance ?? radius - length - Math.min(Math.max(qx, qy), 0);
    if (distance > depth || distance <= -0.75) return;
    const nx = point?.nx ?? (length ? (ox / length) * Math.sign(px) : qx > qy ? Math.sign(px) : 0);
    const ny = point?.ny ?? (length ? (oy / length) * Math.sign(py) : qx > qy ? 0 : Math.sign(py));
    const vertical = ny * cos - nx * sin;
    const end = vertical * vertical,
      side = Math.max(0, 1 - end);
    let light = 0,
      shade = 0;
    if (distance < 0) {
      shade = (side * 0.75 + end * 0.2) * Math.max(0, Math.min(1, 1 + distance / 0.75));
    } else if (classic && distance < 0.5) {
      // Scrollable hosts clip the outer hairline. Its inner replacement
      // overrides both reflection and shade, so skip their falloffs here.
      shade = (side * 0.75 + end * 0.2) * (1 - distance / 0.5);
    } else {
      const line = Math.max(0, 0.39 - 0.29 * distance);
      if (lightPanel) {
        // Rex's light reference has a 1px white crest and a bright inward
        // decay, rather than the small-control recipe's dark upper band.
        const reflectionDistance = distance - (classic ? 0.5 : 0);
        light =
          end * (reflectionDistance < 1 ? 1 : 0.55 * Math.exp(-(reflectionDistance - 1) / 1.8));
      } else if (vertical < 0) {
        light = end * (line + (distance > 1 ? 0.05 * Math.max(0, 1 - (distance - 1) / 2.5) : 0));
        if (distance > 1.5) {
          const onset = Math.min(1, (distance - 1.5) / 1.5);
          shade += end * 0.02 * onset * Math.exp(-0.5 * ((distance - 3) / 4) ** 2);
        }
      } else if (vertical > 0) light = end * line;
      if (side > 0) shade += side * 0.028 * Math.exp(-0.5 * (distance / 10) ** 2);
    }
    light = Math.min(1, light * shine * (1 + clear * 1.1));
    shade = Math.min(1, shade * shine);
    const coverage = light + shade - light * shade;
    if (coverage > 0) {
      premult += (light / (light + shade)) * coverage;
      alpha += coverage;
    }
  };
  // Beyond both the corner and the last inward band, translating a full
  // pixel footprint along a straight edge leaves every subpixel sample equal.
  const margin = Math.max(radius, depth + 1) + 1;
  const left = Math.ceil((margin + 1) / pitchX);
  const right = Math.floor((width - margin + 1) / pitchX) - 1;
  const top = Math.ceil((margin + 1) / pitchY);
  const bottom = Math.floor((height - margin + 1) / pitchY) - 1;
  const packed = new Uint32Array(image.data.buffer);
  // With axial light the reflection depends on ny and distance only.
  // Mirror integral half-pixel grids, never a caller-defined contour.
  const mirror = !geometry && sin === 0 && pitchX === 0.5;
  const mirrorY = !geometry && sin === 0 && pitchY === 0.5;
  const limit = mirror ? Math.ceil(columns / 2) : columns;
  let row = 0;
  return {
    image,
    get done() {
      return row >= image.height;
    },
    advance(rows = 1) {
      const start = row;
      const end = Math.min(image.height, row + Math.max(1, Math.floor(rows)));
      for (; row < end; row++) {
        const y = row;
        if (!geometry && y > top && y <= bottom) {
          packed.copyWithin(y * columns, top * columns, (top + 1) * columns);
          continue;
        }
        const py = (y + 0.5) * pitchY - 1 - height / 2;
        const cornerY = Math.max(0, Math.abs(py) - (innerHeight - innerRadius));
        const span =
          innerWidth - innerRadius + Math.sqrt(Math.max(0, innerRadius ** 2 - cornerY ** 2));
        const skip = !geometry && innerWidth > 0 && innerHeight > 0 && Math.abs(py) < innerHeight;
        const repeat = !geometry && !skip && right > left;
        const skipStart = skip ? Math.ceil((width / 2 - span + 1) / pitchX - 0.5) : left + 1;
        const skipEnd = skip ? Math.floor((width / 2 + span + 1) / pitchX - 0.5) : right;
        for (let x = 0; x < limit; x++) {
          // Skip the transparent interior or fill a straight edge from its first pixel.
          if ((skip || repeat) && x >= skipStart && x <= skipEnd) {
            if (repeat) {
              const line = y * columns;
              packed.fill(packed[line + left]!, line + x, line + right + 1);
            }
            x = skipEnd;
            continue;
          }
          const px = (x + 0.5) * pitchX - 1 - width / 2;
          const qx = Math.abs(px) - (width / 2 - radius),
            qy = Math.abs(py) - (height / 2 - radius);
          const ox = Math.max(qx, 0),
            oy = Math.max(qy, 0);
          const point = geometry?.(px + width / 2, py + height / 2);
          const distance =
            point?.distance ??
            radius - Math.sqrt(ox * ox + oy * oy) - Math.min(Math.max(qx, qy), 0);
          // Even the nearest subpixel is beyond the outside hairline.
          if (distance > depth || distance < -0.75 - halfDiagonal) continue;
          // Axial panel light is even in ny. Other profiles become
          // directional only beyond 1px, so mirror a footprint only
          // when all its subpixels stay inside the symmetric band.
          if (mirrorY && py > 0 && (lightPanel || distance + halfDiagonal <= 1)) {
            packed[y * columns + x] = packed[(image.height - 1 - y) * columns + x]!;
            continue;
          }
          premult = 0;
          alpha = 0;
          // Integrate the narrow discontinuous band only. Averaging straight RGB
          // would turn transparent samples into dark fringes.
          const count =
            Math.abs(distance) < halfDiagonal ? 16 : distance > -1.1 && distance < 1.7 ? 4 : 1;
          const samplesX = (point ? point.nx === 0 : qx <= 0 && qy >= qx) ? 1 : count;
          const samplesY = (point ? point.ny === 0 : qy <= 0 && qx > qy) ? 1 : count;
          for (let sy = 0; sy < samplesY; sy++)
            for (let sx = 0; sx < samplesX; sx++) {
              sample(
                px + ((sx + 0.5) / samplesX - 0.5) * pitchX,
                py + ((sy + 0.5) / samplesY - 0.5) * pitchY,
              );
            }
          if (alpha <= 0) continue;
          const at = (y * image.width + x) * 4;
          image.data[at] =
            image.data[at + 1] =
            image.data[at + 2] =
              Math.round((255 * premult) / alpha);
          image.data[at + 3] = Math.round((255 * alpha) / (samplesX * samplesY));
        }
        if (mirror) {
          const offset = y * columns;
          for (let x = 0; x < columns - limit; x++)
            packed[offset + columns - 1 - x] = packed[offset + x]!;
        }
      }
      return row - start;
    },
  };
}

/** Includes the outside hairline; CSS places this image one pixel beyond the host. */
export function foregroundRimPixels(
  width: number,
  height: number,
  radius: number,
  shape: Shape,
  geometry?: GeometrySampler,
) {
  const rim = createForegroundRimRows(width, height, radius, shape, geometry);
  while (!rim.done) rim.advance(rim.image.height);
  return rim.image;
}

export function foregroundRim(width: number, height: number, radius: number, shape: Shape) {
  // A stacked panel can reuse the parent's prepared corners on the same
  // half-pixel grid. Keep short, fractional and cold fits on the full path.
  const extent = tileExtent(radius);
  const reuse =
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    Number.isInteger(radius * 2) &&
    Math.min(width, height) >= extent * 2 &&
    tileSources.has(tileKey(radius, shape));
  const image = reuse
    ? foregroundRimTiles(radius, shape)(width, height)
    : foregroundRimPixels(width, height, radius, shape);
  return encodePanelImage(
    new ImageData(image.data, image.width, image.height),
    shape.materialProfile,
  );
}

// Press/release destroys the live canvas, not the usefulness of its corner pixels.
// Keep at most 1 MiB of immutable sources; each caller still receives fresh output.
const tileSources = new Map<string, ReturnType<typeof foregroundRimPixels>>();
const TILE_BYTES = 1024 * 1024;
let tileBytes = 0;

const tileExtent = (radius: number) => Math.ceil(Math.max(radius, depth) + 1);
function tileKey(radius: number, shape: Shape) {
  return JSON.stringify([
    radius,
    shape.lightIntensity,
    shape.lightAngle,
    shape.materialProfile,
    shape.materialClarity,
    shape.appleMode,
    shape.materialRim,
  ]);
}

function rememberTile(key: string, source: ReturnType<typeof foregroundRimPixels>) {
  if (source.data.byteLength > TILE_BYTES || tileSources.has(key)) return;
  while (tileBytes + source.data.byteLength > TILE_BYTES) {
    const oldest = tileSources.keys().next().value!;
    tileBytes -= tileSources.get(oldest)!.data.byteLength;
    tileSources.delete(oldest);
  }
  tileSources.set(key, source);
  tileBytes += source.data.byteLength;
}

// Speculative rows stay private until complete. A press can synchronously
// populate the same key between slices, in which case discard this work.
export function prepareForegroundRimTiles(radius: number, shape: Shape) {
  const key = tileKey(radius, shape);
  const side = tileExtent(radius) * 2 - 1;
  if (tileSources.has(key) || !Number.isFinite(side) || (side + 2) ** 2 * 16 > TILE_BYTES / 8)
    return;
  const rows = createForegroundRimRows(side, side, radius, shape);
  return () => {
    if (tileSources.has(key)) return true;
    const start = performance.now();
    do {
      rows.advance(4);
    } while (!rows.done && performance.now() - start < 1);
    if (rows.done) rememberTile(key, rows.image);
    return rows.done;
  };
}

/** Reuse unscaled corner pixels and constant edge strips as a live surface resizes. */
export function foregroundRimTiles(radius: number, shape: Shape) {
  const extent = tileExtent(radius);
  const key = tileKey(radius, shape);
  let source = tileSources.get(key);
  if (source) {
    tileSources.delete(key);
    tileSources.set(key, source);
  } else {
    source = foregroundRimPixels(extent * 2 - 1, extent * 2 - 1, radius, shape);
    rememberTile(key, source);
  }
  const pixels = new Uint32Array(source.data.buffer);
  const band = extent * 2;
  return (width: number, height: number) => {
    const columns = Math.ceil((width + 2) * 2);
    const rows = Math.ceil((height + 2) * 2);
    const data = new Uint8ClampedArray(columns * rows * 4);
    const target = new Uint32Array(data.buffer);
    const left = Math.min(band, Math.floor(columns / 2));
    const top = Math.min(band, Math.floor(rows / 2));
    for (let y = 0; y < rows; y++) {
      if (y > top && y < rows - top) {
        target.copyWithin(y * columns, top * columns, (top + 1) * columns);
        continue;
      }
      const sourceY = y < top ? y : y >= rows - top ? source.height - (rows - y) : band;
      const row = sourceY * source.width;
      const offset = y * columns;
      target.set(pixels.subarray(row, row + left), offset);
      target.fill(pixels[row + band]!, offset + left, offset + columns - left);
      target.set(
        pixels.subarray(row + source.width - left, row + source.width),
        offset + columns - left,
      );
    }
    return { width: columns, height: rows, data };
  };
}
