import { watchFusionMotion } from "./backdrop-scheduler.js";
import { readLens } from "./refraction.js";
import { layerMatrix } from "./scene-transform.js";
import { dimensions, offset } from "./scene-css.js";
import { glassRefracts } from "./preferences.js";
import { createFusionOptics, sharesFusionMaterial } from "./fusion-optics.js";
import { visibleProjection, projectLayer, type Projection } from "./scene-projection.js";
import { groupedGeometry, planePoint, fusionPath } from "./fusion-geometry.js";

export interface FusionShape {
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** Unit local axes about the center, in CSS matrix order. */
  axes?: readonly [number, number, number, number];
  /** Homogeneous divisor gradient in scaled member coordinates. */
  perspective?: readonly [number, number];
  /** Local offset from the center to a visible projection anchor. */
  anchor?: readonly [number, number];
  /** Viewport-clipped extent relative to the shape origin. */
  crop?: readonly [number, number, number, number];
  corners?: readonly [number, number, number, number];
  cornersY?: readonly [number, number, number, number];
}

function layoutSize(element: HTMLElement, style: CSSStyleDeclaration, axis: "width" | "height") {
  const size = parseFloat(style[axis]);
  if (!Number.isFinite(size)) return axis === "width" ? element.offsetWidth : element.offsetHeight;
  if (style.boxSizing === "border-box") return size;
  const sides =
    axis === "width"
      ? [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
      : [style.paddingTop, style.paddingBottom, style.borderTopWidth, style.borderBottomWidth];
  return size + sides.reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
}

// CSS scales all eight radii together until adjacent corners fit. Resolve
// percentages in layout coordinates before applying presentation scale.
function memberCorners(member: HTMLElement, style: CSSStyleDeclaration, w: number, h: number) {
  const width = layoutSize(member, style, "width") || w;
  const height = layoutSize(member, style, "height") || h;
  const pair = (value: string) => {
    const [a = "0", b = a] = dimensions(value);
    const x = offset(a, width),
      y = offset(b, height);
    return x > 0 && y > 0 ? { x, y } : { x: 0, y: 0 };
  };
  const first = style.borderTopLeftRadius;
  const tl = pair(first);
  const trValue = style.borderTopRightRadius,
    brValue = style.borderBottomRightRadius,
    blValue = style.borderBottomLeftRadius;
  // Resolve the symmetric case once, including percentage and calc radii.
  // Keep both axes when a spring deforms the presentation box.
  if (first === trValue && first === brValue && first === blValue) {
    const scale = Math.min(1, width / (2 * tl.x), height / (2 * tl.y));
    const radius = (tl.x * scale * w) / width,
      vertical = (tl.y * scale * h) / height;
    if (
      Math.abs(radius - vertical) <= 0.0001 &&
      radius <= w / 2 + 0.0001 &&
      radius <= h / 2 + 0.0001
    )
      return { radius };
    return {
      radius,
      corners: [radius, radius, radius, radius] as const,
      cornersY: [vertical, vertical, vertical, vertical] as const,
    };
  }
  const tr = pair(trValue),
    br = pair(brValue),
    bl = pair(blValue);
  const pairs = [tl, tr, br, bl];
  const scale = Math.min(
    1,
    width / (tl.x + tr.x),
    width / (bl.x + br.x),
    height / (tl.y + bl.y),
    height / (tr.y + br.y),
  );
  const corners = pairs.map((p) => (p.x * scale * w) / width) as [number, number, number, number];
  const vertical = pairs.map((p) => (p.y * scale * h) / height) as typeof corners;
  const radius = corners[0];
  const extended = corners.some(
    (x, i) => Math.abs(x - vertical[i]!) > 0.0001 || x > w / 2 + 0.0001 || x > h / 2 + 0.0001,
  );
  return {
    radius,
    ...(extended || corners.some((x) => x !== radius) ? { corners } : {}),
    ...(extended ? { cornersY: vertical } : {}),
  };
}

// A wrapper can suppress its entire subtree without changing a child's
// computed opacity or layout rect. A display:contents node has no such box.
function suppressesChildren(style: CSSStyleDeclaration) {
  return (
    style.display !== "contents" && (style.opacity === "0" || style.contentVisibility === "hidden")
  );
}

function projectedMember(
  root: HTMLElement,
  member: HTMLElement,
  style: CSSStyleDeclaration,
  rect: DOMRect,
  at: DOMRect,
): FusionShape | "hidden" | undefined {
  const chain: HTMLElement[] = [];
  for (let node: HTMLElement | null = member; node && node !== root; node = node.parentElement)
    chain.push(node);
  const sxRoot = rect.width / at.width,
    syRoot = rect.height / at.height;
  let projection: Projection | undefined;
  let parentStyle = getComputedStyle(root);
  for (const node of chain.reverse()) {
    const css = node === member ? style : getComputedStyle(node);
    if (css.display === "contents") continue;
    if (node !== member && suppressesChildren(css)) return "hidden";
    const matrix = layerMatrix(css, true);
    if (matrix === null) return;
    const box = node === member ? at : node.getBoundingClientRect();
    const bounds =
      node === member
        ? rect
        : new DOMRect(
            rect.x + (box.x - at.x) * sxRoot,
            rect.y + (box.y - at.y) * syRoot,
            box.width * sxRoot,
            box.height * syRoot,
          );
    // Each solved plane maps its own border box into the fusion surface.
    // A flat parent discards depth before applying its transform. A
    // preserve-3d parent carries the child's z through the whole stack.
    const basis: DOMMatrixReadOnly | undefined = projection?.preserve
      ? projection.full
      : projection?.map;
    const camera =
      parentStyle.perspective !== "none"
        ? {
            style: parentStyle,
            rect:
              projection?.box ??
              new DOMRect(root.scrollLeft - root.clientLeft, root.scrollTop - root.clientTop),
          }
        : undefined;
    const next = projectLayer(node, css, matrix ?? new DOMMatrixReadOnly(), bounds, camera, basis);
    if (!next || next === "hidden") return next;
    projection = next;
    parentStyle = css;
  }
  if (!projection) return;
  const m = projection.map,
    hw = member.offsetWidth / 2,
    hh = member.offsetHeight / 2;
  let ox = hw,
    oy = hh;
  const mid = m.transformPoint({ x: hw, y: hh });
  const span = Math.abs(m.m14) * hw + Math.abs(m.m24) * hh;
  let extent: DOMRect | undefined;
  // Near a horizon even a corner just in front of the eye may project
  // millions of pixels away. Bound the paint plane before allocation.
  if (mid.w - span <= 0.05 * Math.max(1, Math.abs(mid.w))) {
    const view = member.ownerDocument.defaultView!;
    const viewport = new DOMRect(
      rect.x - at.x * sxRoot,
      rect.y - at.y * syRoot,
      view.innerWidth * sxRoot,
      view.innerHeight * syRoot,
    );
    const clipped = visibleProjection(m, viewport, 2 * hw, 2 * hh);
    if (!clipped) return "hidden";
    const { polygon } = clipped;
    extent = clipped.extent;
    // Pick the deepest visible vertex if the center is on or behind the
    // camera. The inverse map then has a positive divisor on the front.
    if (mid.w <= 0.05 * (mid.w + span)) {
      const anchor = polygon.reduce((a, b) =>
        m.m14 * (b.x - a.x) + m.m24 * (b.y - a.y) > 0 ? b : a,
      );
      ox = anchor.x;
      oy = anchor.y;
    }
  }
  const center = m.transformPoint({ x: ox, y: oy });
  const w = center.w;
  if (w <= 1e-6) return "hidden";
  const cx = center.x / w,
    cy = center.y / w;
  const a = (m.a - cx * m.m14) / w,
    b = (m.b - cy * m.m14) / w,
    c = (m.c - cx * m.m24) / w,
    d = (m.d - cy * m.m24) / w;
  const sx = Math.hypot(a, b),
    sy = Math.hypot(c, d);
  if (!hw || !hh || Math.abs(a * d - b * c) <= 1e-5 * sx * sy) return;
  const width = 2 * hw * sx,
    height = 2 * hh * sy;
  return {
    x: cx - width / 2,
    y: cy - height / 2,
    ...(extent
      ? {
          crop: [
            extent.x - cx + width / 2,
            extent.y - cy + height / 2,
            extent.width,
            extent.height,
          ] as const,
        }
      : {}),
    ...(ox !== hw || oy !== hh ? { anchor: [(ox - hw) * sx, (oy - hh) * sy] as const } : {}),
    width,
    height,
    axes: [a / sx, b / sx, c / sy, d / sy] as const,
    ...(m.m14 || m.m24 ? { perspective: [m.m14 / w / sx, m.m24 / w / sy] as const } : {}),
    ...memberCorners(member, style, width, height),
  };
}

// The DOM rect supplies the transformed center, including origins and
// translations. Recover local side lengths before computing CSS corners.
function memberShape(
  root: HTMLElement,
  member: HTMLElement,
  style: CSSStyleDeclaration,
  at: DOMRect,
  x: number,
  y: number,
  width: number,
  height: number,
): FusionShape | "hidden" {
  let matrix: DOMMatrixReadOnly | undefined;
  let triedProjection = false;
  for (let el: HTMLElement | null = member; el && el !== root; el = el.parentElement) {
    const css = el === member ? style : getComputedStyle(el);
    if (css.display === "contents") continue;
    if (el !== member && suppressesChildren(css)) return "hidden";
    const depth =
      css.translate && css.translate !== "none" && css.translate.split(" ").length === 3;
    if (
      (!css.transform || css.transform === "none") &&
      (!css.scale || css.scale === "none") &&
      (!css.rotate || css.rotate === "none") &&
      !depth
    )
      continue;
    const local = layerMatrix(css, true);
    if (!triedProjection && ((local && !local.is2D) || depth)) {
      triedProjection = true;
      const projected = projectedMember(root, member, style, new DOMRect(x, y, width, height), at);
      if (projected) return projected;
    }
    if (!local || local.m14 || local.m24) {
      matrix = undefined;
      break;
    }
    matrix = matrix ? local.multiply(matrix) : local;
  }
  if (matrix) {
    const { a, b, c, d } = matrix;
    const sx = Math.hypot(a, b),
      sy = Math.hypot(c, d);
    if (
      sx &&
      sy &&
      Math.abs(a * d - b * c) > 1e-5 * sx * sy &&
      (a < 0 || d < 0 || Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6)
    ) {
      const axes = [a / sx, b / sx, c / sy, d / sy] as const;
      const w = layoutSize(member, style, "width") * sx;
      const h = layoutSize(member, style, "height") * sy;
      if (w > 0 && h > 0)
        return {
          x: x + (width - w) / 2,
          y: y + (height - h) / 2,
          width: w,
          height: h,
          axes,
          ...memberCorners(member, style, w, h),
        };
    }
  }
  return { x, y, width, height, ...memberCorners(member, style, width, height) };
}

function bounds(shape: FusionShape) {
  const { x, y, width, height, axes } = shape;
  if (shape.crop) {
    const [dx, dy, w, h] = shape.crop;
    return { x: x + dx, y: y + dy, width: w, height: h };
  }
  if (!axes) return shape;
  if (shape.perspective) {
    const points = [
      planePoint(shape, 0, 0),
      planePoint(shape, width, 0),
      planePoint(shape, width, height),
      planePoint(shape, 0, height),
    ];
    const xs = points.map((p) => p.x),
      ys = points.map((p) => p.y);
    const left = Math.min(...xs),
      top = Math.min(...ys);
    return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
  }
  const w = Math.abs(axes[0]) * width + Math.abs(axes[2]) * height;
  const h = Math.abs(axes[1]) * width + Math.abs(axes[3]) * height;
  return { x: x + (width - w) / 2, y: y + (height - h) / 2, width: w, height: h };
}

function gapBetween(first: FusionShape, second: FusionShape) {
  const a = bounds(first),
    b = bounds(second);
  return Math.hypot(
    Math.max(a.x - b.x - b.width, b.x - a.x - a.width, 0),
    Math.max(a.y - b.y - b.height, b.y - a.y - a.height, 0),
  );
}

/** Cover only the contact rim; the rest of each control stays outside the bridge mask. */
export function fusionMasks(
  width: number,
  height: number,
  shapes: FusionShape[],
  spacing: number,
  silhouette?: string,
) {
  const canvasWidth = width,
    canvasHeight = height;
  const rects = shapes
    .map((shape) => {
      if (shape.perspective)
        return `<path d="${fusionPath(canvasWidth, canvasHeight, [shape], 0)}"/>`;
      const { x, y, width, height, radius, corners, cornersY, axes } = shape;
      const cx = x + width / 2,
        cy = y + height / 2;
      const transform = axes
        ? ` transform="translate(${cx} ${cy}) matrix(${axes.join(" ")} 0 0) translate(${-cx} ${-cy})"`
        : "";
      if (!corners)
        return `<rect${transform} x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}"/>`;
      const [tl, tr, br, bl] = corners;
      const [tlY, trY, brY, blY] = cornersY ?? corners;
      return `<path${transform} d="M${x + tl},${y}H${x + width - tr}A${tr},${trY} 0 0 1 ${x + width},${y + trY}V${y + height - brY}A${br},${brY} 0 0 1 ${x + width - br},${y + height}H${x + bl}A${bl},${blY} 0 0 1 ${x},${y + height - blY}V${y + tlY}A${tl},${tlY} 0 0 1 ${x + tl},${y}Z"/>`;
    })
    .join("");
  // Two blurred half-planes meet at alpha .45 when their gap is about 1.51 sigma.
  // Bound the blur so a small participant cannot dissolve under a large spacing value.
  const blur = Math.min(
    spacing / 1.51,
    ...shapes.map((shape) => Math.min(shape.width, shape.height) / 2.5),
  );
  const filter =
    spacing > 0
      ? `<filter id="goo" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="${blur}"/><feColorMatrix type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 20 -9"/></filter>`
      : "";
  const corridors: string[] = [];
  for (const [index, a] of shapes.entries()) {
    for (const b of shapes.slice(index + 1)) {
      if (gapBetween(a, b) >= spacing) continue;
      const ax = a.x + a.width / 2,
        ay = a.y + a.height / 2;
      const bx = b.x + b.width / 2,
        by = b.y + b.height / 2;
      const length = Math.hypot(bx - ax, by - ay);
      if (!length) continue;
      const half = Math.min(a.width, a.height, b.width, b.height) / 2;
      const nx = ((ay - by) / length) * half,
        ny = ((bx - ax) / length) * half;
      corridors.push(
        `<polygon points="${ax + nx},${ay + ny} ${bx + nx},${by + ny} ${bx - nx},${by - ny} ${ax - nx},${ay - ny}"/>`,
      );
    }
  }
  const union = silhouette
    ? `<image href="${silhouette}" width="${width}" height="${height}"/>`
    : `<g fill="white"${spacing > 0 ? ' filter="url(#goo)"' : ""}>${rects}</g>`;
  const image = (cutout: boolean) => {
    const mask = cutout
      ? `<mask id="bridge" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}" style="mask-type:luminance"><g fill="white">${corridors.join("")}</g><g fill="black">${rects}</g></mask>`
      : "";
    const contact = cutout
      ? `<filter id="contact" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}"><feMorphology operator="dilate" radius="2"/></filter><mask id="outline" maskUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">${union}</mask>`
      : "";
    const shape = `<g${cutout ? ' mask="url(#bridge)"' : ""}>${union}</g>`;
    // Whole CSS pixels avoid WebKit rounding away part of the contact coverage.
    // Expand into the 2px contact rim while keeping the outer contour fixed.
    const body = cutout
      ? `<g mask="url(#outline)"><g filter="url(#contact)">${shape}</g></g>`
      : shape;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>${filter}${mask}${contact}</defs>${body}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  };
  return { bridge: image(true), outline: image(false) };
}

export interface FusionGroup {
  members: Set<HTMLElement>;
  update: () => void;
}

function sameCoordinates(a?: readonly number[], b?: readonly number[]) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameMember(a: FusionShape, b: FusionShape) {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.radius === b.radius &&
    sameCoordinates(a.corners, b.corners) &&
    sameCoordinates(a.cornersY, b.cornersY) &&
    sameCoordinates(a.axes, b.axes) &&
    sameCoordinates(a.perspective, b.perspective) &&
    sameCoordinates(a.anchor, b.anchor) &&
    sameCoordinates(a.crop, b.crop)
  );
}

