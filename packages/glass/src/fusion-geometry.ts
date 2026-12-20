import type { FusionShape } from "./fusion.js";
import type { OpticalPoint } from "./refraction.js";
type DistanceField = ((x: number, y: number) => OpticalPoint) & {
  signedDistance(x: number, y: number): number;
  materialRows?: { top: number; height: number; count: number };
  roundedRect?: { x: number; y: number; width: number; height: number; radius: number };
};
export type FusionEdgePixels = Uint8Array & { indices?: number[] };

function corner(shape: FusionShape, index: number) {
  return shape.corners?.[index] ?? shape.radius;
}

function verticalCorner(shape: FusionShape, index: number) {
  return shape.cornersY?.[index] ?? corner(shape, index);
}
// The two columns map local normals into the paint plane. Dotting
// them with a screen offset maps the point back to member coordinates.
// Rotations and reflections already have their own dual basis.
export function dualAxes(axes: NonNullable<FusionShape["axes"]>) {
  const [a, b, c, d] = axes;
  if (Math.abs(a * c + b * d) < 1e-6) return axes;
  const det = a * d - b * c;
  return [d / det, -c / det, -b / det, a / det] as const;
}

export function planePoint(shape: FusionShape, x: number, y: number) {
  const { axes, width, height } = shape;
  if (!axes) return { x: shape.x + x, y: shape.y + y, w: 1 };
  const u = x - width / 2 - (shape.anchor?.[0] ?? 0),
    v = y - height / 2 - (shape.anchor?.[1] ?? 0);
  const w = shape.perspective ? 1 + shape.perspective[0] * u + shape.perspective[1] * v : 1;
  return {
    w,
    x: shape.x + width / 2 + (axes[0] * u + axes[2] * v) / w,
    y: shape.y + height / 2 + (axes[1] * u + axes[3] * v) / w,
  };
}

export function groupedGeometry(
  shapes: FusionShape[],
): { progress: number; hull: FusionShape } | undefined {
  if (shapes.length < 2 || shapes.some((s) => s.perspective)) return undefined;
  if (shapes.some((shape) => shape.axes)) {
    // Only parallel members can share a rectangular hull. Build it in
    // their common coordinate system, then return its center to the plane.
    const axes = shapes[0]!.axes;
    if (
      !axes ||
      shapes.some((s) => !s.axes || axes.some((v, i) => Math.abs(v - s.axes![i]!) > 1e-6))
    )
      return;
    const [a, b, c, d] = axes;
    const dual = dualAxes(axes);
    const group = groupedGeometry(
      shapes.map(({ x, y, width, height, ...shape }) => {
        const u = x + width / 2,
          v = y + height / 2;
        return {
          ...shape,
          axes: undefined,
          width,
          height,
          x: dual[0] * u + dual[1] * v - width / 2,
          y: dual[2] * u + dual[3] * v - height / 2,
        };
      }),
    )!;
    const hull = group.hull;
    const u = hull.x + hull.width / 2,
      v = hull.y + hull.height / 2;
    return {
      progress: group.progress,
      hull: {
        ...hull,
        axes,
        x: a * u + c * v - hull.width / 2,
        y: b * u + d * v - hull.height / 2,
      },
    };
  }
  const xs = shapes.map((s) => s.x + s.width / 2),
    ys = shapes.map((s) => s.y + s.height / 2);
  const vertical = Math.max(...ys) - Math.min(...ys) > Math.max(...xs) - Math.min(...xs);
  const ordered = [...shapes].sort((a, b) => (vertical ? a.y - b.y : a.x - b.x));
  let progress = 0;
  for (let i = 1; i < ordered.length; i++) {
    const a = ordered[i - 1]!,
      b = ordered[i]!;
    const aRadius = Math.min(a.width, a.height) / 2,
      bRadius = Math.min(b.width, b.height) / 2;
    progress += vertical
      ? (corner(a, 2) + corner(a, 3)) / (2 * aRadius) +
        (corner(b, 0) + corner(b, 1)) / (2 * bRadius)
      : (corner(a, 1) + corner(a, 2)) / (2 * aRadius) +
        (corner(b, 0) + corner(b, 3)) / (2 * bRadius);
  }
  const first = ordered[0]!,
    last = ordered.at(-1)!;
  const x = Math.min(...shapes.map((s) => s.x)),
    y = Math.min(...shapes.map((s) => s.y));
  const fraction = progress / (2 * (ordered.length - 1));
  return {
    progress: fraction > 1 - 1e-4 ? 1 : Math.min(1, Math.max(0, fraction)),
    hull: {
      ...(first.cornersY || last.cornersY
        ? {
            cornersY: vertical
              ? ([
                  verticalCorner(first, 0),
                  verticalCorner(first, 1),
                  verticalCorner(last, 2),
                  verticalCorner(last, 3),
                ] as const)
              : ([
                  verticalCorner(first, 0),
                  verticalCorner(last, 1),
                  verticalCorner(last, 2),
                  verticalCorner(first, 3),
                ] as const),
          }
        : {}),
      x,
      y,
      width: Math.max(...shapes.map((s) => s.x + s.width)) - x,
      height: Math.max(...shapes.map((s) => s.y + s.height)) - y,
      radius: first.radius,
      corners: vertical
        ? ([corner(first, 0), corner(first, 1), corner(last, 2), corner(last, 3)] as const)
        : ([corner(first, 0), corner(last, 1), corner(last, 2), corner(first, 3)] as const),
    },
  };
}

