// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's laid-out text capture and image positioning.
import { dimensions, offset, split } from "./scene-css.js";
import { staticGradients } from "./paint-descriptors.js";
const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

// A computed linear-gradient() for a box, or null if it's anything else.
function gradient(
  pen: CanvasRenderingContext2D,
  value: string,
  repeating: boolean,
  box: DOMRect,
): CanvasGradient | string | null {
  const token = staticGradients[value];
  let angle = token?.angle ?? 180;
  let stops = token?.stops;
  if (!stops) {
    const inner = /^linear-gradient\((.*)\)$/s.exec(value)?.[1];
    if (!inner) return null;
    stops = split(inner);
    const first = stops[0]!;
    if (/^-?[\d.]+deg$/.test(first)) {
      angle = parseFloat(first);
      stops.shift();
    } else if (first.startsWith("to ")) {
      const [a, b] = first.slice(3).split(" ");
      if (b === undefined) angle = SIDES[a!] ?? 180;
      else {
        // Towards a corner: square to the line between the two beside it.
        const across = a === "left" || b === "left" ? -1 : 1;
        const up = a === "top" || b === "top" ? 1 : -1;
        angle = (Math.atan2(across * box.height, up * box.width) * 180) / Math.PI;
      }
      stops.shift();
    }
  }
  const radians = (angle * Math.PI) / 180;
  const dx = Math.sin(radians);
  const dy = -Math.cos(radians);
  const half = (Math.abs(box.width * dx) + Math.abs(box.height * dy)) / 2;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const made = pen.createLinearGradient(
    cx - dx * half,
    cy - dy * half,
    cx + dx * half,
    cy + dy * half,
  );
  return addStops(made, stops, 2 * half, repeating);
}

// Keep clipped sRGB endpoints in the same color space as the other
// stops. A color-mix() endpoint alone can switch Canvas to Oklab.
function mixColor(a: string, b: string, t: number) {
  if (a === b) return a;
  const parse = (s: string) => /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(s);
  const left = parse(a),
    right = parse(b);
  if (!left || !right) return "color-mix(in srgb, " + a + ", " + b + " " + t * 100 + "%)";
  const x = Number(left[4] ?? 1) * (1 - t),
    y = Number(right[4] ?? 1) * t;
  if (!x && !y) return "transparent";
  const channels = [1, 2, 3].map((i) => (Number(left[i]) * x + Number(right[i]) * y) / (x + y));
  return "rgba(" + channels.join(", ") + ", " + (x + y) + ")";
}

