// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's shared drawing stage, direct media upload and cached scene texture.
import type { BackdropLayer } from "./scene-stack.js";
import * as stylex from "@stylexjs/stylex";
import { glassStyles } from "@lenso/tokens/glass";
import { observeBackdrop, type BackdropReads, type BackdropChange } from "./backdrop-scheduler.js";
import { cardPlane, lensMap, projectedCoverage, type Projection } from "./scene-projection.js";
import { orientedAxes } from "./scene-transform.js";
import { coversLens } from "./scene-coverage.js";
import { rimMask, samplingBox, watchCopy } from "./backdrop.js";
import { readLens } from "./refraction.js";
import { drawableChild } from "./scene-drawable.js";
import { colorDamage } from "./scene-hover.js";
import { sceneFusions } from "./scene-fusion.js";
import { layerOwner, localLayers, parentFrames, invalidateLayers } from "./automatic-backdrop.js";
import { alignCanvasPoll, hasCanvasPoll, watchFrames } from "./scene-frames.js";
import {
  sceneDiffusion,
  mergeDamage,
  uniforms,
  sameLens,
  fitDensity,
  maxPixels,
  reservePixels,
  intersects,
  footprint,
  type Region,
  type Stage,
  type SceneTexture,
  type LensSample,
} from "./scene-plan.js";
import { controlState, type LiveControl } from "./scene-controls.js";
import { retainedLayers, type Retained } from "./scene-retention.js";
import { captureMarkedDOM, type SceneInput } from "./marked-texture-source.js";
import { svgAnimationValue } from "./scene-svg.js";
import { mediaSize, placedImage, canSampleImage } from "./scene-media.js";

import { renderLayers, type Layer } from "./scene-layers.js";
import { sharedSurface, minGroup } from "./scene-surface.js";
import { outputContext, owners, ownershipChange, type OwnedStage } from "./scene-owner.js";
// A chart shared by many lenses needs only one geometry/style read per
// animation per scheduler frame, even while its timeline is paused.
const animationSamples = new WeakMap<
  SVGAnimationElement,
  { time: number; value: string | undefined }
>();
type Target = Stage | OwnedStage;
interface Scene {
  retained?: Retained;
  cacheable?: boolean;
  pages?: Map<string, { texture: SceneTexture; cost: number }>;
  pageCost?: number;
  blocked?: WeakRef<Element>;
  group?: { tiles: Layer[]; surface: ReturnType<typeof sharedSurface> };
  listeners: Set<() => void>;
  decode?: { url: string; state: "pending" | "ready" | "failed" };
  texture: SceneTexture;
  resized?: HTMLCanvasElement;
  active: Set<HTMLElement>;
  reserve: (pixels: number) => boolean;
  damage?: Region;
  colors?: WeakMap<Element, string>;
  deferredColor?: Set<Element>;
  pending: boolean;
  frame: number;
  stopFrames?: () => void;
  width: number;
  height: number;
  revision: number;
  key: string;
  viewport?: string;
  batch?: WeakRef<BackdropReads>;
}
const batches = new WeakMap<BackdropReads, Map<SceneTexture, { tiles: Layer[]; dirty: Layer[] }>>();

function ungroup(scene: Scene) {
  scene.group?.surface?.dispose();
  scene.group = undefined;
}

// Draw adjacent lenses before copying out the first tile, so Safari can finish the
// shared WebGL surface once for the group. Bound each strip on large displays.
const localStrips = new WeakMap<BackdropReads, Map<Stage, Layer[]>>();
function queueTile(
  on: Target,
  reads: BackdropReads,
  source: HTMLElement,
  tile: Layer,
  scene: Scene,
  redraw = true,
) {
  // Independent DOM crops share a stage but own different textures. Batch
  // their viewports before the first GPU-to-DOM copy. Keep ordered,
  // shared-media and externally presented scenes on their own commit path.
  if (
    !("compose" in on) &&
    !scene.group &&
    !scene.active.size &&
    source.dataset["lensoLayers"] !== "ordered" &&
    !source.matches("canvas,video,img")
  ) {
    if (!redraw) return () => {};
    let groups = localStrips.get(reads);
    if (!groups) localStrips.set(reads, (groups = new Map()));
    const waiting = groups.get(on);
    if (waiting) {
      waiting.push(tile);
      return () => {};
    }
    const strip = [tile];
    groups.set(on, strip);
    return () => {
      groups.delete(on);
      try {
        renderLayers(on, strip, source);
      } catch {
        for (const entry of strip) entry.fail();
      }
    };
  }
  let stages = batches.get(reads);
  if (!stages) batches.set(reads, (stages = new Map()));
  const pending = stages.get(tile.texture);
  if (pending) {
    pending.tiles.push(tile);
    if (redraw) pending.dirty.push(tile);
    return () => {};
  }
  const tiles = [tile];
  const batch = { tiles, dirty: redraw ? [tile] : [] };
  stages.set(tile.texture, batch);
  return () => {
    stages.delete(tile.texture);
    if ("compose" in on) {
      try {
        on.compose(tiles, batch.dirty.length > 0);
      } catch {
        for (const fail of [...on.failed]) fail();
      }
      return;
    }
    const ordered = source.dataset["lensoLayers"] === "ordered";
    const complete =
      !ordered &&
      !tiles.some((t) => t.params.axes) &&
      tiles.length >= minGroup &&
      tiles.length === scene.active.size;
    if (!complete) ungroup(scene);
    const current = scene.group;
    // On the first frame the local outputs must be mounted and sized before
    // we can inspect stacking and clipping. Later frames may bypass them.
    const mounted =
      current &&
      complete &&
      tiles.every(
        (t) =>
          t.output.parentElement === t.element &&
          t.output.width === t.params.width &&
          t.output.height === t.params.height &&
          t.output.style.opacity === t.alpha,
      );
    const plan = () => {
      try {
        const unchanged =
          current &&
          tiles.length === current.tiles.length &&
          tiles.every(
            (t, i) =>
              t === current.tiles[i] ||
              (t.output === current.tiles[i]!.output && current.surface?.outside(t, reads)),
          );
        const surface = unchanged
          ? current.surface
          : sharedSurface(tiles, on.maximum, current?.surface);
        if (!surface) ungroup(scene);
        scene.group = { tiles, surface };
        return surface;
      } catch {
        ungroup(scene);
        return;
      }
    };
    let surface = mounted ? plan() : undefined;
    try {
      if (surface && batch.dirty.length === tiles.length && surface.direct(on, tiles)) return;
      // Damage-only updates and ordered layers use local outputs.
      // Materialize the previous frame before any partial overwrite.
      if (batch.dirty.length || !mounted) scene.group?.surface?.restore();
      if (ordered) renderLayers(on, tiles, source);
      else if (batch.dirty.length) renderLayers(on, batch.dirty, source);
    } catch {
      for (const tile of tiles) tile.fail();
      return;
    }
    if (!complete) return;
    if (!mounted) surface = plan();
    try {
      if (
        surface &&
        (surface !== current?.surface || batch.dirty.some((t) => surface.includes(t.output)))
      )
        surface.paint();
    } catch {
      ungroup(scene);
    }
  };
}
const scenes = new WeakMap<Target, WeakMap<HTMLElement, Scene>>();
// Keep the composited texture separate from the producer's raw texture
// and from the same media over another card.
const mediaScenes = new WeakMap<HTMLElement, typeof scenes>();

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