// Elliptical corners and corners crossing the midpoint cannot be selected
// by quadrant alone. Intersect each active arc with the four straight edges.
// Project onto the arc with bounded Newton steps in unit-circle coordinates.
// The same calculation in scene-fusion.ts drives GPU refraction.
// Normalized coordinates are usually small. Avoid the generic variadic
// hypot path but keep its overflow/underflow behaviour for extreme scales.
function norm2(x: number, y: number) {
  const square = x * x + y * y;
  return square > 1e-290 && square < 1e290 ? Math.sqrt(square) : Math.hypot(x, y);
}
function curvedField(
  shape: FusionShape & { separateArcs: boolean },
  px: number,
  py: number,
  out: { x: number; y: number },
) {
  const hw = shape.width / 2,
    hh = shape.height / 2;
  const dx = hw - Math.abs(px),
    dy = hh - Math.abs(py);
  let distance = Math.min(dx, dy);
  out.x = dx < dy ? Math.sign(px) : 0;
  out.y = dx < dy ? 0 : Math.sign(py);
  // An arc confined to its quadrant cannot participate across an axis.
  // At the axes keep the original tie order and both candidate normals.
  const single = shape.separateArcs && Math.abs(px) > 1e-7 && Math.abs(py) > 1e-7;
  const start = single ? (py < 0 ? (px < 0 ? 0 : 1) : px < 0 ? 3 : 2) : 0;
  const stop = single ? start + 1 : 4;
  for (let i = start; i < stop; i++) {
    const sx = i === 0 || i === 3 ? -1 : 1,
      sy = i < 2 ? -1 : 1;
    const rx = corner(shape, i),
      ry = shape.cornersY?.[i] ?? rx;
    const x = sx * px - hw + rx,
      y = sy * py - hh + ry;
    if (x < 0 || y < 0 || (x === 0 && y === 0)) continue;
    if (!rx || !ry) {
      const len = norm2(x, y);
      if (-len < distance) {
        distance = -len;
        out.x = (sx * x) / len;
        out.y = (sy * y) / len;
      }
      continue;
    }
    if (rx === ry) {
      const length = norm2(x, y);
      if (rx - length < distance) {
        distance = rx - length;
        out.x = (sx * x) / length;
        out.y = (sy * y) / length;
      }
      continue;
    }
    let u = x / rx,
      v = y / ry;
    const len = norm2(u, v);
    u /= len;
    v /= len;
    // Inside the ellipse a radial seed can converge to the far vertex.
    // Bound the major coordinate by the nearest point on the symmetry
    // axis, where the ellipse normal intersects that axis.
    if (len < 1 && rx !== ry) {
      const delta = rx * rx - ry * ry;
      if (delta > 0 && u * delta > x * rx) {
        u = (x * rx) / delta;
        v = Math.sqrt(Math.max(0, 1 - u * u));
      } else if (delta < 0 && -v * delta > y * ry) {
        v = (-y * ry) / delta;
        u = Math.sqrt(Math.max(0, 1 - v * v));
      }
    }
    for (let j = 0; j < 3; j++) {
      const ax = rx * u,
        ay = ry * v,
        tx = -rx * v,
        ty = ry * u;
      const curvature = tx * tx + ty * ty + (x - ax) * ax + (y - ay) * ay;
      if (curvature <= 0) break;
      const step = ((x - ax) * tx + (y - ay) * ty) / curvature;
      const a = Math.max(0, u - v * step),
        b = Math.max(0, v + u * step);
      const norm = norm2(a, b);
      u = a / norm;
      v = b / norm;
    }
    const nx = u / rx,
      ny = v / ry,
      norm = norm2(nx, ny);
    const d = ((u * rx - x) * nx + (v * ry - y) * ny) / norm;
    if (d < distance) {
      distance = d;
      out.x = (sx * nx) / norm;
      out.y = (sy * ny) / norm;
    }
  }
  return distance;
}

