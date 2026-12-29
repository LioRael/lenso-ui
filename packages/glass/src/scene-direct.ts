import { sampler, surface, target, type Texture } from "vgpu";
import { directFaces } from "./scene-composition.js";
import type { Layer } from "./scene-layers.js";
import { renderLayers } from "./scene-layers.js";
import { owners, ownershipChange, type OwnedStage } from "./scene-owner.js";
import { maxPixels, reservePixels } from "./scene-plan.js";
import { attachMarkedTexture } from "./marked-texture.js";
import { acquireWebGPU, type VgpuStage } from "./scene-webgpu.js";

// The first instance restores the producer. Subsequent instances cover only
// disjoint lens faces. All positions are top-left, including the mip pyramid.
const composite = `
@group(0) @binding(0) var bg:texture_2d<f32>;
@group(0) @binding(1) var optics:texture_2d<f32>;
@group(0) @binding(2) var bilinear:sampler;
@group(0) @binding(3) var<storage,read> slots:array<vec4f>;
struct Vertex { @builtin(position) pos:vec4f,@location(0) uv:vec2f,@location(1) @interpolate(flat) id:u32 }
@vertex fn vertex(@builtin(vertex_index) i:u32,@builtin(instance_index) id:u32)->Vertex{
 let uv=vec2f(f32(i&1u),f32(i>>1u));
 let box=slots[id*3u];
 let p=(box.xy+uv*box.zw)/slots[0].zw;
 return Vertex(vec4f(p*vec2f(2,-2)+vec2f(-1,1),0,1),uv,id);
}
@fragment fn fragment(v:Vertex)->@location(0) vec4f{
 if(v.id==0u){return textureLoad(bg,vec2i(v.pos.xy),0);}
 let size=slots[v.id*3u].zw;
 let slot=slots[v.id*3u+1u];
 let r=slots[v.id*3u+2u].x;
 let d=abs((v.uv-.5)*size)-size*.5+r;
 let edge=length(max(d,vec2f(0)))+min(max(d.x,d.y),0.)-r;
 let local=clamp(v.uv*slot.zw,vec2f(.5),slot.zw-.5);
 return textureSampleLevel(optics,bilinear,(slot.xy+local)/vec2f(textureDimensions(optics)),0.)*saturate(.5-edge);
}`;

async function pipeline(device: GPUDevice, format: GPUTextureFormat) {
  const module = device.createShaderModule({ code: composite });
  const over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
  return device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module, entryPoint: "vertex" },
    primitive: { topology: "triangle-strip" },
    fragment: {
      module,
      entryPoint: "fragment",
      targets: [{ format, blend: { color: over, alpha: over } }],
    },
  });
}

export async function openScene(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  signal?: AbortSignal,
) {
  if (
    owners.has(canvas) ||
    root.ownerDocument !== canvas.ownerDocument ||
    canvas.dataset["lensoLayers"] === "ordered" ||
    canvas.dataset["lensoBackdrop"] === "drawable" ||
    signal?.aborted ||
    !navigator.gpu
  )
    return;
  const lease = acquireWebGPU(canvas.ownerDocument);
  try {
    const stage = await lease.stage;
    const format = navigator.gpu.getPreferredCanvasFormat();
    const blend = await pipeline(stage.gpu.gpu, format);
    if (!signal?.aborted && !owners.has(canvas))
      return bind(canvas, root, stage, format, blend, lease.release);
  } catch {
    /* An unconfigured producer can retain its native background. */
  }
  lease.release();
}

