// Optical equations adapted from the retained renderer (MIT).
// Copyright (c) 2026 Kelvin Zhang. Modified: compute fields and exact CPU repair.
import { createFusionUpload, fusionSample, fusionShader } from "./scene-fusion.js";
import { encodeCanvas } from "./canvas.js";
import { anchorProfile, profile } from "./optical-fields.js";
import { uniformFusionShade } from "./apple-material.js";
import { fusionGeometry } from "./fusion-geometry.js";
import type { FusionFieldInput, FusionFields } from "./fusion-fields.js";

const fragment = `#version 300 es
precision highp float;
precision highp int;
#define FUSION_REPAIR
uniform float distanceError;
${fusionShader}
uniform vec2 size,pixels;
uniform float bezel,thickness,maximum;
uniform highp sampler2D profiles;
uniform float clearance,amplitude;
out vec4 color;
void main(){
 vec2 p=gl_FragCoord.xy*size/pixels;
 float localThickness,minRadial,norm;
 vec3 result=unionField(p,localThickness,minRadial,norm);
 float distance=result.z;
 vec2 normal=result.xy;
 float shift=0.,slope=0.;
 if(distance>=0.&&distance<bezel){
  if(clearance>=0.){
    float band=bezel-clearance;
    if(band>0.){
      shift=amplitude*sin(3.14159265*max(0.,distance-clearance)/band);
      slope=abs(amplitude)*3.14159265/band;
    }
  }else{
  float at=distance/bezel*127.;int lower=int(floor(at)),upper=min(lower+1,127);
  vec3 a=texelFetch(profiles,ivec2(lower,0),0).rgb,b=texelFetch(profiles,ivec2(upper,0),0).rgb;
  float lo=localThickness==thickness?a.r:a.g+a.b*localThickness;
  float hi=localThickness==thickness?b.r:b.g+b.b*localThickness;
  shift=lo+(hi-lo)*(at-float(lower));slope=abs(hi-lo)*127./bezel;
  }
 }
 vec2 raw=vec2(127.5)-normal*shift/maximum*127.5;
 float normalError=(1e-5+4.*distanceError*(1./max(minRadial,1.)+1./max(blendRadius,1.)))/max(norm,.001);
 float uncertainty=.0001+127.5/maximum*(slope*distanceError+abs(shift)*normalError+abs(shift)*1e-5);
 bool boundary=minRadial<0.||abs(distance)<4.*distanceError||abs(distance-bezel)<4.*distanceError;
 bool quantized=distance>=max(0.,clearance-4.*distanceError)&&distance<bezel&&(norm<.001||any(lessThanEqual(abs(fract(raw)-vec2(.5)),vec2(uncertainty))));
 color=vec4(clamp(floor(raw+vec2(.5)),vec2(0.),vec2(255.)),boundary||quantized?255.:128.,255.)/255.;
}
`;

