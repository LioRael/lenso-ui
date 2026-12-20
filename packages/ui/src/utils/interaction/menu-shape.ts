// Copyright (c) 2026 Kelvin Zhang and Moein Saharkhiz. SPDX-License-Identifier: MIT.
// Shape samples adapted from onlymoein/liquidglass 89f8b736.
// Modified: normalized reversible sampling; UI SDK retains placement and lifecycle.
import {
  menuInk,
  sampleMenuOpening,
  sampleMenuClosing,
  sampleMenuSourceReturn,
} from "./menu-curves.js";
// Only content zoom uses the original 60 Hz samples. The panel geometry
// comes from the continuous compact and tall profiles in menu-curves.
const openingZoom = [
  0.7, 0.7, 0.7, 0.75, 0.85, 0.95, 1.08, 1.19, 1.25, 1.27, 1.28, 1.25, 1.2, 1.16, 1.12, 1.09, 1.06,
  1.04, 1.03, 1.02, 1.01, 1, 1, 1, 1,
] as const;

export interface MenuPose {
  width: number;
  height: number;
  left: number;
  top: number;
  corner: number;
  lean: number;
  zoom: number;
  opacity: number;
  items: number;
  blur: number;
  glyph: number;
  triggerOpacity: number;
  triggerScale: number;
  triggerLift: number;
  progress: number;
  refraction: number;
}
const clamp = (n: number) => Math.max(0, Math.min(1, n));
export const menuDurations = {
  opening: 442,
  closing: 533,
};
export function sampleMenu(
  time: number,
  open: boolean,
  from: { width: number; height: number; x: number; y: number },
  to: { width: number; height: number },
  radius: number,
  stableSource = false,
): MenuPose {
  const duration = open ? menuDurations.opening : menuDurations.closing;
  const at = (Math.max(0, Math.min(duration, time)) * 60) / 1000;
  if (open) {
    const lower = Math.min(openingZoom.length - 1, Math.floor(at));
    const zoom = openingZoom[lower]!;
    return {
      ...sampleMenuOpening(time, from, to, radius),
      lean: 0,
      zoom: zoom + ((openingZoom[lower + 1] ?? zoom) - zoom) * (at - lower),
      opacity: 1,
      items: clamp((at - 1) / 6),
      ...menuInk(time, true, duration),
      glyph: clamp(1 - at / 2.5),
      triggerOpacity: 0,
      triggerScale: 1,
      triggerLift: 0,
    };
  }
  const returning = time >= 299;
  const source =
    returning && !stableSource ? sampleMenuSourceReturn(time, from.height) : { scale: 1, lift: 0 };
  const direction = to.height / 2 >= from.y + from.height / 2 ? 1 : -1;
  return {
    ...sampleMenuClosing(time, from, to, radius),
    lean: 0,
    zoom: returning ? 1 : 1 - 0.18 * clamp(time / 150),
    opacity: returning ? 0 : 1,
    items: clamp(1 - at / 4),
    ...(returning ? { blur: 0, refraction: 0 } : menuInk(time, false, duration)),
    glyph: returning ? 0 : clamp((at - 5) / 3),
    triggerOpacity: returning ? 1 : 0,
    triggerScale: source.scale,
    triggerLift: source.lift * direction,
  };
}

const smooth = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

/** Keep ink and the circular trigger's brief lean on the reversible shape timeline. */
export function finishMenuPose(
  pose: MenuPose,
  open: boolean,
  from: { width: number; height: number; x: number; y: number },
  to: { width: number; height: number },
  circular: boolean,
): MenuPose {
  const dx = to.width - from.width;
  const dy = to.height - from.height;
  const distanceSquared = dx * dx + dy * dy;
  if (distanceSquared < 1) return pose;
  const exposed = clamp(
    ((pose.width - from.width) * dx + (pose.height - from.height) * dy) / distanceSquared,
  );
  if (open) {
    pose.items = Math.max(pose.items, clamp((exposed - 0.12) / 0.6));
    pose.blur *= 1 - 0.85 * exposed;
  } else {
    pose.items = clamp((exposed - 0.5) / 0.5);
  }
  if (!circular || exposed >= 0.44 || pose.opacity === 0) return pose;

  // Narrow the drop on its existing centre line, then recover the sampled panel.
  const pinch = smooth(exposed / 0.14) * (1 - smooth((exposed - 0.14) / 0.3));
  const width = pose.width + (from.width * 0.72 - pose.width) * pinch;
  const height = pose.height + (Math.min(pose.height, width * 1.45) - pose.height) * pinch;
  const horizontal = Math.sign(from.x + from.width / 2 - to.width / 2);
  const vertical = Math.sign(to.height / 2 - from.y - from.height / 2);
  pose.lean = 11.1 * pinch * horizontal * vertical;
  pose.left += (pose.width - width) / 2;
  pose.top += (pose.height - height) / 2;
  pose.width = width;
  pose.height = height;
  pose.corner = Math.min(pose.corner, width / 2, height / 2);
  return pose;
}
