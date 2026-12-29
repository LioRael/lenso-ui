// Foreground recipe adapted from onlymoein/liquidglass, MIT.
// Copyright (c) 2026 Kelvin Zhang and Moein Saharkhiz.
// Modified: synchronous GPU contour and pixel-area coverage.
import type { Shape } from "./optical-fields.js";
import {
  createFusionUpload,
  simpleGroup,
  fusionShader,
  type FusionSample,
} from "./scene-fusion.js";
import { isIOSCanvas } from "./scene-owner.js";

// The ordered smooth maximum is monotone in both arguments. Bound both the
// incoming member and the entire prefix over one pixel. Only remove a member
// (or replace the prefix) when its blend weight is exactly zero throughout.
// A single 32-bit word stores up to eight indices. Dense overlaps use the
// full solver. All three paths keep the same normal and subpixel integration.
const rimContributors = `
vec2 intervalAt(vec2 p,int i,float reach){
  vec2 h=rects[i].zw*.5, local=p-rects[i].xy-h;
  vec4 r=radii[i];
  vec2 sides=h-abs(local);
  float edge=min(sides.x,sides.y);
  if(radiiY[i].x>=0.){
    // An ellipse tangent has support length >= the smaller radius.
    // The projected corner offset cannot exceed its Euclidean length.
    // This also bounds intermediate tangents of the iterative solver.
    float lower=edge;
    if(min(abs(local.x),abs(local.y))<=reach){
      lower=-length(abs(local));
    }else{
      int k=local.y<0.?(local.x<0.?0:1):(local.x<0.?3:2);
      vec2 radius=vec2(r[k],radiiY[i][k]);
      vec2 q=radius-sides;
      if(min(q.x,q.y)>=-reach)
        lower=min(lower,min(radius.x,radius.y)-length(max(q,vec2(0))));
    }
    return vec2(lower-reach,edge+reach);
  }
  if(any(greaterThan(r,vec4(min(h.x,h.y)))))
    return vec2(-1.e8,edge+reach);
  float t,a;
  float d=field(p,i,t,a).z;
  return vec2(d-reach,d+reach);
}
int contributors(vec2 p,vec2 pitch,out highp uint indices){
  float reach=.5*length(pitch)+.01;
  vec2 prefix=intervalAt(p,0,reach);
  int count=1;
  indices=0u;
  for(int i=1;i<members;i++){
    vec2 limits=intervalAt(p,i,reach);
    if(limits.y<prefix.x-blendRadius)continue;
    if(limits.x>prefix.y+blendRadius){
      count=1;
      indices=uint(i);
      prefix=limits;
    }else{
      if(count==8)return 0;
      highp uint slot=uint(i);
      indices|=slot<<(count*4);
      count++;
      prefix=max(prefix,limits)+vec2(0.,blendRadius*.25);
    }
  }
  return count;
}
vec3 rimField(vec2 p,int count,highp uint indices){
  bool dense=count==0;
  if(dense){indices=0u;count=members;}
  float t,r;
  vec3 v=field(p,int(indices&15u),t,r);
  for(int i=1;i<count;i++){
    indices>>=4;
    vec3 next=field(p,dense?i:int(indices&15u),t,r);
    float w=blendRadius>0.?clamp(.5+.5*(next.z-v.z)/blendRadius,0.,1.):float(next.z>v.z);
    v=mix(v,next,w);
    v.z+=blendRadius*w*(1.-w);
  }
  v.xy/=max(length(v.xy),.00001);
  return v;
}`;

export interface RimLayout {
  width: number;
  height: number;
  /** The contour has reached its resting pose and no longer needs a dedicated GPU layer. */
  settled?: boolean;
  /** Optional peak in CSS pixels. Only affects scratch space, never the viewport. */
  reserve?: { width: number; height: number };
}

export function capacity(pixels: number, resting: number, peak?: number) {
  const required = Math.max(pixels, (resting + 2) * 2);
  // A known trajectory needs little padding. Keep coarse growth for unknown
  // motion and for poses outside the estimate (resize or reversal).
  if (peak !== undefined && Number.isFinite(peak)) {
    const predicted = Math.ceil(((peak + 2) * 2) / 16) * 16;
    if (predicted >= required) return predicted;
  }
  return Math.ceil(required / 128) * 128;
}

