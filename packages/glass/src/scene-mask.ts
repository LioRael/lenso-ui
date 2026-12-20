import type { Resources } from "./scene-gl-resources.js";

// Integer physical coordinates let every instance reuse the same path coverage.
// Exhaustion uses analytic AA for this batch. Never evict another live slot.
export function shapeMasks(gl: WebGL2RenderingContext, pool: Resources, doc: Document) {
  const width = 1024,
    height = 512;
  const texture = pool.texture(width, height);
  const offsets = new Map<string, number>();
  let used = 0;
  return {
    begin(keys: Set<string>) {
      // Retire obsolete shapes only when the remaining capacity is exhausted.
      if (used === height && [...offsets.keys()].some((k) => !keys.has(k))) {
        offsets.clear();
        used = 0;
      }
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, texture);
    },
    get(w: number, h: number, r: number) {
      const key = [w, h, r].join("/");
      const row = offsets.get(key);
      if (row !== undefined) return row;
      if (w > width || h > height || r <= 0) return -r;
      if (used + h > height) {
        used = height;
        return -r;
      }
      const c = doc.createElement("canvas");
      c.width = w;
      c.height = h;
      const pen = c.getContext("2d");
      if (!pen) return -r;
      const arc = `a${r} ${r} 0 0 1`;
      pen.fill(
        new Path2D(
          `M${r} 0H${w - r}${arc} ${r} ${r}V${h - r}${arc} ${-r} ${r}H${r}${arc} ${-r} ${-r}V${r}${arc} ${r} ${-r}Z`,
        ),
      );
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, used, gl.RGBA, gl.UNSIGNED_BYTE, c);
      if (gl.getError() !== gl.NO_ERROR) throw Error("Glass mask upload");
      offsets.set(key, used);
      used += h;
      return used - h;
    },
  };
}
