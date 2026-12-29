// Liquid profile adapted from antfu/vgpu-fluted-glass (MIT), Copyright 2026 Anthony Fu.
// Lenso blends the curve with calibrated transmission and limits its reach on small controls.
// Filter each broad tap over roughly half the grid spacing. Finer mip
// levels leave gaps between taps, exaggerating contrast on narrow bands.
// The separate transmitted ray preserves the sharp center of each step.
export const scatterLodBias = 2.25;

// Regular media needs distinct projections across horizontal and
// vertical edges. Rotating by atan(2/5) gives distinct offsets along
// both axes. Opposite taps carry equal weights and keep the center fixed.
export function scatterKernel(wgsl: boolean, opaque = false) {
  const vec = wgsl ? "vec2f" : "vec2";
  const taps: string[] = [];
  const step = 0.4 / Math.hypot(5, 2);
  const number = (x: number) => x.toFixed(8);
  const weight = (i: number) => Math.exp(-0.31 * i * i);
  const norm = weight(0) + 2 * (weight(1) + weight(2));
  for (let y = -2; y <= 2; y++)
    for (let x = -2; x <= 2; x++) {
      const w = number((weight(x) * weight(y)) / (norm * norm));
      const offset = `${vec}(${number((5 * x - 2 * y) * step)}, ${number((2 * x + 5 * y) * step)}) * stepSize`;
      const sample = wgsl
        ? `sourceTap(at + ${offset}, lod)`
        : `textureLod(under, uv + ${offset}, lod)`;
      taps.push(`v = ${sample};
      ${opaque ? `sum.rgb += ${w} * v.rgb;` : `sum += ${w} * v;`}
      d = v.rgb - reference;
      energy += ${w} * d * d;`);
    }
  return taps.join("\n      ");
}

// Add only the residual highlight over the DOM foreground rim. Work in
// layout pixels so density and capsule size don't change the crest width.
export function sceneFinish(wgsl: boolean) {
  const scalar = wgsl ? "let" : "float",
    vec = wgsl ? "vec3f" : "vec3";
  return `${wgsl ? "fn finish(color:vec3f, depth:f32, normal:vec2f, dark:f32, strength:f32)->vec3f" : "vec3 finish(vec3 color, float depth, vec2 normal, float dark, float strength)"} {
    ${scalar} luma = dot(color, ${vec}(0.2126, 0.7152, 0.0722));
    ${scalar} vertical = normal.y * normal.y;
    ${scalar} crest = 1.0 - smoothstep(0.0, 0.93, depth);
    ${scalar} halo = 1.0 - smoothstep(1.5, 7.0, depth);
    ${scalar} side = (1.0 - vertical) * (1.0 - smoothstep(0.0, 16.0, depth));
    ${scalar} tone = mix(1.65, 2.95 * smoothstep(0.48, 0.74, luma) - 0.22, dark);
    ${scalar} glint = mix(21.0*luma, 55.0*(luma-0.47), dark);
    // On very dark backgrounds the straight rim has a narrower shoulder.
    // Keep the white highlight visible without widening its diffuse halo.
    ${scalar} bright = smoothstep(mix(0.55,0.16,dark),mix(0.92,0.69,dark),luma);
    ${scalar} shoulder = 1.0-smoothstep(0.75,1.9,depth);
    ${scalar} sparkle = 1.0-smoothstep(0.0,0.54,depth);
    ${scalar} lift = tone + 3.0 * halo + 2.0 * side * smoothstep(1.0,4.0,depth) + crest * mix(4.0, glint, vertical)
      + sparkle * (4.0 + 10.0*luma + mix(1.0,10.0,dark))
      + shoulder * mix(mix(-5.5,-4.0,dark),mix(1.0,3.0,dark),bright) * vertical
      + shoulder * (1.0-vertical) * mix(-2.5,5.0,bright)
      - (1.0-smoothstep(0.85,2.3,depth)) * mix(2.5,7.0,dark) * (1.0-0.75*luma)
      + normal.y * (smoothstep(0.3,1.0,depth)-smoothstep(1.0,2.0,depth)) * 2.0;
    ${scalar} chroma = mix(0.004,0.028,dark);
    return clamp(color + (color-${vec}(luma)) * (chroma * strength) + ${vec}(strength * lift / 255.0), ${vec}(0.0), ${vec}(1.0));
  }`;
}

