import { maskImage } from "./scene-css.js";
import { horizonBox, touchesHorizon } from "./scene-horizon.js";
import { composedParent } from "./scene-coverage.js";
import { aroundOrigin, layerMatrix, screenAxes } from "./scene-transform.js";
import type { BackdropReads } from "./backdrop-scheduler.js";
import type { DepthStack } from "./scene-depth.js";
// The four corners of a flat CSS box share a projective map. Retain the
// homogeneous divisor until sampling, including on the Canvas 2D backend.
function plane(m: DOMMatrixReadOnly) {
  return new DOMMatrixReadOnly([
    m.m11,
    m.m12,
    0,
    m.m14,
    m.m21,
    m.m22,
    0,
    m.m24,
    0,
    0,
    1,
    0,
    m.m41,
    m.m42,
    0,
    m.m44,
  ]);
}

export function projectLayer(
  node: HTMLElement,
  style: CSSStyleDeclaration,
  matrix: DOMMatrixReadOnly,
  rect: DOMRect,
  camera?: { style: CSSStyleDeclaration; rect: DOMRect },
  ancestor?: DOMMatrixReadOnly,
) {
  const width = node.offsetWidth,
    height = node.offsetHeight;
  const local = aroundOrigin(matrix, style);
  const eye = new DOMMatrix();
  if (camera) {
    const [x = 0, y = 0] = camera.style.perspectiveOrigin.split(" ").map(parseFloat);
    eye.m34 = -1 / Math.max(1, parseFloat(camera.style.perspective));
    eye.m31 = (camera.rect.left + x) * eye.m34;
    eye.m32 = (camera.rect.top + y) * eye.m34;
  }
  // Under a second camera the layout translation changes w too. Each
  // viewport edge touches one extremal corner. Solve its linear constraint
  // after multiplying through by w, using all four edges for subpixel boxes.
  const basis = ancestor ? ancestor.multiply(eye) : eye;
  const points: { p: DOMPoint; q: DOMPoint }[] = [];
  for (const x of [0, width])
    for (const y of [0, height]) {
      const p = local.transformPoint({ x, y });
      if (!p.w) return;
      points.push({ p, q: basis.transformPoint(p) });
    }
  let xx = 0,
    xy = 0,
    yy = 0,
    bx = 0,
    by = 0;
  function edge(axis: "x" | "y", target: number, low: boolean) {
    const x = (axis === "x" ? basis.a : basis.b) - target * basis.m14;
    const y = (axis === "x" ? basis.c : basis.d) - target * basis.m24;
    const values = points.map(({ p, q }) => (target * q.w - q[axis]) / p.w);
    const value = low ? Math.max(...values) : Math.min(...values);
    xx += x * x;
    xy += x * y;
    yy += y * y;
    bx += value * x;
    by += value * y;
  }
  edge("x", rect.left, true);
  edge("x", rect.right, false);
  edge("y", rect.top, true);
  edge("y", rect.bottom, false);
  const det = xx * yy - xy * xy;
  if (!(det > 0)) return;
  const tx = (bx * yy - by * xy) / det,
    ty = (by * xx - bx * xy) / det;
  function error(placed: DOMMatrixReadOnly) {
    const corners = points.map(({ p }) => placed.transformPoint(p));
    const xs = corners.map((p) => p.x / p.w),
      ys = corners.map((p) => p.y / p.w);
    return Math.max(
      Math.abs(Math.min(...xs) - rect.left),
      Math.abs(Math.max(...xs) - rect.right),
      Math.abs(Math.min(...ys) - rect.top),
      Math.abs(Math.max(...ys) - rect.bottom),
    );
  }
  let placed = basis.translate(tx, ty);
  if (points.some(({ p, q }) => p.w <= 0 || q.w <= 0)) {
    // Bounds can include corners behind the eye. The sign of w reverses
    // edge inequalities, so try the four possible contacts on each axis.
    const a = basis.a - rect.left * basis.m14,
      b = basis.c - rect.left * basis.m24;
    const c = basis.b - rect.top * basis.m14,
      d = basis.d - rect.top * basis.m24;
    const denominator = a * d - b * c;
    if (!denominator) return;
    let best = Infinity;
    for (const x of points)
      for (const y of points) {
        const u = (rect.left * x.q.w - x.q.x) / x.p.w,
          v = (rect.top * y.q.w - y.q.y) / y.p.w;
        const candidate = basis.translate(
          (u * d - b * v) / denominator,
          (a * v - u * c) / denominator,
        );
        const delta = error(candidate);
        if (delta < best) {
          best = delta;
          placed = candidate;
        }
      }
  }
  if (!(error(placed) <= 2)) return;
  if (points.every(({ p }) => placed.transformPoint(p).w <= 0)) return "hidden";
  const full = placed.multiply(local);
  const reversed = full.inverse().m33 < 0;
  if (style.backfaceVisibility === "hidden" && reversed) return "hidden";
  const map = plane(full);
  const inverse = map.inverse();
  if (!Number.isFinite(inverse.m11)) return;
  return {
    node,
    full,
    map,
    inverse,
    reversed,
    // Grouping effects flatten descendants before compositing the group.
    preserve:
      style.transformStyle === "preserve-3d" &&
      ["visible", "clip"].includes(style.overflowX) &&
      ["visible", "clip"].includes(style.overflowY) &&
      style.opacity === "1" &&
      style.filter === "none" &&
      (!style.backdropFilter || style.backdropFilter === "none") &&
      style.mixBlendMode === "normal" &&
      style.clipPath === "none" &&
      maskImage(style) === "none" &&
      style.isolation !== "isolate" &&
      !/(paint|strict|content)/.test(style.contain),
    box: new DOMRect(0, 0, width, height),
  };
}

