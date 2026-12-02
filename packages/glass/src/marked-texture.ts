// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's shared drawing stage, direct media upload and cached scene texture.
import * as stylex from "@stylexjs/stylex";
import { glassStyles } from "@lenso/tokens/glass";
import { observeBackdrop, type BackdropReads, type BackdropChange } from "./backdrop-scheduler.js";
import { rimMask, visibleBox, watchCopy } from "./backdrop.js";
import { readLens } from "./refraction.js";
import { fragmentShader, vertexShader } from "./marked-texture-shader.js";
import { canSampleImage, captureMarkedDOM, placedImage } from "./marked-texture-source.js";

function createStage() {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [kind, code] of [
    [gl.VERTEX_SHADER, vertexShader],
    [gl.FRAGMENT_SHADER, fragmentShader],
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
  gl.useProgram(program);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = {
    size: uniform("size"),
    origin: uniform("origin"),
    span: uniform("span"),
    radius: uniform("radius"),
    turn: uniform("turn"),
    depth: uniform("depth"),
    bend: uniform("bend"),
    split: uniform("split"),
    zoom: uniform("zoom"),
    soft: uniform("soft"),
    finest: uniform("finest"),
    tone: uniform("tone"),
    rim: uniform("rim"),
  };
  const failed = new Set<() => void>();
  canvas.addEventListener("webglcontextlost", () => {
    shared = undefined;
    for (const fail of [...failed]) fail();
  });
  return { canvas, gl, uniforms, failed, maximum: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number };
}
let shared: ReturnType<typeof createStage>;
type Stage = NonNullable<typeof shared>;

interface Scene {
  listeners: Set<() => void>;
  decode?: { url: string; state: "pending" | "ready" | "failed" };
  texture: WebGLTexture;
  width: number;
  height: number;
  revision: number;
  key: string;
  batch?: WeakRef<BackdropReads>;
}
interface Tile {
  width: number;
  height: number;
  draw(): void;
  present(x: number): void;
}
const batches = new WeakMap<BackdropReads, Tile[]>();

// Draw adjacent lenses before copying out the first tile, so Safari can finish the
// shared WebGL surface once for the group. Bound each strip on large displays.
function queueTile(on: Stage, reads: BackdropReads, tile: Tile) {
  let tiles = batches.get(reads);
  if (tiles) {
    tiles.push(tile);
    return () => {};
  }
  tiles = [tile];
  batches.set(reads, tiles);
  return () => {
    batches.delete(reads);
    let begin = 0;
    while (begin < tiles.length) {
      let end = begin,
        width = 0,
        height = 0;
      while (end < tiles.length) {
        const next = tiles[end]!;
        const tall = Math.max(height, next.height);
        if (width && (width + next.width > on.maximum || (width + next.width) * tall > 8_388_608))
          break;
        width += next.width;
        height = tall;
        end++;
      }
      if (on.canvas.width < width || on.canvas.height < height) {
        on.canvas.width = width;
        on.canvas.height = height;
      }
      let x = 0;
      for (let i = begin; i < end; i++) {
        const part = tiles[i]!;
        on.gl.viewport(x, 0, part.width, part.height);
        part.draw();
        x += part.width;
      }
      x = 0;
      for (let i = begin; i < end; i++) {
        const part = tiles[i]!;
        part.present(x);
        x += part.width;
      }
      begin = end;
    }
  };
}
const scenes = new WeakMap<HTMLElement, Scene>();

// Safari can mark a replacement complete before its pixels can enter a texture.
function decoded(scene: Scene, image: HTMLImageElement) {
  const url = image.currentSrc || image.src;
  if (scene.decode?.url !== url) {
    const pending: NonNullable<Scene["decode"]> = { url, state: "pending" };
    scene.decode = pending;
    const settle = (state: "ready" | "failed") => {
      if (scene.decode !== pending) return;
      pending.state = state;
      for (const notify of scene.listeners) notify();
    };
    void image.decode().then(
      () => settle("ready"),
      () => settle("failed"),
    );
  }
  return scene.decode.state;
}

function upload(
  on: Stage,
  scene: Scene,
  source: HTMLElement,
  change: BackdropChange,
  reads: BackdropReads,
) {
  if (scene.batch?.deref() === reads) return true;
  const image = source instanceof HTMLImageElement;
  const box = reads.box(source);
  const density = Math.min(devicePixelRatio, 3);
  const key = image ? source.currentSrc : `${box.width}|${box.height}|${density}`;
  const dirty =
    !scene.revision ||
    scene.key !== key ||
    (!image && (change.styles || change.content || change.texts?.size || change.animated.size));
  if (dirty) {
    const width = image ? source.naturalWidth : Math.ceil(box.width * density);
    const height = image ? source.naturalHeight : Math.ceil(box.height * density);
    if (
      !width ||
      !height ||
      width > on.maximum ||
      height > on.maximum ||
      width * height > 8_388_608 ||
      (image && !source.complete)
    )
      return false;
    const pixels = image ? source : captureMarkedDOM(source, reads, density);
    if (!pixels) return false;
    const gl = on.gl;
    gl.bindTexture(gl.TEXTURE_2D, scene.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.getError() !== gl.NO_ERROR) {
      if (!image) return false;
      // Some WebKit image decoders expose a drawable image but reject a direct
      // texture upload. Rasterize just that source revision, once for every lens.
      const paper = document.createElement("canvas");
      paper.width = width;
      paper.height = height;
      const pen = paper.getContext("2d");
      if (!pen) return false;
      pen.drawImage(source, 0, 0, width, height);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paper);
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) return false;
    scene.width = width;
    scene.height = height;
    scene.key = key;
    scene.revision++;
  }
  scene.batch = new WeakRef(reads);
  return true;
}

