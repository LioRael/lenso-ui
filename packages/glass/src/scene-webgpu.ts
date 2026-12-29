// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// WGSL implementation of the marked texture material. Coordinates are top-left.
import { retainSceneDevice } from "./gpu-backdrop.js";
import { renderPipeline } from "./gpu-pipeline.js";
import {
  draw,
  frame,
  type Target,
  sampler,
  storage,
  surface,
  texture as allocateTexture,
  type Texture,
  type StorageBuffer,
  type Gpu,
} from "vgpu";
import { runtime } from "./vgpu-runtime.js";
import { scrollCompositor } from "./scene-plane-webgpu.js";
import { shader, mip } from "./scene-wgsl.js";
import { reflection } from "./scene-reflection.js";
import type { Stage, SceneTexture, Tile } from "./scene-plan.js";

// Each draw addresses a rectangle in a single strip. Vary clip coordinates in
// the vertex shader instead of opening one pass per viewport. The first eight
// vec4s retain the shared GL material layout; the rest describe placement and
// the optional five-row union field.
interface Slot {
  data: Float32Array<ArrayBuffer>;
  buffer: StorageBuffer;
  previous?: Tile["values"];
}
function createSlot(gpu: Gpu, length: number): Slot {
  const data = new Float32Array(2 ** Math.ceil(Math.log2(length)));
  return { data, buffer: storage(gpu, data.byteLength, "read") };
}

