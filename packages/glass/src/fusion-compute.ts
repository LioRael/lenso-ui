// Optical equations adapted from the retained renderer (MIT).
// Copyright (c) 2026 Kelvin Zhang. Modified: shared projected fields, packed RGBA output.
import { fusionFieldWGSL } from "./scene-fusion-wgsl.js";

export const displacement = `
@group(0) @binding(0) var<storage,read> p:array<vec4f>;
@group(0) @binding(1) var<storage,read_write> pixels:array<u32>;
${fusionFieldWGSL(true)}
fn depth(i:u32)->f32{
 let size=p[11u+i].zw;
 return clamp(min(size.x,size.y)*.2,8.,24.);
}
fn profileAt(i:u32,t:f32)->f32{
 let v=p[u32(p[2].z)+i];
 return select(v.y+v.z*t,v.x,t==p[1].y);
}
@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) at:vec3u){
 if(any(at.xy>=vec2u(p[0].zw))){return;}
 let pt=(vec2f(at.xy)+.5)*p[0].xy/p[0].zw;
 let count=u32(p[9].y);
 let radius=p[9].z;
 var v=field(pt,0u);
 var t=depth(0u);
 for(var i=1u;i<count;i++){
   let next=field(pt,i);
   var w=select(0.,1.,next.z>v.z);
   if(radius>0.){w=saturate(.5+.5*(next.z-v.z)/radius);}
   t=mix(t,depth(i),w);
   v=mix(v,next,w);
   v.z+=radius*w*(1.-w);
 }
 if(p[9].w<1.){
   v=mix(field(pt,count),v,p[9].w);
   t=mix(depth(count),t,p[9].w);
 }
 let norm=length(v.xy);
 let normal=v.xy/max(norm,.00001);
 let d=v.z;
 let bezel=p[1].x;
 let maximum=p[1].z;
 let clearance=p[1].w;
 let amplitude=p[2].x;
 let error=p[2].y;
 var shift=0.;
 var slope=0.;
 if(d>=0.&&d<bezel){
   if(clearance>=0.){
     let band=bezel-clearance;
     if(band>0.){
       shift=amplitude*sin(3.14159265*max(0.,d-clearance)/band);
       slope=abs(amplitude)*3.14159265/band;
     }
   }else{
     let x=d/bezel*127.;
     let index=u32(x);
     let lo=profileAt(index,t);
     let hi=profileAt(min(index+1u,127u),t);
     shift=mix(lo,hi,fract(x));slope=abs(hi-lo)*127./bezel;
   }
 }
 let raw=vec2f(127.5)-normal*shift/maximum*127.5;
 let delta=(1.e-5+4.*error*(1.+1./max(radius,1.)))/max(norm,.001);
 let uncertainty=.0001+127.5/maximum*(slope*error+abs(shift)*(delta+1.e-5));
 let border=uncertainArc||abs(d)<4.*error||abs(d-bezel)<4.*error;
 let ambiguous=d>=max(0.,clearance-4.*error)&&d<bezel&&(norm<.001||any(abs(fract(raw)-.5)<=vec2f(uncertainty)));
 let rg=vec2u(clamp(floor(raw+.5),vec2f(0),vec2f(255)));
 pixels[at.y*u32(p[0].z)+at.x]=rg.x|(rg.y<<8u)|select(0xff800000u,0xffff0000u,border||ambiguous);
}`;
