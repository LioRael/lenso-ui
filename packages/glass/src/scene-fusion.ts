import { dualAxes, fusionGeometry, groupedGeometry } from "./fusion-geometry.js";
import type { FusionShape } from "./fusion.js";
import type { readLens } from "./refraction.js";

export const inlineMembers = 16;

export interface SceneFusion extends FusionSample {
  revision: number;
  shortSide: number;
  lens: NonNullable<ReturnType<typeof readLens>>;
  sample: ReturnType<typeof fusionGeometry>;
}

export interface FusionSample {
  count: number;
  geometry: Float32Array;
  rects: Float32Array;
  radii: Float32Array;
  radiiY: Float32Array;
  axes: Float32Array;
  gradients: Float32Array;
  blend: number;
  progress: number;
}
export const sceneFusions = new WeakMap<HTMLElement, SceneFusion>();

export function fusionSample(
  shapes: FusionShape[],
  spacing: number,
  grouped: boolean,
  previous?: FusionSample,
) {
  const group = grouped ? groupedGeometry(shapes) : undefined;
  const all = group ? [...shapes, group.hull] : shapes;
  const limit = Math.min(...shapes.map((s) => Math.min(s.width, s.height)));
  // Five rows of RGBA32F (bounds, corner radii, dual axes and perspective), with the optional interpolated hull last.
  // Small groups can pass the same storage directly as uniform arrays.
  const row = all.length * 4;
  const reuse = previous?.geometry.length === row * 5 ? previous : undefined;
  const geometry = reuse?.geometry ?? new Float32Array(row * 5);
  const rects = reuse?.rects ?? geometry.subarray(0, row),
    radii = reuse?.radii ?? geometry.subarray(row, row * 2),
    radiiY = reuse?.radiiY ?? geometry.subarray(row * 2, row * 3),
    axes = reuse?.axes ?? geometry.subarray(row * 3, row * 4),
    gradients = reuse?.gradients ?? geometry.subarray(row * 4);
  if (reuse) gradients.fill(0);
  for (let i = 0; i < all.length; i++) {
    const s = all[i]!;
    if (s.anchor) gradients.set(s.anchor, i * 4 + 2);
    if (s.perspective) gradients.set(s.perspective, i * 4);
    axes.set(s.axes ? dualAxes(s.axes) : [1, 0, 0, 1], i * 4);
    rects[i * 4] = s.x;
    rects[i * 4 + 1] = s.y;
    rects[i * 4 + 2] = s.width;
    rects[i * 4 + 3] = s.height;
    // Negative y radii select the original circular fast path.
    if (s.cornersY) radiiY.set(s.cornersY, i * 4);
    else radiiY.fill(-1, i * 4, i * 4 + 4);
    if (s.corners) radii.set(s.corners, i * 4);
    else radii.fill(s.radius, i * 4, i * 4 + 4);
  }
  return {
    count: shapes.length,
    geometry,
    rects,
    radii,
    radiiY,
    axes,
    gradients,
    progress: group?.progress ?? 1,
    blend: grouped ? Math.min(4, limit / 4) : Math.min(limit, Math.max(0, spacing)),
  };
}

