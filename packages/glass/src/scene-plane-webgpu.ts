import { texture, type Gpu, type Texture } from "vgpu";
import type { PlaneDraw } from "./scene-plane-gpu.js";
import type { ScrollPlane } from "./scene-retention.js";
import { renderPipeline } from "./gpu-pipeline.js";

// The scroll plane is a circular buffer. Only the exposed rows cross the
// CPU/GPU boundary. Write directly to mip zero of the shared source texture.
const shader = `
@vertex fn vertex(@builtin(vertex_index) id:u32)->@builtin(position) vec4f{
 let st=vec2f(f32((id<<1u)&2u),f32(id&2u));
 return vec4f(st*2.-1.,0,1);
}
@group(0) @binding(0) var paper:texture_2d<f32>;
@group(0) @binding(1) var strip:texture_2d<f32>;
@group(0) @binding(2) var ink:texture_2d<f32>;
@group(0) @binding(3) var<uniform> region:array<vec4i,2>;
@fragment fn fragment(@builtin(position) at:vec4f)->@location(0) vec4f{
 let point=vec2i(at.xy);
 let y=(point.y+region[1].x)%i32(textureDimensions(strip).y);
 let a=textureLoad(paper,point,0);
 let b=textureLoad(strip,vec2i(point.x,y),0);
 var result=b+(1.-b.a)*a;
 if(all(point>=region[0].xy)&&all(point<region[0].zw)){
   let c=textureLoad(ink,point-region[0].xy,0);
   result=c+(1.-c.a)*result;
 }
 return result;
}`;

export async function scrollCompositor(gpu: Gpu) {
  const device = gpu.gpu;
  const pipeline = await renderPipeline(device, shader);
  const region = device.createBuffer({
    size: 32,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const layers: Texture[] = [];
  let bindings: GPUBindGroup | undefined;
  let base: object | undefined, scroll: ScrollPlane | undefined, overlay: string | undefined;
  let offset = 0;
  function layer(slot: number, width: number, height: number) {
    let t = layers[slot];
    if (t?.gpu.width !== width || t.gpu.height !== height) {
      t?.destroy();
      t = texture(gpu, {
        kind: "2d",
        size: [width, height],
        format: "rgba8unorm",
        usage: ["copy_dst", "render_attachment", "texture_binding"],
      });
      layers[slot] = t;
      bindings = undefined;
    }
    return t;
  }
  function upload(
    slot: number,
    source: HTMLCanvasElement | undefined,
    src = 0,
    dest = 0,
    rows = source?.height,
  ) {
    if (!source || !rows) throw Error("Missing glass scroll layer");
    const target = layer(slot, source.width, source.height);
    device.queue.copyExternalImageToTexture(
      { source, origin: [0, src] },
      { texture: target.gpu, origin: [0, dest], premultipliedAlpha: true },
      [source.width, rows],
    );
  }
  function release() {
    for (const t of layers) t.destroy();
    layers.length = 0;
    bindings = base = scroll = overlay = undefined;
    offset = 0;
  }
  return {
    release,
    encode(
      encoder: GPUCommandEncoder,
      out: GPUTextureView,
      request: PlaneDraw,
      allocated: boolean,
    ) {
      const { canvas, shift } = request.scroll;
      if (base !== request.base || scroll?.key !== request.scroll.key) {
        upload(0, request.background());
        base = request.base;
      }
      if (scroll !== request.scroll) {
        if (scroll && shift && scroll === request.scroll.previous?.deref()) {
          const h = canvas.height;
          offset = (offset - shift + h) % h;
          const src = shift > 0 ? 0 : h + shift;
          const dest = (src + offset) % h;
          const count = Math.min(Math.abs(shift), h - dest);
          upload(1, canvas, src, dest, count);
          if (count < Math.abs(shift)) upload(1, canvas, src + count, 0, Math.abs(shift) - count);
        } else {
          upload(1, canvas);
          offset = 0;
        }
        scroll = request.scroll;
      }
      const ink = request.overlay;
      if (ink && overlay !== ink.key) {
        upload(2, ink.paint());
        overlay = ink.key;
      } else if (!layers[2]) layer(2, 1, 1);
      const area = ink?.bounds;
      device.queue.writeBuffer(
        region,
        0,
        new Int32Array([
          area?.left ?? 0,
          area?.top ?? 0,
          area?.right ?? 0,
          area?.bottom ?? 0,
          offset,
        ]),
      );
      bindings ??= device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          ...layers.map((t, binding) => ({ binding, resource: t.view })),
          { binding: 3, resource: { buffer: region } },
        ],
      });
      const clip = allocated ? undefined : request.patch;
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: out,
            loadOp: clip ? "load" : "clear",
            storeOp: "store",
            clearValue: [0, 0, 0, 0],
          },
        ],
      });
      if (clip)
        pass.setScissorRect(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindings);
      pass.draw(3);
      pass.end();
    },
  };
}