function covers(box: DOMRect, lens: DOMRect) {
  return (
    box.left <= lens.left + 1 &&
    box.top <= lens.top + 1 &&
    box.right >= lens.right - 1 &&
    box.bottom >= lens.bottom - 1
  );
}

export function attachMarkedTexture(
  element: HTMLElement,
  source: HTMLElement,
  fallback: () => () => void,
) {
  const on = (shared ??= createStage());
  const canvas = document.createElement("canvas");
  const to = canvas.getContext("2d");
  if (!on || !to) return fallback();
  const { gl, uniforms: u } = on;
  const image = source instanceof HTMLImageElement;
  let scene = scenes.get(source);
  if (!scene) {
    const texture = gl.createTexture();
    if (!texture) return fallback();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    scene = { texture, listeners: new Set(), width: 0, height: 0, revision: 0, key: "" };
    scenes.set(source, scene);
  }
  const marked = scene;
  canvas.setAttribute("inert", "");
  canvas.setAttribute("aria-hidden", "true");
  canvas.setAttribute("data-glass-renderer", image ? "texture-image" : "texture-rim");
  canvas.className = stylex.props(glassStyles.textureOutput).className ?? "";
  let maskKey = "";
  let previous = "";
  let stopped = false;
  let stopFallback: (() => void) | undefined;
  const hide = () => {
    canvas.remove();
    element.removeAttribute("data-copy");
    previous = "";
  };
  const fail = () => {
    if (stopped) return;
    stop();
    stopFallback = fallback();
  };
  const sub = observeBackdrop({
    element,
    source,
    layer: canvas,
    prepare() {},
    read(change, reads) {
      const at = reads.box(element);
      const style = reads.style(element);
      const geo = readLens(element, style, reads.size(element));
      const visible = visibleBox(source, reads);
      if (
        !geo ||
        !covers(visible, at) ||
        element.matches(
          "[data-lenso-glass-opaque],[data-lenso-glass-fused],[data-lenso-fusion-moving]",
        )
      )
        return hide;
      const shape = geo.shape;
      if (!shape.appleMode) return fail;
      let box = reads.box(source);
      if (image && (!source.complete || !source.currentSrc)) return hide;
      if (image && (!source.naturalWidth || !canSampleImage(reads.style(source)))) return fail;
      if (image) {
        const state = decoded(marked, source);
        if (state === "pending") return hide;
        if (state === "failed") return fail;
        box = placedImage(source, reads.style(source), box);
      }
      if (!covers(box, at)) return hide;
      try {
        if (!upload(on, marked, source, change, reads)) return fail;
      } catch {
        return fail;
      } // Tainted media and failed GPU uploads keep the browser-rendered copy.
      const density = Math.min(devicePixelRatio, 2);
      const width = Math.round(at.width * density),
        height = Math.round(at.height * density);
      if (!width || !height) return hide;
      if (Math.max(width, height) > on.maximum || width * height > 8_388_608) return fail;
      const scale = Math.min(at.width / geo.width, at.height / geo.height) * density;
      const depth = shape.bezel ?? 0;
      const frost = parseFloat(style.getPropertyValue("--lg-blur")) || 0;
      const clarity = shape.materialProfile === "clear" ? 1 : shape.materialClarity;
      const alpha = style.getPropertyValue("--lenso-glass-face-opacity").trim() || "1";
      const originX = (at.x - box.x) * density,
        originY = (at.y - box.y) * density;
      const key = [
        marked.revision,
        originX,
        originY,
        width,
        height,
        box.width,
        box.height,
        scale,
        geo.radius,
        depth,
        shape.bend,
        shape.level,
        shape.zoom,
        shape.dispersion,
        shape.materialSize,
        clarity,
        shape.appleMode,
        frost,
        alpha,
      ].join("|");
      if (key === previous)
        return () => {
          if (!stopped && canvas.parentNode !== element) element.prepend(canvas);
        };
      return queueTile(on, reads, {
        width,
        height,
        draw() {
          gl.bindTexture(gl.TEXTURE_2D, marked.texture);
          gl.uniform2f(u.size, width, height);
          gl.uniform2f(u.origin, originX, originY);
          gl.uniform2f(u.span, box.width * density, box.height * density);
          gl.uniform1f(u.radius, geo.radius * scale);
          gl.uniform1f(
            u.turn,
            Math.min(Math.max(geo.radius, depth), Math.min(geo.width, geo.height) / 2) * scale,
          );
          gl.uniform1f(u.depth, depth * scale);
          gl.uniform1f(u.bend, 0.5 * (shape.bend ?? 2) * depth * scale * shape.level);
          gl.uniform1f(u.split, 0.2 * shape.dispersion);
          gl.uniform1f(u.zoom, shape.zoom);
          gl.uniform1f(u.soft, Math.log2(Math.max(1, 2.5 * frost * scale)));
          gl.uniform1f(
            u.finest,
            Math.log2(
              Math.max(
                marked.width / (box.width * density),
                marked.height / (box.height * density),
              ),
            ),
          );
          gl.uniform1i(u.rim, Number(!image));
          gl.uniform3f(u.tone, shape.materialSize, clarity, Number(shape.appleMode === "dark"));
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        },
        present(x) {
          if (stopped) return;
          if (canvas.parentNode !== element) element.prepend(canvas);
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;
          to.globalCompositeOperation = "copy";
          to.drawImage(on.canvas, x, on.canvas.height - height, width, height, 0, 0, width, height);
          const geometry = [geo.width, geo.height, geo.radius, depth].join("|");
          if (!image && maskKey !== geometry) {
            maskKey = geometry;
            canvas.style.maskImage = rimMask(geo.width, geo.height, geo.radius, depth);
          }
          if (canvas.style.opacity !== alpha) canvas.style.opacity = alpha;
          if (element.getAttribute("data-copy") !== (image ? "image" : "rim"))
            element.setAttribute("data-copy", image ? "image" : "rim");
          previous = key;
        },
      });
    },
  });
  marked.listeners.add(sub.invalidate);
  const unwatch = watchCopy(element, (visible) => {
    canvas.hidden = !visible;
    sub.visible(visible);
  });
  on.failed.add(fail);
  function stop() {
    if (stopped) return;
    stopped = true;
    unwatch();
    sub.stop();
    on!.failed.delete(fail);
    hide();
    marked.listeners.delete(sub.invalidate);
    if (!marked.listeners.size) {
      gl.deleteTexture(marked.texture);
      scenes.delete(source);
    }
  }
  return () => {
    stop();
    stopFallback?.();
  };
}