// Match fusionGeometry's signed distance, outward normal and grouped hull.
// The existing vector mask owns coverage at the silhouette.
// Warp, overlapping corner quadrants and the grouped hull require the
// general solver. In the common case each point belongs to at most one arc.
// Validate packed coordinates so narrowing to float cannot cross the bound.
export function simpleGroup(f: FusionSample) {
  if (f.progress !== 1 || f.count > inlineMembers) return false;
  for (let k = 0; k < f.count * 4; k += 4) {
    if (f.axes[k] !== 1 || f.axes[k + 1] || f.axes[k + 2] || f.axes[k + 3] !== 1) return false;
    for (let j = k; j < k + 4; j++) {
      if (f.gradients[j]) return false;
      if (
        f.radiiY[k]! >= 0 &&
        (f.radii[j]! > f.rects[k + 2]! * 0.5 || f.radiiY[j]! > f.rects[k + 3]! * 0.5)
      )
        return false;
    }
  }
  return true;
}
export const fusionShader = `
uniform int members;
uniform float blendRadius, hullProgress;
uniform vec4 rects[${inlineMembers + 1}], radii[${inlineMembers + 1}], radiiY[${inlineMembers + 1}], memberAxes[${inlineMembers + 1}], gradients[${inlineMembers + 1}];
uniform highp sampler2D memberGeometry;
vec3 curvedField(vec2 p,vec2 h,vec4 rx,vec4 ry,inout float radial){
  vec2 sides=h-abs(p);
  vec3 result=sides.x<sides.y?vec3(sign(p.x),0.,sides.x):vec3(0.,sign(p.y),sides.y);
#ifdef AXIS_FIELD
  int quadrant=p.y<0.?(p.x<0.?0:1):(p.x<0.?3:2);
  for(int i=quadrant;i<=quadrant;i++){
#else
  for(int i=0;i<4;i++){
#endif
    vec2 direction=vec2(i==0||i==3?-1.:1.,i<2?-1.:1.);
    vec2 r=vec2(rx[i],ry[i]),q=direction*p-h+r;
#ifdef FUSION_REPAIR
    // A transformed coordinate can round across the arc activation edge.
    // Flag that branch for the worker's double-precision repair pass.
    if(abs(min(q.x,q.y))<=distanceError) radial=-1.;
#endif
    if(any(lessThan(q,vec2(0.)))||all(equal(q,vec2(0.)))) continue;
    if(min(r.x,r.y)<=0.){
      if(-length(q)<result.z) result=vec3(direction*normalize(q),-length(q));
      continue;
    }
    vec2 uv=normalize(q/r);
    if(length(q/r)<1.){
      float delta=r.x*r.x-r.y*r.y;
      if(delta>0. && uv.x*delta>q.x*r.x){
        uv.x=q.x*r.x/delta;
        uv.y=sqrt(max(0.,1.-uv.x*uv.x));
      }else if(delta<0. && -uv.y*delta>q.y*r.y){
        uv.y=-q.y*r.y/delta;
        uv.x=sqrt(max(0.,1.-uv.y*uv.y));
      }
    }
    for(int j=0;j<3;j++){
      vec2 a=r*uv,t=vec2(-uv.y,uv.x),tangent=r*t;
      float curvature=dot(tangent,tangent)+dot(q-a,a);
      if(curvature<=0.) break;
      float stepSize=dot(q-a,tangent)/curvature;
      uv=normalize(max(vec2(0.),uv+t*stepSize));
    }
    vec2 normal=normalize(uv/r);
    float d=dot(uv*r-q,normal);
    if(d<result.z) result=vec3(direction*normal,d);
  }
  return result;
}
vec3 field(vec2 point,int index,out float thickness,out float radial){
  vec4 rect,r,ry,axes;
  vec4 projection;
#ifdef AXIS_FIELD
  vec2 halfSize=rects[index].zw*.5, local=point-rects[index].xy-halfSize;
  thickness=0.;radial=0.;
  r=radii[index];ry=radiiY[index];
  if(ry.x>=0.)return curvedField(local,halfSize,r,ry,radial);
  mat2 basis=mat2(1.);
#else
  if(members>${inlineMembers}){
    projection=texelFetch(memberGeometry,ivec2(index,4),0);
    axes=texelFetch(memberGeometry,ivec2(index,3),0);
    rect=texelFetch(memberGeometry,ivec2(index,0),0);
    ry=texelFetch(memberGeometry,ivec2(index,2),0);
    r=texelFetch(memberGeometry,ivec2(index,1),0);
  }else{
    projection=gradients[index];
    axes=memberAxes[index];
    rect=rects[index];
    r=radii[index];ry=radiiY[index];
  }
  mat2 basis=mat2(axes.xy,axes.zw);
  vec2 halfSize=rect.zw*.5, local=(point-rect.xy-halfSize)*basis;
  thickness=clamp(min(rect.z,rect.w)*.2,8.,24.);
  radial=0.;
  vec2 g=projection.xy;
  float w=1.-dot(g,local);
  if(w<=1.e-5)return vec3(0.,0.,-1.e6);
  local/=w;
  bool warped=any(notEqual(g,vec2(0.)))||abs(dot(axes.xy,axes.zw))>1.e-6;
  if(ry.x>=0.||warped) {
    vec3 f=curvedField(local+projection.zw,halfSize,r,ry.x>=0.?ry:r,radial);
    vec2 n=basis*(f.xy+g*(dot(local,f.xy)+f.z));
    if(warped) {
      float stretch=length(n);
      return vec3(n,f.z*w)/(stretch>0.?stretch:length(axes.xy));
    }
    return vec3(n,f.z);
  }
#endif
  float radius=local.y<0.?(local.x<0.?r.x:r.y):(local.x<0.?r.w:r.z);
  vec2 q=abs(local)-halfSize+radius, outside=max(q,vec2(0.));
  radial=length(outside);
  vec2 normal=radial>0.?outside/radial*sign(local):q.x>q.y?vec2(sign(local.x),0.):vec2(0.,sign(local.y));
  return vec3(basis*normal,radius-radial-min(max(q.x,q.y),0.));
}
vec3 unionField(vec2 point,out float thickness,out float minRadial,out float norm){
  vec3 v=field(point,0,thickness,minRadial);
  float nextThickness,radial;
  for(int i=1;i<members;i++){
#ifdef AXIS_FIELD
    // An axis-aligned rounded box is a subset of its enclosing rectangle.
    // Outside the blend support the smooth max selects the prefix exactly.
    vec2 halfSize=rects[i].zw*.5;
    vec2 bound=halfSize-abs(point-rects[i].xy-halfSize);
    if(min(bound.x,bound.y)<v.z-blendRadius-.001)continue;
#endif
    vec3 next=field(point,i,nextThickness,radial);
    minRadial=min(minRadial,radial);
    float w=blendRadius>0.?clamp(.5+.5*(next.z-v.z)/blendRadius,0.,1.):float(next.z>v.z);
    thickness=mix(thickness,nextThickness,w);
    v=mix(v,next,w);
    v.z+=blendRadius*w*(1.-w);
  }
  if(hullProgress<1.){
    vec3 hull=field(point,members,nextThickness,radial);
    minRadial=min(minRadial,radial);
    thickness=mix(nextThickness,thickness,hullProgress);
    v=mix(hull,v,hullProgress);
  }
  norm=length(v.xy);
  v.xy/=max(norm,.00001);
  return v;
}
vec3 unionField(vec2 point){
  float thickness,radial,norm;
  return unionField(point,thickness,radial,norm);
}`;

