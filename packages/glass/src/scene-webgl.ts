// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's shared drawing stage, direct media upload and cached scene texture.
import { planeCompositor } from "./scene-plane-gpu.js";
import { fieldCache } from "./scene-field-cache.js";
import { mipUpdater } from "./scene-mip-damage.js";
import { fragmentShader, vertexShader } from "./marked-texture-shader.js";
import { createFusionUpload, simpleGroup } from "./scene-fusion.js";
import type { Stage, SceneTexture } from "./scene-plan.js";
const stages = new WeakMap<Document, Stage>();
// A group mounting together should only probe a blocked GPU once.
const unavailable = new WeakSet<Document>();
export function webGLStage(doc: Document): Stage | undefined {
  if (navigator.gpu) return;
  const current = stages.get(doc);
  if (current) return current;
  if (unavailable.has(doc)) return;
  const canvas = doc.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) {
    unavailable.add(doc);
    doc.defaultView?.requestAnimationFrame(() => unavailable.delete(doc));
    return;
  }
  const main = compileOptics(gl, fragmentShader);
  if (!main) return;
  const { program, padding, values, setGeometry } = main;
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  let axis: typeof main | null | undefined;
  let narrow: typeof main | null | undefined;
  const failed = new Set<() => void>();
  const mip = mipUpdater(gl);
  const compositor = planeCompositor(gl, program);
  const fields = fieldCache(gl, program);
  // Validated canvas storage is reused across updates. Defer the shared
  // error check until the scheduler has issued every upload for this batch.
  let pending = false;
  const validate = () => {
    if (!pending) return;
    pending = false;
    if (gl.getError() !== gl.NO_ERROR) throw Error("Glass texture update failed");
  };
  const handles = new WeakMap<SceneTexture, WebGLTexture>();
  canvas.addEventListener("webglcontextlost", () => {
    stages.delete(doc);
    for (const fail of [...failed]) fail();
  });
  const stage: Stage = {
    backend: "webgl",
    maximum: Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      ...gl.getParameter(gl.MAX_VIEWPORT_DIMS),
    ),
    failed,
    allocate() {
      const handle = gl.createTexture();
      if (!handle) return;
      gl.bindTexture(gl.TEXTURE_2D, handle);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      let w = 0,
        h = 0;
      const texture: SceneTexture = {
        composite(draw) {
          const { width, height } = draw.scroll.canvas;
          const allocate = w !== width || h !== height;
          if (!compositor.draw(handle, draw, allocate)) return false;
          if (draw.patch && !allocate) mip.update(handle, w, h, draw.patch);
          else gl.generateMipmap(gl.TEXTURE_2D);
          w = width;
          h = height;
          pending = true;
          return true;
        },
        upload(input, width, height) {
          gl.bindTexture(gl.TEXTURE_2D, handle);
          if (width === w && height === h)
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, input);
          else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input);
          gl.generateMipmap(gl.TEXTURE_2D);
          if (width === w && height === h && input instanceof HTMLCanvasElement) {
            pending = true;
            return true;
          }
          if (gl.getError() !== gl.NO_ERROR) return false;
          w = width;
          h = height;
          return true;
        },
        patchSource(input, { left, top, right, bottom }) {
          // Crop in the upload, avoiding an intermediate 2D canvas and a second copy.
          gl.bindTexture(gl.TEXTURE_2D, handle);
          gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, left);
          gl.pixelStorei(gl.UNPACK_SKIP_ROWS, top);
          try {
            gl.texSubImage2D(
              gl.TEXTURE_2D,
              0,
              left,
              top,
              right - left,
              bottom - top,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              input,
            );
          } finally {
            gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
            gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
          }
          if (gl.getError() !== gl.NO_ERROR) {
            if (!texture.upload(input, input.width, input.height))
              throw new Error("Glass region upload failed");
            return;
          }
          mip.update(handle, w, h, { left, top, right, bottom });
        },
        patch(input, x, y) {
          gl.bindTexture(gl.TEXTURE_2D, handle);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, gl.RGBA, gl.UNSIGNED_BYTE, input);
          if (gl.getError() !== gl.NO_ERROR) throw new Error("Glass texture patch failed");
          mip.update(handle, w, h, {
            left: x,
            top: y,
            right: x + input.width,
            bottom: y + input.height,
          });
        },
        dispose() {
          gl.deleteTexture(handle);
          handles.delete(texture);
          if (!failed.size) {
            mip.release();
            fields.dispose();
            compositor.release();
            canvas.width = canvas.height = 1;
          }
        },
      };
      handles.set(texture, handle);
      return texture;
    },
    draw(tiles, width, height, presentation) {
      validate();
      // The local strip is cropped during presentation. Keep its high
      // water mark while moving, but never pin an oversized drawing buffer.
      const w = Math.max(width, canvas.width),
        h = Math.max(height, canvas.height);
      const retain = !presentation && w * h <= 1048576;
      if (canvas.width !== (retain ? w : width)) canvas.width = retain ? w : width;
      if (canvas.height !== (retain ? h : height)) canvas.height = retain ? h : height;
      if (presentation) gl.clear(gl.COLOR_BUFFER_BIT);
      let x = 0;
      let pad = 0;
      let bound: SceneTexture | undefined;
      for (const tile of tiles) {
        const { texture, params, values: data } = tile;
        const at = presentation?.positions.get(tile);
        const border = at?.pad ?? 0;
        if (border !== pad) {
          pad = border;
          gl.uniform1f(padding, pad);
        }
        const cached = fields.bind(params);
        gl.viewport(
          (at?.x ?? x) - pad,
          (at ? height - at.y - params.height : 0) - pad,
          params.width + 2 * pad,
          params.height + 2 * pad,
        );
        if (bound !== texture) {
          gl.bindTexture(gl.TEXTURE_2D, handles.get(texture)!);
          bound = texture;
        }
        const fusion = cached ? undefined : params.fusion;
        const simple = fusion && simpleGroup(fusion);
        // The bevel and the normalized field both have magnitude <= 1.
        // The field cache stores the same normal in RGBA32F on unit 2.
        // Keep a margin for shader rounding and exclude projected unions.
        const compact = (!fusion || simple) && narrowScatter(data);
        if (compact && narrow === undefined)
          narrow =
            compileOptics(
              gl,
              fragmentShader.replace(
                "#version 300 es",
                "#version 300 es\n#define AXIS_FIELD\n#define NARROW_SCATTER",
              ),
            ) ?? null;
        if (!compact && simple && axis === undefined)
          axis =
            compileOptics(
              gl,
              fragmentShader.replace("#version 300 es", "#version 300 es\n#define AXIS_FIELD"),
            ) ?? null;
        const variant = compact ? narrow : simple ? axis : undefined;
        if (variant) {
          gl.useProgram(variant.program);
          try {
            gl.uniform1f(variant.padding, pad);
            gl.uniform1i(variant.useField, +cached);
            if (cached) gl.uniform1i(variant.cachedField, 2);
            variant.setGeometry(fusion);
            gl.uniform4fv(variant.values, data);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
          } finally {
            gl.useProgram(program);
          }
        } else {
          setGeometry(fusion);
          gl.uniform4fv(values, data);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        x += params.width;
      }
      if (pad) gl.uniform1f(padding, 0);
      if (presentation) {
        presentation.copy(canvas);
        return;
      }
      x = 0;
      for (const tile of tiles) {
        tile.present(canvas, x, canvas.height - tile.params.height);
        x += tile.params.width;
      }
    },
  };
  stages.set(doc, stage);
  return stage;
}

// Match the GLSL test using packed float32 uniforms. The wider spectral
// integral remains available for clear glass and larger channel offsets.
export function narrowScatter(data: Float32Array) {
  return data[14] === 0 && data[19]! > 0 && Math.abs(data[9]! * data[10]!) < 0.124 * 2 ** data[12]!;
}

// All variants share textures, viewport, pixel density and the material model.
// Keep the general program bound between tiles for partial updates and field caching.
function compileOptics(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram();
  for (const [kind, code] of [
    [gl.VERTEX_SHADER, vertexShader],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(kind)!;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return;
  }
  const values = gl.getUniformLocation(program, "params[0]");
  const padding = gl.getUniformLocation(program, "padding");
  const setGeometry = createFusionUpload(gl, program, true);
  const useField = gl.getUniformLocation(program, "useField");
  const cachedField = gl.getUniformLocation(program, "cachedField");
  return { program, padding, values, setGeometry, useField, cachedField };
}