export interface ProducerTexture extends SceneTexture {
  paint(
    width: number,
    height: number,
    draw: (encoder: GPUCommandEncoder, view: GPUTextureView) => void,
  ): Texture;
}
export interface VgpuStage extends Stage {
  gpu: Gpu;
  allocate(): ProducerTexture;
  draw(
    tiles: Tile[],
    width: number,
    height: number,
    presentation?: import("./scene-plan.js").Presentation,
    atlas?: Target,
  ): void;
}
async function createStage(gpu: Gpu, doc: Document): Promise<VgpuStage> {
  const device = gpu.gpu;
  const canvas = doc.createElement("canvas");
  const output = surface(gpu, canvas, {
    size: [1, 1],
    dpr: 1,
    autoResize: false,
    alphaMode: "premultiplied",
    clearColor: [0, 0, 0, 0],
  });
  const bilinear = sampler(gpu, {
    minFilter: "linear",
    magFilter: "linear",
    mipmapFilter: "linear",
  });
  const glass = draw(gpu, {
    label: "Lenso Glass",
    shader: { ...reflection, wgsl: shader },
    vertices: 6,
  });
  // Individual mip views need load-preserving partial passes. Keep them on
  // the same device and queue as vgpu without copying to temporary targets.
  const [downsample, compositor] = await Promise.all([
    renderPipeline(device, mip),
    scrollCompositor(gpu),
    glass.compile(output),
  ]);
  const failed = new Set<() => void>();
  const invalidate = () => {
    for (const fail of [...failed]) fail();
  };
  gpu.onError(() => queueMicrotask(invalidate));
  void gpu.lost.then(() => {
    invalidate();
  });
  const textures = new WeakMap<SceneTexture, Texture>();
  const slots: Slot[] = [];
  let lastDrawable: GPUTexture | undefined;
  return {
    gpu,
    backend: "webgpu",
    maximum: device.limits.maxTextureDimension2D,
    failed,
    allocate() {
      let texture: Texture | undefined;
      let levels: { input: GPUBindGroup; output: GPUTextureView }[] = [];
      function update(
        input: GPUCopyExternalImageSource,
        x: number,
        y: number,
        width: number,
        height: number,
        origin: GPUOrigin2D = [0, 0],
      ) {
        device.queue.copyExternalImageToTexture(
          { source: input, origin },
          { texture: texture!.gpu, premultipliedAlpha: true, origin: [x, y] },
          [width, height],
        );
        const encoder = device.createCommandEncoder();
        mips(encoder, x, y, width, height);
      }
      function mips(
        encoder: GPUCommandEncoder,
        x: number,
        y: number,
        width: number,
        height: number,
      ) {
        let w = texture!.gpu.width,
          h = texture!.gpu.height;
        let right = x + width,
          bottom = y + height;
        for (const layer of levels) {
          const partial = x > 0 || y > 0 || right < w || bottom < h;
          const pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view: layer.output,
                loadOp: partial ? "load" : "clear",
                storeOp: "store",
                clearValue: [0, 0, 0, 0],
              },
            ],
          });
          if (partial) {
            // Map the bilinear filter support through the actual level sizes.
            // Simple halving misses the last sample of odd-sized images.
            const nextW = Math.max(1, w >> 1),
              nextH = Math.max(1, h >> 1);
            x = Math.max(0, Math.floor(((x - 0.5) * nextW) / w));
            y = Math.max(0, Math.floor(((y - 0.5) * nextH) / h));
            right = Math.min(nextW, Math.ceil(((right + 0.5) * nextW) / w));
            bottom = Math.min(nextH, Math.ceil(((bottom + 0.5) * nextH) / h));
            pass.setScissorRect(x, y, right - x, bottom - y);
            w = nextW;
            h = nextH;
          }
          pass.setPipeline(downsample);
          pass.setBindGroup(0, layer.input);
          pass.draw(3);
          pass.end();
        }
        device.queue.submit([encoder.finish()]);
      }

      function ensure(width: number, height: number) {
        if (texture?.gpu.width !== width || texture.gpu.height !== height) {
          texture?.destroy();
          const count = 1 + Math.floor(Math.log2(Math.max(width, height)));
          texture = allocateTexture(gpu, {
            kind: "2d",
            size: [width, height],
            format: "rgba8unorm",
            mipLevelCount: count,
            usage: ["copy_dst", "render_attachment", "texture_binding"],
          });
          textures.set(resource, texture);
          const view = (i: number) => texture!.createView({ baseMipLevel: i, mipLevelCount: 1 });
          levels = Array.from({ length: count - 1 }, (_, i) => ({
            input: device.createBindGroup({
              layout: downsample.getBindGroupLayout(0),
              entries: [
                { binding: 0, resource: view(i) },
                { binding: 1, resource: bilinear },
              ],
            }),
            output: view(i + 1),
          }));
          return true;
        }
        return false;
      }
      const resource: ProducerTexture = {
        paint(width, height, draw) {
          ensure(width, height);
          const encoder = device.createCommandEncoder();
          draw(encoder, texture!.createView({ baseMipLevel: 0, mipLevelCount: 1 }));
          mips(encoder, 0, 0, width, height);
          return texture!;
        },
        composite(request) {
          const { width, height } = request.scroll.canvas;
          const allocated = ensure(width, height);
          const encoder = device.createCommandEncoder();
          try {
            compositor.encode(
              encoder,
              texture!.createView({ baseMipLevel: 0, mipLevelCount: 1 }),
              request,
              allocated,
            );
          } catch {
            compositor.release();
            if (allocated) throw Error("Glass scroll allocation failed");
            return false;
          }
          const clip = allocated ? undefined : request.patch;
          if (clip)
            mips(encoder, clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
          else mips(encoder, 0, 0, width, height);
          return true;
        },
        patchSource(input, { left, top, right, bottom }) {
          update(input, left, top, right - left, bottom - top, [left, top]);
        },
        patch(input, x, y) {
          update(input, x, y, input.width, input.height);
        },
        upload(input, width, height) {
          const initial = ensure(width, height);
          try {
            update(input, 0, 0, width, height);
          } catch (error) {
            // A canvas producer may choose its context after the lenses mount.
            // WebKit rejects this first import. Its unpainted pixels match the
            // new texture's zero initialization. A later frame must upload.
            if (
              !initial ||
              !(input instanceof HTMLCanvasElement) ||
              !(error instanceof DOMException) ||
              error.name !== "OperationError"
            )
              throw error;
          }
          return true;
        },
        dispose() {
          texture?.destroy();
          textures.delete(resource);
          if (!failed.size && !gpu.disposed) {
            compositor.release();
            lastDrawable = undefined;
            output.resize([1, 1]);
          }
        },
      };
      return resource;
    },
    draw(tiles, width, height, presentation, atlas) {
      if (!atlas) {
        if (canvas.width !== width || canvas.height !== height) output.resize([width, height]);
        // WebKit caches the first snapshot of a drawable. A dependent layer
        // or a second scroll update before presentation needs a fresh one.
        // Avoid reconfiguring the canvas in the usual one-strip frame.
        const drawable = output.context.getCurrentTexture();
        if (drawable === lastDrawable) {
          canvas.width = width;
          lastDrawable = output.context.getCurrentTexture();
        } else lastDrawable = drawable;
      }
      frame(gpu, (f) =>
        f.pass(atlas ?? output, (pass) => {
          let x = 0;
          for (const [i, tile] of tiles.entries()) {
            const { params, values } = tile;
            const { fusion } = params;
            const at = presentation?.positions.get(tile);
            const pad = at?.pad ?? 0;
            const size = 44 + (fusion?.geometry.length ?? 0);
            let slot = slots[i];
            if (!slot || slot.data.length < size) slots[i] = slot = createSlot(gpu, size);
            const { data, buffer } = slot;
            const left = ((at?.x ?? x) - pad) / width,
              top = ((at?.y ?? 0) - pad) / height;
            const w = (params.width + 2 * pad) / width,
              h = (params.height + 2 * pad) / height;
            if (
              fusion ||
              slot.previous !== values ||
              data[32] !== Math.fround(left) ||
              data[33] !== Math.fround(top) ||
              data[34] !== Math.fround(w) ||
              data[35] !== Math.fround(h) ||
              data[36] !== pad ||
              data[37]
            ) {
              data.set(values);
              data.set(
                [
                  left,
                  top,
                  w,
                  h,
                  pad,
                  fusion?.count ?? 0,
                  fusion?.blend ?? 0,
                  fusion?.progress ?? 1,
                ],
                32,
              );
              if (fusion) {
                data[40] = fusion.rects.length / 4;
                data.set(fusion.geometry, 44);
              }
              buffer.write(data);
              slot.previous = values;
            }
            glass.set({ pixels: textures.get(tile.texture), bilinear, p: buffer });
            pass.draw(glass);
            x += params.width;
          }
        }),
      );
      if (atlas) return;
      if (presentation) return presentation.copy(canvas);
      let x = 0;
      for (const tile of tiles) {
        tile.present(canvas, x, 0);
        x += tile.params.width;
      }
    },
  };
}

const stages = new WeakMap<GPUDevice, Promise<VgpuStage>>();
export function acquireWebGPU(doc: Document) {
  const lease = retainSceneDevice();
  const stage = lease.device.then((device) => {
    let pending = stages.get(device);
    if (!pending) {
      pending = runtime(device).then((gpu) => createStage(gpu, doc));
      stages.set(device, pending);
    }
    return pending;
  });
  return { stage, release: lease.release };
}