// Same signed-distance recipe and pixel-area coverage as foregroundRimPixels.
// One offscreen context serves every live rim; consumers copy the completed frame.
let renderer: ReturnType<typeof prepareRenderer> | null | undefined;
// Only an exclusively owned canvas can stay in the DOM. Concurrent rims
// still share a scratch context, without repainting the mounted contour.
let mounted: object | undefined;
let scratch: typeof renderer;
let groupRenderer: typeof renderer;
let axisRenderer: typeof renderer;
const groupOwners = new Set<object>();
const owners = new Set<object>();
type WebRim = Awaited<ReturnType<typeof import("./live-rim-webgpu.js").createRim>>;
let web: WebRim | undefined;
let pending: Promise<void> | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
function retire() {
  if (owners.size || groupOwners.size || !web || idle) return;
  idle = setTimeout(() => {
    idle = undefined;
    if (!owners.size && !groupOwners.size) {
      web?.dispose();
      web = undefined;
    }
  }, 1500);
}
function warm() {
  if (web || pending) return pending;
  return (pending = import("./live-rim-webgpu.js")
    .then((m) => m.createRim())
    .then((next) => {
      web = next;
      void next.lost.then(() => {
        if (web === next) {
          web = undefined;
          next.dispose();
        }
      });
      retire();
    })
    .catch(() => {
      /* Native contour remains available during device recovery. */
    })
    .finally(() => {
      pending = undefined;
    }));
}
// Only the latest geometry should repaint once the asynchronous pipeline is ready.
export function pendingGroupRim() {
  return pending?.then(() => Boolean(web));
}

function createRenderer(group = false, axis = false, secondary = false) {
  if (navigator.gpu) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
  });
  if (!gl) return;
  const resources = prepareRenderer(canvas, gl, group, axis);
  if (resources || gl.isContextLost()) {
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      const next = prepareRenderer(canvas, gl, group, axis) ?? null;
      if (axis) axisRenderer = next;
      else if (group) groupRenderer = next;
      else if (secondary) scratch = next;
      else renderer = next;
    });
  }
  return resources;
}