/** The isolated rounded-rectangle lens and the neck use the same distance convention. */
export function fusionGeometry(
  shapes: FusionShape[],
  spacing: number,
  grouped = false,
): DistanceField {
  const group = grouped ? groupedGeometry(shapes) : undefined;
  const hull = group ? fusionGeometry([group.hull], 0) : undefined;
  const progress = group?.progress ?? 1;
  const limit = Math.min(...shapes.map((s) => Math.min(s.width, s.height)));
  const blends = shapes.map((_, index) => {
    if (!index) return 0;
    if (grouped) return Math.min(4, limit / 4);
    // A fixed smooth union keeps the neck rounded as contact increases. Its
    // zero contour pinches naturally instead of replacing the field at a gap cutoff.
    return Math.min(limit, Math.max(0, spacing));
  });
  const lenses = shapes.map((shape, index) => {
    const dual = shape.axes && dualAxes(shape.axes);
    return {
      separateArcs:
        !!shape.cornersY &&
        shape.cornersY.every(
          (ry, i) => ry <= shape.height / 2 && corner(shape, i) <= shape.width / 2,
        ),
      warped: !!shape.perspective || dual !== shape.axes,
      dual,
      ...shape,
      halfWidth: shape.width / 2,
      halfHeight: shape.height / 2,
      thickness: Math.min(24, Math.max(8, Math.min(shape.width, shape.height) * 0.2)),
      blend: blends[index]!,
    };
  });
  const normal = { x: 0, y: 0 };
  // The inverse-transpose gradient converts the local signed distance
  // to screen pixels. Normalize before blending, so a shear cannot give
  // one lens extra weight at the neck or change the width of a flat rim.
  let warpedY = 0;
  function warpedField(shape: (typeof lenses)[number], px: number, py: number) {
    const gx = shape.perspective?.[0] ?? 0,
      gy = shape.perspective?.[1] ?? 0;
    const w = 1 - gx * px - gy * py;
    if (w <= 1e-5) {
      normal.x = normal.y = warpedY = 0;
      return -1e6;
    }
    px /= w;
    py /= w;
    warpedY = py + (shape.anchor?.[1] ?? 0);
    const distance = curvedField(shape, px + (shape.anchor?.[0] ?? 0), warpedY, normal);
    // Project the local tangent n·p=k. Its screen normal is A^-T(n+k g).
    const k = normal.x * px + normal.y * py + distance;
    const u = normal.x + gx * k,
      v = normal.y + gy * k;
    const [a, b, c, d] = shape.dual!;
    const x = a * u + c * v,
      y = b * u + d * v;
    const stretch = Math.hypot(x, y) || Math.hypot(a, b);
    normal.x = x / stretch;
    normal.y = y / stretch;
    return (distance * w) / stretch;
  }
  const sample = (x: number, y: number): OpticalPoint => {
    let distance = -Infinity;
    let nx = 0,
      ny = 0,
      localY = 0,
      localHeight = 1,
      thickness = 0;
    for (let index = 0; index < lenses.length; index++) {
      const shape = lenses[index]!;
      const blend = shape.blend;
      const dx = x - shape.x - shape.halfWidth,
        dy = y - shape.y - shape.halfHeight;
      const axes = shape.dual;
      const px = axes ? axes[0] * dx + axes[1] * dy : dx;
      const py = axes ? axes[2] * dx + axes[3] * dy : dy;
      let d: number, sx: number, sy: number;
      if (shape.cornersY || shape.warped) {
        d = shape.warped ? warpedField(shape, px, py) : curvedField(shape, px, py, normal);
        sx = normal.x;
        sy = normal.y;
      } else {
        const radius = shape.corners?.[py < 0 ? (px < 0 ? 0 : 1) : px < 0 ? 3 : 2] ?? shape.radius;
        const qx = Math.abs(px) - (shape.halfWidth - radius);
        const qy = Math.abs(py) - (shape.halfHeight - radius);
        const ox = Math.max(qx, 0),
          oy = Math.max(qy, 0);
        const length = Math.sqrt(ox * ox + oy * oy);
        d = radius - length - Math.min(Math.max(qx, qy), 0);
        sx = length ? (ox / length) * Math.sign(px) : qx > qy ? Math.sign(px) : 0;
        sy = length ? (oy / length) * Math.sign(py) : qx > qy ? 0 : Math.sign(py);
      }
      const weight =
        Number.isFinite(distance) && blend > 0
          ? Math.max(0, Math.min(1, 0.5 + (0.5 * (d - distance)) / blend))
          : d > distance
            ? 1
            : 0;
      if (weight === 0) continue;
      if (axes && !shape.warped) {
        const worldX = axes[0] * sx + axes[2] * sy;
        sy = axes[1] * sx + axes[3] * sy;
        sx = worldX;
      }
      const row = axes ? (shape.warped ? warpedY : py) + shape.halfHeight : y - shape.y;
      if (weight === 1) {
        distance = d;
        nx = sx;
        ny = sy;
        localY = row;
        localHeight = shape.height;
        thickness = shape.thickness;
        continue;
      }
      distance = Number.isFinite(distance)
        ? distance * (1 - weight) + d * weight + blend * weight * (1 - weight)
        : d;
      nx = nx * (1 - weight) + sx * weight;
      ny = ny * (1 - weight) + sy * weight;
      localY = localY * (1 - weight) + row * weight;
      localHeight = localHeight * (1 - weight) + shape.height * weight;
      thickness = thickness * (1 - weight) + shape.thickness * weight;
    }
    if (hull && progress < 1) {
      const joined = hull(x, y);
      distance = joined.distance * (1 - progress) + distance * progress;
      nx = joined.nx * (1 - progress) + nx * progress;
      ny = joined.ny * (1 - progress) + ny * progress;
      localY = joined.localY! * (1 - progress) + localY * progress;
      localHeight = joined.localHeight! * (1 - progress) + localHeight * progress;
      thickness = joined.thickness! * (1 - progress) + thickness * progress;
    }
    const length = Math.sqrt(nx * nx + ny * ny) || 1;
    return { distance, nx: nx / length, ny: ny / length, localY, localHeight, thickness };
  };
  const rectangle =
    group?.progress === 0 ? group.hull : shapes.length === 1 ? shapes[0] : undefined;
  if (
    rectangle &&
    !rectangle.axes &&
    !rectangle.cornersY &&
    (!rectangle.corners || rectangle.corners.every((r) => r === rectangle.radius))
  )
    (sample as DistanceField).roundedRect = rectangle;
  const first = shapes[0];
  if (
    first &&
    first.height > 0 &&
    shapes.every((shape) => !shape.axes && shape.y === first.y && shape.height === first.height) &&
    (!group || (group.hull.y === first.y && group.hull.height === first.height))
  )
    (sample as DistanceField).materialRows = {
      top: first.y,
      height: first.height,
      count: shapes.length + (group ? 1 : 0),
    };
  // Contour coverage needs only distance, not normals or local material coordinates.
  sample.signedDistance = (x: number, y: number) => {
    let distance = -Infinity;
    for (let index = 0; index < lenses.length; index++) {
      const shape = lenses[index]!;
      const blend = shape.blend;
      const dx = x - shape.x - shape.halfWidth,
        dy = y - shape.y - shape.halfHeight;
      const axes = shape.dual;
      const px = axes ? axes[0] * dx + axes[1] * dy : dx;
      const py = axes ? axes[2] * dx + axes[3] * dy : dy;
      // The straight sides bound every active elliptical arc from above.
      // If even that bound cannot enter the blend, this member contributes
      // exactly zero. A warped field needs its projected gradient first.
      if (
        !shape.warped &&
        Math.min(shape.halfWidth - Math.abs(px), shape.halfHeight - Math.abs(py)) <
          distance - blend - 1e-7
      )
        continue;
      let d: number;
      if (shape.warped) d = warpedField(shape, px, py);
      else if (shape.cornersY) d = curvedField(shape, px, py, normal);
      else {
        const radius = shape.corners?.[py < 0 ? (px < 0 ? 0 : 1) : px < 0 ? 3 : 2] ?? shape.radius;
        const qx = Math.abs(px) - (shape.halfWidth - radius);
        const qy = Math.abs(py) - (shape.halfHeight - radius);
        const ox = Math.max(qx, 0),
          oy = Math.max(qy, 0);
        d = radius - Math.sqrt(ox * ox + oy * oy) - Math.min(Math.max(qx, qy), 0);
      }
      const delta = blend > 0 ? Math.max(blend - Math.abs(d - distance), 0) / blend : 0;
      distance = Math.max(distance, d) + delta * delta * blend * 0.25;
    }
    return hull && progress < 1
      ? hull.signedDistance(x, y) * (1 - progress) + distance * progress
      : distance;
  };
  return sample;
}

