import { createFusionUpload, fusionShader, type SceneFusion } from "./scene-fusion.js";
import type { LensSample } from "./scene-plan.js";
import { vertexShader } from "./marked-texture-shader.js";

const fragment = `#version 300 es
precision highp float;
#define AXIS_FIELD
${fusionShader}
uniform float scale;
out vec4 result;
void main(){ result=vec4(unionField(gl_FragCoord.xy/scale),1.); }`;

// The smooth union is ordered. A member cannot affect a cell if even its
// nearest point trails a guaranteed earlier distance by the blend radius.
// Conversely a later member can replace the whole prefix. Bounds use the
// enclosing box and an inscribed centre point, never just the nearest lens.
type Cell = { x: number; y: number; w: number; h: number; bits: number };
export function fieldCells(
  f: Pick<
    SceneFusion,
    "count" | "rects" | "axes" | "gradients" | "radii" | "radiiY" | "blend" | "progress"
  >,
  width: number,
  height: number,
  scale: number,
  cells: Cell[] = [],
) {
  if (f.progress !== 1 || f.count > 30) return;
  for (let i = 0; i < f.count * 4; i += 4) {
    const limit = Math.min(f.rects[i + 2]!, f.rects[i + 3]!) / 2;
    if (
      f.axes[i] !== 1 ||
      f.axes[i + 1] ||
      f.axes[i + 2] ||
      f.axes[i + 3] !== 1 ||
      f.radiiY[i]! >= 0
    )
      return;
    for (let j = i; j < i + 4; j++)
      if (f.gradients[j] || f.radii[j]! > limit || f.radii[j]! < 0) return;
  }
  let used = 0;
  for (let y = 0; y < height; y += 64)
    for (let x = 0; x < width; x += 64) {
      const w = Math.min(width - x, 64),
        h = Math.min(height - y, 64);
      let bits = 0,
        lo = -Infinity,
        hi = -Infinity;
      for (let i = 0; i < f.count; i++) {
        const k = i * 4;
        const a = f.rects[k]! + f.rects[k + 2]! / 2,
          b = f.rects[k + 1]! + f.rects[k + 3]! / 2;
        const dx = Math.abs((x + w / 2) / scale - a),
          dy = Math.abs((y + h / 2) / scale - b);
        const near = Math.min(
          f.rects[k + 2]! / 2 - dx + w / (2 * scale),
          f.rects[k + 3]! / 2 - dy + h / (2 * scale),
        );
        const far = -Math.hypot(dx + w / (2 * scale), dy + h / (2 * scale));
        if (near < lo - f.blend - 0.01) continue;
        if (far > hi + f.blend + 0.01) bits = 0;
        bits |= 1 << i;
        hi = Math.max(hi, near) + f.blend / 4;
        lo = Math.max(lo, far);
      }
      const cell = cells[used];
      if (cell) {
        cell.x = x;
        cell.y = y;
        cell.w = w;
        cell.h = h;
        cell.bits = bits;
      } else cells.push({ x, y, w, h, bits });
      used++;
    }
  cells.length = used;
  return cells;
}

export function fieldCache(gl: WebGL2RenderingContext, main: WebGLProgram) {
  const enabled = gl.getUniformLocation(main, "useField");
  const sampler = gl.getUniformLocation(main, "cachedField");
  const target = gl.TEXTURE_2D;
  let program: WebGLProgram | null = null,
    texture: WebGLTexture | null = null,
    fbo: WebGLFramebuffer | null = null;
  let geometry: ReturnType<typeof createFusionUpload> | undefined;
  let previous: Float32Array | undefined, cells: ReturnType<typeof fieldCells>;
  let spare: Cell[] = [];
  let key = "",
    disabled = false;
  function dispose() {
    gl.deleteFramebuffer(fbo);
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
    program = texture = fbo = null;
    geometry = previous = cells = undefined;
    spare = [];
    key = "";
  }
  function update(p: LensSample) {
    const f = p.fusion;
    if (!f || disabled || f.count < 3 || f.count > 16 || p.width * p.height > 524288) return false;
    const next = [p.width, p.height, p.scale, f.count, f.blend, f.progress].join("|");
    let changes = 0;
    if (previous && key === next) {
      for (let i = 0; i < f.geometry.length; i++)
        if (previous[i] !== f.geometry[i]) changes |= 1 << ((i >> 2) % f.count);
      if (!changes) return true;
    }
    const grid = fieldCells(f, p.width, p.height, p.scale, spare);
    if (!grid) return false;
    try {
      if (!program) {
        if (!gl.getExtension("EXT_color_buffer_float")) {
          disabled = true;
          return false;
        }
        program = gl.createProgram();
        texture = gl.createTexture();
        fbo = gl.createFramebuffer();
        if (!program || !texture || !fbo) throw Error();
        for (const [type, source] of [
          [gl.VERTEX_SHADER, vertexShader],
          [gl.FRAGMENT_SHADER, fragment],
        ] as const) {
          const shader = gl.createShader(type);
          if (!shader) throw Error();
          gl.shaderSource(shader, source);
          gl.compileShader(shader);
          gl.attachShader(program, shader);
          gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error();
        geometry = createFusionUpload(gl, program, true);
        gl.uniform1i(sampler, 2);
      }
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(target, texture);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      if (next !== key) {
        gl.texImage2D(target, 0, gl.RGBA32F, p.width, p.height, 0, gl.RGBA, gl.FLOAT, null);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error();
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.useProgram(program);
      gl.uniform1f(gl.getUniformLocation(program, "scale"), p.scale);
      geometry!(f);
      // Union the previous and next contributor sets to erase a moving
      // member's old pixels. Batch contiguous damaged cells into row runs.
      const prior = key === next ? cells : undefined;
      let count = 0;
      if (prior)
        for (let i = 0; i < grid.length; i++)
          if ((grid[i]!.bits | prior[i]!.bits) & changes) count++;
      gl.viewport(0, 0, p.width, p.height);
      if (!prior || count * 4 > grid.length * 3) gl.drawArrays(gl.TRIANGLES, 0, 3);
      else if (count) {
        gl.enable(gl.SCISSOR_TEST);
        for (let i = 0; i < grid.length;) {
          const start = grid[i]!;
          const dirty = (start.bits | prior[i]!.bits) & changes;
          i++;
          if (!dirty) continue;
          let width = start.w;
          while (
            i < grid.length &&
            grid[i]!.y === start.y &&
            (grid[i]!.bits | prior[i]!.bits) & changes
          ) {
            width += grid[i++]!.w;
          }
          gl.scissor(start.x, start.y, width, start.h);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }
      if (next !== key && gl.getError() !== gl.NO_ERROR) throw Error();
      spare = cells ?? [];
      cells = grid;
      key = next;
      if (previous?.length === f.geometry.length) previous.set(f.geometry);
      else previous = f.geometry.slice();
      return true;
    } catch {
      disabled = true;
      dispose();
      return false;
    } finally {
      gl.activeTexture(gl.TEXTURE0);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(main);
    }
  }
  return {
    dispose,
    bind(p: LensSample) {
      const cached = update(p);
      gl.uniform1i(enabled, +cached);
      return cached;
    },
  };
}