// Downsample an oversized DOM plane before allocating the backing store.
function paintDensity(box: DOMRect, maximum: number) {
  return fitDensity(box, Math.min(devicePixelRatio, 3), maximum);
}
// Composite DOM textures already belong to one lens. On long pages keep
// a block-aligned window around every tap in its optical footprint. Retain
// the full CSS box for backgrounds, object positioning and border geometry.
interface WindowTile {
  left: number;
  top: number;
  width: number;
  height: number;
  density: number;
}
function captureWindow(box: DOMRect, params: LensSample, density: number, previous?: WindowTile) {
  const block = 256;
  if (box.width <= 4 * block && box.height <= 4 * block) return box;
  const native = Math.min(devicePixelRatio, 3);
  const fullWidth = Math.ceil(box.width * native),
    fullHeight = Math.ceil(box.height * native);
  const { read } = footprint(
    { ...params, finest: Math.log2(native / density) },
    fullWidth,
    fullHeight,
    true,
  );
  const left = Math.max(0, Math.floor((read.left / native - 64) / block) * block);
  const top = Math.max(0, Math.floor((read.top / native - 64) / block) * block);
  const right = Math.min(box.width, Math.ceil((read.right / native + 64) / block) * block);
  const bottom = Math.min(box.height, Math.ceil((read.bottom / native + 64) / block) * block);
  // A moving read window may still fit in the resident block after a
  // direction change. Preserve the mip grid and its native texture density.
  if (
    previous &&
    previous.density === native &&
    previous.left <= left &&
    previous.top <= top &&
    previous.left + previous.width >= right &&
    previous.top + previous.height >= bottom &&
    previous.left + previous.width <= box.width &&
    previous.top + previous.height <= box.height
  )
    return new DOMRect(
      box.x + previous.left,
      box.y + previous.top,
      previous.width,
      previous.height,
    );
  // Keep the first screen resident through the first scroll. Expand only at
  // native density, within the existing texture budget and away from edges.
  if (
    top === 0 &&
    bottom < 1024 &&
    box.height >= 1024 &&
    (right - left) * 1024 * native * native <= 4194304 &&
    1024 * native <= 4096
  )
    return new DOMRect(box.x + left, box.y, right - left, 1024);
  if (!left && !top && right === box.width && bottom === box.height) return box;
  return new DOMRect(box.x + left, box.y + top, right - left, bottom - top);
}

function forgetPages(scene: Scene) {
  if (!scene.pages?.size) return;
  for (const page of scene.pages.values()) page.texture.dispose();
  scene.pages.clear();
  scene.pageCost = 0;
  scene.reserve(Math.ceil((scene.width * scene.height * 4) / 3));
}

