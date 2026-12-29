export {
  attachGlass,
  createGlassContour,
  attachContentRefraction,
  prewarmGlass,
  type GlassOptions,
  type GlassPrewarmOptions,
} from "./refraction.js";
export { paintMaterialBackdrop } from "./backdrop-paints.js";
export { createControlLens, type ControlLens, type ControlLensOptions } from "./control-lens.js";

export type {
  BackdropSnapshot,
  BackdropSnapshotOptions,
  GlassBackdropSource,
} from "./backdrop-snapshot.js";
export { prepareGlassBackdrop, type GlassBackdropScene } from "./backdrop-perimeter.js";
export { bindScrollBars } from "./scroll-bars.js";

export { createGlassScene, type GlassScene, type GlassSceneOptions } from "./glass-scene.js";

/** WebGPU producer and direct lens composition share the scene device and queue. */
export async function createVgpuScene(
  canvas: HTMLCanvasElement,
  foreground: HTMLElement,
  signal?: AbortSignal,
) {
  return (await import("./scene-direct.js")).openScene(canvas, foreground, signal);
}
