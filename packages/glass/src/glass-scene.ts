import { attachMarkedTexture } from "./marked-texture.js";
import { vertexShader } from "./marked-texture-shader.js";
import { createOptics } from "./scene-optics.js";
import type { Layer } from "./scene-layers.js";
import { isIOSCanvas, owners, ownershipChange, type OwnedStage } from "./scene-owner.js";
import { resources } from "./scene-gl-resources.js";
import { requiresLocalMenu } from "./scene-composition.js";
import { createCompositor } from "./scene-compositor.js";
import { maxPixels, reservePixels } from "./scene-plan.js";

export interface GlassScene {
  /** Paint an opaque frame synchronously into the bound framebuffer, with y=0 at the top. */
  render(
    paint: (gl: WebGL2RenderingContext, target: WebGLFramebuffer) => void,
    /** Optional equivalent opaque paint into the default framebuffer (bottom origin) when no lens samples it. */
    paintScreen?: (gl: WebGL2RenderingContext) => void,
  ): boolean;
  dispose(): void;
}
export interface GlassSceneOptions {
  /** Auto uses cached path coverage on iOS and analytic antialiasing elsewhere. */
  coverage?: "auto" | "path" | "analytic";
}
function reset(gl: WebGL2RenderingContext) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindVertexArray(null);
  gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  for (let i = 0; i < 3; i++) gl.bindSampler(i, null);
  gl.activeTexture(gl.TEXTURE0);
  gl.disable(gl.BLEND);
  gl.disable(gl.CULL_FACE);
  gl.disable(gl.SCISSOR_TEST);
  gl.disable(gl.DEPTH_TEST);
  gl.disable(gl.STENCIL_TEST);
  gl.disable(gl.RASTERIZER_DISCARD);
  gl.colorMask(true, true, true, true);
  gl.blendEquation(gl.FUNC_ADD);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
}

// The second menu starts at row height. Prefer a new shelf when it
// shortens the snapshot without growing the rounded allocation.
function stackMenuTiles(tiles: Layer[], height: number) {
  if (
    tiles.length !== 2 ||
    !tiles.every((t) => t.element.parentElement?.dataset["lensoSlot"] === "menu-surface")
  )
    return false;
  const a = tiles[0]!.params,
    b = tiles[1]!.params;
  const w = Math.max(a.width, b.width),
    h = a.height + b.height;
  const across = a.width + b.width,
    tall = Math.max(a.height, b.height);
  return (
    h <= height &&
    w * h < across * tall &&
    capacity(w) * capacity(h) <= capacity(across) * capacity(tall)
  );
}

const capacity = (size: number) => Math.ceil(size / 256) * 256;

// WebKit can synchronize with WebGL when copying into a resizing panel.
// Stage the occupied region in a reusable 2D canvas on iOS. Stacked panels
// share that transfer while keeping their own scroll and clipping layers.
function menuSnapshot(source: HTMLCanvasElement) {
  const reserve = reservePixels(source.ownerDocument);
  let context: CanvasRenderingContext2D | null | undefined;
  function release() {
    if (context) context.canvas.width = 0;
    context = undefined;
    reserve(0);
  }
  return {
    release,
    copy(width: number, height: number, pair: boolean) {
      if (context === null) return source;
      try {
        // Grow in chunks as the child expands. Budget before allocating.
        if (!context || width > context.canvas.width || height > context.canvas.height) {
          const w = pair ? capacity(width) : Math.max(context?.canvas.width ?? 0, capacity(width));
          const h = pair
            ? capacity(height)
            : Math.max(context?.canvas.height ?? 0, capacity(height));
          if (w * h > maxPixels || !reserve(w * h)) {
            release();
            return source;
          }
          context ??= source.ownerDocument.createElement("canvas").getContext("2d");
          if (!context) {
            reserve(0);
            return source;
          }
          // Shrink before expanding the other axis. A transient canvas
          // spanning both orientations would exceed the reserved area.
          if (context.canvas.height > h) context.canvas.height = h;
          if (context.canvas.width !== w) context.canvas.width = w;
          if (context.canvas.height !== h) context.canvas.height = h;
        } else {
          // Allocation and resize already clear the bitmap. Only a reused
          // snapshot can leave old pixels under translucent lens edges.
          context.clearRect(0, 0, width, height);
        }
        context.drawImage(source, 0, 0, width, height, 0, 0, width, height);
        if (!context.isContextLost?.()) return context.canvas;
      } catch {
        // A missing snapshot must not discard the original WebGL batch.
      }
      release();
      context = null;
      return source;
    },
  };
}