// Contour tracing adapted from onlymoein/liquidglass 89f8b736 (MIT).
// Copyright (c) 2026 Kelvin Zhang and Moein Saharkhiz.
// Modified: shared positive distance field, per-corner geometry and subpixel interpolation.
export function fusionOutline(
  width: number,
  height: number,
  shapes: FusionShape[],
  spacing: number,
  grouped = false,
  edgePixels?: FusionEdgePixels,
) {
  const path = fusionPath(width, height, shapes, spacing, grouped, edgePixels);
  return outlineURL(width, height, path);
}
export function outlineURL(width: number, height: number, path: string) {
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path fill="white" d="${path}"/></svg>`)}`;
}

// The path is serialized synchronously. No frame retains these scratch arrays.
let scratch: ReturnType<typeof gridStorage> | undefined;
function gridStorage(size: number) {
  return {
    field: new Float32Array(size),
    next: new Int32Array(2 * size),
    px: new Float64Array(2 * size),
    py: new Float64Array(2 * size),
    located: new Uint8Array(2 * size),
    order: new Int32Array(2 * size),
  };
}
// One coordinate of each crossing lies exactly on the 1.5px grid.
// Bound the shared string table independently of consumer canvas size.
const gridLabels: string[] = [];
function coordinate(value: number) {
  const index = value / 1.5;
  if (index >= 0 && index < 4096 && Number.isInteger(index))
    return (gridLabels[index] ??= value.toFixed(2));
  return value.toFixed(2);
}

