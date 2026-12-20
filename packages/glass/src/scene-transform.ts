import type { BackdropReads } from "./backdrop-scheduler.js";
import { composedParent } from "./scene-coverage.js";

// A flat CSS layer with no perspective has an affine projection even when
// the browser serializes its transform as matrix3d. Compose all three axes
// before projecting so rotations also affect translations and transform-origin.
export function layerMatrix(style: CSSStyleDeclaration, project = false) {
  if (!project && style.transformStyle === "preserve-3d") return null;
  if (style.rotate === "none" && style.scale === "none" && style.transform === "none") return;
  let m = new DOMMatrixReadOnly();
  if (style.rotate !== "none") {
    const parts = style.rotate.split(" ");
    const angle = parts.pop()!;
    if (!/^-?[\d.]+deg$/.test(angle)) return null;
    if (!parts.length) m = m.rotate(parseFloat(angle));
    else {
      const axis =
        parts.length === 3
          ? parts.map(Number)
          : ["x", "y", "z"].map((name) => Number(name === parts[0]));
      if (!axis.every(Number.isFinite) || !axis.some(Boolean)) return null;
      m = m.rotateAxisAngle(axis[0], axis[1], axis[2], parseFloat(angle));
    }
  }
  if (style.scale !== "none") {
    const values = style.scale.split(" ").map(Number);
    if (!values.every(Number.isFinite)) return null;
    m = m.scale(values[0], values[1] ?? values[0], values[2] ?? 1);
  }
  if (style.transform !== "none") m = m.multiply(new DOMMatrixReadOnly(style.transform));
  if (!project && !m.is2D && (m.m14 || m.m24 || m.m34 || m.m44 !== 1)) return null;
  return m;
}

// A transformed rectangle and its axis-aligned bounds have the same center.
// The browser supplies that center including transform-origin, scroll and
// translation. Only the linear part has to be carried down the paint tree.
export function paintAxes(style: CSSStyleDeclaration, parent?: DOMMatrixReadOnly) {
  const m = layerMatrix(style);
  if (m === null) return null;
  if (!m) return parent;
  const plane = new DOMMatrixReadOnly([m.a, m.b, m.c, m.d, 0, 0]);
  const axes = parent ? parent.multiply(plane) : plane;
  return axes.isIdentity ? undefined : axes;
}

export function paintBox(
  pen: CanvasRenderingContext2D,
  rect: DOMRect,
  axes: DOMMatrixReadOnly,
  width: number,
  height: number,
) {
  const cx = rect.x + rect.width / 2,
    cy = rect.y + rect.height / 2;
  pen.translate(cx, cy);
  pen.transform(axes.a, axes.b, axes.c, axes.d, 0, 0);
  pen.translate(-cx, -cy);
  return new DOMRect(cx - width / 2, cy - height / 2, width, height);
}

// When a face crosses the eye, getBoundingClientRect includes the projected
// rear corners. Its finite bounds can miss the entire visible half-plane.
export function unboundedProjection(node: HTMLElement, style: CSSStyleDeclaration) {
  if (!style.transform.includes("matrix3d") && style.rotate === "none") return false;
  const matrix = layerMatrix(style, true);
  if (!matrix || matrix.is2D) return false;
  const parent = node.assignedSlot ?? node.parentElement;
  const perspective = parent ? getComputedStyle(parent).perspective : "none";
  const k = perspective === "none" ? 0 : 1 / Math.max(1, parseFloat(perspective));
  const local = aroundOrigin(matrix, style);
  return (
    local.m44 -
      k * local.m43 +
      Math.min(0, local.m14 - k * local.m13) * node.offsetWidth +
      Math.min(0, local.m24 - k * local.m23) * node.offsetHeight <=
    0
  );
}

export function aroundOrigin(matrix: DOMMatrixReadOnly, style: CSSStyleDeclaration) {
  const [ox = 0, oy = 0, oz = 0] = style.transformOrigin.split(" ").map(parseFloat);
  const z = parseFloat(style.translate.split(" ")[2] ?? "0");
  return new DOMMatrixReadOnly()
    .translate(ox, oy, oz + z)
    .multiply(matrix)
    .translate(-ox, -oy, -oz);
}

// Rects already include translation, scrolling and transform origins.
// Cache the remaining linear map once per ancestor in this paint batch.
const frames = new WeakMap<BackdropReads, Map<HTMLElement, DOMMatrixReadOnly | undefined>>();
export function screenAxes(node: HTMLElement, reads: BackdropReads): DOMMatrixReadOnly | undefined {
  let frame = frames.get(reads);
  if (!frame) frames.set(reads, (frame = new Map()));
  if (frame.has(node)) return frame.get(node);
  const parent = composedParent(node);
  const outer = parent ? screenAxes(parent, reads) : undefined;
  const style = reads.style(node);
  const local = style.display === "contents" ? undefined : layerMatrix(style, true);
  let axes = outer;
  if (local && !local.m14 && !local.m24 && !local.m34 && local.m44 === 1) {
    const map = new DOMMatrixReadOnly([local.a, local.b, local.c, local.d, 0, 0]);
    if (!map.isIdentity) axes = outer ? outer.multiply(map) : map;
  }
  frame.set(node, axes);
  return axes;
}

export function orientedAxes(node: HTMLElement, reads: BackdropReads) {
  const axes = screenAxes(node, reads);
  return axes && (axes.b || axes.c || axes.a < 0 || axes.d < 0) ? axes : undefined;
}
