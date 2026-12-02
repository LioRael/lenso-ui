// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Glisse media sampling, with Lenso material tone. The foreground owns all rim lighting.
import { toneShader } from "./material-tone.js";
export const vertexShader = `#version 300 es
out vec2 st;
void main() {
  vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  st = vec2(corner.x + 1.0, 1.0 - corner.y) * 0.5;
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

export const fragmentShader = `#version 300 es
precision highp float;
uniform sampler2D under;
uniform vec2 size;
uniform float radius;
uniform float turn;
uniform float depth;
uniform float bend;
uniform float split;
uniform float zoom;
uniform float soft;
uniform float finest;
uniform vec2 origin;
uniform vec2 span;
uniform vec3 tone;
uniform bool rim;
in vec2 st;
out vec4 colour;
${toneShader("glsl")}
// A coarse level read once shows its texels as blocks. Nine readings a texel
// apart, weighted as a Gaussian, one level finer, are as soft and smooth.
vec4 media(vec2 point, float level) {
  vec2 uv = (origin + point) / span;
  if (level < 0.5) return textureLod(under, uv, level);
  float finer = max(level - 1.0, 0.0);
  vec2 step_ = exp2(finer) / vec2(textureSize(under, 0));
  vec4 sum = textureLod(under, uv, finer) * 4.0;
  sum += (textureLod(under, uv + vec2(step_.x, 0.0), finer) + textureLod(under, uv - vec2(step_.x, 0.0), finer) +
          textureLod(under, uv + vec2(0.0, step_.y), finer) + textureLod(under, uv - vec2(0.0, step_.y), finer)) * 2.0;
  sum += textureLod(under, uv + step_, finer) + textureLod(under, uv - step_, finer) +
         textureLod(under, uv + vec2(step_.x, -step_.y), finer) + textureLod(under, uv + vec2(-step_.x, step_.y), finer);
  return sum / 16.0;
}

void main() {
  vec2 point = st * size;
  vec2 from = point - size * 0.5;
  vec2 corner = abs(from) - size * 0.5 + radius;
  float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;

  // The way in from the rim, turned smoothly round each corner.
  vec2 round = abs(from) - size * 0.5 + turn;
  vec2 out_ = round.x > 0.0 && round.y > 0.0
    ? sign(from) * normalize(round)
    : round.x > round.y ? vec2(sign(from.x), 0.0) : vec2(0.0, sign(from.y));

  float x = clamp(-edge / max(depth, 0.001), 0.0, 1.0);
  float pull = bend * (1.0 - sqrt((2.0 - x) * x));
  vec2 base = size * 0.5 + from / zoom - out_ * pull;
  vec2 spread = out_ * pull * split;
  // What's bent is also squeezed, so it's read a little softer.
  float level = max(0.0, finest + soft);

  vec4 shown;
  if (rim) {
    // The live DOM remains visible at the center. Sample each channel along
    // the bevel as in Glisse's drawn lens, using the cached scene mip chain.
    vec4 red = textureLod(under, (origin + base - spread) / span, level);
    vec4 green = textureLod(under, (origin + base - 0.5 * spread) / span, level);
    vec4 blue = textureLod(under, (origin + base) / span, level);
    shown = vec4(red.r, green.g, blue.b, (red.a + green.a + blue.a) / 3.0);
  } else if (dot(spread, spread) < 0.04) {
    shown = media(base, level);
  } else {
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

  colour = vec4(calibratedTone(shown.rgb / max(shown.a, 0.00001), tone.x, tone.y, tone.z) * shown.a, shown.a);
}`;