export type Projection = Exclude<ReturnType<typeof projectLayer>, undefined | "hidden">;

// Every measured edge touches an extremal corner. Multiplying through by
// w turns each edge into a linear equation for the unprojected center.
export function localBox(
  { map, inverse }: Projection,
  rect: DOMRect,
  width: number,
  height: number,
  axes?: DOMMatrixReadOnly,
) {
  if (touchesHorizon(inverse, rect)) {
    const recovered = horizonBox(map, rect, axes, false, height, width);
    if (recovered) return recovered;
  }
  let xx = 0,
    xy = 0,
    yy = 0,
    bx = 0,
    by = 0;
  function edge(a: number, b: number, t: number, target: number, sign: number) {
    const x = a - target * map.m14,
      y = b - target * map.m24;
    const u = axes ? x * axes.a + y * axes.b : x,
      v = axes ? x * axes.c + y * axes.d : y;
    const value = target * map.m44 - t + (sign * (Math.abs(u) * width + Math.abs(v) * height)) / 2;
    xx += x * x;
    xy += x * y;
    yy += y * y;
    bx += value * x;
    by += value * y;
  }
  edge(map.a, map.c, map.e, rect.left, 1);
  edge(map.a, map.c, map.e, rect.right, -1);
  edge(map.b, map.d, map.f, rect.top, 1);
  edge(map.b, map.d, map.f, rect.bottom, -1);
  const det = xx * yy - xy * xy;
  return new DOMRect(
    (bx * yy - by * xy) / det - width / 2,
    (by * xx - bx * xy) / det - height / 2,
    width,
    height,
  );
}

// Clip before dividing by w. Satisfying both opposing viewport edges
// also excludes the part of the plane behind the eye.
export function clipProjection(
  m: DOMMatrixReadOnly,
  bounds: DOMRect,
  left: number,
  top: number,
  right: number,
  bottom: number,
) {
  let polygon = [
    { x: left, y: top },
    { x: right, y: top },
    { x: right, y: bottom },
    { x: left, y: bottom },
  ];
  function clip(a: number, b: number, c: number) {
    if (!polygon.length) return;
    const output = [];
    let from = polygon[polygon.length - 1]!;
    let u = a * from.x + b * from.y + c;
    for (const to of polygon) {
      const v = a * to.x + b * to.y + c;
      if (u < 0 !== v < 0) {
        const t = u / (u - v);
        output.push({ x: from.x + t * (to.x - from.x), y: from.y + t * (to.y - from.y) });
      }
      if (v >= 0) output.push(to);
      from = to;
      u = v;
    }
    polygon = output;
  }
  function edge(a: number, b: number, c: number, at: number, sign: number) {
    clip(sign * (a - at * m.m14), sign * (b - at * m.m24), sign * (c - at * m.m44));
  }
  edge(m.a, m.c, m.e, bounds.left, 1);
  edge(m.a, m.c, m.e, bounds.right, -1);
  edge(m.b, m.d, m.f, bounds.top, 1);
  edge(m.b, m.d, m.f, bounds.bottom, -1);
  return polygon;
}

