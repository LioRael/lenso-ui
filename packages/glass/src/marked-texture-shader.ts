// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Glisse media sampling, with Lenso material tone. The foreground owns all rim lighting.
import {
  scatterLodBias,
  scatterColor,
  scatterKernel,
  sceneFinish,
  sceneBend,
  liquidReflection,
  transmissionSample,
} from "./scene-scatter.js";
import { fusionShader } from "./scene-fusion.js";
import { toneShader, desktopToneShader } from "./material-tone.js";
export const vertexShader = `#version 300 es
out vec2 st;
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  st = vec2(corner.x + 1.0, 1.0 - corner.y) * 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

const sourceMapping = `uniform vec4 params[8];
vec2 sourcePoint(vec2 at){
  vec2 center=params[0].xy*.5;
  vec2 delta=at-center-params[7].zw;
  return center+mat2(params[6].xy,params[6].zw)*delta/max(0.00001,1.0+dot(params[7].xy,delta));
}`;

function media(opaque: boolean) {
  return `vec4 media(vec2 point, float level) {
  vec2 uv = (params[0].zw + sourcePoint(point)) / params[1].xy;
  if (level < 0.5) return textureLod(under, uv, level);
  float finer = max(level - 1.0, 0.0);
  vec2 step_ = exp2(finer) / vec2(textureSize(under, 0));
  vec4 sum = vec4(0.0);
  // Measure light against black in light mode and ink against white in
  // dark mode. RMS keeps saturated neighbors from averaging to flat gray.
  vec3 reference = vec3(params[4].y);
  vec3 energy = vec3(0.0);
  if(params[4].w>0.0){
    float lod=max(0.0,level-${scatterLodBias});
    vec2 stepSize=exp2(level)/vec2(textureSize(under,0));
    vec4 v; vec3 d;
    ${scatterKernel(false, opaque)}
    ${opaque ? "sum.a = 1.0;" : ""}
    ${scatterColor(false)}
    sum.rgb = mix(sum.rgb, min(scatter, vec3(sum.a)), opacity * (1.0 - params[4].x));
    return sum;
  }
  for (int j = -1; j <= 1; ++j) {
    for (int i = -1; i <= 1; ++i) {
      float weight = float((2 - abs(i)) * (2 - abs(j))) / 16.0;
      sum += weight * textureLod(under, uv + vec2(i, j) * step_, finer);
    }
  }
  return sum;
}`;
}

const opaqueMedia = media(true);

// Store the broad lobe and its edge response together. Centering RGB around
// zero gives half floats another bit of precision for bright backgrounds.
export const scatterShader = `#version 300 es
precision highp float;
uniform sampler2D under;
${sourceMapping}
uniform vec2 slot;
out vec4 colour;
float edgeResponse = 0.0;
${opaqueMedia}
void main() {
  vec2 point = (gl_FragCoord.xy - slot) * 2.0;
  vec4 broad = media(point, params[3].x + params[3].y);
  colour = vec4(broad.rgb - 0.5, edgeResponse);
}`;

const sharedMedia = `
uniform highp sampler2D broad;
uniform vec2 slot;
vec4 media(vec2 point, float level) {
  vec2 uv = (point * 0.5 + slot) / vec2(textureSize(broad, 0));
  vec4 tap = textureLod(broad, uv, 0.0);
  edgeResponse = max(edgeResponse, tap.a);
  return vec4(tap.rgb + 0.5, 1.0);
}`;

function makeFragmentShader(sample: string) {
  return `#version 300 es
precision highp float;
uniform sampler2D under;
uniform float padding;
uniform bool useField;
uniform highp sampler2D cachedField;
${sourceMapping}
in vec2 st;
out vec4 colour;
${toneShader("glsl")}
${desktopToneShader("glsl")}
${sceneFinish(false)}
float edgeResponse = 0.0;
${sample}
${sample === opaqueMedia || sample === sharedMedia ? "" : fusionShader}