function bind(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  stage: VgpuStage,
  format: GPUTextureFormat,
  blend: GPURenderPipeline,
  release: () => void,
) {
  const { gpu } = stage,
    device = gpu.gpu;
  const original = canvas.dataset["lensoBackdrop"];
  const reserve = reservePixels(canvas.ownerDocument);
  const bilinear = sampler(gpu, { minFilter: "linear", magFilter: "linear" });
  const source = stage.allocate();
  const atlas = target(gpu, { size: [1, 1], format, clearColor: [0, 0, 0, 0] });
  const output = surface(gpu, canvas, {
    size: [canvas.width, canvas.height],
    format,
    dpr: 1,
    autoResize: false,
  });
  const layers = new Map<HTMLElement, Layer>();
  let bg: Texture | undefined, buffer: GPUBuffer | undefined;
  let frame = 0,
    pending = false,
    disposed = false,
    painting = false;
  function present() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pending = false;
    if (
      disposed ||
      gpu.disposed ||
      !bg ||
      canvas.width !== bg.gpu.width ||
      canvas.height !== bg.gpu.height
    )
      return;
    const { width: w, height: h } = canvas;
    const tiles = [...layers.values()].filter(
      (t) =>
        t.element.dataset["lensoSlot"] !== "menu-trigger" ||
        getComputedStyle(t.element).opacity !== "0",
    );
    for (const tile of tiles) tile.mount();
    const plan = directFaces(canvas, root, tiles);
    const faces = plan?.faces ?? [];
    const positions = new Map<Layer, { x: number; y: number; pad: number }>();
    let x = 0,
      y = 0,
      row = 0,
      wide = 1;
    const records = new Float32Array((faces.length + 1) * 12);
    records.set([0, 0, w, h]);
    for (const [i, t] of faces.entries()) {
      const p = t.params,
        k = w / p.spanX;
      if (x + p.width > w) {
        y += row;
        row = x = 0;
      }
      positions.set(t, { x, y, pad: 0 });
      const rect = plan?.menuRect;
      records.set(
        [
          p.originX * k,
          p.originY * k,
          rect ? rect.width * devicePixelRatio : p.width * k,
          rect ? rect.height * devicePixelRatio : p.height * k,
          x,
          y,
          p.width,
          p.height,
          p.radius * k,
        ],
        (i + 1) * 12,
      );
      row = Math.max(row, p.height);
      x += p.width;
      wide = Math.max(wide, x);
    }
    const tall = Math.max(1, y + row);
    if (tall > stage.maximum || wide > stage.maximum || wide * tall > maxPixels) positions.clear();
    const local = tiles.filter((t) => !positions.has(t));
    if (local.length) {
      for (const t of local) t.output.style.visibility = "";
      renderLayers(stage, local, canvas);
    }
    if (positions.size) {
      if (atlas.size[0] !== wide || atlas.size[1] !== tall) atlas.resize([wide, tall]);
      stage.draw(faces, wide, tall, { positions, copy() {} }, atlas);
    }
    if (!buffer || buffer.size < records.byteLength) {
      buffer?.destroy();
      buffer = device.createBuffer({
        size: Math.max(1024, records.byteLength),
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
      });
    }
    device.queue.writeBuffer(buffer, 0, records);
    const group = device.createBindGroup({
      layout: blend.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: bg.createView({ mipLevelCount: 1 }) },
        { binding: 1, resource: atlas.color.createView() },
        { binding: 2, resource: bilinear },
        { binding: 3, resource: { buffer } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass(output.renderPassDescriptor());
    pass.setPipeline(blend);
    pass.setBindGroup(0, group);
    pass.draw(4, positions.size + 1);
    pass.end();
    device.queue.submit([encoder.finish()]);
    for (const t of positions.keys()) {
      t.output.style.visibility = "hidden";
      t.commit();
    }
  }
  function schedule() {
    if (!disposed && !frame) frame = requestAnimationFrame(present);
  }
  function unsupported(): never {
    throw Error("Owned backgrounds require complete frames");
  }
  const owner: OwnedStage = {
    backend: "webgpu",
    maximum: stage.maximum,
    foreground: root,
    failed: new Set(),
    attachTexture: attachMarkedTexture,
    allocate() {
      return {
        upload: (input, w, h) => input === canvas && w === canvas.width && h === canvas.height,
        patch: unsupported,
        patchSource: unsupported,
        dispose() {
          layers.clear();
          schedule();
        },
      };
    },
    bookPlacement: schedule,
    deferReads: () => false,
    compose(batch, dirty) {
      let changed = dirty;
      for (const tile of batch) {
        changed ||= layers.get(tile.element) !== tile;
        tile.texture = source;
        layers.set(tile.element, tile);
      }
      if (pending || dirty) present();
      else if (changed) schedule();
    },
    forget(element) {
      if (layers.delete(element)) schedule();
    },
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    stage.failed.delete(dispose);
    cancelAnimationFrame(frame);
    owners.delete(canvas);
    if (original === undefined) delete canvas.dataset["lensoBackdrop"];
    else canvas.dataset["lensoBackdrop"] = original;
    canvas.dispatchEvent(new Event(ownershipChange));
    layers.clear();
    buffer?.destroy();
    atlas.color.destroy();
    source.dispose();
    output.dispose();
    reserve(0);
    release();
  }
  stage.failed.add(dispose);
  owners.set(canvas, owner);
  canvas.dataset["lensoBackdrop"] = "frames";
  canvas.dispatchEvent(new Event(ownershipChange));
  return {
    device,
    dispose,
    render(paint: (encoder: GPUCommandEncoder, view: GPUTextureView) => void) {
      const w = canvas.width,
        h = canvas.height;
      if (
        disposed ||
        painting ||
        gpu.disposed ||
        !w ||
        !h ||
        w > stage.maximum ||
        h > stage.maximum ||
        w * h > maxPixels ||
        !reserve(w * h * 3)
      )
        return false;
      painting = true;
      try {
        if (w !== output.size[0] || h !== output.size[1]) output.resize([w, h]);
        bg = source.paint(w, h, paint);
        pending = true;
        canvas.dispatchEvent(new Event("lenso-paint"));
        queueMicrotask(() => {
          if (pending) present();
        });
        return true;
      } finally {
        painting = false;
      }
    },
  };
}
