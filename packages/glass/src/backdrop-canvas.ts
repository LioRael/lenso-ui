// Only composite DOM copies need a bitmap for their embedded canvas.
// Standalone scenes upload the original source directly.
import { watchFrames } from "./scene-frames.js";
export function mirrorBackdropCanvas(source: HTMLCanvasElement, target: HTMLCanvasElement) {
  const context = target.getContext("2d");
  if (!context) return () => {};
  return watchFrames(source, () => {
    if (!source.width || !source.height) return;
    if (target.width !== source.width) target.width = source.width;
    if (target.height !== source.height) target.height = source.height;
    context.globalCompositeOperation = "copy";
    context.drawImage(source, 0, 0);
  });
}
