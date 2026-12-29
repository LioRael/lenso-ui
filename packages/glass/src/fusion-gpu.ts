// Optical equations adapted from the retained renderer (MIT).
// Copyright (c) 2026 Kelvin Zhang. Modified: compute fields and exact CPU repair.
import { fusionSample } from "./scene-fusion.js";
import { encodeCanvas } from "./canvas.js";
import { anchorProfile, profile } from "./optical-fields.js";
import { uniformFusionShade } from "./apple-material.js";
import { fusionGeometry } from "./fusion-geometry.js";
import type { FusionFieldInput, FusionFields } from "./fusion-fields.js";

import { compute, storage, type StorageBuffer } from "vgpu";
import { workerRuntime } from "./vgpu-runtime.js";
import { displacement } from "./fusion-compute.js";
import { reflection } from "./fusion-reflection.js";

async function renderer() {
  const gpu = await workerRuntime();
  const kernel = await compute(
    gpu,
    { ...reflection, wgsl: displacement },
    { label: "Glass fusion field" },
  ).compile();
  const limit = gpu.gpu.limits.maxTextureDimension2D;
  let geometry: StorageBuffer | undefined, output: StorageBuffer | undefined;
  const table = new Float32Array(128 * 4);
  const encoding = new OffscreenCanvas(1, 1);
  const encodingContext = encoding.getContext("2d", { willReadFrequently: true })!;

  let recipe = "",
    maximum = 0;
  let samples: Float32Array = new Float32Array(0),
    base: Float32Array = new Float32Array(0),
    slope: Float32Array = new Float32Array(0);
  return async (input: FusionFieldInput) => {
    if (gpu.disposed) throw Error("Fusion device lost");
    const { width, height, shape } = input,
      pixelWidth = Math.ceil(width * 2),
      pixelHeight = Math.ceil(height * 2),
      byteLength = pixelWidth * pixelHeight * 4;
    if (
      pixelWidth > limit ||
      pixelHeight > limit ||
      byteLength > gpu.gpu.limits.maxStorageBufferBindingSize
    )
      return;
    const bezel = shape.bezel ?? Math.min(10, Math.max(4, Math.min(width, height) * 0.12));
    const thickness = shape.thickness ?? Math.min(24, Math.max(8, Math.min(width, height) * 0.2));
    const key = `${bezel}:${thickness}`;
    if (key !== recipe) {
      const fitted = profile(bezel, thickness);
      samples = fitted.samples;
      base = profile(bezel, 0).samples;
      slope = profile(bezel, 1).samples.map((value, i) => value - base[i]!);

      for (let i = 0; i < 128; i++) table.set([samples[i]!, base[i]!, slope[i]!, 0], i * 4);
      maximum = fitted.maximum;
      recipe = key;
    }
    const f = fusionSample(input.shapes, input.spacing, input.grouped);
    const anchor = anchorProfile(width, height, shape, bezel);
    const offset = 44 + f.geometry.length;
    const data = new Float32Array(offset + table.length);
    data.set([
      width,
      height,
      pixelWidth,
      pixelHeight,
      bezel,
      thickness,
      maximum,
      anchor?.clearance ?? -1,
      anchor?.amplitude ?? 0,
      (Math.max(width, height) * input.shapes.length) / 1048576,
      offset / 4,
    ]);
    data.set([f.count, f.blend, f.progress, f.rects.length / 4], 37);
    data.set(f.geometry, 44);
    data.set(table, offset);
    if (!geometry || geometry.size < data.byteLength)
      geometry = storage(gpu, 2 ** Math.ceil(Math.log2(data.byteLength)), "read");
    if (!output || output.size < byteLength)
      output = storage(gpu, 2 ** Math.ceil(Math.log2(byteLength)));
    geometry.write(data);
    kernel
      .set({ p: geometry, pixels: output })
      .dispatch(Math.ceil(pixelWidth / 8), Math.ceil(pixelHeight / 8));
    const bytes = new Uint8ClampedArray(await output.read(), 0, byteLength);
    const sample = fusionGeometry(input.shapes, input.spacing, input.grouped);
    let corrected = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i + 2] !== 255) continue;
      corrected++;
      const column = (i / 4) % pixelWidth,
        row = Math.floor(i / 4 / pixelWidth);
      const point = sample(
        ((column + 0.5) * width) / pixelWidth - width / 2 + width / 2,
        ((row + 0.5) * height) / pixelHeight - height / 2 + height / 2,
      );
      let shift = 0;
      if (point.distance >= 0 && point.distance < bezel) {
        if (anchor) shift = anchor.shift(point.distance);
        else {
          const at = (point.distance / bezel) * 127,
            lower = Math.floor(at),
            upper = Math.min(lower + 1, 127),
            t = point.thickness;
          const lo =
            t !== undefined && t !== thickness ? base[lower]! + slope[lower]! * t : samples[lower]!;
          const hi =
            t !== undefined && t !== thickness ? base[upper]! + slope[upper]! * t : samples[upper]!;
          shift = lo + (hi - lo) * (at - lower);
        }
      }
      bytes[i] = Math.round(127.5 + ((-point.nx * shift) / maximum) * 127.5);
      bytes[i + 1] = Math.round(127.5 + ((-point.ny * shift) / maximum) * 127.5);
      bytes[i + 2] = 128;
    }
    if (encoding.width !== pixelWidth) encoding.width = pixelWidth;
    if (encoding.height !== pixelHeight) encoding.height = pixelHeight;
    encodingContext.putImageData(new ImageData(bytes, pixelWidth, pixelHeight), 0, 0);
    return {
      source: await encodeCanvas(encoding),
      scale: shape.bend === undefined ? maximum * 2 * shape.level : bezel * shape.bend,
      corrected,
    };
  };
}

/** Only the field backend changes; DOM backdrop filtering and all visible
 * material layers retain their existing composition and full optical density. */
export function createGPUFusionFields() {
  let render: Awaited<ReturnType<typeof renderer>> | undefined;
  let unavailable = false;
  let queue = Promise.resolve();
  const active = new Set<number>();
  return {
    active: (plane: number) => active.has(plane),
    release(plane: number) {
      active.delete(plane);
    },
    prepare(input: FusionFieldInput, plane: number) {
      active.add(plane);
      const { shape } = input;
      if (
        unavailable ||
        !input.unified ||
        !input.shapes.length ||
        !shape.appleMode ||
        shape.zoom !== 1 ||
        shape.saturation > 1
      )
        return Promise.resolve(undefined);
      const shade =
        shape.materialSurface === "group"
          ? undefined
          : uniformFusionShade(
              input.width,
              input.height,
              2,
              {
                mode: shape.appleMode,
                tint: shape.materialTint,
                profile: shape.materialProfile,
                size: shape.materialSize,
                clarity: shape.materialClarity,
                surface: shape.materialSurface,
              },
              fusionGeometry(input.shapes, input.spacing, input.grouped).materialRows,
            );
      if (!shade && shape.materialSurface !== "group") return Promise.resolve(undefined);
      const job = queue.then(async () => {
        if (!active.has(plane)) return undefined;
        try {
          render ??= await renderer();
          const result = await render(input);
          if (!result) return;
          const { source, scale, corrected } = result;
          const fields: FusionFields = {
            displacement: source,
            highlight: "",
            shade: await shade,
            scale,
            zoom: undefined,
            contour: undefined,
            silhouette: undefined,
            accelerated: true,
            precisionCorrections: corrected,
          };
          return fields;
        } catch {
          unavailable = true;
          return undefined;
        }
      });
      queue = job.then(() => undefined);
      return job;
    },
  };
}