function prepareRenderer(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  group: boolean,
  axis: boolean,
) {
  const ios = isIOSCanvas(canvas);
  const shader = (type: number, source: string) => {
    const node = gl.createShader(type)!;
    gl.shaderSource(node, source);
    gl.compileShader(node);
    return node;
  };
  const vertex = shader(
    gl.VERTEX_SHADER,
    `#version 300 es
    void main() {
      vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
      gl_Position=vec4(p*2.0-1.0,0,1);
    }`,
  );
  const fragment = shader(
    gl.FRAGMENT_SHADER,
    `#version 300 es
    precision highp float;
    ${axis ? "#define AXIS_FIELD" : ""}
    ${group ? fusionShader : ""}
    ${axis ? rimContributors : ""}
    uniform vec2 size, resolution;
    uniform float radius, shine, clarity, panel, angle;
    out vec4 color;
    float distanceAt(vec2 p) {
      ${
        group
          ? "return unionField(p+size*.5).z;"
          : `vec2 q=abs(p)-(size*.5-radius);
      return radius-length(max(q,0.0))-min(max(q.x,q.y),0.0);`
      }
    }
    vec2 sampleAt(${axis ? "vec3 fieldValue" : "vec2 p"}) {
      ${
        group
          ? `${axis ? "" : "vec3 fieldValue=unionField(p+size*.5);"}
      float d=fieldValue.z;
      if(d>24.0||d<=-.75)return vec2(0);
      vec2 n=fieldValue.xy;`
          : `vec2 q=abs(p)-(size*.5-radius), o=max(q,0.0);
      float len=length(o), d=radius-len-min(max(q.x,q.y),0.0);
      if(d>24.0)return vec2(0);
      vec2 n=len>0.0?o/len*sign(p):(q.x>q.y?vec2(sign(p.x),0):vec2(0,sign(p.y)));`
      }
      float vertical=n.y*cos(angle)-n.x*sin(angle);
      float end=vertical*vertical, side=max(0.0,1.0-end), light=0.0, shade=0.0;
      if(d>=0.0) {
        float line=max(0.0,.39-.29*d);
        if(panel>0.5)light=end*(d<1.0?1.0:.55*exp(-(d-1.0)/1.8));
        else if(vertical<0.0) {
          light=end*(line+(d>1.0?.05*max(0.0,1.0-(d-1.0)/2.5):0.0));
          shade=end*.02*clamp((d-1.5)/1.5,0.0,1.0)*exp(-.5*pow((d-3.0)/4.0,2.0));
        } else if(vertical>0.0)light=end*line;
        shade+=side*.028*exp(-.5*pow(d/10.0,2.0));
      } else shade=(side*.75+end*.2)*clamp(1.0+d/.75,0.0,1.0);
      light=min(1.0,light*shine*(1.0+clarity*1.1));shade=min(1.0,shade*shine);
      float alpha=light+shade-light*shade;
      return alpha>0.0?vec2(light/(light+shade)*alpha,alpha):vec2(0);
    }
    void main() {
      vec2 pitch=(size+2.0)/resolution;
      vec2 p=vec2(gl_FragCoord.x,resolution.y-gl_FragCoord.y)*pitch-1.0-size*.5;
      ${axis ? "vec3 center=unionField(p+size*.5);float d=center.z;" : "float d=distanceAt(p);"}
      if(d>24.0 || d < -1.5){color=vec4(0);return;}
      vec2 q=abs(p)-(size*.5-radius);
      int count=abs(d)<length(pitch)*.5?16:(d> -1.1 && d<1.7?4:1);
      ${
        group
          ? `vec2 normal=${axis ? "center.xy" : "unionField(p+size*.5).xy"};
      int nx=normal.x==0.?1:count,ny=normal.y==0.?1:count;`
          : "int nx=q.x<=0.0 && q.y>=q.x?1:count, ny=q.y<=0.0 && q.x>q.y?1:count;"
      }
      ${
        axis
          ? `
      if(count==1){vec2 c=sampleAt(center);color=vec4(vec3(c.x),c.y);return;}
      highp uint indices;
      int used=contributors(p+size*.5,pitch,indices);`
          : ""
      }
      vec2 sum=vec2(0);
      for(int y=0;y<16;y++) {
        if(y>=ny)break;
        for(int x=0;x<16;x++) {
          if(x>=nx)break;
          vec2 pt=p+(vec2(float(x)+.5,float(y)+.5)/vec2(nx,ny)-.5)*pitch;
          sum+=sampleAt(${axis ? "rimField(pt+size*.5,used,indices)" : "pt"});
        }
      }
      sum/=float(nx*ny);
      color=vec4(vec3(sum.x),sum.y);
    }`,
  );
  const program = gl.createProgram()!;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  const upload = group ? createFusionUpload(gl, program, false) : undefined;
  const uniforms = Object.fromEntries(
    ["size", "resolution", "radius", "shine", "clarity", "panel", "angle"].map((name) => [
      name,
      gl.getUniformLocation(program, name),
    ]),
  );
  return {
    canvas,
    ios,
    release() {
      canvas.width = canvas.height = 1;
    },
    paint(
      width: number,
      height: number,
      radius: number,
      shape: Shape,
      layout: RimLayout = { width, height },
      fusion?: FusionSample,
      region?: RimRegion,
      direct = false,
    ) {
      if (gl.isContextLost()) return;
      const columns = Math.ceil((width + 2) * 2),
        rows = Math.ceil((height + 2) * 2);
      if (direct) {
        if (canvas.width !== columns) canvas.width = columns;
        if (canvas.height !== rows) canvas.height = rows;
        if (gl.drawingBufferWidth !== columns || gl.drawingBufferHeight !== rows) return;
      } else {
        const capacityWidth = capacity(columns, layout.width, layout.reserve?.width);
        const capacityHeight = capacity(rows, layout.height, layout.reserve?.height);
        if (canvas.width < capacityWidth) canvas.width = capacityWidth;
        if (canvas.height < capacityHeight) canvas.height = capacityHeight;
      }
      gl.viewport(0, 0, columns, rows);
      gl.useProgram(program);
      upload?.(fusion);
      gl.uniform2f(uniforms["size"]!, width, height);
      gl.uniform2f(uniforms["resolution"]!, columns, rows);
      gl.uniform1f(uniforms["radius"]!, radius);
      gl.uniform1f(uniforms["shine"]!, Math.max(0, (shape.lightIntensity ?? 0.25) / 0.25));
      gl.uniform1f(
        uniforms["clarity"]!,
        shape.materialProfile === "clear" ? 1 : (shape.materialClarity ?? 0),
      );
      gl.uniform1f(
        uniforms["panel"]!,
        Number(shape.appleMode === "light" && shape.materialProfile === "medium"),
      );
      gl.uniform1f(uniforms["angle"]!, (shape.lightAngle * Math.PI) / 180);
      if (region) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(region.x, rows - region.y - region.h, region.w, region.h);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (region) gl.disable(gl.SCISSOR_TEST);
      // Start the iOS GPU pass while the consumer sizes its 2D canvas.
      // drawImage still copies the completed contour in this frame.
      if (ios && !direct) gl.flush();
      return { canvas, width: columns, height: rows, direct };
    },
  };
}