/** Follows presentation geometry, including CSS scale and elastic spring updates. */
export function attachFusion(
  root: HTMLElement,
  surface: HTMLElement,
  group: FusionGroup,
  spacing: number,
) {
  let frame = 0;
  let still = 0;
  let lastChange = performance.now();
  let lastGeometryChange = 0;
  let previousBox: DOMRect | undefined;
  let previous: (string | boolean | number)[] = [];
  let previousShapes: FusionShape[] = [];
  let previousRecipes: string[] = [];
  let previousMembers: HTMLElement[] = [];
  let clipped = false;
  let visible = true;
  let destroyed = false;
  let retire = 0;
  const observed = new Set<HTMLElement>();
  const grouped = root.hasAttribute("data-lenso-glass-group");
  let bending = true;
  let optics: ReturnType<typeof createFusionOptics> | undefined;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const contrast = matchMedia("(forced-colors: active)");
  const transparency = matchMedia("(prefers-reduced-transparency: reduce)");
  const measure = () => {
    frame = 0;
    if (destroyed || !visible || document.hidden) return;
    const box = root.getBoundingClientRect();
    if (
      !previousBox ||
      box.x !== previousBox.x ||
      box.y !== previousBox.y ||
      box.width !== previousBox.width ||
      box.height !== previousBox.height
    ) {
      previousBox = box;
      lastGeometryChange = performance.now();
    }
    const rootStyle = getComputedStyle(root);
    const width = layoutSize(root, rootStyle, "width");
    const height = layoutSize(root, rootStyle, "height");
    const unitX = box.width / width || 1;
    const unitY = box.height / height || 1;
    const all = [...group.members];
    for (const member of all) {
      if (!observed.has(member)) {
        resize.observe(member);
        observed.add(member);
      }
    }
    for (const member of observed) {
      if (!group.members.has(member)) {
        resize.unobserve(member);
        observed.delete(member);
      }
    }
    const members = all.filter((member) => member.isConnected);
    clipped = false;
    const shapes: FusionShape[] = [];
    const shownMembers: HTMLElement[] = [];
    const recipes: string[] = [];
    let membersRefract = true;
    const opaque =
      contrast.matches ||
      transparency.matches ||
      root.closest('[data-contrast="increased"]') !== null;
    for (const member of members) {
      const at = member.getBoundingClientRect();
      const style = getComputedStyle(member);
      const shown =
        at.width > 0 &&
        at.height > 0 &&
        style.visibility !== "hidden" &&
        Number(style.opacity) !== 0;
      if (!shown) continue;
      const shape = memberShape(
        root,
        member,
        style,
        at,
        (at.left - box.left) / unitX + root.scrollLeft - root.clientLeft,
        (at.top - box.top) / unitY + root.scrollTop - root.clientTop,
        at.width / unitX,
        at.height / unitY,
      );
      if (shape === "hidden" || shape.crop) clipped = true;
      if (shape === "hidden") continue;
      shapes.push(shape);
      shownMembers.push(member);
      membersRefract &&= glassRefracts(style);
      recipes.push(
        [
          member.getAttribute("data-variant"),
          member.getAttribute("data-pressed"),
          ...[
            "--lenso-glass-refraction-mode",
            "--lg-material",
            "--apple-material-profile",
            "--lg-bezel",
            "--lg-refraction",
            "--lg-light-intensity",
            "--lg-light-angle",
            "--lg-bevel",
            "--lg-splay",
            "--lg-saturation",
            "--lg-dispersion",
            "--lg-blur",
            "--lenso-glass-material-fill",
            "--lenso-glass-preference-paint",
          ].map((name) => style.getPropertyValue(name)),
        ].join("|"),
      );
    }
    // Presentation transforms can extend beyond the layout box in every direction.
    // Keep the hit area fixed and move all optical layers into the expanded paint plane.
    const margin = grouped ? 0 : Math.min(12, spacing / 2);
    let minX = 0,
      minY = 0,
      maxX = width,
      maxY = height;
    for (const shape of shapes) {
      const extent = bounds(shape);
      minX = Math.min(minX, extent.x);
      minY = Math.min(minY, extent.y);
      maxX = Math.max(maxX, extent.x + extent.width);
      maxY = Math.max(maxY, extent.y + extent.height);
    }
    let left = Math.floor(minX - margin),
      top = Math.floor(minY - margin);
    let right = Math.ceil(maxX + margin),
      bottom = Math.ceil(maxY + margin);
    if (shapes.some((shape) => shape.crop)) {
      // The fusion margin must not require backdrop pixels off screen.
      const x = root.scrollLeft - root.clientLeft - box.left / unitX;
      const y = root.scrollTop - root.clientTop - box.top / unitY;
      left = Math.max(left, x);
      top = Math.max(top, y);
      right = Math.min(right, x + window.innerWidth / unitX);
      bottom = Math.min(bottom, y + window.innerHeight / unitY);
    }
    const paintWidth = Math.max(0, right - left),
      paintHeight = Math.max(0, bottom - top);
    for (const shape of shapes) {
      shape.x -= left;
      shape.y -= top;
    }
    // Keep the inputs used for the sharing decision and the lens update
    // in the same layout read. A continuous material needs no pairwise gaps.
    const allowed = !opaque && (!motion.matches || grouped) && spacing > 0;
    const settings =
      allowed &&
      (shownMembers.length > 1 || (grouped && members.length > 1 && shownMembers.length === 1))
        ? shownMembers.map((member) => readLens(member))
        : undefined;
    const continuous = !!settings && sharesFusionMaterial(surface, shownMembers, settings);
    const joining =
      !continuous && allowed && grouped && (groupedGeometry(shapes)?.progress ?? 1) < 1;
    const connected = continuous
      ? []
      : shapes.map(
          (shape, index) =>
            allowed &&
            (joining ||
              shapes.some((other, j) => index !== j && gapBetween(shape, other) < spacing)),
        );
    const fused = continuous ? shapes : shapes.filter((_, index) => connected[index]);
    const fusedMembers = continuous
      ? shownMembers
      : shownMembers.filter((_, index) => connected[index]);
    const disconnected = !fused.length || !width || !height || !paintWidth || !paintHeight;
    if (disconnected) {
      surface.style.left = `${left}px`;
      surface.style.top = `${top}px`;
      surface.style.width = `${paintWidth}px`;
      surface.style.height = `${paintHeight}px`;
      optics?.retiring(paintWidth, paintHeight, shapes, shownMembers);
      if (!retire) {
        const delay = optics?.restore() ?? 0;
        if (delay) {
          // Backdrop copies read restored opacity in the next frame. Keep the
          // shared face until those writes land, then retire it underneath them.
          retire = requestAnimationFrame(() => {
            const started = performance.now();
            const finish = () => {
              if (performance.now() - started < delay) {
                retire = requestAnimationFrame(finish);
                return;
              }
              retire = 0;
              optics?.destroy();
              optics = undefined;
              surface.hidden = true;
            };
            retire = requestAnimationFrame(finish);
          });
        } else {
          optics?.destroy();
          optics = undefined;
          surface.hidden = true;
        }
      }
    } else {
      if (retire) cancelAnimationFrame(retire);
      retire = 0;
      surface.hidden = false;
    }
    const material = getComputedStyle(surface);
    const bend = glassRefracts(material) && membersRefract;
    const next = [
      bend,
      left,
      top,
      paintWidth,
      paintHeight,
      continuous,
      motion.matches,
      opaque,
      material.getPropertyValue("--lenso-material-action-mode"),
      material.getPropertyValue("--lenso-glass-container-tint"),
      material.getPropertyValue("--lenso-glass-refraction"),
    ];
    const selectedRecipes = continuous ? recipes : recipes.filter((_, index) => connected[index]);
    let updated = false;
    // Front and back faces can exchange places with identical geometry
    // and material. Transfer the fused styles to the newly visible nodes.
    if (
      next.some((value, i) => value !== previous[i]) ||
      fusedMembers.length !== previousMembers.length ||
      fusedMembers.some(
        (member, i) =>
          member !== previousMembers[i] ||
          !sameMember(fused[i]!, previousShapes[i]!) ||
          selectedRecipes[i] !== previousRecipes[i],
      )
    ) {
      previousMembers = fusedMembers;
      previous = next;
      previousShapes = fused;
      previousRecipes = selectedRecipes;
      lastGeometryChange = performance.now();
      still = 0;
      lastChange = performance.now();
      // Optical preparation may retain the preceding plane between updates.
      // Do not overwrite that plane on otherwise unchanged tracking frames.
      surface.style.left = `${left}px`;
      surface.style.top = `${top}px`;
      surface.style.width = `${paintWidth}px`;
      surface.style.height = `${paintHeight}px`;
      if (!disconnected) {
        if (bending !== bend) {
          optics?.destroy();
          optics = undefined;
          bending = bend;
        }
        if (!optics || material.getPropertyValue("--lg-material").trim() !== "apple")
          surface.style.maskImage = fusionMasks(paintWidth, paintHeight, fused, spacing).bridge;
        optics ??= createFusionOptics(surface, bend);
        updated = true;
        optics.update(
          paintWidth,
          paintHeight,
          fused,
          spacing,
          fusedMembers,
          grouped,
          continuous ? settings : undefined,
        );
      }
    } else still++;

    // A CSS/WAAPI delay can exceed the idle grace period.
    const animations = root.getAnimations({ subtree: true });
    const active = (animation: Animation) => animation.playState === "running" || animation.pending;
    const animated = animations.some(active);
    const memberMotion = animations.some((animation) => {
      const target = (animation.effect as KeyframeEffect | null)?.target;
      return (
        active(animation) &&
        (target === root || (target instanceof HTMLElement && group.members.has(target)))
      );
    });
    if (!disconnected) {
      optics?.motion(memberMotion || performance.now() - lastGeometryChange < 80);
      if (!updated) optics?.lighting(fused, fusedMembers, spacing);
    }
    if (still < 12 || performance.now() - lastChange < 300 || animated)
      frame = requestAnimationFrame(measure);
  };
  const wake = (event?: Event) => {
    if (event && /^(pointerdown|transitionrun|animationstart)$/.test(event.type))
      optics?.motion(true);
    still = 0;
    lastChange = performance.now();
    if (!frame && visible && !document.hidden && !destroyed) frame = requestAnimationFrame(measure);
  };
  group.update = wake;
  const stopMotion = watchFusionMotion(root, () => {
    if (!frame && visible && !destroyed) wake();
  });
  const resize = new ResizeObserver(() => wake());
  resize.observe(root);
  const mutations = new MutationObserver((records) => {
    if (
      records.some(
        ({ target }) =>
          target !== surface &&
          !surface.contains(target) &&
          !(target instanceof Element && target.closest("[data-lenso-glass-optics]")),
      )
    )
      wake();
  });
  mutations.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "style",
      "class",
      "hidden",
      "data-theme",
      "data-contrast",
      "data-pressed",
      "data-variant",
      "data-tint",
      "data-disabled",
      "data-pending",
      "data-lenso-light-pressed",
      "data-lenso-key-pressed",
      "data-lenso-glass-state",
    ],
  });
  for (let ancestor = root.parentElement; ancestor; ancestor = ancestor.parentElement)
    mutations.observe(ancestor, {
      attributes: true,
      attributeFilter: ["style", "class", "data-theme", "data-contrast"],
    });
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? false;
    if (visible) wake();
    else {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  });
  intersection.observe(root);
  const events = [
    "pointerdown",
    "pointerup",
    "pointercancel",
    "keydown",
    "keyup",
    "pointermove",
    "transitionrun",
    "animationstart",
    "scroll",
  ];
  for (const event of events) root.addEventListener(event, wake, true);
  const scroll = () => {
    if (clipped) wake();
  };
  window.addEventListener("scroll", scroll, true);
  window.addEventListener("resize", wake);
  document.addEventListener("visibilitychange", wake);
  for (const query of [motion, contrast, transparency]) query.addEventListener("change", wake);
  wake();
  return () => {
    destroyed = true;
    stopMotion();
    cancelAnimationFrame(retire);
    group.update = () => {};
    cancelAnimationFrame(frame);
    resize.disconnect();
    mutations.disconnect();
    intersection.disconnect();
    for (const event of events) root.removeEventListener(event, wake, true);
    window.removeEventListener("scroll", scroll, true);
    window.removeEventListener("resize", wake);
    document.removeEventListener("visibilitychange", wake);
    for (const query of [motion, contrast, transparency]) query.removeEventListener("change", wake);
    surface.style.removeProperty("mask-image");
    optics?.destroy();
    surface.hidden = true;
  };
}