// Both renderers reserve unit zero for their source and unit one for geometry.
export function createFusionUpload(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  premultiplied: boolean,
) {
  const blend = gl.getUniformLocation(program, "blendRadius");
  const progress = gl.getUniformLocation(program, "hullProgress");
  const members = gl.getUniformLocation(program, "members");
  const rects = gl.getUniformLocation(program, "rects[0]");
  const radii = gl.getUniformLocation(program, "radii[0]");
  const radiiY = gl.getUniformLocation(program, "radiiY[0]");
  const axes = gl.getUniformLocation(program, "memberAxes[0]");
  const gradients = gl.getUniformLocation(program, "gradients[0]");
  const geometry = gl.getUniformLocation(program, "memberGeometry");
  let plane: WebGLTexture | null = null;
  let capacity = 0;
  return (fusion?: FusionSample) => {
    gl.uniform1i(members, fusion?.count ?? 0);
    if (!fusion) return;
    gl.uniform1f(blend, fusion.blend);
    gl.uniform1f(progress, fusion.progress);
    if (fusion.count <= inlineMembers) {
      gl.uniform4fv(rects, fusion.rects);
      gl.uniform4fv(radii, fusion.radii);
      gl.uniform4fv(radiiY, fusion.radiiY);
      gl.uniform4fv(gradients, fusion.gradients);
      gl.uniform4fv(axes, fusion.axes);
      return;
    }
    const width = fusion.rects.length / 4;
    // These are coordinates. Premultiplication would multiply x, y and
    // width by height and corrupt the first three corner radii.
    gl.activeTexture(gl.TEXTURE1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    try {
      if (!plane) {
        plane = gl.createTexture();
        if (!plane) throw new Error("Glass geometry allocation failed");
        gl.bindTexture(gl.TEXTURE_2D, plane);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.uniform1i(geometry, 1);
      }
      if (width > capacity) {
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA32F,
          width,
          5,
          0,
          gl.RGBA,
          gl.FLOAT,
          fusion.geometry,
        );
        capacity = width;
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 5, gl.RGBA, gl.FLOAT, fusion.geometry);
      }
      if (gl.getError() !== gl.NO_ERROR) {
        capacity = 0;
        throw new Error("Glass geometry upload failed");
      }
    } finally {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiplied);
      gl.activeTexture(gl.TEXTURE0);
    }
  };
}