export function fusionPath(
  width: number,
  height: number,
  shapes: FusionShape[],
  spacing: number,
  grouped = false,
  edgePixels?: FusionEdgePixels,
  fieldSample = fusionGeometry(shapes, spacing, grouped),
) {
  if (edgePixels) edgePixels.indices = [];
  const distance = fieldSample.signedDistance;
  const step = 1.5;
  // Close unbounded contours with one extra ring outside the paint plane.
  const pad = shapes.some((shape) => shape.crop) ? 1 : 0;
  const columns = Math.ceil(width / step) + 1 + 2 * pad;
  const rows = Math.ceil(height / step) + 1 + 2 * pad;
  // Smooth max preserves the unit Lipschitz bound of ordinary round boxes.
  // Skip only samples farther than one grid step from the zero set. Every
  // endpoint used to interpolate an actual crossing remains exact.
  const advance =
    !pad &&
    !grouped &&
    shapes.every(
      (s) =>
        !s.axes &&
        !s.cornersY &&
        !s.perspective &&
        Math.max(...(s.corners ?? [s.radius])) <= Math.min(s.width, s.height) / 2,
    );
  const size = columns * rows;
  const grid = scratch && scratch.field.length >= size ? scratch : gridStorage(size);
  if (size <= 131072) scratch = grid;
  const { field, next, px, py, located, order } = grid;
  // The rounded rectangle is contained in its axis-aligned box, and
  // smooth max adds at most blend/4 per join. Skip guaranteed exterior
  // columns even on elliptical shapes. Preserve every crossing endpoint.
  const bounded =
    !grouped && !pad && shapes.length && shapes.every((s) => !s.axes && !s.perspective);
  if (bounded) {
    // The extra grid point on each side keeps both endpoints of every
    // interpolated edge exact. Mark the union of boxes, not its outer hull.
    const reach = ((shapes.length - 1) * Math.max(0, spacing)) / 4;
    field.fill(1, 0, size);
    for (const s of shapes) {
      const left = Math.max(0, Math.floor((s.x - reach) / step) - 1);
      const right = Math.min(columns, Math.ceil((s.x + s.width + reach) / step) + 2);
      const top = Math.max(0, Math.floor((s.y - reach) / step) - 1);
      const bottom = Math.min(rows, Math.ceil((s.y + s.height + reach) / step) + 2);
      if (left >= right) continue;
      for (let row = top; row < bottom; row++)
        field.fill(0, row * columns + left, row * columns + right);
    }
    if (!advance) {
      // A rounded box never extends beyond its straight sides. Their
      // ordered smooth union is a 1-Lipschitz upper bound even when the
      // actual field uses iterative elliptical distances. Skip only spans
      // whose four-neighbours must also remain outside the contour.
      const blend = Math.min(
        Math.max(0, spacing),
        ...shapes.map((s) => Math.min(s.width, s.height)),
      );
      for (let row = 0; row < rows; row++) {
        const y = row * step;
        for (let col = 0; col < columns; col++) {
          const start = row * columns + col;
          if (field[start] !== 0) continue;
          const x = col * step;
          let upper = -Infinity;
          for (let k = 0; k < shapes.length; k++) {
            const s = shapes[k]!;
            const side = Math.min(x - s.x, s.x + s.width - x, y - s.y, s.y + s.height - y);
            const delta = blend > 0 ? Math.max(blend - Math.abs(side - upper), 0) / blend : 0;
            upper = Math.max(upper, side) + delta * delta * blend * 0.25;
          }
          if (upper < -step - 1e-6) {
            const skip = Math.min(columns - col, Math.floor((-upper - 1e-6) / step));
            field.fill(1, start, start + skip);
            col += skip - 1;
          } else if (upper > step) col += Math.floor(upper / step);
        }
      }
      // At each row inset by the widest possible corner. An interior
      // point lies behind every ellipse tangent, including the iterative
      // solver's final tangent. Leave both interpolation endpoints intact.
      for (const s of shapes) {
        const rx = s.corners ? Math.max(...s.corners) : s.radius;
        const ry = s.cornersY ? Math.max(...s.cornersY) : rx;
        const top = Math.max(0, Math.floor(s.y / step) + 2);
        const bottom = Math.min(rows, Math.ceil((s.y + s.height) / step) - 1);
        for (let row = top; row < bottom; row++) {
          const y = row * step - s.y;
          const depth = Math.min(y, s.height - y) - step;
          const q = depth < ry ? 1 - depth / ry : 0;
          const inset = rx * (1 - Math.sqrt(Math.max(0, 1 - q * q)));
          const left = Math.max(0, Math.floor((s.x + inset) / step) + 2);
          const right = Math.min(columns, Math.ceil((s.x + s.width - inset) / step) - 1);
          if (left < right) field.fill(-1, row * columns + left, row * columns + right);
        }
      }
    }
  }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (bounded && field[row * columns + column] !== 0) continue;
      const value =
        pad && (row === 0 || column === 0 || row === rows - 1 || column === columns - 1)
          ? 1
          : -distance((column - pad) * step, (row - pad) * step);
      const start = row * columns + column;
      field[start] = value;
      if (advance && Math.abs(value) > step * 2) {
        const skip = Math.min(columns - column - 1, Math.floor(Math.abs(value) / step - 1.00001));
        field.fill(value, start + 1, start + 1 + skip);
        column += skip;
      }
    }
  }
  const at = (column: number, row: number) => field[row * columns + column]!;
  // Directed grid-edge indices retain the original insertion/tracing order
  // without constructing string keys or allocating a point object per edge.
  const slots = columns * rows * 2;

  located.fill(0, 0, slots);
  let links = 0;
  const link = (from: number, to: number) => {
    if (next[from] === -1) order[links++] = from;
    next[from] = to;
  };
  const edge = (column: number, row: number, across: boolean) => {
    const key = (row * columns + column) * 2 + (across ? 1 : 0);
    if (!located[key]) {
      const a = at(column, row),
        b = across ? at(column + 1, row) : at(column, row + 1);
      const t = a / (a - b);
      px[key] = (column - pad + (across ? t : 0)) * step;
      py[key] = (row - pad + (across ? 0 : t)) * step;
      next[key] = -1;
      located[key] = 1;
    }
    return key;
  };
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const a = at(column, row) < 0;
      const b = at(column + 1, row) < 0;
      const c = at(column + 1, row + 1) < 0;
      const d = at(column, row + 1) < 0;
      if (a === b && b === c && c === d) continue;
      const code = (a ? 8 : 0) | (b ? 4 : 0) | (c ? 2 : 0) | (d ? 1 : 0);
      switch (code) {
        case 1:
          link(edge(column, row + 1, true), edge(column, row, false));
          break;
        case 2:
          link(edge(column + 1, row, false), edge(column, row + 1, true));
          break;
        case 3:
          link(edge(column + 1, row, false), edge(column, row, false));
          break;
        case 4:
          link(edge(column, row, true), edge(column + 1, row, false));
          break;
        case 5:
          link(edge(column, row, true), edge(column, row, false));
          link(edge(column, row + 1, true), edge(column + 1, row, false));
          break;
        case 6:
          link(edge(column, row, true), edge(column, row + 1, true));
          break;
        case 7:
          link(edge(column, row, true), edge(column, row, false));
          break;
        case 8:
          link(edge(column, row, false), edge(column, row, true));
          break;
        case 9:
          link(edge(column, row + 1, true), edge(column, row, true));
          break;
        case 10:
          link(edge(column, row, false), edge(column, row + 1, true));
          link(edge(column + 1, row, false), edge(column, row, true));
          break;
        case 11:
          link(edge(column + 1, row, false), edge(column, row, true));
          break;
        case 12:
          link(edge(column, row, false), edge(column + 1, row, false));
          break;
        case 13:
          link(edge(column, row + 1, true), edge(column + 1, row, false));
          break;
        case 14:
          link(edge(column, row, false), edge(column, row + 1, true));
          break;
      }
    }
  }
  const pixelWidth = Math.ceil(width * 2),
    pixelHeight = Math.ceil(height * 2);
  const mark = (from: number, to: number) => {
    if (!edgePixels) return;
    // Two device pixels cover antialiasing and the one-pixel inner erosion.
    const left = Math.max(0, Math.floor(Math.min(px[from]!, px[to]!) * 2 - 2));
    const right = Math.min(pixelWidth, Math.ceil(Math.max(px[from]!, px[to]!) * 2 + 2));
    const top = Math.max(0, Math.floor(Math.min(py[from]!, py[to]!) * 2 - 2));
    const bottom = Math.min(pixelHeight, Math.ceil(Math.max(py[from]!, py[to]!) * 2 + 2));
    for (let row = top; row < bottom; row++)
      for (let column = left; column < right; column++) {
        const index = row * pixelWidth + column;
        if (edgePixels[index]) continue;
        edgePixels[index] = 1;
        edgePixels.indices!.push(index);
      }
  };
  let path = "";
  // Coordinates are complete. Reuse their validity flags for tracing.
  const unvisited = located;
  for (let index = 0; index < links; index++) {
    const start = order[index]!;
    if (!unvisited[start]) continue;
    let key = start,
      previous = -1;
    let first = true;
    while (key >= 0 && unvisited[key]) {
      unvisited[key] = 0;
      const x = px[key]!,
        y = py[key]!;
      if (previous >= 0) mark(previous, key);
      path += `${first ? "M" : "L"}${coordinate(x)} ${coordinate(y)}`;
      first = false;
      previous = key;
      key = next[key]!;
    }
    if (previous >= 0) mark(previous, start);
    path += "Z";
  }
  return path;
}
