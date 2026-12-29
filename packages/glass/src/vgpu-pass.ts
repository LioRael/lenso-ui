import { surface, type Gpu } from "vgpu";
import { renderPipeline } from "./gpu-pipeline.js";

export const fullscreen = `
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
 let st=vec2f(f32((i<<1u)&2u),f32(i&2u));
 return vec4f(st*vec2f(2,-2)+vec2f(-1,1),0,1);
}`;

// Shared by the contour and CSS raster passes. Keep the canvas dimensions
// explicit: these pixels are consumed by another surface, independent of DPR.
export async function pixelPass(
  gpu: Gpu,
  canvas: HTMLCanvasElement | OffscreenCanvas,
  code: string,
) {
  const device = gpu.gpu;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const pipeline = await renderPipeline(device, fullscreen + code, format);
  const output = surface(gpu, canvas, {
    size: [1, 1],
    autoResize: false,
    dpr: 1,
    alphaMode: "premultiplied",
    format,
  });
  let last: GPUTexture | undefined;
  let buffer: GPUBuffer | undefined, group: GPUBindGroup | undefined;
  return {
    dispose() {
      buffer?.destroy();
      output.dispose();
    },
    resize(w: number, h: number) {
      if (canvas.width !== w || canvas.height !== h) output.resize([w, h]);
    },
    paint(values: Float32Array<ArrayBuffer>, x: number, y: number, width: number, height: number) {
      if (gpu.disposed || !width || !height) return false;
      if (!buffer || buffer.size < values.byteLength || !group) {
        buffer?.destroy();
        buffer = device.createBuffer({
          size: 2 ** Math.ceil(Math.log2(values.byteLength)),
          usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.STORAGE,
        });
        group = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer } }],
        });
      }
      device.queue.writeBuffer(buffer, 0, values);
      // WebKit caches the first snapshot of a drawable even if a later pass
      // replaces it. Request a fresh drawable for multiple copies in one turn.
      const drawable = output.context.getCurrentTexture();
      if (last === drawable) {
        canvas.width = output.size[0];
        last = output.context.getCurrentTexture();
      } else last = drawable;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass(output.renderPassDescriptor({ clear: [0, 0, 0, 0] }));
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.setScissorRect(x, y, width, height);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return true;
    },
  };
}