void main() {
  vec2 size=params[0].xy, origin=params[0].zw, span=params[1].xy;
  float radius=params[1].z,turn=params[1].w;
  float depth=params[2].x,bend=params[2].y,split=params[2].z,zoom=params[2].w;
  float soft=params[3].x,finest=params[3].y;
  bool rim=params[3].z>0.5;
  vec3 tone=vec3(params[3].w,params[4].xy);
  vec2 point = st * size;
  if (padding > 0.0) point = clamp(st * (size + 2.0) - 1.0, vec2(0.5), size - 0.5);
  vec2 from = point - size * 0.5;
  vec2 corner = abs(from) - size * 0.5 + radius;
  float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;

  // The way in from the rim, turned smoothly round each corner.
  vec2 round = abs(from) - size * 0.5 + turn;
  vec2 out_ = round.x > 0.0 && round.y > 0.0
    ? sign(from) * normalize(round)
    : round.x > round.y ? vec2(sign(from.x), 0.0) : vec2(0.0, sign(from.y));

  ${
    sample === opaqueMedia || sample === sharedMedia
      ? ""
      : `if(useField||members>0){
    vec3 f=useField?texelFetch(cachedField,ivec2(point),0).xyz:unionField(point/params[5].x);
    edge=-f.z*params[5].x;
    out_=f.xy;
  }`
  }
  float x = clamp(-edge / max(depth, 0.001), 0.0, 1.0);
  ${sceneBend(false)}
  vec2 base = size * 0.5 + from / zoom - out_ * scatterShift;
  vec2 spread = out_ * pull * split;
  float level = max(0.0, finest + soft);
  vec4 shown;
#ifndef NARROW_SCATTER
  if (rim) {
    // The live DOM remains visible at the center. Sample each channel along
    // the bevel as in Glisse's drawn lens, using the cached scene mip chain.
    vec4 red = textureLod(under, (origin + sourcePoint(base - spread)) / span, level);
    vec4 green = textureLod(under, (origin + sourcePoint(base - 0.5 * spread)) / span, level);
    vec4 blue = textureLod(under, (origin + sourcePoint(base)) / span, level);
    shown = vec4(red.r, green.g, blue.b, (red.a + green.a + blue.a) / 3.0);
  } else
#endif
  if (dot(spread, spread) < 0.04) {
    shown = media(base, level);
  } else
#ifndef NARROW_SCATTER
  if (params[4].w > 0.0 && length(spread) <= exp2(soft) * 0.125)
#endif
  {
    // Within the scattering footprint, integrate each channel at its
    // weighted centroid. Preserve the green distribution's second moment.
    vec2 offset = spread * (7.0 / 9.0);
    vec4 a = media(base + offset, level);
    vec4 b = media(base, level);
    vec4 c = media(base - offset, level);
    shown = vec4(a.r, (6.0*(a.g+c.g)+37.0*b.g)/49.0, c.b, (a.a+b.a+c.a)/3.0);
  }
#ifndef NARROW_SCATTER
  else {
    // Read as softly as the readings are apart, so the colours run into each other and don't band.
    float wide = max(level, finest + log2(max(length(spread) / 3.0, 1.0)));
    vec4 a = media(base + spread, wide);
    vec4 b = media(base + spread * 0.6667, wide);
    vec4 c = media(base + spread * 0.3333, wide);
    vec4 d = media(base, wide);
    vec4 e = media(base - spread * 0.3333, wide);
    vec4 f = media(base - spread * 0.6667, wide);
    vec4 g = media(base - spread, wide);
    shown = vec4(
      (a.r + b.r * 0.6667 + c.r * 0.3333) * 0.5,
      (b.g * 0.3333 + c.g * 0.6667 + d.g + e.g * 0.6667 + f.g * 0.3333) / 3.0,
      (e.b * 0.3333 + f.b * 0.6667 + g.b) * 0.5,
      (a.a + b.a + c.a + d.a + e.a + f.a + g.a) / 7.0
    );
  }

#endif
  // Carry a single refracted image through the bevel. Dispersion changes
  // the scattered light, never the visibility of the transmitted image.
  if (params[4].w > 0.0) {
    ${transmissionSample(false)}
  }
  vec3 rgb=shown.rgb/max(shown.a,0.00001);
  vec3 lit=params[4].z>0.5 ? desktopTone(rgb,tone.y,tone.z) : calibratedTone(rgb,tone.x,tone.y,tone.z);
  if (params[4].w > 0.0)
    lit = finish(lit, max(0.0,-edge) / params[5].x, out_, tone.z, 1.0-tone.y);
  ${liquidReflection(false)}
  colour = vec4(lit * shown.a, shown.a) * coverage;
}`;
}

// Only an owned scene guarantees a complete opaque frame. The normalized
// kernel preserves its alpha, so the 25 taps need only accumulate RGB.
export const opaqueFragmentShader = makeFragmentShader(opaqueMedia);
export const sharedFragmentShader = makeFragmentShader(sharedMedia);
export const fragmentShader = makeFragmentShader(media(false));