// A crop belongs to one ordered scene. Only keep complete, static generations.
// The active texture is never evicted. The allocation budget takes precedence.
function pageTurn(scene: Scene, on: Stage, key: string, width: number, height: number) {
  const pages = (scene.pages ??= new Map());
  const hit = pages.get(key);
  const old = Math.ceil((scene.width * scene.height * 4) / 3);
  const cost = Math.ceil((width * height * 4) / 3);
  let total = (scene.pageCost ?? 0) - (hit?.cost ?? 0);
  if (hit) pages.delete(key);
  while (pages.size && (pages.size >= 3 || total + old > 4194304)) {
    const id = pages.keys().next().value!;
    const first = pages.get(id)!;
    first.texture.dispose();
    total -= first.cost;
    pages.delete(id);
  }
  scene.pageCost = total;
  if (!hit && (old + total > 4194304 || !scene.reserve(cost + total + old))) {
    forgetPages(scene);
    return false;
  }
  const replacement = hit?.texture ?? on.allocate();
  if (!replacement) {
    forgetPages(scene);
    return false;
  }
  pages.set(scene.key, { texture: scene.texture, cost: old });
  scene.pageCost = total + old;
  scene.texture = replacement;
  scene.colors = undefined;
  if (!hit) {
    scene.cacheable = false;
    scene.key = "";
    return false;
  }
  scene.key = key;
  scene.width = width;
  scene.height = height;
  scene.damage = undefined;
  scene.pending = false;
  scene.revision++;
  return true;
}
function upload(
  on: Target,
  scene: Scene,
  source: HTMLElement,
  width: number,
  height: number,
  change: BackdropChange,
  reads: BackdropReads,
  automatic: boolean,
  layers?: BackdropLayer[],
  track?: (media: SceneInput) => void,
  windowBox?: DOMRect,
  plane?: Projection,
  sample?: LensSample,
) {
  if (scene.batch?.deref() === reads) return true;
  const image = source instanceof HTMLImageElement;
  const media = image || source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement;
  const box = plane?.box ?? reads.box(source);
  const density = paintDensity(windowBox ?? box, on.maximum);
  const background = !media && automatic ? reads.style(source) : undefined;
  const local = background?.backgroundAttachment.includes("local");
  // Nested fixed layers depend on the source position even when the lens
  // and every descendant have exactly the same relative coordinates.
  const viewport = () =>
    [
      box.x,
      box.y,
      source.ownerDocument.documentElement.clientWidth,
      source.ownerDocument.documentElement.clientHeight,
    ].join("|");
  const frame = background && !plane ? orientedAxes(source, reads) : undefined;
  const key = image
    ? [source.currentSrc, width, height].join("|")
    : media
      ? [scene.frame, width, height, source.dataset["lensoLayers"]].join("|")
      : [
          layers ? plane?.map.toString() : Boolean(plane),
          box.width,
          box.height,
          windowBox ? windowBox.x - box.x : 0,
          windowBox ? windowBox.y - box.y : 0,
          width,
          height,
          density,
          frame?.a,
          frame?.b,
          frame?.c,
          frame?.d,
          background && reads.size(source).width,
          background && reads.size(source).height,
          background?.backgroundColor,
          background?.backgroundImage,
          background?.backgroundSize,
          background?.backgroundPosition,
          background?.backgroundRepeat,
          background?.backgroundBlendMode,
          background?.backgroundOrigin,
          background?.backgroundClip,
          background?.backgroundAttachment,
          local
            ? [
                source.scrollLeft,
                source.scrollTop,
                source.scrollWidth,
                source.scrollHeight,
                source.clientWidth,
                source.clientHeight,
                background?.direction,
              ].join(",")
            : "",
          background?.padding,
          background?.borderWidth,
          background?.borderStyle,
          background?.borderColor,
          background?.borderImageSource,
          background?.borderImageSlice,
          background?.borderImageWidth,
          background?.borderImageOutset,
          background?.borderImageRepeat,
          background?.boxShadow,
          background?.borderRadius,
        ].join("|");
  const deferred = scene.deferredColor;
  const dirty =
    deferred ||
    !scene.revision ||
    source.dataset["lensoLayers"] === "ordered" ||
    scene.key !== key ||
    (scene.viewport !== undefined && scene.viewport !== viewport()) ||
    (!media &&
      (!background || layers) &&
      (change.styles || change.content || change.texts?.size || change.animated.size));
  if (dirty) {
    let reusable =
      !!windowBox &&
      !media &&
      !plane &&
      !("compose" in on) &&
      source.dataset["lensoLayers"] !== "ordered";
    scene.deferredColor = undefined;
    const valid =
      !deferred &&
      reusable &&
      scene.cacheable &&
      scene.key &&
      !scene.pending &&
      !scene.viewport &&
      !change.styles &&
      !change.content &&
      !change.texts?.size &&
      !change.animated.size;
    if (
      reusable &&
      scene.cacheable &&
      windowBox &&
      scene.key === key &&
      !scene.pending &&
      (change.colors || (!change.styles && deferred)) &&
      !change.content &&
      !change.texts?.size &&
      !change.animated.size
    ) {
      // A pointer can leave a link again before the scrolling lens ever
      // samples it. Compare with the resident page, not the last event.
      // Never mutate the scheduler's set, shared by other page crops.
      const nodes = deferred ?? new Set<Element>();
      if (change.colors) for (const node of change.colors) nodes.add(node);
      if (scene.colors) {
        for (const node of nodes)
          if (scene.colors.get(node) === reads.style(node).color) nodes.delete(node);
        if (!nodes.size) {
          scene.batch = new WeakRef(reads);
          return true;
        }
      }
      const damage = colorDamage(nodes, windowBox, density, reads);
      if (damage) {
        // The rest of the page and its media subscriptions remain resident.
        forgetPages(scene);
        if (damage.right <= damage.left || damage.bottom <= damage.top) {
          scene.batch = new WeakRef(reads);
          return true;
        }
        // A single reader may scroll past a hover without ever sampling it.
        // Keep page-local damage until a tap (including the dispersion halo)
        // reaches it. A page turn or unrelated style edit discards the page.
        if (
          sample &&
          scene.listeners.size === 1 &&
          !intersects(damage, footprint(sample, width, height, true).read)
        ) {
          scene.deferredColor = nodes;
          scene.batch = new WeakRef(reads);
          return true;
        }
        let stable = true;
        const crop = new DOMRect(
          windowBox.x + damage.left / density,
          windowBox.y + damage.top / density,
          (damage.right - damage.left) / density,
          (damage.bottom - damage.top) / density,
        );
        const pixels = captureMarkedDOM(
          source,
          reads,
          density,
          automatic,
          layers,
          () => {
            scene.key = "";
            for (const notify of scene.listeners) notify();
          },
          () => {
            stable = false;
          },
          crop,
          () => {
            stable = false;
          },
        );
        if (
          pixels &&
          stable &&
          pixels.width === damage.right - damage.left &&
          pixels.height === damage.bottom - damage.top
        ) {
          scene.texture.patch(pixels, damage.left, damage.top);
          for (const node of nodes) scene.colors?.set(node, reads.style(node).color);
          scene.damage = damage;
          scene.revision++;
          scene.batch = new WeakRef(reads);
          return true;
        }
      }
    }
    if (!valid) forgetPages(scene);
    else if (!("compose" in on) && pageTurn(scene, on, key, width, height)) {
      scene.batch = new WeakRef(reads);
      return true;
    }
    scene.cacheable = false;
    const intrinsic = media ? mediaSize(source) : undefined;
    const resize = intrinsic && (intrinsic[0] !== width || intrinsic[1] !== height);
    if (
      !width ||
      !height ||
      width > on.maximum ||
      height > on.maximum ||
      width * height > maxPixels ||
      (!("compose" in on) &&
        !scene.reserve(
          Math.ceil((width * height * (resize ? 7 : 4)) / 3) + (scene.pageCost ?? 0),
        )) ||
      (image && !source.complete)
    )
      return false;
    // A nested optical face has no direct stacking order in this layer.
    // After an observed rejection, recheck the blocker before replaying all
    // earlier text and filters. A different stack or clip may make it legal.
    const blocker = scene.blocked?.deref();
    if (
      blocker &&
      layers &&
      !plane &&
      !change.content &&
      !change.animated.size &&
      blocker.parentElement &&
      layers.includes(blocker.parentElement) &&
      blocker.matches('[data-lenso-glass-surface],[data-glass="true"]')
    ) {
      const parent = reads.style(blocker.parentElement),
        child = reads.style(blocker);
      const clip = windowBox ?? box;
      const at = reads.box(blocker);
      if (
        !blocker.parentElement.shadowRoot &&
        child.display !== "none" &&
        child.opacity !== "0" &&
        parent.display !== "none" &&
        parent.opacity !== "0" &&
        at.left < clip.right &&
        at.top < clip.bottom &&
        at.bottom > clip.top &&
        at.right > clip.left
      )
        return false;
    }
    scene.blocked = undefined;
    let fixed = false;
    const plan =
      layers &&
      automatic &&
      !media &&
      !plane &&
      !windowBox &&
      !("compose" in on) &&
      source.dataset["lensoLayers"] !== "ordered"
        ? retainedLayers(
            source,
            layers,
            reads,
            change,
            density,
            scene.key === key ? scene.retained : undefined,
            (node, rect, region) =>
              captureMarkedDOM(
                node,
                reads,
                density,
                false,
                undefined,
                undefined,
                undefined,
                rect,
                undefined,
                undefined,
                region,
              ),
          )
        : undefined;
    if (plan?.unchanged) {
      scene.retained = plan.state;
      scene.batch = new WeakRef(reads);
      return true;
    }
    scene.retained = undefined;
    if (plan?.scroll && layers && scene.texture.composite) {
      const b = plan.overlayBounds;
      const overlay = b
        ? {
            key: JSON.stringify([
              density,
              plan.state.entries.slice(1).map((entry) => [entry.key, entry.value]),
            ]),
            bounds: b,
            paint: () =>
              captureMarkedDOM(
                source,
                reads,
                density,
                false,
                layers.slice(1),
                undefined,
                undefined,
                new DOMRect(
                  box.x + b.left / density,
                  box.y + b.top / density,
                  (b.right - b.left) / density,
                  (b.bottom - b.top) / density,
                ),
              ),
          }
        : undefined;
      if (
        scene.texture.composite({
          scroll: plan.scroll,
          base: plan.paper,
          background: () => captureMarkedDOM(source, reads, density, true),
          overlay,
          patch: plan.region.patch,
        })
      ) {
        scene.retained = plan.state;
        scene.damage = plan.region.patch;
        scene.width = width;
        scene.height = height;
        scene.key = key;
        scene.pending = false;
        scene.viewport = undefined;
        scene.revision++;
        scene.batch = new WeakRef(reads);
        return true;
      }
    }
    const colors = reusable ? new WeakMap<Element, string>() : undefined;
    let pixels = media
      ? source
      : captureMarkedDOM(
          source,
          reads,
          density,
          automatic,
          layers,
          () => {
            scene.key = "";
            for (const notify of scene.listeners) notify();
          },
          (media) => {
            reusable = false;
            track?.(media);
          },
          windowBox,
          () => {
            fixed = true;
          },
          plane,
          plan?.region ?? (colors ? { colors } : undefined),
          (node) => {
            scene.blocked = new WeakRef(node);
          },
        );
    if (!pixels) {
      scene.key = "";
      return false;
    }
    // Direct uploads use intrinsic dimensions even if the target is smaller.
    // Resample once per producer frame, shared across all its lenses.
    if (media && resize) {
      const resized = (scene.resized ??= source.ownerDocument.createElement("canvas"));
      if (resized.width !== width) resized.width = width;
      if (resized.height !== height) resized.height = height;
      const pen = resized.getContext("2d");
      if (!pen) return false;
      pen.globalCompositeOperation = "copy";
      pen.drawImage(source, 0, 0, width, height);
      pixels = resized;
      scene.damage = undefined;
    } else if (scene.resized) {
      scene.resized.width = 0;
      scene.resized = undefined;
    }
    const damage = plan?.region.patch ?? scene.damage;
    if (plan?.region.patch && pixels instanceof HTMLCanvasElement) {
      scene.texture.patchSource(pixels, plan.region.patch);
      scene.damage = plan.region.patch;
    } else if (
      damage &&
      !("compose" in on) &&
      source instanceof HTMLCanvasElement &&
      scene.width === width &&
      scene.height === height &&
      source.dataset["lensoLayers"] !== "ordered"
    ) {
      scene.texture.patchSource(source, damage);
    } else {
      scene.damage = undefined;
      if (!scene.texture.upload(pixels, width, height)) {
        if (!image) return false;
        const paper = source.ownerDocument.createElement("canvas");
        paper.width = width;
        paper.height = height;
        const pen = paper.getContext("2d");
        if (!pen) return false;
        pen.drawImage(source, 0, 0, width, height);
        if (!scene.texture.upload(paper, width, height)) return false;
      }
    }
    scene.retained = plan?.state;
    scene.pending = false;
    scene.width = width;
    scene.height = height;
    scene.key = key;
    scene.viewport = fixed ? viewport() : undefined;
    scene.cacheable = reusable && !fixed;
    scene.colors = scene.cacheable ? colors : undefined;
    if (!scene.cacheable) forgetPages(scene);
    scene.revision++;
  }
  scene.batch = new WeakRef(reads);
  return true;
}

