import type { Region } from "./scene-plan.js";

// Generate exactly the same 2:1 levels as the full texture. Odd dimensions
// change the filter footprint, so resume the driver pyramid at that level.
export function mipPatch(w: number, h: number, region: Region) {
  let block = 1;
  while (block < 32 && w % (block * 2) === 0 && h % (block * 2) === 0) block *= 2;
  if (block < 2) return;
  const left = Math.floor(region.left / block) * block;
  const top = Math.floor(region.top / block) * block;
  const width = Math.ceil(region.right / block) * block - left;
  const height = Math.ceil(region.bottom / block) * block - top;
  if (width * height > Math.min((w * h) / 3, 1048576)) return;
  return { left, top, width, height, levels: Math.log2(block) };
}

export function mipUpdater(gl: WebGL2RenderingContext) {
  let scratch: WebGLTexture | null = null,
    read: WebGLFramebuffer | null = null;
  let size = "";
  let disabled = false;
  const target = gl.TEXTURE_2D;
  return {
    release() {
      gl.deleteFramebuffer(read);
      gl.deleteTexture(scratch);
      read = scratch = null;
      size = "";
    },
    update(texture: WebGLTexture, w: number, h: number, region: Region) {
      const patch = !disabled && mipPatch(w, h, region);
      if (!patch) {
        gl.generateMipmap(target);
        return;
      }
      const { left, top, width, height, levels } = patch;
      const key = width + "x" + height + "/" + levels;
      try {
        read ??= gl.createFramebuffer();
        scratch ??= gl.createTexture();
        if (!read || !scratch) throw Error();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, texture, 0);
        gl.bindTexture(target, scratch);
        if (key !== size) {
          gl.texImage2D(target, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
          gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, levels);
          size = key;
        }
        gl.copyTexSubImage2D(target, 0, 0, 0, left, top, width, height);
        gl.generateMipmap(target);
        gl.bindTexture(target, texture);
        for (let i = 1; i <= levels; i++) {
          gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, scratch, i);
          gl.copyTexSubImage2D(target, i, left >> i, top >> i, 0, 0, width >> i, height >> i);
        }
        gl.texParameteri(target, gl.TEXTURE_BASE_LEVEL, levels);
        gl.generateMipmap(target);
      } catch {
        disabled = true;
      } finally {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindTexture(target, texture);
        gl.texParameteri(target, gl.TEXTURE_BASE_LEVEL, 0);
      }
      if (disabled || gl.getError() !== gl.NO_ERROR) {
        disabled = true;
        gl.generateMipmap(target);
        if (gl.getError() !== gl.NO_ERROR) throw Error("Glass mipmap update failed");
      }
    },
  };
}