// A nested camera can project a child well outside its parent's border
// box. Include visible overflow in local space before flattening the layer.
export function projectionBounds(projection: Projection, reads: BackdropReads, bounds: DOMRect) {
  const { node, box, inverse } = projection;
  let left = -32,
    top = -32,
    right = box.width + 32,
    bottom = box.height + 32;
  if (!projection.preserve && reads.style(node).overflow === "visible") {
    const contents = (node.shadowRoot ?? node).children;
    if (contents.length > 512) return;
    for (const child of contents) {
      const rect = reads.box(child);
      const l = Math.max(bounds.left, rect.left),
        r = Math.min(bounds.right, rect.right);
      const t = Math.max(bounds.top, rect.top),
        b = Math.min(bounds.bottom, rect.bottom);
      if (l >= r || t >= b) continue;
      for (const x of [l, r])
        for (const y of [t, b]) {
          const p = inverse.transformPoint({ x, y });
          if (p.w <= 0) continue;
          const u = p.x / p.w,
            v = p.y / p.w;
          left = Math.min(left, Math.floor(u) - 2);
          top = Math.min(top, Math.floor(v) - 2);
          right = Math.max(right, Math.ceil(u) + 2);
          bottom = Math.max(bottom, Math.ceil(v) + 2);
        }
    }
  }
  // Clip in local coordinates, before allocating pixels. A screen edge
  // x/w >= left is a linear half-plane while w is positive. This also
  // handles a horizon running through the padding of a steeply tilted card.
  if (node.ownerDocument === document) {
    const polygon = clipProjection(projection.map, bounds, left, top, right, bottom);
    if (polygon.length) {
      const xs = polygon.map((p) => p.x),
        ys = polygon.map((p) => p.y);
      left = Math.max(left, Math.floor(Math.min(...xs)) - 32);
      top = Math.max(top, Math.floor(Math.min(...ys)) - 32);
      right = Math.min(right, Math.ceil(Math.max(...xs)) + 32);
      bottom = Math.min(bottom, Math.ceil(Math.max(...ys)) + 32);
    }
  }
  return new DOMRect(left, top, right - left, bottom - top);
}

// Inverse mapping avoids cracks between triangles and works without WebGL.
// Filter in premultiplied alpha so transparent borders do not darken the face.
export function drawProjection(
  pen: CanvasRenderingContext2D,
  layer: CanvasRenderingContext2D,
  projection: Projection,
  area: DOMRect,
  frame?: DOMMatrixReadOnly,
  stack?: DepthStack,
  index = 0,
  blend = "normal",
  render?: (background: CanvasRenderingContext2D) => boolean,
) {
  const full = frame ? frame.multiply(projection.full) : projection.full;
  const map = frame ? plane(full) : projection.map;
  const inverse = frame ? map.inverse() : projection.inverse;
  const device = pen.getTransform();
  const screen = device.multiply(map);
  const corners = [];
  for (const x of [area.left, area.right])
    for (const y of [area.top, area.bottom]) {
      const p = screen.transformPoint({ x, y });
      if (!(p.w > 0)) {
        // The projected bounds are unbounded. The destination is finite,
        // and the inverse sampler rejects pixels on the far side.
        corners.push({ x: 0, y: 0 }, { x: pen.canvas.width, y: pen.canvas.height });
        continue;
      }
      corners.push({ x: p.x / p.w, y: p.y / p.w });
    }
  const left = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.x))));
  const top = Math.max(0, Math.floor(Math.min(...corners.map((p) => p.y))));
  const width = Math.min(pen.canvas.width, Math.ceil(Math.max(...corners.map((p) => p.x)))) - left;
  const height = Math.min(pen.canvas.height, Math.ceil(Math.max(...corners.map((p) => p.y)))) - top;
  if (width <= 0 || height <= 0) return true;
  if (width * height > 4194304) return false;
  const m = inverse.multiply(device.inverse());
  const sample = () =>
    samplePixels(layer, layer.getTransform().multiply(m), left, top, width, height);
  const region = new DOMRect(left, top, width, height);
  if (stack && render)
    return stack.insert(
      index,
      region,
      full.multiply(m),
      blend,
      (background) => render(background) && sample(),
    );
  const out = sample();
  if (!out) return out === null;
  if (stack) return stack.insert(index, region, full.multiply(m), blend, out);
  layer.canvas.width = width;
  layer.canvas.height = height;
  layer.putImageData(out, 0, 0);
  pen.save();
  pen.resetTransform();
  pen.drawImage(layer.canvas, left, top);
  pen.restore();
  return true;
}