function makeBuffer(
  canvas: HTMLCanvasElement,
  root: HTMLElement,
  gl: WebGL2RenderingContext,
  cache: boolean,
) {
  const { width: w, height: h } = canvas;
  const pool = resources(gl, canvas.ownerDocument);
  try {
    const maximum = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      ...gl.getParameter(gl.MAX_VIEWPORT_DIMS),
    );
    if (w > maximum || h > maximum || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h)
      throw Error("Drawing buffer too large");
    const background = pool.texture(w, h, 1 + Math.floor(Math.log2(Math.max(w, h))));
    const target = pool.target(background);
    // Restore the scratch region with exact level-zero texels. A flipped
    // framebuffer blit can force a separate transfer on tiled GPUs.
    let restore: WebGLProgram | undefined;
    try {
      restore = pool.program(
        vertexShader,
        `#version 300 es
precision highp float;
uniform highp sampler2D image;
out vec4 color;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  color = texelFetch(image, ivec2(p.x, textureSize(image, 0).y - 1 - p.y), 0);
}`,
      );
    } catch {
      // Keep the original framebuffer transfer if the shader cannot link.
      gl.getError();
    }
    // The preserved drawing buffer can contain either the unmodified
    // background or a composite. Only the former permits a partial restore.
    let backgroundOnly = false;
    const snapshot = isIOSCanvas(canvas) ? menuSnapshot(canvas) : undefined;
    const copied = new Map<HTMLCanvasElement, Layer["values"]>();
    const layers = new Map<HTMLElement, Layer>();
    let live = true,
      ready = false,
      pending = false;
    let compositor: ReturnType<typeof createCompositor> | undefined;
    let localOnly = false;
    let needsMipmaps = false;
    let optics: ReturnType<typeof createOptics> | undefined;
    let screenOnly = false;
    function isTrigger(element: HTMLElement) {
      return element.dataset["lensoSlot"] === "menu-trigger";
    }
    function visible({ element, output }: Layer) {
      if (isTrigger(element)) return getComputedStyle(element).opacity !== "0";
      if (output.parentNode) return true;
      // Stacked menus register at full size while placement is still hidden.
      // Keep the layer in the motion batch so the first visible transform
      // remains synchronized with the parent and the producer.
      const surface = element.parentElement;
      return !(
        surface?.dataset["lensoSlot"] === "menu-surface" &&
        surface.style.getPropertyValue("--lg-menu-surface-opacity") === "0" &&
        getComputedStyle(element).opacity === "0"
      );
    }
    function needsTexture() {
      // A mounted panel always needs the texture. Avoid flushing trigger
      // styles before the motion callback writes this frame's transforms.
      for (const element of layers.keys()) if (!isTrigger(element)) return true;
      for (const element of layers.keys())
        if (getComputedStyle(element).opacity !== "0") return true;
      return false;
    }
    function show() {
      pending = false;
      if (screenOnly) return;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      // Local copies have already consumed the scratch pixels. The blit
      // replaces every pixel of the default buffer, so a tile renderer
      // need not load its old contents. Preserve the source framebuffer.
      gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, [gl.COLOR]);
      gl.blitFramebuffer(0, 0, w, h, 0, h, w, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    let right = 0,
      bottom = 0;
    // Geometry batches can reuse a sibling's committed output until either
    // its optical uniforms change or it needs to return from direct output.
    function needsCopy(t: Layer) {
      return copied.get(t.output) !== t.values || t.output.style.visibility === "hidden";
    }
    function local(tiles: Layer[], resizeAfterDraw = false) {
      if (!pending) tiles = tiles.filter(needsCopy);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, background);
      const vertical = snapshot && stackMenuTiles(tiles, h);
      // Reuse the visible buffer as scratch until this synchronous pass ends.
      for (let start = 0; start < tiles.length;) {
        let x = 0,
          y = h,
          row = 0,
          end = start;
        let bound: WebGLProgram | undefined;
        const positions = [];
        while (end < tiles.length) {
          const t = tiles[end]!,
            p = t.params;
          if (p.width > w || p.height > h) throw Error("Lens exceeds drawing buffer");
          if ((vertical && x > 0) || x + p.width > w) {
            x = 0;
            y -= row;
            row = 0;
          }
          if (p.height > y) break;
          gl.viewport(x, y - p.height, p.width, p.height);
          bound = optics!.draw(t, bound);
          positions.push({ t, x, top: h - y });
          row = Math.max(row, p.height);
          x += p.width;
          end++;
        }
        if (resizeAfterDraw) {
          // Submit the packed optics before resetting the output canvases.
          // drawImage still consumes this batch synchronously in the same frame.
          gl.flush();
          for (const { t } of positions) t.mount();
        }
        let source = canvas;
        if (
          snapshot &&
          positions.every(
            ({ t }) => t.element.parentElement?.dataset["lensoSlot"] === "menu-surface",
          )
        ) {
          let width = 0;
          for (const p of positions) width = Math.max(width, p.x + p.t.params.width);
          source = snapshot.copy(width, h - y + row, positions.length === 2);
        }
        for (const { t, x, top } of positions) {
          t.present(source, x, top);
          copied.set(t.output, t.values);
          right = Math.max(right, x + t.params.width);
          bottom = Math.max(bottom, top + t.params.height);
          if (t.output.style.visibility) t.output.style.visibility = "";
        }
        start = end;
      }
    }
    // IntersectionObserver callbacks can flush microtasks after each lens.
    // Do not read back a partial group while its other members are mounting.
    let frame = 0;
    function schedule() {
      if (frame || !live) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        present();
      });
    }
    function cancel() {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
    // A popup can write its transform after the producer callback. Book
    // behind the next transform, and only merge into a callback already
    // due in the current rendering update. Paused scenes stay synchronous.
    let tail = 0;
    let bookedAt: CSSNumberish | null = null;
    let resume: (() => void) | undefined;
    const timeline = canvas.ownerDocument.timeline;
    function book() {
      if (tail) return;
      bookedAt = timeline.currentTime;
      tail = requestAnimationFrame(() => {
        tail = 0;
        if (!resume) return;
        const schedule = resume;
        resume = undefined;
        schedule();
        // The last lens can disappear between the producer and this callback.
        queueMicrotask(showIfPending);
      });
    }
    function clearTail() {
      cancelAnimationFrame(tail);
      tail = 0;
      resume = undefined;
    }
    function showIfPending() {
      if (live && pending && !resume) show();
    }
    function downsample() {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, background);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    function present() {
      if (!live || !ready || gl.isContextLost() || w !== canvas.width || h !== canvas.height)
        return;
      // During a morph the trigger remains mounted for focus and the
      // return animation. Keep its subscription but skip invisible pixels.
      const tiles = Array.from(layers.values()).filter(visible);
      if (!tiles.length) {
        show();
        return;
      }
      try {
        // A lens can mount after the last screen paint, even while paused.
        // Preserve that frame before using the drawing buffer as scratch.
        if (screenOnly) {
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
          gl.blitFramebuffer(0, 0, w, h, 0, h, w, 0, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          if (gl.getError() !== gl.NO_ERROR) throw Error("Glass screen capture");
          screenOnly = false;
        }
        optics ??= createOptics(gl, canvas, background, pool);
        const updateMipmaps = needsMipmaps;
        // A warmed pass has no allocation checks between mip generation
        // and output. Avoid synchronous GPU round trips between those draws.
        const batch = optics.ready;
        if (updateMipmaps) {
          downsample();
          if (!batch && gl.getError() !== gl.NO_ERROR) throw Error("Glass background mipmaps");
          needsMipmaps = false;
        }
        right = bottom = 0;
        const useLocal = localOnly || requiresLocalMenu(canvas, root, tiles);
        // Composited layers need their mounted geometry for eligibility checks.
        // Geometry-only draws may reuse siblings without visiting their output.
        const resizeAfterDraw =
          useLocal &&
          pending &&
          tiles.some(
            ({ output, params }) =>
              output.width !== params.width || output.height !== params.height,
          );
        if (!resizeAfterDraw) for (const tile of tiles) tile.mount();
        try {
          // Only a known local batch can reuse its visible canvases. Direct
          // composition still samples every face, even on a paused frame.
          if (useLocal && !pending && backgroundOnly && !tiles.some(needsCopy)) return;
          optics.prepare(tiles);
          if (!useLocal) {
            compositor ??= createCompositor(gl, canvas, root, optics.draw, background, cache);
            if (compositor.draw(tiles, local)) {
              backgroundOnly = false;
              pending = false;
              return;
            }
          }
          local(tiles, resizeAfterDraw);
          if (gl.getError() !== gl.NO_ERROR) throw Error("Glass local output failed");
        } catch (error) {
          if (gl.isContextLost()) throw error;
          // Any operation in the batch may have failed. Recreate the mip
          // chain and overwrite every partial copy with full optics before
          // yielding to the browser. A second failure uses native paint.
          backgroundOnly = false;
          compositor?.dispose();
          compositor = undefined;
          localOnly = true;
          optics.disableScatter();
          reset(gl);
          copied.clear();
          if (updateMipmaps) downsample();
          local(tiles, resizeAfterDraw);
          if (gl.getError() !== gl.NO_ERROR) throw error;
        }
        if (!restore) {
          show();
        } else if (right || !backgroundOnly) {
          // Only the packed tiles were overwritten on a geometry-only edit.
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, background);
          if (!backgroundOnly) gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.COLOR]);
          gl.viewport(
            0,
            backgroundOnly ? h - bottom : 0,
            backgroundOnly ? right : w,
            backgroundOnly ? bottom : h,
          );
          gl.useProgram(restore);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
        backgroundOnly = true;
        pending = false;
      } catch {
        reset(gl);
        show();
        for (const t of tiles) t.fail();
      } finally {
        optics?.end();
      }
    }
    const unsupported = () => {
      throw Error("Owned backgrounds accept complete frames only");
    };
    const stage: OwnedStage = {
      foreground: root,
      attachTexture: attachMarkedTexture,
      backend: "webgl",
      maximum,
      failed: new Set(),
      allocate() {
        return {
          upload(input, width, height) {
            return input === canvas && width === w && height === h;
          },
          patch: unsupported,
          patchSource: unsupported,
          dispose() {
            compositor?.dispose();
            compositor = undefined;
            optics?.dispose();
            clearTail();
            snapshot?.release();
            copied.clear();
            layers.clear();
            cancel();
            if (live && ready) show();
          },
        };
      },
      bookPlacement: book,
      deferReads(schedule) {
        if (!pending || !tail || timeline.currentTime === bookedAt) return false;
        cancel();
        resume = schedule;
        return true;
      },
      compose(batch, dirty) {
        let changed = dirty;
        let panelChanged = false;
        for (const t of batch) {
          if (layers.get(t.element) !== t) {
            changed = true;
            if (t.element.hasAttribute("data-material-lens")) panelChanged = true;
          }
          layers.set(t.element, t);
        }
        // Producer frames are already batched by the backdrop scheduler. A
        // mount or a geometry-only edit can arrive in several separate batches.
        // A popup writes its transform after the producer rAF. Waiting
        // for the next frame leaves the background behind its rim.
        const movingPanel =
          dirty && batch.some((t) => t.element.hasAttribute("data-material-lens"));
        if (pending || movingPanel) {
          cancel();
          if (panelChanged) book();
          present();
        } else if (changed) schedule();
      },
      forget(element) {
        const tile = layers.get(element);
        if (!tile) return;
        layers.delete(element);
        copied.delete(tile.output);
        snapshot?.release();
        // Remove a flattened menu before the first native exit frame, even
        // if the producer is paused and the trigger still holds a lease.
        if (
          element.hasAttribute("data-material-lens") &&
          tile.output.style.visibility === "hidden" &&
          live &&
          ready &&
          !pending &&
          !gl.isContextLost() &&
          w === canvas.width &&
          h === canvas.height
        )
          show();
        schedule();
      },
    };
    return {
      w,
      h,
      stage,
      render(...[paint, paintScreen]: Parameters<GlassScene["render"]>) {
        const screen = paintScreen && !needsTexture() ? paintScreen : undefined;
        gl.useProgram(null);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, screen ? null : target);
        gl.viewport(0, 0, w, h);
        try {
          if (screen) screen(gl);
          else paint(gl, target);
        } finally {
          reset(gl);
        }
        if (!live || gl.isContextLost() || w !== canvas.width || h !== canvas.height) return false;
        if (gl.getError() !== gl.NO_ERROR) return false;
        copied.clear();
        backgroundOnly = false;
        screenOnly = !!screen;
        needsMipmaps = ready = pending = true;
        canvas.dispatchEvent(new Event("lenso-paint"));
        queueMicrotask(showIfPending);
        return true;
      },
      dispose() {
        live = false;
        clearTail();
        cancel();
        if (ready && !gl.isContextLost() && canvas.width === w && canvas.height === h) show();
        compositor?.dispose();
        compositor = undefined;
        optics?.dispose();
        snapshot?.release();
        pool.dispose();
        layers.clear();
      },
    };
  } catch (error) {
    pool.dispose();
    throw error;
  }
}

