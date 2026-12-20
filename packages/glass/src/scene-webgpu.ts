// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// WGSL implementation of the marked texture material. Coordinates are top-left.
import { retainSceneDevice } from "./gpu-backdrop.js";
import { renderPipeline } from "./gpu-pipeline.js";
import { toneShader, desktopToneShader } from "./material-tone.js";
import {
  scatterLodBias,
  scatterColor,
  scatterKernel,
  sceneFinish,
  sceneBend,
  transmissionSample,
} from "./scene-scatter.js";
import type { Stage, SceneTexture, Tile } from "./scene-plan.js";

const base = `
struct Vertex { @builtin(position) position:vec4f, @location(0) st:vec2f }
@vertex fn vertex(@builtin(vertex_index) id:u32)->Vertex{
 let st=vec2f(f32((id<<1u)&2u),f32(id&2u));
 return Vertex(vec4f(st*vec2f(2,-2)+vec2f(-1,1),0,1),st);
}
@group(0) @binding(0) var pixels:texture_2d<f32>;
@group(0) @binding(1) var bilinear:sampler;
`;
const mip =
  base +
  `@fragment fn fragment(v:Vertex)->@location(0) vec4f {
 return textureSampleLevel(pixels,bilinear,v.st,0);
}`;
const shader =
  base +
  toneShader("wgsl") +
  desktopToneShader("wgsl") +
  `
@group(0) @binding(2) var<uniform> p:array<vec4f,8>;
${sceneFinish(true)}
fn sourcePoint(at:vec2f)->vec2f{
 let center=p[0].xy*0.5;
 let delta=at-center-p[7].zw;
 return center+mat2x2f(p[6].xy,p[6].zw)*delta/max(0.00001,1.0+dot(p[7].xy,delta));
}
fn sourceTap(at:vec2f,l:f32)->vec4f{
 return textureSampleLevel(pixels,bilinear,(p[0].zw+at)/p[1].xy,l);
}
fn tap(at:vec2f,l:f32)->vec4f{
 return sourceTap(sourcePoint(at),l);
}
var<private> edgeResponse:f32;
fn softSample(point:vec2f,l:f32)->vec4f{
 let at=sourcePoint(point);
 if(l<0.5){return sourceTap(at,l);}
 var sum=vec4f(0);
 if(p[4].w>0.0){
   let lod=max(0.0,l-${scatterLodBias});
   let stepSize=exp2(l)*p[1].xy/vec2f(textureDimensions(pixels));
   let reference=vec3f(p[4].y);
   var energy=vec3f(0);
   var v:vec4f;
   var d:vec3f;
   ${scatterKernel(true)}
   ${scatterColor(true)}
   return vec4f(mix(sum.rgb,min(scatter,vec3f(sum.a)),opacity*(1.0-p[4].x)),sum.a);
 }
 let lod=max(l-1,0.0);
 let delta=exp2(lod)*p[1].xy/vec2f(textureDimensions(pixels));
 for(var j=-1;j<=1;j++){for(var i=-1;i<=1;i++){
   let weight=f32((2-abs(i))*(2-abs(j)))/16.0;
   sum+=weight*sourceTap(at+vec2f(f32(i),f32(j))*delta,lod);
 }}
 return sum;
}
@fragment fn fragment(v:Vertex)->@location(0) vec4f{
 let halfSize=p[0].xy*0.5;
 let pos=v.st*p[0].xy-halfSize;
 let q=abs(pos)-halfSize;
 let corner=q+vec2f(p[1].z);
 let edge=length(max(corner,vec2f(0)))+min(max(corner.x,corner.y),0.0)-p[1].z;
 let curve=q+vec2f(p[1].w);
 var normal=select(vec2f(0,sign(pos.y)),vec2f(sign(pos.x),0),curve.x>curve.y);
 if(all(curve>vec2f(0))){normal=sign(pos)*normalize(curve);}
 let x=saturate(-edge/max(p[2].x,0.001));
 ${sceneBend(true)}
 let center=halfSize+pos/p[2].w-normal*scatterShift;
 let spread=normal*pull*p[2].z;
 let level=max(0.0,p[3].x+p[3].y);
 var c:vec4f;
 if(p[3].z>0.5){
 let r=tap(center-spread,level);let g=tap(center-0.5*spread,level);let b=tap(center,level);
 c=vec4f(r.r,g.g,b.b,(r.a+g.a+b.a)/3);
 }else if(dot(spread,spread)<0.04){
 c=softSample(center,level);
 }
 else if(p[4].w>0.0 && length(spread)<=exp2(p[3].x)*0.125){
 let offset=spread*(7.0/9.0);
 let a=softSample(center+offset,level);
 let b=softSample(center,level);
 let d=softSample(center-offset,level);
 c=vec4f(a.r,(6.0*(a.g+d.g)+37.0*b.g)/49.0,d.b,(a.a+b.a+d.a)/3.0);
 }
 else{
 let wide=max(level,p[3].y+log2(max(length(spread)/3,1.0)));
 var sum=vec4f(0);
 for(var i=-3;i<=3;i++){
 let weights=max(vec3f(0),vec3f(3)-abs(vec3f(f32(i))-vec3f(3,0,-3)));
 sum+=softSample(center+spread*f32(i)/3,wide)*vec4f(weights/vec3f(6,9,6),1.0/7);
 }
 c=sum;
 }
 if(p[4].w>0.0){
 ${transmissionSample(true)}
 }
 let rgb=c.rgb/max(c.a,0.00001);
 if(p[4].z>0.5){return vec4f(desktopTone(rgb,p[4].x,p[4].y)*c.a,c.a);}
 var lit=calibratedTone(rgb,p[3].w,p[4].x,p[4].y);
 if(p[4].w>0.0){lit=finish(lit,max(0.0,-edge)/p[5].x,normal,p[4].y,1.0-p[4].x);}
 return vec4f(lit*c.a,c.a)*coverage;
}`;

