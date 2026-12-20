import { directFaces } from "./scene-composition.js";
import type { Layer } from "./scene-layers.js";
import { resources } from "./scene-gl-resources.js";
import { shapeMasks } from "./scene-mask.js";
const batchSize = 32;
const vertex = `#version 300 es
uniform vec4 boxes[${batchSize}];
uniform vec4 slots[${batchSize}];
uniform vec2 extent;
out vec2 uv;
flat out vec4 box;
flat out vec4 slot;
void main(){
 vec2 p=vec2(gl_VertexID & 1, gl_VertexID >> 1);
 int i=gl_InstanceID;
 box=boxes[i];slot=slots[i];
 uv=p;
 gl_Position=vec4(((box.xy+p*box.zw)/extent*2.-1.)*vec2(1.,-1.),0.,1.);
}`;
const fragment = `#version 300 es
precision highp float;
uniform sampler2D bg;
uniform sampler2D optics;
uniform sampler2D silhouettes;
in vec2 uv;
flat in vec4 box;
flat in vec4 slot;
out vec4 color;
void main(){
 if(slot.w<0.0){color=texelFetch(bg,ivec2(gl_FragCoord.x,float(textureSize(bg,0).y)-gl_FragCoord.y),0);return;}
 float coverage;
 if(slot.z>=0.){
   coverage=texelFetch(silhouettes,ivec2(uv*box.zw)+ivec2(0,int(slot.z)),0).a;
 }else{
 vec2 d=abs((uv-0.5)*box.zw)-box.zw*0.5-slot.z;
 float edge=length(max(d,0.))+min(max(d.x,d.y),0.)+slot.z;
 coverage=clamp(.5-edge,0.,1.);
 }
 vec2 size=floor(box.zw/slot.w+.5);
 vec2 p=clamp(uv*size,vec2(.5),size-.5);
 vec2 tc=(slot.xy+vec2(p.x,-p.y))/vec2(textureSize(optics,0));
 color=textureLod(optics,tc,0.)*coverage;
}`;

// Keep the optical resolution independent of the device drawing buffer.
// The first instance covers the background, subsequent instances are lenses.
export function createCompositor(
  gl: WebGL2RenderingContext,
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  drawOptics: (tile: Layer, bound?: WebGLProgram) => WebGLProgram,
  background: WebGLTexture,
  cache: boolean,
) {
  const pool = resources(gl, canvas.ownerDocument);
  try {
    const w = canvas.width,
      h = canvas.height;
    const program = pool.program(vertex, fragment);
    // The atlas holds optics at lens density, not the full display density.
    const ratio = Math.min(1, 2 / devicePixelRatio);
    const atlasWidth = Math.ceil(w * ratio),
      atlasHeight = Math.ceil(h * ratio);
    const atlas = pool.texture(atlasWidth, atlasHeight);
    const fb = pool.target(atlas);
    const masks = cache ? shapeMasks(gl, pool, canvas.ownerDocument) : undefined;
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "optics"), 1);
    gl.uniform1i(gl.getUniformLocation(program, "silhouettes"), 2);
    gl.uniform2f(gl.getUniformLocation(program, "extent"), w, h);
    const boxes = gl.getUniformLocation(program, "boxes[0]"),
      slots = gl.getUniformLocation(program, "slots[0]");
    const b = new Float32Array(batchSize * 4),
      s = new Float32Array(b.length);
    return {
      dispose: pool.dispose,
      draw(tiles: Layer[], local: (layers: Layer[]) => void) {
        const plan = directFaces(canvas, root, tiles);
        if (!plan) return false;
        const { faces, menuRect } = plan;
        if (
          !faces.length ||
          faces.some(({ params: p }) => p.width > atlasWidth || p.height > atlasHeight)
        )
          return false;
        if (faces.length !== tiles.length) {
          const direct = new Set(faces);
          local(tiles.filter((t) => !direct.has(t)));
        }
        if (masks)
          masks.begin(
            new Set(
              faces.map(({ params: p }) => {
                const k = w / p.spanX;
                return [p.width * k, p.height * k, p.radius * k].join("/");
              }),
            ),
          );
        else {
          // All active sampler units need a complete texture, even for the
          // analytic branch on WebGL implementations that validate eagerly.
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, background);
        }
        // Reuse the same atlas when either its shelves or the uniform slots
        // fill up. Only the first batch may overwrite the background.
        b.set([0, 0, w, h]);
        s[3] = -1;
        let next = 0;
        while (next < faces.length) {
          const first = next;
          const start = first === 0 ? 1 : 0;
          let x = 0,
            y = atlasHeight,
            tall = 0,
            n = start;
          gl.activeTexture(gl.TEXTURE2);
          while (next < faces.length && n < batchSize) {
            const { params: p, element } = faces[next]!;
            if (x + p.width > atlasWidth) {
              x = 0;
              y -= tall;
              tall = 0;
            }
            if (p.height > y) break;
            const k = w / p.spanX;
            const r = p.radius * k;
            // The optical atlas stores whole texels. A scaled menu still
            // covers a fractional screen rectangle, with a continuously
            // varying radius. Avoid allocating a path for every transition frame.
            const lens = element.hasAttribute("data-material-lens");
            const rect =
              menuRect ??
              (lens || element.dataset["lensoSlot"] === "menu-trigger"
                ? element.getBoundingClientRect()
                : undefined);
            const scaled =
              rect &&
              ((lens && !element.parentElement?.hasAttribute("data-material-resting")) ||
                rect.width !== element.offsetWidth ||
                rect.height !== element.offsetHeight);
            const width = scaled ? rect.width * devicePixelRatio : p.width * k;
            const height = scaled ? rect.height * devicePixelRatio : p.height * k;
            b.set([p.originX * k, p.originY * k, width, height], n * 4);
            s.set([x, y, scaled ? -r : (masks?.get(width, height, r) ?? -r), k], n * 4);
            next++;
            n++;
            x += p.width;
            tall = Math.max(tall, p.height);
          }
          gl.activeTexture(gl.TEXTURE0);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
          gl.bindTexture(gl.TEXTURE_2D, background);
          let bound: WebGLProgram | undefined;
          for (let i = first; i < next; i++) {
            const t = faces[i]!;
            const at = (i - first + start) * 4;
            gl.viewport(s[at]!, s[at + 1]! - t.params.height, t.params.width, t.params.height);
            bound = drawOptics(t, bound);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, w, h);
          gl.useProgram(program);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, atlas);
          // gl_InstanceID only addresses this batch's populated vec4s.
          gl.uniform4fv(boxes, b, 0, n * 4);
          gl.uniform4fv(slots, s, 0, n * 4);
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
          gl.disable(gl.BLEND);
          gl.bindTexture(gl.TEXTURE_2D, null);
          gl.activeTexture(gl.TEXTURE0);
        }
        if (gl.getError() !== gl.NO_ERROR) throw Error("Glass composite failed");
        for (const t of faces) {
          if (t.output.style.visibility !== "hidden") t.output.style.visibility = "hidden";
          t.commit();
        }
        return true;
      },
    };
  } catch (error) {
    pool.dispose();
    throw error;
  }
}