function alpha(color: string) {
  return color.startsWith("rgba(") ? parseFloat(color.slice(color.lastIndexOf(",") + 1)) : 1;
}
const compiledStops = new Map<string, [number, string][]>();
function addStops(
  made: CanvasGradient,
  stops: string[],
  length: number,
  repeating: boolean,
  reach = 1,
) {
  const key = length + "|" + repeating + "|" + reach + "|" + stops.join("\0");
  const hit = compiledStops.get(key);
  if (hit) {
    try {
      for (const [at, color] of hit) made.addColorStop(at, color);
      return made;
    } catch {
      return null;
    }
  }
  const list: [number, string][] = [];
  const recording = {
    addColorStop(at: number, color: string) {
      made.addColorStop(at, color);
      if (list.length <= 256) list.push([at, color]);
    },
  };
  const result = compileStops(recording, stops, length, repeating, reach);
  if (typeof result === "string" || result === null) return result;
  if (list.length <= 256 && key.length <= 8192) {
    if (compiledStops.size >= 96) compiledStops.delete(compiledStops.keys().next().value!);
    compiledStops.set(key, list);
  }
  return made;
}
function compileStops(
  made: CanvasGradient,
  stops: string[],
  length: number,
  repeating: boolean,
  reach = 1,
) {
  const positions = stops
    .flatMap((stop) => {
      const pair = /^(.*) (-?[\d.]+(?:px|%)) (-?[\d.]+(?:px|%))$/.exec(stop);
      return pair ? [pair[1] + " " + pair[2], pair[1] + " " + pair[3]] : [stop];
    })
    .map((stop) => {
      // A bare position is a transition hint, not a color.
      if (/^(?:-?[\d.]+(?:px|%)|calc\(.+\))$/.test(stop))
        return { colour: "", at: offset(stop, length) / length };
      const calc = /^(.*?) calc\((-?[\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(stop);
      if (calc)
        return {
          colour: calc[1]!,
          at: Number(calc[2]) / 100 + ((calc[3] === "-" ? -1 : 1) * Number(calc[4])) / length,
        };
      const at = /^(.*?)\s+(-?[\d.]+)(%|px)$/.exec(stop);
      return at
        ? {
            colour: at[1]!,
            at: at[3] === "%" ? parseFloat(at[2]!) / 100 : parseFloat(at[2]!) / length,
          }
        : { colour: stop, at: NaN };
    });
  if (positions.length < 2 || positions.length > 16384) return null;
  if (Number.isNaN(positions[0]!.at)) positions[0]!.at = 0;
  if (Number.isNaN(positions.at(-1)!.at)) positions.at(-1)!.at = 1;
  // Resolve descending stops before interpolating omitted positions.
  let previous = positions[0]!.at;
  for (const stop of positions)
    if (Number.isFinite(stop.at)) previous = stop.at = Math.max(stop.at, previous);
  // Stops with no place are spread evenly between those that have one.
  for (let i = 1; i < positions.length; i++) {
    if (!Number.isNaN(positions[i]!.at)) continue;
    let next = i;
    while (Number.isNaN(positions[next]!.at)) next++;
    for (let k = i; k < next; k++)
      positions[k]!.at =
        positions[i - 1]!.at +
        ((positions[next]!.at - positions[i - 1]!.at) * (k - i + 1)) / (next - i + 1);
  }
  // Canvas interpolates straight channels. Approximate premultiplied
  // CSS transitions and non-central color hints with intermediate stops.
  const placed: typeof positions = [];
  for (let i = 0; i < positions.length; i++) {
    const current = positions[i]!;
    if (!current.colour) continue;
    const prior = placed.at(-1);
    if (prior && current.at > prior.at) {
      const hint = positions[i - 1]!;
      const midpoint = hint.colour ? 0.5 : (hint.at - prior.at) / (current.at - prior.at);
      if (midpoint <= 0) placed.push({ ...current, at: prior.at });
      else if (midpoint >= 1) placed.push({ ...prior, at: current.at });
      else if (midpoint === 0.5 && alpha(prior.colour) === 0 && current.colour.startsWith("rgb(")) {
        placed.push({
          at: prior.at,
          colour: current.colour.replace("rgb(", "rgba(").replace(")", ", 0)"),
        });
      } else if (
        midpoint === 0.5 &&
        alpha(current.colour) === 0 &&
        prior.colour.startsWith("rgb(")
      ) {
        placed.push({
          at: current.at,
          colour: prior.colour.replace("rgb(", "rgba(").replace(")", ", 0)"),
        });
      } else if (midpoint !== 0.5 || alpha(prior.colour) !== alpha(current.colour)) {
        if (placed.length > 16360) return null;
        const exponent = Math.log(0.5) / Math.log(midpoint);
        for (let k = 1; k < 24; k++) {
          const fraction = k / 24;
          const t = (1 - Math.cos(fraction * Math.PI)) / 2;
          const at = prior.at + (current.at - prior.at) * t;
          placed.push({ at, colour: mixColor(prior.colour, current.colour, t ** exponent) });
        }
      }
    }
    placed.push(current);
  }
  if (placed.length < 2) return null;
  const first = placed[0]!.at;
  const period = placed.at(-1)!.at - first;
  if (repeating && period === 0) return placed.at(-1)!.colour;
  const start = repeating ? Math.floor(-first / period) : 0;
  const end = repeating ? Math.ceil((reach - first) / period) - 1 : 0;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    (end - start + 1) * placed.length > 16384
  )
    return null;
  try {
    let prior: { at: number; colour: string } | undefined;
    for (let cycle = start; cycle <= end; cycle++) {
      for (const stop of placed) {
        const at = (stop.at + cycle * period) / reach;
        if (prior && prior.at < at) {
          // Clip each crossing segment at its interpolated color.
          for (const edge of [0, 1]) {
            if (prior.at < edge && at > edge) {
              made.addColorStop(
                edge,
                mixColor(prior.colour, stop.colour, (edge - prior.at) / (at - prior.at)),
              );
            }
          }
        }
        if (at >= 0 && at <= 1) made.addColorStop(at, stop.colour);
        prior = { at, colour: stop.colour };
      }
    }
    if (!repeating && first > reach) made.addColorStop(0, placed[0]!.colour);
    if (!repeating && placed.at(-1)!.at < 0) made.addColorStop(1, placed.at(-1)!.colour);
  } catch {
    return null;
  }
  return made;
}
export function paintGradient(
  pen: CanvasRenderingContext2D,
  value: string,
  box: DOMRect,
  path?: Path2D,
) {
  const repeating = value.startsWith("repeating-");
  if (repeating) value = value.slice("repeating-".length);
  const radial = /^radial-gradient\((.*)\)$/.exec(value)?.[1];
  const conic = /^conic-gradient\((.*)\)$/.exec(value)?.[1];
  pen.save();
  try {
    if (path) pen.clip(path);
    let fill: CanvasGradient | string | null;
    if (radial || conic) {
      const stops = split((radial || conic)!);
      const header = /^(circle|ellipse|at |from |closest-|farthest-|calc\(|[\d.]+(?:px|%))/.test(
        stops[0]!,
      )
        ? stops.shift()!
        : "";
      const [shape = "", at = "50% 50%"] = header.split(/(?:^| )at /);
      const [x = "50%", y = "50%"] = dimensions(at);
      const cx = offset(x, box.width),
        cy = offset(y, box.height);
      if (!Number.isFinite(cx + cy)) return false;
      pen.translate(box.x + cx, box.y + cy);
      if (conic) {
        const start = parseFloat(shape.replace("from ", "")) || 0;
        fill = addStops(
          pen.createConicGradient(((start - 90) * Math.PI) / 180, 0, 0),
          stops.map((stop) =>
            stop.replace(/(-?[\d.]+)deg/g, (_, v) => String(Number(v) / 3.6) + "%"),
          ),
          1,
          repeating,
        );
      } else {
        const side = shape.includes("closest") ? Math.min : Math.max;
        const dx = side(Math.abs(cx), Math.abs(box.width - cx)),
          dy = side(Math.abs(cy), Math.abs(box.height - cy));
        const sizes = dimensions(shape).filter((s) => /^(?:[\d.]|calc\()/.test(s));
        const circle = shape.includes("circle") || sizes.length === 1;
        const factor = shape.includes("-side") ? 1 : Math.SQRT2;
        const radius = shape.includes("-side") ? side(dx, dy) : Math.hypot(dx, dy);
        const rx = sizes[0] ? offset(sizes[0], box.width) : circle ? radius : dx * factor;
        const ry = sizes[1] ? offset(sizes[1], box.height) : circle ? rx : dy * factor;
        if (!(rx > 0 && ry > 0)) return false;
        // Explicit radii and closest-side gradients can finish well
        // before the last corner. Continue the period all the way out.
        const reach = Math.max(
          1,
          Math.hypot(
            Math.max(Math.abs(cx), Math.abs(box.width - cx)) / rx,
            Math.max(Math.abs(cy), Math.abs(box.height - cy)) / ry,
          ),
        );
        pen.scale(1, ry / rx);
        fill = addStops(
          pen.createRadialGradient(0, 0, 0, 0, 0, rx * reach),
          stops,
          rx,
          repeating,
          reach,
        );
      }
    } else fill = gradient(pen, value, repeating, box);
    if (!fill) return false;
    pen.fillStyle = fill;
    pen.fill();
    return true;
  } finally {
    pen.restore();
  }
}