// Link once while the pointer is approaching a menu. Don't allocate a
// panel-sized buffer or claim an owner until there is a real contour.
export function prepareLiveRim() {
  if (navigator.gpu) return warm();
  if (renderer !== undefined) return;
  try {
    renderer = createRenderer();
  } catch {
    // A speculative allocation must not prevent a later first-paint retry.
  }
}

export function paintLiveRim(
  width: number,
  height: number,
  radius: number,
  shape: Shape,
  layout?: RimLayout,
  owner?: object,
  present = false,
) {
  if (navigator.gpu) {
    warm();
    const tile = web?.paint(width, height, radius, shape, layout);
    if (tile && owner) owners.add(owner);
    return tile;
  }
  if (renderer === undefined) renderer = createRenderer() ?? null;
  if (owner && (mounted === owner || (present && renderer?.ios && !mounted && !owners.size))) {
    const frame = renderer?.paint(width, height, radius, shape, layout, undefined, undefined, true);
    if (frame) mounted = owner;
    return frame;
  }
  if (mounted && scratch === undefined) scratch = createRenderer(false, false, true) ?? null;
  const frame = (mounted ? scratch : renderer)?.paint(width, height, radius, shape, layout);
  if (frame && owner) owners.add(owner);
  return frame;
}

export function releaseLiveRim(owner: object) {
  if (navigator.gpu) {
    if (owners.delete(owner) && !owners.size && !groupOwners.size) web?.release();
    retire();
    return;
  }
  if (mounted === owner) {
    mounted = undefined;
    renderer?.release();
  } else if (owners.delete(owner) && !owners.size) {
    if (!mounted) renderer?.release();
    scratch?.release();
  }
}

type RimRegion = { x: number; y: number; w: number; h: number };
type RimFrame = {
  count: number;
  width: number;
  height: number;
  blend: number;
  geometry: Float32Array;
  angle: number;
  shine: number;
  clarity: number;
  panel: boolean;
};
const frames = new WeakMap<HTMLCanvasElement, RimFrame>();
export function invalidateGroupRim(edge: HTMLCanvasElement) {
  frames.delete(edge);
}

// Outside both the old and new support a moved member cannot change a
// visible sample, including through a chain of smooth joins. Work in the
// exact raster grid so the retained pixels never need resampling.
export function rimDamage(
  previous: Float32Array,
  f: FusionSample,
  width: number,
  height: number,
): RimRegion {
  const cols = Math.ceil((width + 2) * 2),
    rows = Math.ceil((height + 2) * 2);
  const sx = cols / (width + 2),
    sy = rows / (height + 2);
  const margin = 3 + f.blend * (1 + f.count * 0.25);
  let left = cols,
    top = rows,
    right = 0,
    bottom = 0;
  const row = f.rects.length;
  for (let k = 0; k < f.count * 4; k += 4) {
    let changed = false;
    for (let j = 0; j < 3; j++) {
      const i = j * row + k;
      for (let n = i; n < i + 4; n++) if (previous[n] !== f.geometry[n]) changed = true;
    }
    if (!changed) continue;
    for (const box of [previous, f.rects]) {
      left = Math.min(left, Math.floor((box[k]! + 1 - margin) * sx));
      top = Math.min(top, Math.floor((box[k + 1]! + 1 - margin) * sy));
      right = Math.max(right, Math.ceil((box[k]! + 1 + box[k + 2]! + margin) * sx));
      bottom = Math.max(bottom, Math.ceil((box[k + 1]! + 1 + box[k + 3]! + margin) * sy));
    }
  }
  const x = Math.max(0, left),
    y = Math.max(0, top);
  return {
    x,
    y,
    w: Math.max(0, Math.min(cols, right) - x),
    h: Math.max(0, Math.min(rows, bottom) - y),
  };
}