// Keep neutral steps neutral. Compensate for cross-channel mixing only
// where the scattering footprint contains both chroma and local contrast.
export function scatterColor(wgsl: boolean) {
  const scalar = wgsl ? "let" : "float",
    vec = wgsl ? "vec3f" : "vec3";
  return `
    ${wgsl ? "let" : vec} mean = sum.rgb - reference;
    ${wgsl ? "let" : vec} variance = max(${vec}(0.0), energy - mean * mean);
    ${scalar} contrast = dot(variance, ${vec}(0.3333333));
    ${scalar} rangeRGB = max(max(sum.r,sum.g),sum.b) - min(min(sum.r,sum.g),sum.b);
    ${scalar} chromatic = smoothstep(0.015,0.11,rangeRGB);
    ${scalar} correction = smoothstep(0.025,0.115,contrast) * chromatic;
    // Mip filtering averages before squaring. Restore part of the lost
    // second moment on neutral transitions without boosting chroma.
    ${wgsl ? "let" : vec} filteredEnergy = energy + variance * (0.18 * (1.0-chromatic));
    ${wgsl ? "let" : vec} rms = abs(reference - sqrt(filteredEnergy)) + ${vec}(correction * 0.045);
    // At high-contrast neutral boundaries, RMS alone shifts the midpoint.
    ${scalar} neutral = (1.0-chromatic)*smoothstep(0.05,0.13,contrast);
    // Arithmetic averaging preserves hue better across saturated steps.
    // Retain more of the RMS response in luminance than in chroma.
    ${scalar} response = smoothstep(0.004,0.032,contrast) * (1.0-neutral);
    ${wgsl ? "let" : vec} residual = rms - sum.rgb;
    ${scalar} brightness = dot(residual, ${vec}(0.2126,0.7152,0.0722));
    ${wgsl ? "let" : vec} scatter = max(${vec}(0.0), rms + response * (${vec}(0.30*brightness) - 0.45*residual));
    ${scalar} opaque = smoothstep(0.98, 1.0, sum.a);
    ${scalar} opacity = opaque * (1.0 - 0.28*neutral);
    // Per fragment, shared by the dispersion probes of this lens.
    edgeResponse = max(edgeResponse, response * opaque);
  `;
}

export const peakTransmissionBend = 1.3;

// The narrow transmitted image follows one normal displacement on both
// straight and curved edges. Fit to phase shifts across a regular iOS
// bevel, with zero slope and curvature at the undistorted face.
function sceneBend(wgsl: boolean) {
  const scalar = wgsl ? "let" : "float";
  const p = wgsl ? "p" : "params";
  const size = wgsl ? "2.0*halfSize" : "size";

  const bend = wgsl ? "p[2].y" : "bend";
  return `
  ${scalar} insetPt = max(0.0, -edge / ${p}[5].x);
  ${scalar} regular = smoothstep(0.0,0.25,${p}[4].w);
  ${scalar} lip = (0.095+0.265*smoothstep(0.0,0.075,x))*(1.0-x)*(1.0-x);
  // Convex superellipse height h=(1-(1-x)^4)^.25. The slope gives
  // tan(incident); Snell's law then gives tan(incident-refracted).
  ${scalar} t = 1.0-x;
  ${scalar} h = sqrt(sqrt(max(0.00001,1.0-t*t*t*t)));
  ${scalar} slope = t*t*t/max(h*h*h,0.08)*(1.0-smoothstep(0.72,1.0,x));
  ${scalar} cosI = 1.0/sqrt(1.0+slope*slope);
  ${scalar} sinI = slope*cosI;
  ${scalar} sinR = sinI/1.5;
  ${scalar} cosR = sqrt(1.0-sinR*sinR);
  ${scalar} snell = clamp((sinI*cosR-cosI*sinR)/((cosI*cosR+sinI*sinR)*1.118034),0.0,1.0)*(0.35+0.65*h);
  ${scalar} grazing = 1.0-cosI;
  ${scalar} fresnel = 0.04+0.96*grazing*grazing*grazing*grazing*grazing;
  ${scalar} fitted = mix(1.0-sqrt((2.0-x)*x), lip, regular*(1.0-smoothstep(1.8,4.0,insetPt)));
  ${scalar} shortSide = min(${size}.x,${size}.y);
  ${scalar} longSide = max(${size}.x,${size}.y);
  ${scalar} liquid = mix(0.18,0.62,smoothstep(40.0,112.0,shortSide/${p}[5].x));
  ${scalar} bevel = mix(fitted,snell,liquid);
  ${scalar} capsule = smoothstep(0.8,1.0,2.0*${p}[1].z/shortSide)*smoothstep(1.0,1.5,longSide/shortSide);
  // Ease the coverage at the tangent where the straight rim meets the arc.
  ${scalar} joinDistance = mix(corner.y,corner.x,step(${size}.y,${size}.x));
  ${scalar} joinFade = 1.0-smoothstep(0.0,0.5*shortSide,abs(joinDistance));
  ${scalar} coverage = 1.0-regular*capsule*joinFade*(1.0-smoothstep(0.0,0.67,insetPt));
  ${scalar} rayDepth = min(1.0,x*${p}[5].y);
  ${scalar} u = 1.0-rayDepth;
  ${scalar} transmitted = u*u*u * (${peakTransmissionBend.toFixed(2)} - rayDepth*(0.65 - 0.55*rayDepth));
  ${scalar} pull = ${bend} * bevel;
  // Keep regular scatter centered on the background. Moving its entire
  // footprint along the refracted ray draws adjacent colors into the rim.
  // Retain the bevel for dispersion and the clear end of the blend.
  ${scalar} scatterShift = pull * (1.0-regular);
  ${scalar} detailShift = ${bend} * regular * mix(transmitted,snell,liquid*(1.0-0.8*regular));
  // The transverse component appears between 64 and 68 layout points
  // in the grating sweep. Express it in lens coordinates, independent
  // of the radius and the axis along which the edge runs.
  ${scalar} spanPt = shortSide / ${p}[5].x;
  ${scalar} transverse = smoothstep(64.0,68.0,spanPt);
  ${scalar} shoulderBand = smoothstep(64.0,112.0,spanPt) * smoothstep(0.0,0.45,u) * regular;`;
}

