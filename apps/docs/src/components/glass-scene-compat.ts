import { createGlassScene } from "@lenso/glass";

import type { Background } from "./glass-scene-background";

const vertex = `#version 300 es
out vec2 uv;
uniform bool screen;
void main() {
  uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
  gl_Position = vec4(uv * 2. - 1., 0., 1.);
  if (screen) gl_Position.y = -gl_Position.y;
}`;

const fragment = `#version 300 es
precision highp float;
in vec2 uv;
uniform float time;
uniform int mode;
uniform sampler2D photo;
out vec4 color;
void main() {
  if (mode == 2) {
    vec2 ratio = vec2(textureSize(photo, 0)) / vec2(360., 600.);
    vec2 crop = min(ratio.x, ratio.y) / ratio * .88;
    color = vec4(texture(photo, (uv - .5) * crop + .5 + vec2(.055 * sin(time), 0.)).rgb, 1.);
    return;
  }
  if (mode == 1) {
    vec3 bars[8] = vec3[8](vec3(.99,.49,.1),vec3(.99,.8,.21),vec3(.15,.75,.53),
      vec3(.09,.62,.98),vec3(.12,.15,.29),vec3(.51,.34,.94),vec3(.99,.27,.49),vec3(.99,.49,.1));
    color = vec4(bars[int(fract(uv.x + .18 * sin(time)) * 8.)], 1.);
    return;
  }
  float p = uv.x * 2.6 + uv.y * 1.1 + time * .42 + .62 * sin(uv.y * 6. + time);
  vec3 shade = .58 + .4 * cos(p * 2.4 + vec3(0.,2.,4.));
  color = vec4(shade * mix(.55, 1., smoothstep(.15,.95,fract(p * 1.6))), 1.);
}`;

// Only the background is drawn here. Glass owns the optical pass and presentation.
export function startCompatibilityBackground(canvas: HTMLCanvasElement, root: HTMLElement) {
  const scene = createGlassScene(canvas, root);
  if (!scene) return;
  const gl = canvas.getContext("webgl2")!;
  // The scene restores its own buffers. Only rebuild the producer resources
  // invalidated by context loss, keeping the existing glass subscriptions.
  let resources = prepareBackground(gl);
  if (!resources) {
    scene.dispose();
    return;
  }
  const lost = () => {
    resources = undefined;
  };
  canvas.addEventListener("webglcontextlost", lost);
  return {
    dispose() {
      canvas.removeEventListener("webglcontextlost", lost);
      resources?.dispose();
      scene.dispose();
    },
    draw(seconds: number, background: Background, photo: HTMLImageElement) {
      if (!resources && gl.isContextLost()) return false;
      const gpu = (resources ??= prepareBackground(gl));
      if (!gpu) return false;
      return scene.render(
        () => gpu.paint(seconds, background, photo, false),
        () => gpu.paint(seconds, background, photo, true),
      );
    },
  };
}

function prepareBackground(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  const texture = gl.createTexture();
  function dispose() {
    gl.deleteTexture(texture);
    gl.deleteProgram(program);
  }
  if (!program || !texture) return dispose();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return dispose();
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return dispose();
  const screen = gl.getUniformLocation(program, "screen");
  const time = gl.getUniformLocation(program, "time");
  const mode = gl.getUniformLocation(program, "mode");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  let loaded = false;
  return {
    dispose,
    paint(seconds: number, background: Background, photo: HTMLImageElement, onscreen: boolean) {
      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (background === "photo" && !loaded && photo.naturalWidth) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo);
        loaded = true;
      }
      gl.uniform1i(screen, onscreen ? 1 : 0);
      gl.uniform1f(time, seconds);
      gl.uniform1i(mode, background === "photo" && loaded ? 2 : background === "stripes" ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
