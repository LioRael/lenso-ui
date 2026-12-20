import { maxPixels, reservePixels } from "./scene-plan.js";

// One lifetime per owned drawing buffer. Roll back partial initialization too.
export function resources(gl: WebGL2RenderingContext, doc: Document) {
  const release: Array<() => void> = [];
  return {
    dispose() {
      while (release.length) release.pop()!();
    },
    program(vertex: string, fragment: string, deferLinkCheck = false) {
      const program = gl.createProgram();
      if (!program) throw Error("Glass program unavailable");
      release.push(() => gl.deleteProgram(program));
      for (const [type, text] of [
        [gl.VERTEX_SHADER, vertex],
        [gl.FRAGMENT_SHADER, fragment],
      ] as const) {
        const shader = gl.createShader(type);
        if (!shader) throw Error("Glass shader unavailable");
        gl.shaderSource(shader, text);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
      }
      gl.linkProgram(program);
      if (!deferLinkCheck && !gl.getProgramParameter(program, gl.LINK_STATUS))
        throw Error("Glass shader link failed");
      return program;
    },
    texture(w: number, h: number, levels = 1, format: number = gl.RGBA8) {
      const reserve = reservePixels(doc);
      if (
        !w ||
        !h ||
        w * h > maxPixels ||
        !reserve(Math.ceil(w * h * (format === gl.RGBA16F ? 2 : 1) * (levels > 1 ? 4 / 3 : 1)))
      )
        throw Error("Glass texture budget");
      release.push(() => reserve(0));
      const handle = gl.createTexture();
      if (!handle) throw Error("Glass texture allocation");
      release.push(() => gl.deleteTexture(handle));
      const target = gl.TEXTURE_2D;
      gl.bindTexture(target, handle);
      gl.texStorage2D(target, levels, format, w, h);
      gl.texParameteri(
        target,
        gl.TEXTURE_MIN_FILTER,
        levels > 1 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR,
      );
      gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Glass texture initialization");
      return handle;
    },
    target(texture: WebGLTexture) {
      const fb = gl.createFramebuffer();
      if (!fb) throw Error("Glass framebuffer unavailable");
      release.push(() => gl.deleteFramebuffer(fb));
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error("Glass framebuffer incomplete");
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return fb;
    },
  };
}
export type Resources = ReturnType<typeof resources>;