// The central sample and two opposing pairs keep the centroid on the refracted ray. A finer
// mip with rotated offsets suppresses aliasing on high-contrast edges.
function transmissionSample(wgsl: boolean) {
  const vec = wgsl ? "vec2f" : "vec2";
  const rgb = wgsl ? "vec3f" : "vec3";
  const read = (at: string) =>
    wgsl
      ? `tap(${at}, detailLevel)`
      : `textureLod(under, (origin + sourcePoint(${at})) / span, detailLevel)`;
  const p = wgsl ? "p" : "params";
  const scalar = wgsl ? "let" : "float";
  return `
    // Blend the local normal with the position normalized per axis.
    // Both components point outwards. The sum is at least unit length
    // except at the exact center, where sign(0) can give a zero normal.
    ${wgsl ? "let" : vec} direction = ${wgsl ? "normal + transverse * (pos / halfSize)" : "out_ + transverse * (2.0*from / size)"};
    ${scalar} invLength = ${wgsl ? "inverseSqrt" : "inversesqrt"}(max(1.0,dot(direction,direction)));
    ${wgsl ? "let" : vec} ray = center - direction * (detailShift * invLength);
    // A narrower image contributes less energy at the bevel. Shrink
    // both the tap offsets and their mip footprint, leaving the face intact.
    ${scalar} detailWeight = ${p}[4].w * (1.0 - 0.2*shoulderBand) + (1.0-${p}[4].w)*liquid*snell*0.1;
    ${scalar} detailLevel = max(0.0, ${p}[3].y + ${p}[5].z - (0.5+0.5*edgeResponse)*shoulderBand - liquid*snell);
    ${scalar} rayWidth = ${p}[5].w * (1.0 - (0.3+0.2*edgeResponse)*shoulderBand)*(1.0-liquid*snell);
    ${wgsl ? "var detail:vec4f" : "vec4 detail"};
    if (rayWidth > 0.0) {
      ${wgsl ? "let" : vec} a = ${vec}(0.54, 0.22)*rayWidth;
      ${wgsl ? "let" : vec} b = ${vec}(-a.y, a.x);
      detail = 0.2*(${read("ray")} + ${read("ray+a")} + ${read("ray-a")} + ${read("ray+b")} + ${read("ray-b")});
    } else {
      detail = ${read("ray")};
    }
    // The variance between the two lobes is w(1-w)(a-b)^2. Add it
    // for light, subtract it for ink. On opaque input this keeps each
    // channel between the two samples. Alpha stays linearly interpolated.
    ${wgsl ? "let" : rgb} difference = detail.rgb - shown.rgb;
    ${scalar} gain = edgeResponse * smoothstep(0.98,1.0,detail.a) * (1.0-2.0*${p}[4].y);
    ${scalar} crossWeight = gain * detailWeight * (1.0-detailWeight);
    shown = mix(shown, detail, detailWeight) + ${wgsl ? "vec4f" : "vec4"}(crossWeight*difference*difference, 0.0);`;
}

// Sample back toward the exterior within the existing bend footprint.
// Reflect local colour and add opposed key and bounce arcs beneath the DOM rim.
function liquidReflection(wgsl: boolean) {
  const scalar = wgsl ? "let" : "float";
  const vec = wgsl ? "vec2f" : "vec2";
  const normal = wgsl ? "normal" : "out_";
  const point = wgsl
    ? "halfSize+pos/p[2].w+normal*p[2].y*snell"
    : "size*0.5+from/zoom+out_*bend*snell";
  const sample = wgsl
    ? `tap(${point},0.0)`
    : `textureLod(under,(origin+sourcePoint(${point}))/span,0.0)`;
  return `
    if(snell>0.001){
      ${wgsl ? "let" : "vec4"} env = ${sample};
      ${scalar} alignLight = dot(${normal},${vec}(-0.707107,-0.707107));
      ${scalar} arcs = smoothstep(-0.1,0.95,alignLight)+0.36*smoothstep(-0.1,0.95,-alignLight);
      ${scalar} glint = liquid*snell*(0.08+arcs)*(0.18+0.5*fresnel);
      lit=mix(lit,env.rgb/max(env.a,0.00001),env.a*liquid*fresnel*snell);
      lit=lit+(1.0-lit)*glint;
    }`;
}

