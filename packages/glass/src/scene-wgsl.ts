// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// WGSL implementation of the marked texture material. Coordinates are top-left.
import { fusionWGSL } from "./scene-fusion-wgsl.js";

import { toneShader, desktopToneShader } from "./material-tone.js";
import {
  scatterLodBias,
  scatterColor,
  scatterKernel,
  sceneFinish,
  sceneBend,
  liquidReflection,
  transmissionSample,
} from "./scene-scatter.js";

const base = `
struct Vertex { @builtin(position) position:vec4f, @location(0) st:vec2f }
@vertex fn vertex(@builtin(vertex_index) id:u32)->Vertex{
 let st=vec2f(f32((id<<1u)&2u),f32(id&2u));
 return Vertex(vec4f(st*vec2f(2,-2)+vec2f(-1,1),0,1),st);
}
@group(0) @binding(0) var pixels:texture_2d<f32>;
@group(0) @binding(1) var bilinear:sampler;
`;
export const mip =
  base +
  `@fragment fn fragment(v:Vertex)->@location(0) vec4f {
 return textureSampleLevel(pixels,bilinear,v.st,0);
}`;
export const shader =
  `
struct Vertex { @builtin(position) position:vec4f, @location(0) st:vec2f }
@group(0) @binding(0) var pixels:texture_2d<f32>;
@group(0) @binding(1) var bilinear:sampler;
@group(0) @binding(2) var<storage,read> p:array<vec4f>;
@vertex fn vertex(@builtin(vertex_index) id:u32)->Vertex{
 let corners=array<vec2f,6>(vec2f(0,0),vec2f(1,0),vec2f(0,1),vec2f(0,1),vec2f(1,0),vec2f(1,1));
 let st=corners[id];
 let uv=p[8].xy+st*p[8].zw;
 return Vertex(vec4f(uv*vec2f(2,-2)+vec2f(-1,1),0,1),st);
}
${fusionWGSL}
` +
  toneShader("wgsl") +
  desktopToneShader("wgsl") +
  `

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
 var point=v.st*p[0].xy;
 if(p[9].x>0.){point=clamp(v.st*(p[0].xy+2.)-1.,vec2f(.5),p[0].xy-.5);}
 let pos=point-halfSize;
 let q=abs(pos)-halfSize;
 let corner=q+vec2f(p[1].z);
 var edge=length(max(corner,vec2f(0)))+min(max(corner.x,corner.y),0.0)-p[1].z;
 let curve=q+vec2f(p[1].w);
 var normal=select(vec2f(0,sign(pos.y)),vec2f(sign(pos.x),0),curve.x>curve.y);
 if(all(curve>vec2f(0))){normal=sign(pos)*normalize(curve);}
 if(p[9].y>0.){
   let f=unionField(point/p[5].x);
   edge=-f.z*p[5].x;
   normal=f.xy;
 }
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
 var lit=calibratedTone(rgb,p[3].w,p[4].x,p[4].y);
 if(p[4].z>0.5){lit=desktopTone(rgb,p[4].x,p[4].y);}
 if(p[4].w>0.0){lit=finish(lit,max(0.0,-edge)/p[5].x,normal,p[4].y,1.0-p[4].x);}
 ${liquidReflection(true)}
 return vec4f(lit*c.a,c.a)*coverage;
}`;
