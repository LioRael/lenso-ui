// Foreground recipe adapted from onlymoein/liquidglass, MIT.
// Copyright (c) 2026 Kelvin Zhang and Moein Saharkhiz.
// The contour samples the same projected union as the transmitted image.
import { fusionWGSL } from "./scene-fusion-wgsl.js";
import { pixelPass } from "./vgpu-pass.js";
import { runtime } from "./vgpu-runtime.js";
import { retainSceneDevice } from "./gpu-backdrop.js";
import { capacity, type RimLayout } from "./live-rim-gpu.js";
import type { Shape } from "./optical-fields.js";
import type { FusionSample } from "./scene-fusion.js";

const code = `
@group(0) @binding(0) var<storage,read> p:array<vec4f>;
${fusionWGSL}
fn contour(pt:vec2f)->vec3f{
 let h=p[0].xy*.5;
 if(p[9].y>0.){return unionField(pt+h);}
 let r=p[1].x;
 let q=abs(pt)-h+r;
 let o=max(q,vec2f(0));
 let len=length(o);
 var normal=select(vec2f(0,sign(pt.y)),vec2f(sign(pt.x),0),q.x>q.y);
 if(len>0.){normal=o/len*sign(pt);}
 return vec3f(normal,r-len-min(max(q.x,q.y),0.));
}
fn shadeAt(v:vec3f)->vec2f{
 let d=v.z;
 if(d>24.||d<=-.75){return vec2f(0);}
 let vertical=dot(v.xy,p[2].xy);
 let end=vertical*vertical;
 let side=max(0.,1.-end);
 var light=0.;
 var shade=0.;
 if(d>=0.){
   let line=max(0.,.39-.29*d);
   if(p[1].w>.5){light=end*select(.55*exp(-(d-1.)/1.8),1.,d<1.);}
   else if(vertical<0.){
     light=end*(line+select(0.,.05*max(0.,1.-(d-1.)/2.5),d>1.));
     let x=(d-3.)/4.;
     shade=end*.02*saturate((d-1.5)/1.5)*exp(-.5*x*x);
   }else if(vertical>0.){light=end*line;}
   shade+=side*.028*exp(-.005*d*d);
 }else{shade=(side*.75+end*.2)*saturate(1.+d/.75);}
 light=min(1.,light*p[1].y*(1.+p[1].z*1.1));
 shade=min(1.,shade*p[1].y);
 let alpha=light+shade-light*shade;
 return vec2f(light/max(1.e-10,light+shade)*alpha,alpha);
}
@fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f{
 let pitch=(p[0].xy+2.)/p[0].zw;
 let pt=(pos.xy-vec2f(0,p[2].z))*pitch-1.-p[0].xy*.5;
 let center=contour(pt);
 let d=center.z;
 if(d>24.||d< -1.5){return vec4f(0);}
 let count=select(select(1,4,d> -1.1&&d<1.7),16,abs(d)<length(pitch)*.5);
 var n=select(vec2i(count),vec2i(1),center.xy==vec2f(0));
 if(p[9].y==0.){
   let q=abs(pt)-p[0].xy*.5+p[1].x;
   n=vec2i(select(count,1,q.x<=0.&&q.y>=q.x),select(count,1,q.y<=0.&&q.x>q.y));
 }
 var sum=vec2f(0);
 if(count==1){sum=shadeAt(center);}
 else{
  for(var y=0;y<n.y;y++){
    for(var x=0;x<n.x;x++){
      let delta=(vec2f(f32(x),f32(y))+.5)/vec2f(n)-.5;
      sum+=shadeAt(contour(pt+delta*pitch));
    }
  }
  sum/=f32(n.x*n.y);
 }
 return vec4f(vec3f(sum.x),sum.y);
}`;

export async function createRim() {
  const lease = retainSceneDevice();
  try {
    const gpu = await runtime(await lease.device);
    const canvas = document.createElement("canvas");
    const pass = await pixelPass(gpu, canvas, code);
    return {
      canvas,
      ios: false,
      lost: gpu.lost,
      dispose() {
        pass.dispose();
        lease.release();
      },
      release() {
        if (!gpu.disposed) pass.resize(1, 1);
      },
      paint(
        width: number,
        height: number,
        radius: number,
        shape: Shape,
        layout?: RimLayout,
        fusion?: FusionSample,
        region?: { x: number; y: number; w: number; h: number },
      ) {
        if (gpu.disposed) return;
        const w = Math.ceil((width + 2) * 2),
          h = Math.ceil((height + 2) * 2);
        if (Math.max(w, h) > gpu.gpu.limits.maxTextureDimension2D) return;
        const angle = (shape.lightAngle * Math.PI) / 180;
        const data = new Float32Array(44 + (fusion?.geometry.length ?? 0));
        data.set([
          width,
          height,
          w,
          h,
          radius,
          Math.max(0, (shape.lightIntensity ?? 0.25) / 0.25),
          shape.materialProfile === "clear" ? 1 : (shape.materialClarity ?? 0),
          Number(shape.appleMode === "light" && shape.materialProfile === "medium"),
          -Math.sin(angle),
          Math.cos(angle),
        ]);
        if (fusion) {
          data.set([fusion.count, fusion.blend, fusion.progress, fusion.rects.length / 4], 37);
          data.set(fusion.geometry, 44);
        }
        // Keep one scratch surface through a spring. Consumers crop from the bottom.
        const cw = capacity(w, layout?.width ?? width, layout?.reserve?.width);
        const ch = capacity(h, layout?.height ?? height, layout?.reserve?.height);
        if (Math.max(cw, ch) > gpu.gpu.limits.maxTextureDimension2D) return;
        pass.resize(Math.max(canvas.width, cw), Math.max(canvas.height, ch));
        const offset = canvas.height - h;
        data[10] = offset;
        const clip = region ?? { x: 0, y: 0, w, h };
        if (pass.paint(data, clip.x, offset + clip.y, clip.w, clip.h))
          return { canvas, width: w, height: h, direct: false };
      },
    };
  } catch (error) {
    lease.release();
    throw error;
  }
}