// Both backends supply the signed edge, outward normal and texture access.
// Keep the material branches, spectral weights and tone order in one place.
// WebGL also compiles a narrow variant for lenses known to need only three taps.
export function sceneMaterial(wgsl: boolean) {
  const p = wgsl ? "p" : "params";
  const scalar = wgsl ? "let" : "float";
  const normal = wgsl ? "normal" : "out_";
  const v2 = wgsl ? "let" : "vec2";
  const v4 = wgsl ? "let" : "vec4";
  const rgb = wgsl ? "vec3f" : "vec3";
  const rgba = wgsl ? "vec4f" : "vec4";
  const sample = wgsl ? "softSample" : "media";
  const raw = (point: string) =>
    wgsl ? `tap(${point},level)` : `textureLod(under,(origin+sourcePoint(${point}))/span,level)`;
  const general = (code: string) => (wgsl ? code : `\n#ifndef NARROW_SCATTER\n${code}\n#endif\n`);
  const index = wgsl ? "f32(i)" : "float(i)";
  return `
  ${scalar} x = clamp(-edge / max(${p}[2].x, 0.001), 0.0, 1.0);
  ${sceneBend(wgsl)}
  ${v2} center = ${wgsl ? "halfSize + pos/p[2].w" : "size*0.5 + from/zoom"} - ${normal} * scatterShift;
  ${v2} spread = ${normal} * pull * ${p}[2].z;
  ${scalar} level = max(0.0, ${p}[3].x + ${p}[3].y);
  ${wgsl ? "var shown:vec4f" : "vec4 shown"};
  ${general(`if (${p}[3].z > 0.5) {
    ${v4} r = ${raw("center-spread")};
    ${v4} g = ${raw("center-0.5*spread")};
    ${v4} b = ${raw("center")};
    shown = ${rgba}(r.r,g.g,b.b,(r.a+g.a+b.a)/3.0);
  } else`)}
  if (dot(spread,spread) < 0.04) {
    shown = ${sample}(center,level);
  } else
  ${general(`if (${p}[4].w > 0.0 && length(spread) <= exp2(${p}[3].x)*0.125)`)}
  {
    // Integrate at each channel's centroid, preserving the green second moment.
    ${v2} offset = spread * (7.0/9.0);
    ${v4} a = ${sample}(center+offset,level);
    ${v4} b = ${sample}(center,level);
    ${v4} d = ${sample}(center-offset,level);
    shown = ${rgba}(a.r,(6.0*(a.g+d.g)+37.0*b.g)/49.0,d.b,(a.a+b.a+d.a)/3.0);
  }
  ${general(`else {
    ${scalar} wide = max(level,${p}[3].y + log2(max(length(spread)/3.0,1.0)));
    ${wgsl ? "var" : "vec4"} sum = ${rgba}(0.0);
    for (${wgsl ? "var" : "int"} i=-3; i<=3; i++) {
      ${wgsl ? "let" : "vec3"} weights = max(${rgb}(0.0),${rgb}(3.0)-abs(${rgb}(${index})-${rgb}(3.0,0.0,-3.0)));
      sum += ${sample}(center+spread*${index}/3.0,wide)*${rgba}(weights/${rgb}(6.0,9.0,6.0),1.0/7.0);
    }
    shown = sum;
  }`)}
  if (${p}[4].w > 0.0) {
    ${transmissionSample(wgsl)}
  }
  ${wgsl ? "let" : "vec3"} rgb = shown.rgb/max(shown.a,0.00001);
  ${wgsl ? "var lit:vec3f" : "vec3 lit"};
  if (${p}[4].z > 0.5) {
    lit = desktopTone(rgb,${p}[4].x,${p}[4].y);
  } else {
    lit = calibratedTone(rgb,${p}[3].w,${p}[4].x,${p}[4].y);
  }
  if (${p}[4].w > 0.0) {
    lit = finish(lit,max(0.0,-edge)/${p}[5].x,${normal},${p}[4].y,1.0-${p}[4].x);
  }
  ${liquidReflection(wgsl)}
  ${wgsl ? "return" : "colour ="} ${rgba}(lit*shown.a,shown.a)*coverage;`;
}
