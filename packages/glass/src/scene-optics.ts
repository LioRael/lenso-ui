import {
  opaqueFragmentShader,
  scatterShader,
  sharedFragmentShader,
  vertexShader,
} from "./marked-texture-shader.js";
import { resources, type Resources } from "./scene-gl-resources.js";
import type { Layer } from "./scene-layers.js";
import type { LensSample } from "./scene-plan.js";

// The broad kernel samples at soft - 2.25, so at soft >= 7 its finest
// contributing mip spans at least 16 output pixels at matching density.
// Full regular transmission removes the scatter shift. With unit zoom
// only dispersion moves a tap, bounded by four pixels plus filtering.
function shareable(p: LensSample) {
  return (
    !p.rim &&
    p.transmission >= 0.25 &&
    p.zoom === 1 &&
    p.soft >= 7 &&
    p.finest >= 0 &&
    Math.abs(p.bend * p.split) <= 4
  );
}

export function createOptics(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  background: WebGLTexture,
  pool: Resources,
) {
  const full = pool.program(vertexShader, opaqueFragmentShader);
  const values = gl.getUniformLocation(full, "params[0]");
  const scratch = resources(gl, canvas.ownerDocument);
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  let disabled = !parallel;
  let compiling: { scatter: WebGLProgram; finish: WebGLProgram } | undefined;
  let pass: ReturnType<typeof allocate> | undefined;
  const slots = new Map<Layer, number>();
  const border = 3;
  // Size against optical resolution (capped at 2x), even on a 3x screen.
  const ratio = Math.min(1, 2 / devicePixelRatio);
  const width = Math.ceil((canvas.width * ratio) / 2) + border * 2;
  const height = Math.ceil((canvas.height * ratio) / 2) + border * 2;
  function allocate() {
    // Keep the full-resolution program active during asynchronous linking.
    // Never wait for two extra programs in the middle of an opening morph.
    if (!parallel) return;
    if (!compiling) {
      if (
        !gl.getExtension("EXT_color_buffer_half_float") &&
        !gl.getExtension("EXT_color_buffer_float")
      ) {
        disabled = true;
        return;
      }
      compiling = {
        scatter: scratch.program(vertexShader, scatterShader, true),
        finish: scratch.program(vertexShader, sharedFragmentShader, true),
      };
      return;
    }
    const { scatter, finish } = compiling;
    if (
      !gl.getProgramParameter(scatter, parallel.COMPLETION_STATUS_KHR) ||
      !gl.getProgramParameter(finish, parallel.COMPLETION_STATUS_KHR)
    )
      return;
    if (
      !gl.getProgramParameter(scatter, gl.LINK_STATUS) ||
      !gl.getProgramParameter(finish, gl.LINK_STATUS)
    )
      throw Error("Glass scatter shaders unavailable");
    const texture = scratch.texture(width, height, 1, gl.RGBA16F);
    const target = scratch.target(texture);
    gl.useProgram(finish);
    gl.uniform1i(gl.getUniformLocation(finish, "broad"), 3);
    return {
      texture,
      target,
      scatter,
      finish,
      start: gl.getUniformLocation(scatter, "slot"),
      end: gl.getUniformLocation(finish, "slot"),
      input: gl.getUniformLocation(scatter, "params[0]"),
      output: gl.getUniformLocation(finish, "params[0]"),
    };
  }
  return {
    dispose() {
      scratch.dispose();
      slots.clear();
      pass = compiling = undefined;
    },
    end() {
      if (!slots.size) return;
      slots.clear();
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE0);
    },
    // Resource creation checks GL errors itself. Once allocated, all
    // commands up to the output check belong to the same draw batch.
    get ready() {
      return !!pass && !disabled;
    },
    disableScatter() {
      disabled = true;
      slots.clear();
      scratch.dispose();
    },
    prepare(tiles: Layer[]) {
      if (disabled) return;
      // The trigger is usually too small for the shared pass. Start only
      // the asynchronous links here, leaving texture allocation and all
      // status queries until a panel actually needs the pass.
      if (!tiles.some((t) => shareable(t.params))) {
        if (compiling || !tiles.some((t) => t.element.dataset["lensoSlot"] === "menu-trigger"))
          return;
      }
      try {
        gl.activeTexture(gl.TEXTURE0);
        pass ??= allocate();
        if (!pass) return;
        gl.bindFramebuffer(gl.FRAMEBUFFER, pass.target);
        gl.bindTexture(gl.TEXTURE_2D, background);
        gl.useProgram(pass.scatter);
        let y = 0;
        for (const tile of tiles) {
          const p = tile.params;
          if (!shareable(p)) continue;
          const w = Math.ceil(p.width / 2) + 2 * border,
            h = Math.ceil(p.height / 2) + 2 * border;
          if (w > width || y + h > height) continue;
          slots.set(tile, y + border);
          gl.viewport(0, y, w, h);
          gl.uniform2f(pass.start, border, y + border);
          gl.uniform4fv(pass.input, tile.values);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          y += h;
        }
        gl.activeTexture(gl.TEXTURE3);
        gl.bindSampler(3, null);
        gl.bindTexture(gl.TEXTURE_2D, pass.texture);
      } catch (error) {
        if (pass) throw error;
        this.disableScatter();
        gl.getError();
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.activeTexture(gl.TEXTURE0);
      }
    },
    // Only reuse the binding between consecutive draws in the same batch.
    // A composite, a retry or the producer can change it between batches.
    draw(tile: Layer, bound?: WebGLProgram) {
      const slot = slots.get(tile);
      const program = pass && slot !== undefined ? pass.finish : full;
      if (bound !== program) gl.useProgram(program);
      if (pass && slot !== undefined) {
        gl.uniform2f(pass.end, border, slot);
        gl.uniform4fv(pass.output, tile.values);
      } else {
        gl.uniform4fv(values, tile.values);
      }
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return program;
    },
  };
}