// Rasterize the exact same member field as refraction in the current
// presentation turn. Keep the 2x pixel grid and 16x16 crest integration.
export function paintGroupRim(
  edge: HTMLCanvasElement,
  width: number,
  height: number,
  shape: Shape,
  geometry: FusionSample,
) {
  const previous = frames.get(edge);
  frames.delete(edge);
  if (shape.materialRim === "classic") return false;
  try {
    let current;
    if (navigator.gpu) {
      warm();
      current = web;
      if (!current) return false;
    } else if (simpleGroup(geometry)) {
      if (axisRenderer === undefined) axisRenderer = createRenderer(true, true) ?? null;
      current = axisRenderer;
    }
    if (!current) {
      if (groupRenderer === undefined) groupRenderer = createRenderer(true) ?? null;
      current = groupRenderer;
    }
    const w = Math.ceil((width + 48) * 2),
      h = Math.ceil((height + 48) * 2);
    const axis =
      current && (current === axisRenderer || (current === web && simpleGroup(geometry)));
    const angle = shape.lightAngle,
      shine = shape.lightIntensity ?? 0.25;
    const clarity = shape.materialProfile === "clear" ? 1 : (shape.materialClarity ?? 0);
    const panel = shape.appleMode === "light" && shape.materialProfile === "medium";
    const blend = geometry.blend;
    const ctx = edge.getContext("2d");
    if (!ctx || ctx.isContextLost?.()) return false;
    const region =
      axis &&
      previous &&
      previous.geometry.length === geometry.geometry.length &&
      previous.count === geometry.count &&
      previous.width === width &&
      previous.height === height &&
      previous.blend === blend &&
      previous.angle === angle &&
      previous.shine === shine &&
      previous.clarity === clarity &&
      previous.panel === panel &&
      edge.width === w &&
      edge.height === h
        ? rimDamage(previous.geometry, geometry, width, height)
        : undefined;
    if (!region || (region.w && region.h)) {
      const frame = current?.paint(width, height, 0, shape, undefined, geometry, region);
      if (!frame || frame.canvas.width < frame.width || frame.canvas.height < frame.height)
        return false;
      if (edge.width !== w) edge.width = w;
      if (edge.height !== h) edge.height = h;
      const { x, y, w: sw, h: sh } = region ?? { x: 0, y: 0, w: frame.width, h: frame.height };
      ctx.save();
      try {
        ctx.resetTransform();
        if (region) {
          ctx.globalCompositeOperation = "source-over";
          ctx.clearRect(x + 46, y + 46, sw, sh);
        } else ctx.globalCompositeOperation = "copy";
        ctx.drawImage(
          frame.canvas,
          x,
          frame.canvas.height - frame.height + y,
          sw,
          sh,
          x + 46,
          y + 46,
          sw,
          sh,
        );
      } finally {
        ctx.restore();
      }
    }
    if (axis) {
      const data =
        previous?.geometry.length === geometry.geometry.length
          ? previous.geometry
          : new Float32Array(geometry.geometry.length);
      data.set(geometry.geometry);
      frames.set(edge, {
        count: geometry.count,
        width,
        height,
        blend,
        geometry: data,
        angle,
        shine,
        clarity,
        panel,
      });
    }
    if (!groupOwners.has(edge)) edge.addEventListener("contextlost", onRimLoss);
    groupOwners.add(edge);
    return true;
  } catch {
    return false;
  }
}
function onRimLoss(this: HTMLCanvasElement) {
  invalidateGroupRim(this);
}
export function releaseGroupRim(edge: HTMLCanvasElement) {
  frames.delete(edge);
  edge.removeEventListener("contextlost", onRimLoss);
  if (groupOwners.delete(edge) && !groupOwners.size) {
    if (!owners.size) web?.release();
    retire();
    groupRenderer?.release();
    axisRenderer?.release();
  }
}
