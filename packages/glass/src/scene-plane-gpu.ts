import type { Region } from "./scene-plan.js";
import { vertexShader } from "./marked-texture-shader.js";
import type { ScrollPlane } from "./scene-retention.js";

export interface PlaneDraw {
  base: object;
  background: () => HTMLCanvasElement | undefined;
  scroll: ScrollPlane;
  overlay?: { key: string; bounds: Region; paint: () => HTMLCanvasElement | undefined };
  patch?: Region;
}
const fragment = `#version 300 es
precision highp float;
uniform highp sampler2D paper,strip,ink;
uniform int offsetY;
uniform ivec4 area;
out vec4 result;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  vec4 a=texelFetch(paper,p,0);
  vec4 b=texelFetch(strip,ivec2(p.x,(p.y+offsetY)%textureSize(strip,0).y),0);
  result=b+(1.-b.a)*a;
  if(all(greaterThanEqual(p,area.xy))&&all(lessThan(p,area.zw))){
    vec4 c=texelFetch(ink,p-area.xy,0);
    result=c+(1.-c.a)*result;
  }
}`;

// A single bounded working set per stage. Texture unit 1 belongs to the
// fusion geometry, 2 to the cached field. No readback or feedback loops.
export function planeCompositor(gl: WebGL2RenderingContext, main: WebGLProgram) {
  let program: WebGLProgram | null = null,
    fbo: WebGLFramebuffer | null = null;
  const inputs: WebGLTexture[] = [];
  let base: object | undefined,
    scroll: ScrollPlane | undefined,
    offset = 0,
    overlay = "";
  let disabled = false;
  const target = gl.TEXTURE_2D;
  function release() {
    for (const t of inputs) gl.deleteTexture(t);
    inputs.length = 0;
    gl.deleteProgram(program);
    gl.deleteFramebuffer(fbo);
    program = fbo = null;
    base = scroll = undefined;
    overlay = "";
  }
  function create() {
    program = gl.createProgram();
    fbo = gl.createFramebuffer();
    if (!program || !fbo) throw Error();
    for (const [kind, code] of [
      [gl.VERTEX_SHADER, vertexShader],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(kind);
      if (!shader) throw Error();
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error();
    gl.useProgram(program);
    for (const name of ["paper", "strip", "ink"]) {
      const texture = gl.createTexture();
      if (!texture) throw Error();
      const unit = 3 + inputs.length;
      inputs.push(texture);
      gl.uniform1i(gl.getUniformLocation(program, name), unit);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(target, texture);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(target, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
  }
  function upload(slot: number, input?: HTMLCanvasElement) {
    if (!input) throw Error();
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.texImage2D(target, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, input);
  }
  return {
    release,
    draw(out: WebGLTexture, request: PlaneDraw, allocate: boolean) {
      if (disabled) return false;
      const { canvas, shift } = request.scroll;
      const { width, height } = canvas;
      try {
        if (!program) create();
        gl.useProgram(program);
        if (base !== request.base || scroll?.key !== request.scroll.key) {
          upload(3, request.background());
          base = request.base;
        }
        if (scroll !== request.scroll) {
          if (shift && scroll === request.scroll.previous?.deref()) {
            gl.activeTexture(gl.TEXTURE4);
            offset = (offset - shift + height) % height;
            const src = shift > 0 ? 0 : height + shift;
            const dest = (src + offset) % height;
            const span = Math.min(Math.abs(shift), height - dest);
            gl.pixelStorei(gl.UNPACK_SKIP_ROWS, src);
            gl.texSubImage2D(target, 0, 0, dest, width, span, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
            if (span < Math.abs(shift)) {
              gl.pixelStorei(gl.UNPACK_SKIP_ROWS, src + span);
              gl.texSubImage2D(
                target,
                0,
                0,
                0,
                width,
                Math.abs(shift) - span,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                canvas,
              );
            }
            gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
          } else {
            upload(4, canvas);
            offset = 0;
          }
          scroll = request.scroll;
        }
        const layer = request.overlay;
        if (layer && overlay !== layer.key) {
          upload(5, layer.paint());
          overlay = layer.key;
        }
        gl.uniform1i(gl.getUniformLocation(program!, "offsetY"), offset);
        const area = layer?.bounds;
        gl.uniform4i(
          gl.getUniformLocation(program!, "area"),
          area?.left ?? 0,
          area?.top ?? 0,
          area?.right ?? 0,
          area?.bottom ?? 0,
        );
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(target, out);
        if (allocate)
          gl.texImage2D(target, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, out, 0);
        gl.viewport(0, 0, width, height);
        const clip = request.patch;
        if (clip && !allocate) {
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(clip.left, clip.top, clip.right - clip.left, clip.bottom - clip.top);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, null, 0);
        if (gl.getError() !== gl.NO_ERROR) throw Error();
        return true;
      } catch {
        disabled = true;
        release();
        return false;
      } finally {
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.disable(gl.SCISSOR_TEST);
        gl.useProgram(main);
      }
    },
  };
}
