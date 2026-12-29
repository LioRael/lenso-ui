import { createVgpuScene } from "@lenso/glass";
export type Background = "waves" | "stripes" | "photo";

// The producer writes level zero of the scene texture. Glass generates its
// mip chain and renders the lenses without a presentation or readback here.
const shader = `
@group(0) @binding(0) var photo:texture_2d<f32>;
@group(0) @binding(1) var photoSampler:sampler;
@group(0) @binding(2) var<uniform> settings:vec4f;
@vertex fn vertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
 let st=vec2f(f32((i<<1u)&2u),f32(i&2u));
 return vec4f(st*vec2f(2,-2)+vec2f(-1,1),0,1);
}
@fragment fn fragment(@builtin(position) position:vec4f)->@location(0) vec4f {
 let uv=position.xy/settings.zw;
 let t=settings.x;
 if(settings.y==2.){
   let ratio=vec2f(textureDimensions(photo))/vec2f(360,600);
   let crop=min(ratio.x,ratio.y)/ratio*.88;
   return vec4f(textureSampleLevel(photo,photoSampler,(uv-.5)*crop+.5+vec2f(.055*sin(t),0),0.).rgb,1.);
 }
 if(settings.y==1.){
   let bars=array<vec3f,8>(vec3f(.99,.49,.1),vec3f(.99,.8,.21),vec3f(.15,.75,.53),
      vec3f(.09,.62,.98),vec3f(.12,.15,.29),vec3f(.51,.34,.94),vec3f(.99,.27,.49),vec3f(.99,.49,.1));
   return vec4f(bars[u32(fract(uv.x+.18*sin(t))*8.)],1.);
 }
 let p=uv.x*2.6+uv.y*1.1+t*.42+.62*sin(uv.y*6.+t);
 let shade=.58+.4*cos(p*2.4+vec3f(0,2,4));
 return vec4f(shade*mix(.55,1.,smoothstep(.15,.95,fract(p*1.6))),1.);
}`;

export async function startBackground(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  signal: AbortSignal,
  failed: () => void,
) {
  if (!navigator.gpu) {
    const compat = await import("./glass-scene-compat");
    if (!signal.aborted) return compat.startCompatibilityBackground(canvas, root);
    return;
  }
  const scene = await createVgpuScene(canvas, root, signal);
  if (!scene) return;
  const { device } = scene;
  const module = device.createShaderModule({ code: shader });
  let active = true;
  void device.lost.then(() => {
    if (active && !signal.aborted) failed();
  });
  try {
    const pipeline = await device.createRenderPipelineAsync({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format: "rgba8unorm" }] },
    });
    if (signal.aborted) {
      scene.dispose();
      return;
    }
    const settings = device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const linear = device.createSampler({ minFilter: "linear", magFilter: "linear" });
    function image(width: number, height: number) {
      return device.createTexture({
        size: [width, height],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
    }
    let photo = image(1, 1),
      loaded = false;
    const bind = () =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: photo.createView() },
          { binding: 1, resource: linear },
          { binding: 2, resource: { buffer: settings } },
        ],
      });
    let group = bind();
    return {
      dispose() {
        active = false;
        settings.destroy();
        photo.destroy();
        scene.dispose();
      },
      draw(seconds: number, mode: Background, input: HTMLImageElement) {
        if (!loaded && mode === "photo" && input.naturalWidth) {
          photo.destroy();
          photo = image(input.naturalWidth, input.naturalHeight);
          device.queue.copyExternalImageToTexture({ source: input }, { texture: photo }, [
            photo.width,
            photo.height,
          ]);
          loaded = true;
          group = bind();
        }
        device.queue.writeBuffer(
          settings,
          0,
          new Float32Array([
            seconds,
            mode === "photo" && loaded ? 2 : mode === "stripes" ? 1 : 0,
            canvas.width,
            canvas.height,
          ]),
        );
        return scene.render((encoder, view) => {
          const pass = encoder.beginRenderPass({
            colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }],
          });
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.draw(3);
          pass.end();
        });
      },
    };
  } catch {
    active = false;
    scene.dispose();
    return;
  }
}