async function makeStage(device: GPUDevice, doc: Document): Promise<Stage> {
  const format = navigator.gpu.getPreferredCanvasFormat();
  const [downsample, glass] = await Promise.all([
    renderPipeline(device, mip),
    renderPipeline(device, shader, format),
  ]);
  const canvas = doc.createElement("canvas");
  const context = canvas.getContext("webgpu");
  if (!context) throw new Error("No WebGPU canvas");
  context.configure({ device, format, alphaMode: "premultiplied" });
  const sampler = device.createSampler({
    minFilter: "linear",
    magFilter: "linear",
    mipmapFilter: "linear",
  });
  const bind = (pipeline: GPURenderPipeline, view: GPUTextureView, buffer?: GPUBuffer) =>
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: view },
        { binding: 1, resource: sampler },
        ...(buffer ? [{ binding: 2, resource: { buffer } }] : []),
      ],
    });
  const begin = (encoder: GPUCommandEncoder, view: GPUTextureView, partial = false) =>
    encoder.beginRenderPass({
      colorAttachments: [
        { view, loadOp: partial ? "load" : "clear", clearValue: [0, 0, 0, 0], storeOp: "store" },
      ],
    });
  const failed = new Set<() => void>();
  void device.lost.then(() => {
    for (const fail of [...failed]) fail();
  });
  const views = new WeakMap<SceneTexture, GPUTextureView>();
  const slots: {
    buffer: GPUBuffer;
    values?: Tile["values"];
    view?: GPUTextureView;
    group?: GPUBindGroup;
  }[] = [];
  return {
    backend: "webgpu",
    maximum: device.limits.maxTextureDimension2D,
    failed,
    allocate() {
      let texture: GPUTexture | undefined;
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
          { texture: texture!, premultipliedAlpha: true, origin: [x, y] },
          [width, height],
        );
        const encoder = device.createCommandEncoder();
        let w = texture!.width,
          h = texture!.height;
        let right = x + width,
          bottom = y + height;
        for (const layer of levels) {
          const partial = x > 0 || y > 0 || right < w || bottom < h;
          const pass = begin(encoder, layer.output, partial);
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
      const resource: SceneTexture = {
        patchSource(input, { left, top, right, bottom }) {
          update(input, left, top, right - left, bottom - top, [left, top]);
        },
        patch(input, x, y) {
          update(input, x, y, input.width, input.height);
        },
        upload(input, width, height) {
          if (texture?.width !== width || texture.height !== height) {
            texture?.destroy();
            const count = 1 + Math.floor(Math.log2(Math.max(width, height)));
            texture = device.createTexture({
              size: [width, height],
              format: "rgba8unorm",
              mipLevelCount: count,
              usage:
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.RENDER_ATTACHMENT |
                GPUTextureUsage.TEXTURE_BINDING,
            });
            views.set(resource, texture.createView());
            const view = (i: number) => texture!.createView({ baseMipLevel: i, mipLevelCount: 1 });
            levels = Array.from({ length: count - 1 }, (_, i) => ({
              input: bind(downsample, view(i)),
              output: view(i + 1),
            }));
          }
          update(input, 0, 0, width, height);
          return true;
        },
        dispose() {
          texture?.destroy();
          views.delete(resource);
          if (!failed.size) {
            for (const slot of slots) slot.buffer.destroy();
            slots.length = 0;
            canvas.width = canvas.height = 1;
          }
        },
      };
      return resource;
    },
    draw(tiles, width, height) {
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      const encoder = device.createCommandEncoder();
      const pass = begin(encoder, context.getCurrentTexture().createView());
      pass.setPipeline(glass);
      let x = 0;
      for (const [i, tile] of tiles.entries()) {
        if (!slots[i])
          slots.push({
            buffer: device.createBuffer({
              size: 128,
              usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
            }),
          });
        const slot = slots[i]!,
          view = views.get(tile.texture)!;
        if (slot.view !== view) {
          slot.view = view;
          slot.group = bind(glass, view, slot.buffer);
        }
        if (slot.values !== tile.values) {
          device.queue.writeBuffer(slot.buffer, 0, tile.values);
          slot.values = tile.values;
        }
        pass.setViewport(x, 0, tile.params.width, tile.params.height, 0, 1);
        pass.setScissorRect(x, 0, tile.params.width, tile.params.height);
        pass.setBindGroup(0, slot.group!);
        pass.draw(3);
        x += tile.params.width;
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
      x = 0;
      for (const tile of tiles) {
        tile.present(canvas, x, 0);
        x += tile.params.width;
      }
      while (slots.length > tiles.length) slots.pop()!.buffer.destroy();
    },
  };
}

const stages = new WeakMap<GPUDevice, Promise<Stage>>();
export function acquireWebGPU(doc: Document) {
  const lease = retainSceneDevice();
  const stage = lease.device.then((device) => {
    let pending = stages.get(device);
    if (!pending) {
      pending = makeStage(device, doc);
      stages.set(device, pending);
    }
    return pending;
  });
  return { stage, release: lease.release };
}