function sameBox(a: DOMRect, b: DOMRect) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function attachMarkedTexture(
  element: HTMLElement,
  source: HTMLElement,
  fallback: () => () => void,
  automatic: boolean,
) {
  if (!(source instanceof HTMLCanvasElement)) return attach();
  let release: (() => void) | undefined;
  function update() {
    release?.();
    if (source.dataset["lensoBackdrop"] === "live") {
      release = fallback();
      return;
    }
    const owner = owners.get(source);
    release =
      owner === undefined
        ? attach()
        : owner
          ? attachStage(element, source, fallback, owner, false)
          : fallback();
  }
  source.addEventListener(ownershipChange, update);
  update();
  return () => {
    source.removeEventListener(ownershipChange, update);
    release?.();
  };
  function attach() {
    const doc = element.ownerDocument;
    // Keep the compatibility stage and GLSL out of the default WebGPU graph.
    // The lens may unmount or change source while this chunk is in flight.
    const gl = () => {
      let cancelled = false;
      let detach: (() => void) | undefined;
      void import("./scene-webgl.js")
        .then(({ webGLStage }) => {
          if (!cancelled)
            detach = attachStage(element, source, fallback, webGLStage(doc), automatic);
        })
        .catch(() => {
          if (!cancelled) detach = fallback();
        });
      return () => {
        cancelled = true;
        detach?.();
      };
    };
    if (!navigator.gpu) return gl();
    // A lost device must not start another graphics API in this document.
    // Reacquire once on a fresh device, then retain the native material.
    function web(attempt: number): () => void {
      let disposed = false;
      let release: (() => void) | undefined;
      let detach: (() => void) | undefined;
      const retry = () => {
        release?.();
        release = undefined;
        return attempt === 0 ? web(1) : fallback();
      };
      void import("./scene-webgpu.js")
        .then(async ({ acquireWebGPU }) => {
          if (disposed) return;
          const lease = acquireWebGPU(doc);
          release = lease.release;
          const stage = await lease.stage;
          if (!disposed) detach = attachStage(element, source, retry, stage, automatic);
        })
        .catch(() => {
          if (!disposed) {
            release?.();
            release = undefined;
            detach = fallback();
          }
        });
      return () => {
        disposed = true;
        detach?.();
        release?.();
      };
    }
    return web(0);
  }
}
function attachStage(
  element: HTMLElement,
  source: HTMLElement,
  fallback: () => () => void,
  on: Target | undefined,
  automatic: boolean,
) {
  if (!on) return fallback();
  const canvas = element.ownerDocument.createElement("canvas");
  // Native editors never paint child canvases. Keep their DOM and value
  // untouched and publish the same tile beneath the text and selection.
  const editor = element.matches("input,textarea");
  const owned = "compose" in on;
  const menu = owned && element.parentElement?.dataset["lensoSlot"] === "menu-surface";
  const to = outputContext(canvas, menu);
  if (!to) return fallback();
  const image = source instanceof HTMLImageElement;
  const moving = source instanceof HTMLCanvasElement || source instanceof HTMLVideoElement;
  const media = image || moving;
  const full =
    media ||
    automatic ||
    sceneFusions.has(element) ||
    !element.hasAttribute("data-lenso-live-glass");
  const composite = automatic ? layerOwner(element) : undefined;
  const layer = composite !== element ? composite : undefined;
  let registry = scenes;
  if (layer) {
    registry = mediaScenes.get(source) ?? new WeakMap();
    mediaScenes.set(source, registry);
  }
  let pool = registry.get(on);
  if (!pool) registry.set(on, (pool = new WeakMap()));
  const owner = composite ?? (!automatic && !media ? element : source);
  let scene = pool.get(owner);
  if (!scene) {
    const texture = on.allocate();
    if (!texture) return fallback();
    scene = {
      texture,
      listeners: new Set(),
      active: new Set(),
      reserve: reservePixels(source.ownerDocument),
      pending: false,
      frame: 0,
      width: 0,
      height: 0,
      revision: 0,
      key: "",
    };
    pool.set(owner, scene);
  }
  const marked = scene;
  const reserve = reservePixels(element.ownerDocument);
  canvas.setAttribute("inert", "");
  canvas.setAttribute("aria-hidden", "true");
  const producer = layer ?? source;
  canvas.setAttribute(
    "data-glass-renderer",
    producer instanceof HTMLVideoElement
      ? "texture-video"
      : producer instanceof HTMLCanvasElement
        ? "texture-canvas"
        : producer instanceof HTMLImageElement
          ? "texture-image"
          : full
            ? "texture-background"
            : "texture-rim",
  );
  canvas.className = stylex.props(glassStyles.textureOutput).className ?? "";
  canvas.dataset["glassBackend"] = on.backend;
  const descendants = new Set<() => void>();
  if (full) parentFrames.set(canvas, descendants);
  let maskKey = "";
  let previous: LensSample | undefined,
    previousAlpha = "";
  let spareValues: ReturnType<typeof uniforms> | undefined;
  let cached: ReturnType<typeof uniforms> | undefined;
  let resident: WindowTile | undefined;
  // A transient blocker or memory reservation during mount should not
  // permanently shrink the resident page. Retry only on a later read, never
  // via a timer that would wake a stationary scene.
  let retryPrefetchAt = 0;
  let prefetchDelay = 250;
  let prepared: { tile: Layer; at: DOMRect; box: DOMRect; density: number } | undefined;
  let revision = -1;
  let stopped = false;
  let stopFallback: (() => void) | undefined;
  const reuse = () => {
    revision = marked.revision;
    if (!editor && !stopped && canvas.parentNode !== element) element.prepend(canvas);
  };
  const hide = () => {
    ungroup(marked);
    if ("compose" in on) on.forget(element);
    prepared = undefined;
    canvas.remove();
    if (editor) element.style.removeProperty("--lg-field-texture");
    element.removeAttribute("data-copy");
    previous = undefined;
  };
  const fail = () => {
    if (stopped) return;
    stop();
    stopFallback = fallback();
  };
  let blank = true;
  let retry = 0;
  let failedCapture = 0;
  let recapture = false;
  let pendingAnchor: { box: DOMRect; at: DOMRect } | undefined;
  const streams = new Map<SceneInput, () => void>();
  function trackRoot(root: ShadowRoot | Document | SVGSVGElement, refresh: () => void) {
    const observer = new MutationObserver(refresh);
    observer.observe(root, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    const events = ["slotchange", "scroll", "load", "input", "change"];
    for (const event of events) root.addEventListener(event, refresh, true);
    return () => {
      observer.disconnect();
      for (const event of events) root.removeEventListener(event, refresh, true);
    };
  }
  const animations = new Map<SVGAnimationElement, string | undefined>();
  const controls = new Map<LiveControl, ReturnType<typeof controlState>>();
  const clearStreams = () => {
    for (const stop of streams.values()) stop();
    streams.clear();
  };
  const sub = observeBackdrop({
    element,
    source,
    layer: canvas,
    deferGeometry(reads) {
      // WebKit may deliver scroll after the new position was already sampled.
      return (
        source instanceof HTMLCanvasElement &&
        !marked.pending &&
        !!prepared &&
        // A signalled scene cannot defer to a poll. Leave all of its layout
        // reads in the shared read phase, after hidden triggers are excluded.
        hasCanvasPoll(source) &&
        (!sameBox(prepared.at, reads.box(element)) || !sameBox(prepared.box, reads.box(source))) &&
        alignCanvasPoll(source)
      );
    },
    needsPoll: () => !!(animations.size || controls.size),
    pollInputs(time) {
      for (const [animation, last] of animations) {
        let sample = animationSamples.get(animation);
        if (sample?.time !== time) {
          sample = { time, value: svgAnimationValue(animation) };
          animationSamples.set(animation, sample);
        }
        const current = sample.value;
        if (current === last) continue;
        animations.set(animation, current);
        marked.key = "";
        sub.repaint();
      }
      for (const [node, last] of controls) {
        const current = controlState(node);
        if (current === last) continue;
        controls.set(node, current);
        marked.key = "";
        sub.repaint();
      }
    },
    prepare() {},
    read(change, reads, geometryChanged) {
      // A foreground animation can flush the card before its canvas poll
      // in this same frame. That poll always repaints the whole composite.
      if (
        layer instanceof HTMLCanvasElement &&
        marked.revision &&
        !marked.pending &&
        alignCanvasPoll(layer, false)
      )
        return () => {};
      // The scene already excludes fully transparent menu triggers. Keep
      // listening for the return morph, but don't measure the masked button.
      // Discard its pose so even a paused scene refits on the first visible tick.
      if (
        owned &&
        element.dataset["lensoSlot"] === "menu-trigger" &&
        element.style.getPropertyValue("--lg-menu-trigger-opacity") === "0" &&
        reads.style(element).opacity === "0"
      ) {
        prepared = undefined;
        return () => {};
      }
      let at = reads.box(element);
      const sourceBox = reads.box(source);
      // During compositor scrolling Chromium can report the new source
      // with the previous frame's fixed anchor. Recognize the last valid
      // relative offset even on consecutive scrolls and direction changes.
      if (
        retry &&
        pendingAnchor &&
        prepared &&
        sameBox(pendingAnchor.box, sourceBox) &&
        sameBox(pendingAnchor.at, at)
      )
        return queueTile(on, reads, source, prepared.tile, marked, revision !== marked.revision);
      const prior = pendingAnchor?.box ?? prepared?.box;
      if (
        menu &&
        prepared &&
        prior &&
        prior.width === sourceBox.width &&
        prior.height === sourceBox.height &&
        prepared.at.width === at.width &&
        prepared.at.height === at.height &&
        at.x - prior.x === prepared.at.x - prepared.box.x &&
        at.y - prior.y === prepared.at.y - prepared.box.y &&
        !sameBox(prior, sourceBox)
      ) {
        pendingAnchor = { box: sourceBox, at };
        if (retry) cancelAnimationFrame(retry);
        // A paused producer won't supply another frame after placement.
        retry = requestAnimationFrame(() => {
          retry = requestAnimationFrame(() => {
            retry = 0;
            sub.invalidate();
          });
        });
        return queueTile(on, reads, source, prepared.tile, marked, revision !== marked.revision);
      }
      if (retry) cancelAnimationFrame(retry);
      retry = 0;
      pendingAnchor = undefined;
      const density = Math.min(devicePixelRatio, 2);
      // A new canvas frame over the same layout can reuse the entire draw
      // command. Recheck both boxes for layout shifts without a resize event.
      if (
        prepared &&
        !sceneFusions.has(element) &&
        !geometryChanged &&
        !change.styles &&
        !change.content &&
        source instanceof HTMLCanvasElement &&
        !marked.damage &&
        source.dataset["lensoLayers"] !== "ordered" &&
        source.dataset["lensoBackdrop"] !== "drawable" &&
        source.width === marked.width &&
        source.height === marked.height &&
        prepared.density === density &&
        sameBox(prepared.at, at) &&
        sameBox(prepared.box, sourceBox)
      ) {
        try {
          if (!upload(on, marked, source, source.width, source.height, change, reads, automatic))
            return fail;
        } catch {
          return fail;
        }
        return queueTile(on, reads, source, prepared.tile, marked, revision !== marked.revision);
      }
      prepared = undefined;
      const style = reads.style(element);
      const fusion = sceneFusions.get(element);
      if (fusion && fusion.rects.length / 4 > on.maximum) return fail;
      const geo = fusion?.lens ?? readLens(element, style, reads.size(element));
      const lens = automatic && !media ? cardPlane(element, reads) : undefined;
      if (lens === null) return hide;
      if (lens) at = projectedCoverage(lens, at);
      const visible = samplingBox(source, element, reads);
      if (
        !geo ||
        !coversLens(visible, element, at, reads) ||
        element.matches(
          "[data-lenso-glass-opaque],[data-lenso-glass-fused],[data-lenso-fusion-moving]",
        )
      )
        return hide;
      const shape = geo.shape;
      if (!shape.appleMode) return fail;
      let box = sourceBox;
      if (image && (!source.complete || !source.currentSrc)) return hide;
      if (
        source instanceof HTMLCanvasElement &&
        source.dataset["lensoBackdrop"] === "drawable" &&
        (!marked.frame || !drawableChild(source))
      )
        return hide;
      if (media && !canSampleImage(reads.style(source))) return hide;
      if (moving) {
        const css = reads.style(source);
        if (css.rotate !== "none" || css.perspective !== "none" || css.visibility !== "visible")
          return hide;
        if (css.transform !== "none") {
          const matrix = new DOMMatrixReadOnly(css.transform);
          if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0) return hide;
        }
      }
      const dimensions = media ? mediaSize(source) : undefined;
      if (dimensions?.some((n) => !n)) return hide;
      if (
        source instanceof HTMLVideoElement &&
        (source.readyState < 2 ||
          (source.poster && source.paused && !source.played.length && !source.currentTime))
      )
        return hide;
      if (image) {
        const state = decoded(marked, source);
        if (state === "pending") return hide;
        if (state === "failed") return fail;
      }
      if (media) box = placedImage(source, reads.style(source), box);
      if (!coversLens(box, element, at, reads)) return hide;
      const plane = automatic && !media ? cardPlane(source, reads) : undefined;
      if (plane === null) return hide;
      const mapped = lens ? lensMap(lens, plane) : undefined;
      if (lens && !mapped) return hide;
      const frame = mapped ?? (automatic && !media ? orientedAxes(element, reads) : undefined);
      if (mapped) at = mapped.box;
      if (plane) box = plane.box;
      let [sourceWidth, sourceHeight] = dimensions ?? [
        Math.ceil(box.width * paintDensity(box, on.maximum)),
        Math.ceil(box.height * paintDensity(box, on.maximum)),
      ];
      if (
        media &&
        !("compose" in on) &&
        source.dataset["lensoLayers"] !== "ordered" &&
        (sourceWidth > on.maximum ||
          sourceHeight > on.maximum ||
          sourceWidth * sourceHeight > maxPixels)
      ) {
        const ratio = Math.min(
          on.maximum / Math.max(sourceWidth, sourceHeight),
          Math.sqrt(maxPixels / (sourceWidth * sourceHeight)),
          Math.max((box.width * density) / sourceWidth, (box.height * density) / sourceHeight),
        );
        sourceWidth = Math.max(1, Math.floor(sourceWidth * ratio));
        sourceHeight = Math.max(1, Math.floor(sourceHeight * ratio));
      }
      // The canvas is a child of the transformed lens. Paint in its own
      // coordinates, and map texture taps into the source around its center.

      const factor = frame
        ? Math.max(Math.hypot(frame.a, frame.b), Math.hypot(frame.c, frame.d))
        : 1;
      const axes = frame
        ? ([frame.a / factor, frame.b / factor, frame.c / factor, frame.d / factor] as const)
        : undefined;
      const width = Math.round((frame ? geo.width * factor : at.width) * density),
        height = Math.round((frame ? geo.height * factor : at.height) * density);
      if (!width || !height) return hide;
      if (Math.max(width, height) > on.maximum || width * height > maxPixels) return fail;
      if (!reserve(width * height)) return fail;
      // Popup layout stays at its final size. The timeline counter-scales
      // its two CSS radii so the displayed corner stays circular. The
      // cached rim map is in layout space and cannot describe that lens.
      const morph =
        "compose" in on &&
        element.hasAttribute("data-material-lens") &&
        element.parentElement?.matches(
          '[data-lenso-slot="menu-surface"]:not([data-material-resting])',
        );
      const scale = frame
        ? factor * density
        : morph
          ? density
          : Math.min(at.width / geo.width, at.height / geo.height) * density;
      const radius = morph
        ? Math.min(
            at.width / 2,
            at.height / 2,
            (parseFloat(style.borderTopLeftRadius) * at.width) / geo.width,
          )
        : geo.radius;
      const short = morph ? Math.min(at.width, at.height) : Math.min(geo.width, geo.height);
      let depth = shape.bezel ?? 0;
      let frost = parseFloat(style.getPropertyValue("--lg-blur")) || 0;
      const clarity = shape.materialProfile === "clear" ? 1 : shape.materialClarity;
      const alpha = style.getPropertyValue("--lenso-glass-face-opacity").trim() || "1";
      const centerX = frame ? (at.width * density - width) / 2 : 0,
        centerY = frame ? (at.height * density - height) / 2 : 0;
      const originX = (at.x - box.x) * density + centerX,
        originY = (at.y - box.y) * density + centerY;
      const mac = style.getPropertyValue("--lenso-glass-platform").trim() === "macos";
      const dark = shape.appleMode === "dark";
      const regular = (moving || automatic) && !mac ? 1 - clarity : 0;
      let size = shape.materialSize;
      if (
        "compose" in on &&
        !mac &&
        (element.hasAttribute("data-material-lens") ||
          element.dataset["lensoSlot"] === "menu-trigger")
      ) {
        // Native backdrop-filter radii describe a single blur. The scene
        // already scatters the transmitted image over a much wider lobe.
        // Use the Glass size ramp in displayed points, including mid-morph.
        const points = Math.min(at.width, at.height);
        size = Math.min(1, Math.max(0, (points - 60) / 60));
        if (!style.getPropertyValue("--lenso-glass-depth").trim())
          depth = Math.min(depth, short * 0.3);
        if (!style.getPropertyValue("--lenso-glass-" + shape.materialProfile + "-blur").trim())
          frost = Math.min(frost, 3 + 6 * size);
      }
      const params: LensSample = {
        fusion,
        axes,
        anchor:
          mapped && (mapped.dx || mapped.dy) ? [mapped.dx * scale, mapped.dy * scale] : undefined,
        perspective:
          mapped && Math.abs(mapped.u) + Math.abs(mapped.v) > 1e-10
            ? [mapped.u / scale, mapped.v / scale]
            : undefined,
        mac,
        width,
        height,
        originX,
        originY,
        spanX: box.width * density,
        spanY: box.height * density,
        radius: radius * scale,
        turn: Math.min(Math.max(radius, depth), short / 2) * scale,
        depth: depth * scale,
        bend: 0.5 * (shape.bend ?? 2) * depth * scale * shape.level,
        split: 0.2 * shape.dispersion,
        zoom: shape.zoom,
        scale,
        ...sceneDiffusion(mac ? 9 : frost, scale, regular, dark),
        finest: Math.log2(
          Math.max(sourceWidth / (box.width * density), sourceHeight / (box.height * density)),
        ),
        rim: !full,
        size,
        clarity,
        dark,
      };
      let windowBox: DOMRect | undefined, tight: DOMRect | undefined;
      const setWindow = (crop: DOMRect) => {
        windowBox = crop;
        const resolution = paintDensity(crop, on.maximum);
        sourceWidth = Math.ceil(crop.width * resolution);
        sourceHeight = Math.ceil(crop.height * resolution);
        params.originX = (at.x - crop.x) * density + centerX;
        params.originY = (at.y - crop.y) * density + centerY;
        params.spanX = crop.width * density;
        params.spanY = crop.height * density;
        params.finest = Math.log2(
          Math.max(sourceWidth / params.spanX, sourceHeight / params.spanY),
        );
      };
      if (!media && owner === element && !owned && source.dataset["lensoLayers"] !== "ordered") {
        const crop = captureWindow(
          box,
          params,
          density,
          marked.cacheable && !change.content && !change.styles && !change.animated.size
            ? resident
            : undefined,
        );
        // A failed speculative page can leave a complete compact crop.
        // Do not promote it on the first scroll after the cooldown. Retry
        // when an actual page turn or content refresh already needs paint.
        const residentHit =
          retryPrefetchAt &&
          resident &&
          marked.cacheable &&
          !marked.pending &&
          !change.content &&
          !change.styles &&
          !change.animated.size &&
          !change.texts?.size &&
          resident.left === crop.x - box.x &&
          resident.top === crop.y - box.y &&
          resident.width === crop.width &&
          resident.height === crop.height &&
          resident.density === Math.min(devicePixelRatio, 3);
        resident = undefined;
        if (crop !== box) {
          // Keep a native-density, block-aligned page on long scroll surfaces.
          // Preserve the exact tap footprint, even on a direction reversal.
          const native = Math.min(devicePixelRatio, 3);
          // Round the prefetch limit down to whole blocks at native density.
          const extent = Math.min(
            1792,
            Math.floor((maxPixels * 2) / 3 / Math.ceil(crop.width * native) / native / 256) * 256,
          );
          if (
            !residentHit &&
            (!retryPrefetchAt || performance.now() >= retryPrefetchAt) &&
            automatic &&
            !plane &&
            crop.height < extent &&
            box.height >= extent &&
            extent * native <= on.maximum &&
            Math.ceil(crop.width * native) * Math.ceil(extent * native) <= (maxPixels * 2) / 3
          ) {
            const top = Math.max(0, Math.ceil((crop.bottom - box.y - extent) / 512) * 512);
            if (top <= crop.y - box.y && top + extent <= box.height) {
              tight = crop;
              setWindow(new DOMRect(crop.x, box.y + top, crop.width, extent));
            }
          }
          if (!tight) setWindow(crop);
        }
      }
      let same = previousAlpha === alpha && sameLens(previous, params);
      // Keep unsampled edits pending. A later lens in this same read batch
      // may still need the patch, or a moving lens may enter it next frame.
      if (
        marked.pending &&
        marked.damage &&
        same &&
        revision === marked.revision &&
        marked.width === sourceWidth &&
        marked.height === sourceHeight &&
        source.dataset["lensoLayers"] !== "ordered" &&
        !intersects(marked.damage, footprint(params, sourceWidth, sourceHeight).read)
      ) {
        return () => {
          if (geometryChanged || change.styles || change.content) ungroup(marked);
          reuse();
        };
      }
      try {
        const layers = composite ? localLayers.get(element) : undefined;
        // A failed DOM capture has already exposed the native fallback.
        // Collapse further mutations until the next rendering opportunity.
        // Successful captures still follow every same-frame spring write.
        if (failedCapture && layers) {
          recapture = true;
          return hide;
        }
        const stale = new Set(streams.keys());
        const before = marked.revision;
        const capture = () =>
          upload(
            on,
            marked,
            source,
            sourceWidth,
            sourceHeight,
            change,
            reads,
            automatic,
            layers,
            (media) => {
              if (media === layer || stale.delete(media) || streams.has(media)) return;
              const refresh = () => {
                marked.key = "";
                sub.repaint();
              };
              if ("targetElement" in media) {
                animations.set(media, svgAnimationValue(media));
                streams.set(media, () => animations.delete(media));
                return;
              }
              if ("selectedIndex" in media || "placeholder" in media) {
                controls.set(media, controlState(media));
                streams.set(media, () => controls.delete(media));
                return;
              }
              const completed = media instanceof HTMLCanvasElement && parentFrames.get(media);
              if (completed) {
                completed.add(refresh);
                streams.set(media, () => completed.delete(refresh));
                return;
              }
              streams.set(
                media,
                "host" in media || "documentElement" in media || "ownerSVGElement" in media
                  ? trackRoot(media, refresh)
                  : watchFrames(media, refresh),
              );
            },
            windowBox,
            plane,
            params,
          );
        let ok = capture();
        if (!ok && tight) {
          // Offscreen blockers and budget pressure cannot deny a visible
          // lens. Retry the compact capture in the same presentation turn.
          retryPrefetchAt = performance.now() + prefetchDelay;
          prefetchDelay = Math.min(8000, prefetchDelay * 2);
          setWindow(tight);
          same = previousAlpha === alpha && sameLens(previous, params);
          ok = capture();
        } else if (tight) {
          retryPrefetchAt = 0;
          prefetchDelay = 250;
        }
        if (
          (before !== marked.revision && !(change.colors && marked.cacheable && marked.damage)) ||
          !ok
        )
          for (const media of stale) {
            streams.get(media)!();
            streams.delete(media);
          }
        if (!ok && composite === element && layers && !media) {
          failedCapture = requestAnimationFrame(() => {
            failedCapture = 0;
            if (recapture) sub.invalidate();
            recapture = false;
          });
        }
        if (!ok) return !media && (automatic || full) ? hide : fail;
      } catch (error) {
        // A producer can mount before its first context exists. WebKit rejects
        // that canvas until its first paint. Keep the frame subscription alive.
        if (
          source instanceof HTMLCanvasElement &&
          error instanceof DOMException &&
          error.name === "OperationError"
        )
          return hide;
        return fail;
      }
      if (
        windowBox &&
        marked.cacheable &&
        marked.width === Math.ceil(windowBox.width * Math.min(devicePixelRatio, 3)) &&
        marked.height === Math.ceil(windowBox.height * Math.min(devicePixelRatio, 3))
      ) {
        resident = {
          left: windowBox.left - box.left,
          top: windowBox.top - box.top,
          width: windowBox.width,
          height: windowBox.height,
          density: Math.min(devicePixelRatio, 3),
        };
      }
      const unchanged =
        same &&
        (revision === marked.revision ||
          (revision === marked.revision - 1 &&
            marked.damage &&
            !intersects(marked.damage, footprint(params, marked.width, marked.height).read)));
      if (unchanged && !(source instanceof HTMLCanvasElement)) return reuse;
      // A queued tile owns its array until commit. WebGPU caches by identity,
      // so recycle only buffers retired by a synchronous WebGL draw.
      const values = same && cached ? cached : uniforms(params, spareValues);
      if (values === spareValues) spareValues = undefined;
      const tile: Layer = {
        values,
        element,
        output: canvas,
        params,
        texture: marked.texture,
        fail,
        alpha,
        commit() {
          if (on.backend === "webgl" && !("compose" in on) && values !== cached)
            spareValues = cached;
          cached = values;
          previous = params;
          previousAlpha = alpha;
          revision = marked.revision;
        },
        mount() {
          if (stopped) return;
          if (!editor && canvas.parentNode !== element) element.prepend(canvas);
          if (canvas.width !== width || canvas.height !== height) blank = true;
          if (canvas.width !== width) canvas.width = width;
          if (canvas.height !== height) canvas.height = height;

          const geometry = full ? "" : [geo.width, geo.height, geo.radius, depth].join("|");
          if (!full && maskKey !== geometry) {
            maskKey = geometry;
            canvas.style.maskImage = rimMask(geo.width, geo.height, geo.radius, depth);
          }
          if (fusion && canvas.dataset["glassToneSize"] !== String(size))
            canvas.dataset["glassToneSize"] = String(size);
          if (canvas.style.opacity !== alpha) canvas.style.opacity = alpha;
          if (element.getAttribute("data-copy") !== (full ? "image" : "rim"))
            element.setAttribute("data-copy", full ? "image" : "rim");
        },
        present(output, x, y) {
          if (stopped) return;
          // Owned scenes mount every tile before deciding which ones are local.
          if (!owned) tile.mount();
          // WebKit's copy path is expensive when cropping the WebGL scene.
          // Resizing already clears the tile. Otherwise clear translucent edges before source-over.
          if (owned) {
            if (!blank) to.clearRect(0, 0, width, height);
            blank = false;
          } else to.globalCompositeOperation = "copy";
          if (editor) to.globalAlpha = Number(alpha);
          to.drawImage(output, x, y, width, height, 0, 0, width, height);
          if (editor) {
            const image = canvas.toDataURL();
            if (image === "data:,") return fail();
            const value = 'url("' + image + '")';
            if (element.style.getPropertyValue("--lg-field-texture") !== value)
              element.style.setProperty("--lg-field-texture", value);
          }
          tile.commit();
          for (const repaint of descendants) repaint();
        },
      };
      if (source instanceof HTMLCanvasElement) prepared = { tile, at, box: sourceBox, density };
      const commit = queueTile(on, reads, source, tile, marked, !unchanged);
      if (!unchanged) return commit;
      return () => {
        reuse();
        commit();
      };
    },
  });
  const notifyFrame = moving ? sub.repaint : sub.invalidate;
  marked.listeners.add(notifyFrame);
  const refreshLayers = () => {
    marked.key = "";
    sub.invalidate();
  };
  if (automatic) invalidateLayers.set(element, refreshLayers);
  function active(visible: boolean) {
    if (!visible) {
      if (streams.size) marked.key = "";
      clearStreams();
    }
    if (!(producer instanceof HTMLCanvasElement || producer instanceof HTMLVideoElement)) return;
    if (visible) {
      marked.active.add(element);
      const parent = source instanceof HTMLCanvasElement ? parentFrames.get(source) : undefined;
      if (parent && !marked.stopFrames) {
        const repaint = () => {
          marked.frame++;
          marked.pending = true;
          for (const notify of marked.listeners) notify();
        };
        parent.add(repaint);
        marked.stopFrames = () => parent.delete(repaint);
        repaint();
      }
      marked.stopFrames ??= watchFrames(producer, (damage) => {
        if (layer) marked.key = "";
        const local =
          damage &&
          moving &&
          !("compose" in on!) &&
          marked.width === source.width &&
          marked.height === source.height &&
          source.dataset["lensoLayers"] !== "ordered"
            ? damage
            : undefined;
        marked.damage = marked.pending ? mergeDamage(marked.damage, local) : local;
        marked.pending = true;
        marked.frame++;
        for (const notify of marked.listeners) notify();
      });
    } else {
      ungroup(marked);
      if ("compose" in on!) on.forget(element);
      marked.active.delete(element);
      if (!marked.active.size) {
        marked.stopFrames?.();
        marked.stopFrames = undefined;
      }
    }
  }
  const unwatch = watchCopy(element, (visible) => {
    active(visible);
    canvas.hidden = !visible;
    sub.visible(visible);
  });
  on.failed.add(fail);
  function stop() {
    if (stopped) return;
    stopped = true;
    parentFrames.delete(canvas);
    descendants.clear();
    cancelAnimationFrame(retry);
    cancelAnimationFrame(failedCapture);
    unwatch();
    active(false);
    reserve(0);
    sub.stop();
    on!.failed.delete(fail);
    hide();
    if (automatic && invalidateLayers.get(element) === refreshLayers)
      invalidateLayers.delete(element);
    marked.listeners.delete(notifyFrame);
    if (!marked.listeners.size) {
      forgetPages(marked);
      marked.reserve(0);
      if (marked.resized) marked.resized.width = 0;
      marked.texture.dispose();
      pool!.delete(owner);
    }
  }
  return () => {
    stop();
    stopFallback?.();
  };
}