async function renderer() {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) throw new Error("Fusion GL unavailable");
  const shader = (type: number, source: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "Fusion shader");
    return s;
  };
  const program = gl.createProgram()!;
  gl.attachShader(
    program,
    shader(
      gl.VERTEX_SHADER,
      `#version 300 es
 void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}`,
    ),
  );
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? "Fusion program");
  gl.useProgram(program);
  gl.disable(gl.DITHER);
  const locations = new Map<string, WebGLUniformLocation | null>();
  const loc = (name: string) => {
    if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
    return locations.get(name)!;
  };
  const limit = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number;
  const maxMembers = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const setGeometry = createFusionUpload(gl, program, false);
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const buffer = gl.createBuffer()!;
  const encoding = new OffscreenCanvas(1, 1);
  const encodingContext = encoding.getContext("2d", { willReadFrequently: true })!;
  let bytes = new Uint8ClampedArray(0);
  let recipe = "",
    maximum = 0,
    packCapacity = 0;
  let samples: Float32Array = new Float32Array(0),
    base: Float32Array = new Float32Array(0),
    slope: Float32Array = new Float32Array(0);
  return async (input: FusionFieldInput) => {
    if (gl.isContextLost()) throw new Error("Fusion GL lost");
    const { width, height, shape } = input,
      pixelWidth = Math.ceil(width * 2),
      pixelHeight = Math.ceil(height * 2),
      byteLength = pixelWidth * pixelHeight * 4;
    if (
      pixelWidth > limit ||
      pixelHeight > limit ||
      input.shapes.length + Number(input.grouped) > maxMembers
    )
      return;
    if (canvas.width < pixelWidth) canvas.width = 2 ** Math.ceil(Math.log2(pixelWidth));
    if (canvas.height < pixelHeight) canvas.height = 2 ** Math.ceil(Math.log2(pixelHeight));
    gl.viewport(0, 0, pixelWidth, pixelHeight);
    const bezel = shape.bezel ?? Math.min(10, Math.max(4, Math.min(width, height) * 0.12));
    const thickness = shape.thickness ?? Math.min(24, Math.max(8, Math.min(width, height) * 0.2));
    const key = `${bezel}:${thickness}`;
    if (key !== recipe) {
      const fitted = profile(bezel, thickness);
      samples = fitted.samples;
      base = profile(bezel, 0).samples;
      slope = profile(bezel, 1).samples.map((value, i) => value - base[i]!);
      const table = new Float32Array(128 * 4);
      for (let i = 0; i < 128; i++) table.set([samples[i]!, base[i]!, slope[i]!, 0], i * 4);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 128, 1, 0, gl.RGBA, gl.FLOAT, table);
      maximum = fitted.maximum;
      recipe = key;
    }
    setGeometry(fusionSample(input.shapes, input.spacing, input.grouped));
    gl.uniform2f(loc("size"), width, height);
    gl.uniform2f(loc("pixels"), pixelWidth, pixelHeight);
    const anchor = anchorProfile(width, height, shape, bezel);
    for (const [name, value] of Object.entries({
      bezel,
      thickness,
      maximum,
      clearance: anchor?.clearance ?? -1,
      amplitude: anchor?.amplitude ?? 0,
      distanceError: (Math.max(width, height) * input.shapes.length) / 1048576,
    }))
      gl.uniform1f(loc(name), value);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
    if (byteLength > packCapacity) {
      packCapacity = 2 ** Math.ceil(Math.log2(byteLength));
      gl.bufferData(gl.PIXEL_PACK_BUFFER, packCapacity, gl.STREAM_READ);
    }
    gl.readPixels(0, 0, pixelWidth, pixelHeight, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    if (gl.getError() !== gl.NO_ERROR) throw new Error("Fusion readback unavailable");
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    await new Promise<void>((resolve, reject) => {
      const poll = () => {
        const status = gl.clientWaitSync(fence, 0, 0);
        if (gl.isContextLost() || status === gl.WAIT_FAILED)
          reject(new Error("Fusion read failed"));
        else if (status === gl.TIMEOUT_EXPIRED) setTimeout(poll, 0);
        else resolve();
      };
      setTimeout(poll, 0);
    });
    gl.deleteSync(fence);
    if (bytes.length !== byteLength) bytes = new Uint8ClampedArray(byteLength);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, bytes);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sample = fusionGeometry(input.shapes, input.spacing, input.grouped);
    let corrected = 0;
    for (let i = 0; i < bytes.length; i += 4) {
      if (bytes[i + 2] !== 255) continue;
      corrected++;
      const column = (i / 4) % pixelWidth,
        row = Math.floor(i / 4 / pixelWidth);
      const point = sample(
        ((column + 0.5) * width) / pixelWidth - width / 2 + width / 2,
        ((row + 0.5) * height) / pixelHeight - height / 2 + height / 2,
      );
      let shift = 0;
      if (point.distance >= 0 && point.distance < bezel) {
        if (anchor) shift = anchor.shift(point.distance);
        else {
          const at = (point.distance / bezel) * 127,
            lower = Math.floor(at),
            upper = Math.min(lower + 1, 127),
            t = point.thickness;
          const lo =
            t !== undefined && t !== thickness ? base[lower]! + slope[lower]! * t : samples[lower]!;
          const hi =
            t !== undefined && t !== thickness ? base[upper]! + slope[upper]! * t : samples[upper]!;
          shift = lo + (hi - lo) * (at - lower);
        }
      }
      bytes[i] = Math.round(127.5 + ((-point.nx * shift) / maximum) * 127.5);
      bytes[i + 1] = Math.round(127.5 + ((-point.ny * shift) / maximum) * 127.5);
      bytes[i + 2] = 128;
    }
    if (encoding.width !== pixelWidth) encoding.width = pixelWidth;
    if (encoding.height !== pixelHeight) encoding.height = pixelHeight;
    encodingContext.putImageData(new ImageData(bytes, pixelWidth, pixelHeight), 0, 0);
    return {
      source: await encodeCanvas(encoding),
      scale: shape.bend === undefined ? maximum * 2 * shape.level : bezel * shape.bend,
      corrected,
    };
  };
}

/** Only the field backend changes; DOM backdrop filtering and all visible
 * material layers retain their existing composition and full optical density. */
export function createGPUFusionFields() {
  let render: Awaited<ReturnType<typeof renderer>> | undefined;
  let unavailable = false;
  let queue = Promise.resolve();
  const active = new Set<number>();
  return {
    active: (plane: number) => active.has(plane),
    release(plane: number) {
      active.delete(plane);
    },
    prepare(input: FusionFieldInput, plane: number) {
      active.add(plane);
      const { shape } = input;
      if (
        unavailable ||
        !input.unified ||
        !input.shapes.length ||
        !shape.appleMode ||
        shape.zoom !== 1 ||
        shape.saturation > 1
      )
        return Promise.resolve(undefined);
      const shade =
        shape.materialSurface === "group"
          ? undefined
          : uniformFusionShade(
              input.width,
              input.height,
              2,
              {
                mode: shape.appleMode,
                tint: shape.materialTint,
                profile: shape.materialProfile,
                size: shape.materialSize,
                clarity: shape.materialClarity,
                surface: shape.materialSurface,
              },
              fusionGeometry(input.shapes, input.spacing, input.grouped).materialRows,
            );
      if (!shade && shape.materialSurface !== "group") return Promise.resolve(undefined);
      const job = queue.then(async () => {
        if (!active.has(plane)) return undefined;
        try {
          render ??= await renderer();
          const result = await render(input);
          if (!result) return;
          const { source, scale, corrected } = result;
          const fields: FusionFields = {
            displacement: source,
            highlight: "",
            shade: await shade,
            scale,
            zoom: undefined,
            contour: undefined,
            silhouette: undefined,
            accelerated: true,
            precisionCorrections: corrected,
          };
          return fields;
        } catch {
          unavailable = true;
          return undefined;
        }
      });
      queue = job.then(() => undefined);
      return job;
    },
  };
}