// Express the already painted background in the projected layer's pixel
// coordinates before clipping and filtering it with the ordinary CSS painter.
export function projectBackdrop(
  parent: CanvasRenderingContext2D,
  local: CanvasRenderingContext2D,
  projection: Projection,
  frame?: DOMMatrixReadOnly,
) {
  const map = frame ? plane(frame.multiply(projection.full)) : projection.map;
  const m = parent.getTransform().multiply(map).multiply(local.getTransform().inverse());
  const { width, height } = local.canvas;
  const pixels = samplePixels(parent, m, 0, 0, width, height);
  if (pixels === false) return;
  const layer = document.createElement("canvas");
  layer.width = width;
  layer.height = height;
  const ctx = layer.getContext("2d");
  if (!ctx) return;
  if (pixels) ctx.putImageData(pixels, 0, 0);
  return layer;
}

function samplePixels(
  layer: CanvasRenderingContext2D,
  m: DOMMatrixReadOnly,
  left: number,
  top: number,
  width: number,
  height: number,
) {
  const w = layer.canvas.width,
    h = layer.canvas.height;
  let src: Uint8ClampedArray;
  try {
    src = layer.getImageData(0, 0, w, h).data;
  } catch {
    // A nested image or canvas can make this plane unreadable.
    return false;
  }
  const out = layer.createImageData(width, height);
  const dst = out.data;
  // Copy DOMMatrix values once. Accessing the platform getters in the
  // inner loop would cross the JS/DOM boundary nine times per pixel.
  const { m11, m12, m14, m21, m22, m24, m41, m42, m44 } = m;
  let visible = false;
  for (let row = 0; row < height; row++) {
    const y = top + row + 0.5;
    for (let col = 0; col < width; col++) {
      const x = left + col + 0.5;
      const divisor = m14 * x + m24 * y + m44;
      if (divisor <= 0) continue;
      const u = (m11 * x + m21 * y + m41) / divisor - 0.5;
      const v = (m12 * x + m22 * y + m42) / divisor - 0.5;
      if (u < 0 || v < 0 || u >= w - 1 || v >= h - 1) continue;
      const ix = Math.floor(u),
        iy = Math.floor(v),
        fx = u - ix,
        fy = v - iy;
      const i = 4 * (iy * w + ix),
        j = i + 4 * w,
        d = 4 * (row * width + col);
      const a = (1 - fx) * (1 - fy) * src[i + 3]!,
        b = fx * (1 - fy) * src[i + 7]!,
        c = (1 - fx) * fy * src[j + 3]!,
        e = fx * fy * src[j + 7]!;
      const alpha = a + b + c + e;
      if (!alpha) continue;
      visible = true;
      dst[d + 3] = alpha;
      for (let k = 0; k < 3; k++)
        dst[d + k] =
          (a * src[i + k]! + b * src[i + k + 4]! + c * src[j + k]! + e * src[j + k + 4]!) / alpha;
    }
  }
  return visible ? out : null;
}