/** Opt into a single-owner opaque WebGL scene before mounting the glass controls. */
export function createGlassScene(
  canvas: HTMLCanvasElement,
  foreground: HTMLElement,
  options: GlassSceneOptions = {},
): GlassScene | undefined {
  if (
    navigator.gpu ||
    owners.has(canvas) ||
    canvas.ownerDocument !== foreground.ownerDocument ||
    canvas.dataset["lensoLayers"] === "ordered" ||
    canvas.dataset["lensoBackend"] === "webgpu" ||
    canvas.dataset["lensoBackdrop"] === "drawable" ||
    !canvas.width ||
    !canvas.height ||
    canvas.width * canvas.height > maxPixels
  )
    return;
  let gl: WebGL2RenderingContext | null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      stencil: false,
      depth: false,
      preserveDrawingBuffer: true,
    });
  } catch {
    // A transferred canvas can throw instead of returning null.
    return;
  }
  const attributes = gl?.getContextAttributes();
  if (
    !gl ||
    !attributes?.preserveDrawingBuffer ||
    !attributes.alpha ||
    attributes.antialias ||
    !attributes.premultipliedAlpha
  )
    return;
  const ios = isIOSCanvas(canvas);
  const cache = options.coverage === "path" || ((options.coverage ?? "auto") === "auto" && ios);
  const original = canvas.getAttribute("data-lenso-backdrop");
  let disposed = false,
    painting = false;
  let buffer: ReturnType<typeof makeBuffer> | undefined;
  function change() {
    if (disposed) owners.delete(canvas);
    else owners.set(canvas, buffer?.stage ?? null);
    canvas.dispatchEvent(new Event(ownershipChange));
  }
  function release() {
    buffer?.dispose();
    buffer = undefined;
  }
  function init() {
    release();
    try {
      buffer = makeBuffer(canvas, foreground, gl!, cache);
    } catch {
      reset(gl!);
    }
    change();
  }
  function lost(event: Event) {
    event.preventDefault();
    release();
    change();
  }
  try {
    buffer = makeBuffer(canvas, foreground, gl, cache);
  } catch {
    reset(gl);
    return;
  }
  canvas.dataset["lensoBackdrop"] = "frames";
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", init);
  change();
  return {
    render(paint, paintScreen) {
      if (disposed || painting || gl.isContextLost()) return false;
      if (buffer?.w !== canvas.width || buffer.h !== canvas.height) init();
      if (!buffer) return false;
      painting = true;
      try {
        return buffer.render(paint, paintScreen);
      } finally {
        painting = false;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", init);
      release();
      if (canvas.dataset["lensoBackdrop"] === "frames") {
        if (original === null) canvas.removeAttribute("data-lenso-backdrop");
        else canvas.setAttribute("data-lenso-backdrop", original);
      }
      change();
    },
  };
}
