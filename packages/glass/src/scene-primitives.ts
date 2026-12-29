import { workerRuntime } from "./vgpu-runtime.js";
import { pixelPass } from "./vgpu-pass.js";
import { split } from "./scene-css.js";
import type { RasterRequest } from "./scene-raster-jobs.js";

// Computed sRGB is already resolved against the element's inherited color.
// Leave wide gamut, repeating, multi-stop and image layers to the CSS painter.
function rgba(value: string) {
  const m = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value);
  if (!m) return;
  const a = Number(m[4] ?? 1);
  return [(Number(m[1]) * a) / 255, (Number(m[2]) * a) / 255, (Number(m[3]) * a) / 255, a];
}
const fragment = `
@group(0) @binding(0) var<storage,read> values:array<vec4f>;
fn dist(p:vec2f,h:vec2f,r:f32)->f32{
 let q=abs(p)-h+r;
 return length(max(q,vec2f(0)))+min(max(q.x,q.y),0.)-r;
}
fn coverage(d:f32)->f32{return saturate(.5-d);}
fn over(front:vec4f,back:vec4f)->vec4f{return front+(1.-front.a)*back;}
fn cdf(x:f32)->f32{
 let t=abs(x)*.70710678;
 let f=1.+t*(.278393+t*(.230389+t*(.000972+t*.078108)));
 return .5+.5*sign(x)*(1.-1./(f*f*f*f));
}
// Integrate the horizontal span of a rounded rectangle against a separable Gaussian.
fn blur(pt:vec2f,size:vec2f,radius:f32,sigma:f32)->f32{
 if(sigma<.25){return coverage(dist(pt,size,radius));}
 let p=abs(pt);
 if(p.x>size.x+4.*sigma||p.y>size.y+4.*sigma){return 0.;}
 let ymin=max(-size.y,p.y-3.5*sigma);
 let ymax=min(size.y,p.y+3.5*sigma);
 if(ymin>=ymax){return 0.;}
 if(max(abs(ymin),abs(ymax))<=size.y-radius){
  return (cdf((size.x-p.x)/sigma)-cdf((-size.x-p.x)/sigma))*(cdf((ymax-p.y)/sigma)-cdf((ymin-p.y)/sigma));
 }
 let stepY=(ymax-ymin)/16.;
 var sum=0.;
 for(var i=0;i<16;i++){
   let y=ymin+(f32(i)+.5)*stepY;
   let dy=max(0.,abs(y)-size.y+radius);
   let w=size.x-radius+sqrt(max(0.,radius*radius-dy*dy));
   let v=(y-p.y)/sigma;
   sum+=(cdf((w-p.x)/sigma)-cdf((-w-p.x)/sigma))*exp(-.5*v*v);
 }
 return saturate(sum*stepY*.39894228/sigma);
}
@fragment fn fragment(@builtin(position) pos:vec4f)->@location(0) vec4f{
 let box=values[0];let shadow=values[5];let params=values[6];let shape=values[7];
 let p=pos.xy-box.xy;
 let d=dist(p,box.zw,shape.x);
 let outer=coverage(d);
 var result=vec4f(0);
 if(shadow.a>0.&&outer<1.){
   let size=box.zw+params.w;
   let r=clamp(select(0.,shape.x+params.w,shape.x>0.),0.,min(size.x,size.y));
   result=shadow*(1.-outer)*blur(p-params.xy,size,r,params.z);
 }
 if(outer>0.){
   result=over(values[1]*outer,result);
   let t=saturate(.5+dot(p,values[8].xy));
   result=over(mix(values[2],values[3],t)*outer,result);
   if(shape.y>0.){result=over(values[4]*(outer*coverage(-d-shape.y)),result);}
 }
 return result;
}`;
async function create() {
  const gpu = await workerRuntime();
  const canvas = new OffscreenCanvas(1, 1);
  const pass = await pixelPass(gpu, canvas, fragment);
  void gpu.lost.then(() => {
    pending = undefined;
  });
  return (width: number, height: number, values: number[][]) => {
    if (gpu.disposed || Math.max(width, height) > gpu.gpu.limits.maxTextureDimension2D) return;
    pass.resize(width, height);
    if (pass.paint(new Float32Array(values.flat()), 0, 0, width, height))
      return canvas.transferToImageBitmap();
  };
}
let pending: ReturnType<typeof create> | undefined;
const clear = [0, 0, 0, 0];
export async function primitive({ paint, width, height, left, top, scale }: RasterRequest) {
  const r = paint.radii[0]!.x;
  if (paint.radii.some((c) => c.x !== r || c.y !== r) || paint.shadows.length > 1) return;
  const s = paint.shadows[0];
  if (s?.inset) return;
  const shadow = s ? rgba(s.color) : clear;
  const base = rgba(paint.fill),
    border = paint.inset ? rgba(paint.stroke) : clear;
  if (!base || !border || !shadow) return;
  const w = (paint.width * scale) / 2,
    h = (paint.height * scale) / 2;
  if (s && Math.min(w, h) + s.spread * scale <= 0) return;
  let a = clear,
    b = clear,
    axis = clear;
  if (paint.image !== "none") {
    const stops = split(paint.image.slice("linear-gradient(".length, -1));
    let angle = 180;
    if (stops.length === 3 && /^-?[\d.]+deg$/.test(stops[0]!)) angle = parseFloat(stops.shift()!);
    if (stops.length !== 2) return;
    const first = rgba(stops[0]!),
      last = rgba(stops[1]!);
    if (!first || !last || first[3] !== last[3]) return;
    a = first;
    b = last;
    const dx = Math.sin((angle * Math.PI) / 180),
      dy = -Math.cos((angle * Math.PI) / 180);
    const origin = paint.origin * scale;
    if (Math.min(w, h) <= origin) return;
    const length = 2 * ((w - origin) * Math.abs(dx) + (h - origin) * Math.abs(dy));
    axis = [dx / length, dy / length, 0, 0];
  }
  const draw = await (pending ??= create());
  return draw(width, height, [
    [left + w, top + h, w, h],
    base,
    a,
    b,
    border,
    shadow,
    s ? [s.x * scale, s.y * scale, (s.blur * scale) / 2, s.spread * scale] : clear,
    [r * scale, paint.inset * scale, height, 0],
    axis,
  ]);
}