// A card and its controls share a plane. Undo the camera once during
// measurement and let CSS project the completed material with the card.
const planes = new WeakMap<BackdropReads, Map<HTMLElement, Projection | null | undefined>>();
export function cardPlane(
  source: HTMLElement,
  reads: BackdropReads,
): Projection | null | undefined {
  let cache = planes.get(reads);
  if (!cache) planes.set(reads, (cache = new Map()));
  if (cache.has(source)) return cache.get(source);
  const parent = composedParent(source);
  const outer = parent ? cardPlane(parent, reads) : undefined;
  const style = reads.style(source);
  let plane = outer;
  if (outer !== null && style.display !== "contents") {
    const depth = style.translate.split(" ").length === 3;
    const matrix =
      outer || depth || style.transform.includes("matrix3d") || style.rotate !== "none"
        ? layerMatrix(style, true)
        : undefined;
    if (outer || depth || (matrix && !matrix.is2D)) {
      const css = parent && reads.style(parent);
      let basis = outer?.preserve ? outer.full : outer?.map;
      let camera;
      if (parent && css) {
        let rect = outer?.box ?? reads.box(parent);
        const axes = outer ? undefined : screenAxes(parent, reads);
        if (axes) {
          const { width, height } = reads.size(parent);
          basis = new DOMMatrixReadOnly()
            .translate(rect.x + rect.width / 2, rect.y + rect.height / 2)
            .multiply(axes)
            .translate(-width / 2, -height / 2);
          rect = new DOMRect(0, 0, width, height);
        }
        if (css.perspective !== "none") camera = { style: css, rect };
      }
      const placed = projectLayer(
        source,
        style,
        matrix ?? new DOMMatrixReadOnly(),
        reads.box(source),
        camera,
        basis,
      );
      plane = !placed || placed === "hidden" ? null : placed;
    }
  }
  cache.set(source, plane);
  return plane;
}

// Express the lens's projective map about a point in front of the eye.
// Subtract its projected position so translation is independent of
// the homogeneous divisor and crop offsets only change the origin.
export function lensMap(lens: Projection, source?: Projection) {
  const relative = source ? source.inverse.multiply(lens.map) : lens.map;
  const { width, height } = lens.box;
  // If the lens straddles the eye, its center may be behind the
  // camera or arbitrarily magnified. Normalize at the farthest
  // point on the front side. Keep the optical field centered in layout space.
  const crossing =
    relative.m44 + Math.min(0, relative.m14 * width) + Math.min(0, relative.m24 * height) <= 0;
  const dx = crossing ? (Math.sign(relative.m14) * width) / 2 : 0;
  const dy = crossing ? (Math.sign(relative.m24) * height) / 2 : 0;
  const anchor = relative.transformPoint({ x: width / 2 + dx, y: height / 2 + dy });
  if (!(anchor.w > 0)) return;
  const x = anchor.x / anchor.w,
    y = anchor.y / anchor.w;
  const u = relative.m14 / anchor.w,
    v = relative.m24 / anchor.w;
  return {
    box: new DOMRect(x - width / 2, y - height / 2, width, height),
    a: relative.a / anchor.w - x * u,
    b: relative.b / anchor.w - y * u,
    c: relative.c / anchor.w - x * v,
    d: relative.d / anchor.w - y * v,
    u,
    v,
    dx,
    dy,
  };
}

// Browser bounds may contain only the projected rear corners. Intersect
// with the viewport in homogeneous space before testing painted siblings.
export function visibleProjection(
  m: DOMMatrixReadOnly,
  viewport: DOMRect,
  width: number,
  height: number,
) {
  const polygon = clipProjection(m, viewport, 0, 0, width, height);
  if (!polygon.length) return;
  const points = polygon.map((p) => m.transformPoint(p)).filter((p) => p.w > 0);
  if (!points.length) return;
  const xs = points.map((p) => p.x / p.w),
    ys = points.map((p) => p.y / p.w);
  const left = Math.min(...xs),
    top = Math.min(...ys);
  const extent = new DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top);
  return { extent, polygon };
}
export function projectedCoverage(lens: Projection, rect: DOMRect) {
  const { map, box, node } = lens;
  const view = node.ownerDocument.defaultView;
  if (!view || map.m44 + Math.min(0, map.m14 * box.width) + Math.min(0, map.m24 * box.height) > 0)
    return rect;
  return (
    visibleProjection(
      map,
      new DOMRect(0, 0, view.innerWidth, view.innerHeight),
      box.width,
      box.height,
    )?.extent ?? new DOMRect()
  );
}
