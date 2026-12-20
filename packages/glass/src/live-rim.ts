import * as stylex from "@stylexjs/stylex";
import { materialStyles } from "@lenso/tokens/materials";
import { foregroundRimShadow, foregroundRimTiles, hasForegroundRim } from "./foreground-rim.js";
import { paintLiveRim, releaseLiveRim, type RimLayout } from "./live-rim-gpu.js";
import { outputContext } from "./scene-owner.js";
import type { Shape } from "./optical-fields.js";

/** The foreground does not wait for optical-map encoding or image decoding. */
export function createLiveRim(element: HTMLElement, output: HTMLElement = element) {
  const owner = {};
  let canvas: HTMLCanvasElement | undefined;
  let context: CanvasRenderingContext2D | undefined;
  let tiles: ReturnType<typeof foregroundRimTiles> | undefined;
  let repaint: (() => void) | undefined;
  const lost = () => repaint?.();
  const detach = () => {
    canvas?.removeEventListener("webglcontextlost", lost);
    canvas?.remove();
    canvas = undefined;
    context = undefined;
    repaint = undefined;
    releaseLiveRim(owner);
  };
  let resumeDirect = false;
  let recipe = "";
  let geometry = "";
  const shadow = element.style.getPropertyValue("--lg-foreground-shadow");
  const clear = () => {
    // Deferred optics may share the host with a contour owned by its animation.
    if (!canvas) return;
    detach();
    tiles = undefined;
    resumeDirect = false;
    recipe = geometry = "";
    element.removeAttribute("data-material-live-rim");
    if (!element.hasAttribute("data-lenso-glass-foreground-rim")) {
      if (shadow) element.style.setProperty("--lg-foreground-shadow", shadow);
      else element.style.removeProperty("--lg-foreground-shadow");
    }
  };
  const rim = {
    paint(width: number, height: number, radius: number, shape: Shape, layout?: RimLayout) {
      if (!hasForegroundRim(shape)) {
        clear();
        return;
      }
      const box = layout ?? { width, height };
      const next = JSON.stringify([
        radius,
        shape.lightIntensity,
        shape.lightAngle,
        shape.materialProfile,
        shape.materialClarity,
        shape.appleMode,
      ]);
      if (next !== recipe) {
        tiles = undefined;
        recipe = next;
        geometry = "";
      }
      const shadow = foregroundRimShadow(shape.materialSize);
      if (element.style.getPropertyValue("--lg-foreground-shadow") !== shadow)
        element.style.setProperty("--lg-foreground-shadow", shadow);
      // Release the composited WebGL layer before stacking another menu.
      // Paint the final pose into the local canvas in this same task, even
      // when rounding already produced the resting dimensions last frame.
      if (repaint && layout?.settled) {
        detach();
        resumeDirect = true;
        geometry = "";
      }
      if (`${width}:${height}:${box.width}:${box.height}` === geometry) return;
      const menu = element.parentElement?.dataset["lensoSlot"] === "menu-surface";
      // Reclaim the WebGL layer on the first changed pose of the return.
      // Release our shared copy first so a sibling can keep its own lease.
      if (resumeDirect && layout?.reserve && !layout.settled) {
        resumeDirect = false;
        detach();
      }
      const gpu = layout
        ? paintLiveRim(
            width,
            height,
            radius,
            shape,
            layout,
            owner,
            !canvas && menu && !!layout.reserve && !layout.settled,
          )
        : undefined;
      // A lost context cannot become a 2D canvas. Replace it immediately,
      // even if the menu has settled and no animation tick will follow.
      if (!gpu && repaint) detach();
      if (!gpu) tiles ??= foregroundRimTiles(radius, shape);
      const image = gpu ?? tiles!(width, height);
      if (!canvas) {
        canvas = gpu?.direct ? gpu.canvas : document.createElement("canvas");
        if (gpu?.direct) canvas.addEventListener("webglcontextlost", lost);
        canvas.className = stylex.props(materialStyles.liveRim).className!;
        canvas.setAttribute("data-lenso-live-rim", "");
        canvas.setAttribute("aria-hidden", "true");
        output.append(canvas);
      }
      // Pixels describe the visible contour; CSS counter-scales the fixed optical input.
      const scaleX = box.width / width,
        scaleY = box.height / height;
      canvas.style.left = `${-scaleX}px`;
      canvas.style.top = `${-scaleY}px`;
      canvas.style.width = `${(width + 2) * scaleX}px`;
      canvas.style.height = `${(height + 2) * scaleY}px`;
      if (gpu?.direct) {
        repaint = () => {
          geometry = "";
          rim.paint(width, height, radius, shape, layout);
        };
      } else {
        const resized = canvas.width !== image.width || canvas.height !== image.height;
        if (canvas.width !== image.width) canvas.width = image.width;
        if (canvas.height !== image.height) canvas.height = image.height;
        context ??= outputContext(canvas, !!gpu && menu)!;
        // Resizing clears the destination. A new radius or fractional pose
        // can reuse both dimensions, so clear old alpha before source-over.
        if (gpu && !resized) context.clearRect(0, 0, image.width, image.height);
        // WebGL's viewport is bottom-left; canvas image coordinates start at the top.
        if (gpu)
          context.drawImage(
            gpu.canvas,
            0,
            gpu.canvas.height - gpu.height,
            gpu.width,
            gpu.height,
            0,
            0,
            gpu.width,
            gpu.height,
          );
        else {
          const pixels = image as ReturnType<ReturnType<typeof foregroundRimTiles>>;
          context.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
        }
      }
      geometry = `${width}:${height}:${box.width}:${box.height}`;
      element.toggleAttribute("data-material-live-rim", true);
    },
    destroy: clear,
  };
  return rim;
}
