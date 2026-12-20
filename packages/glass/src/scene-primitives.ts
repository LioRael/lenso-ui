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
const vertex = `#version 300 es
void main(){
 vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform vec4 box,base,startColor,endColor,border,shadow,shadowParams,shape,gradient;
out vec4 color;
float dist(vec2 p,vec2 halfSize,float r){
 vec2 q=abs(p)-halfSize+r;
 return length(max(q,0.))+min(max(q.x,q.y),0.)-r;
}
float coverage(float d){return clamp(.5-d,0.,1.);}
vec4 over(vec4 front,vec4 back){return front+(1.-front.a)*back;}
float cdf(float x){
 float t=abs(x)*.70710678;
 float f=1.+t*(.278393+t*(.230389+t*(.000972+t*.078108)));
 return .5+.5*sign(x)*(1.-1./(f*f*f*f));
}
// Integrate the horizontal span of a rounded rectangle against a separable
// Gaussian. The interior strip has constant width and can be evaluated once.
float blur(vec2 p,vec2 size,float radius,float sigma){
 if(sigma<.25)return coverage(dist(p,size,radius));
 p=abs(p);
 if(p.x>size.x+4.*sigma||p.y>size.y+4.*sigma)return 0.;
 float ymin=max(-size.y,p.y-3.5*sigma), ymax=min(size.y,p.y+3.5*sigma);
 if(ymin>=ymax)return 0.;
 if(max(abs(ymin),abs(ymax))<=size.y-radius)
 return (cdf((size.x-p.x)/sigma)-cdf((-size.x-p.x)/sigma))*(cdf((ymax-p.y)/sigma)-cdf((ymin-p.y)/sigma));
 float stepY=(ymax-ymin)/16.;
 float sum=0.;
 for(int i=0;i<16;++i){
   float y=ymin+(float(i)+.5)*stepY;
   float dy=max(0.,abs(y)-size.y+radius);
   float w=size.x-radius+sqrt(max(0.,radius*radius-dy*dy));
   float v=(y-p.y)/sigma;
   sum+=(cdf((w-p.x)/sigma)-cdf((-w-p.x)/sigma))*exp(-.5*v*v);
 }
 return clamp(sum*stepY*.39894228/sigma,0.,1.);
}
void main(){
 vec2 p=vec2(gl_FragCoord.x,shape.z-gl_FragCoord.y)-box.xy;
 float d=dist(p,box.zw,shape.x);
 float outer=coverage(d);
 vec4 result=vec4(0.);
 if(shadow.a>0. && outer<1.){
  vec2 size=box.zw+shadowParams.w;
  float r=clamp(shape.x>0.?shape.x+shadowParams.w:0.,0.,min(size.x,size.y));
  result=shadow*(1.-outer)*blur(p-shadowParams.xy,size,r,shadowParams.z);
 }
 if(outer>0.){
   result=over(base*outer,result);
   float t=clamp(.5+dot(p,gradient.xy),0.,1.);
   result=over(mix(startColor,endColor,t)*outer,result);
   if(shape.y>0.)result=over(border*(outer*coverage(-d-shape.y)),result);
 }
 color=result;
}`;
function create() {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    depth: false,
    stencil: false,
    antialias: false,
    premultipliedAlpha: true,
  });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [stage, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(stage);
    if (!shader) return;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  const names = [
    "box",
    "base",
    "startColor",
    "endColor",
    "border",
    "shadow",
    "shadowParams",
    "shape",
    "gradient",
  ];
  const locations = names.map((name) => gl.getUniformLocation(program, name));
  return (width: number, height: number, values: number[][]) => {
    if (gl.isContextLost()) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) return;
    gl.viewport(0, 0, width, height);
    values.forEach((v, i) => gl.uniform4fv(locations[i]!, v));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (gl.isContextLost()) return;
    return canvas.transferToImageBitmap();
  };
}
let draw: ReturnType<typeof create> | null;
const clear = [0, 0, 0, 0];
export function primitive({ paint, width, height, left, top, scale }: RasterRequest) {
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
  if (draw === undefined) draw = create() ?? null;
  return draw?.(width, height, [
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
