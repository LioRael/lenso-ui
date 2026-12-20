import type { BackdropReads } from "./backdrop-scheduler.js";
import { maskImage } from "./scene-css.js";
import { paintAxes } from "./scene-transform.js";

interface Branch<T> {
  parent: Branch<T> | undefined;
  key: string;
  value: T;
}
interface Properties {
  basis: DOMMatrixReadOnly | undefined;
  transform: Branch<DOMMatrixReadOnly | null | undefined>;
  scroll: Branch<{ x: number; y: number }>;
  clip: Branch<{ path: string; overflow: boolean }>;
  effect: Branch<{ opacity: number; group: boolean }>;
}
function branch<T>(
  previous: Branch<T> | undefined,
  parent: Branch<T> | undefined,
  key: string,
  compute: () => T,
): Branch<T> {
  if (previous && previous.parent === parent && previous.key === key) return previous;
  return { parent, key, value: compute() };
}

// Each chain invalidates independently. Store values without DOM references
// so a child moving between parents never pins the old subtree.
const history = new WeakMap<Element, Properties>();
const batches = new WeakMap<BackdropReads, Map<Element, Properties>>();
export function properties(
  node: Element,
  style: CSSStyleDeclaration,
  reads: BackdropReads,
  parent?: Properties,
  axes?: DOMMatrixReadOnly,
) {
  let batch = batches.get(reads);
  const current = batch?.get(node);
  if (
    current &&
    current.transform.parent === parent?.transform &&
    current.scroll.parent === parent?.scroll &&
    current.clip.parent === parent?.clip &&
    current.effect.parent === parent?.effect &&
    current.basis === axes
  )
    return current;
  const prior = history.get(node);
  const basis = parent?.transform.value === axes ? "" : (axes?.toString() ?? "flat");
  const transform = branch(
    prior?.transform,
    parent?.transform,
    [basis, style.transform, style.rotate, style.scale, style.transformStyle].join("|"),
    () => paintAxes(style, axes),
  );
  const overflow = style.overflowX !== "visible" || style.overflowY !== "visible";
  const x = overflow ? node.scrollLeft : 0,
    y = overflow ? node.scrollTop : 0;
  const scroll = branch(prior?.scroll, parent?.scroll, x + "|" + y, () => ({ x, y }));
  const path = style.clipPath;
  const clip = branch(
    prior?.clip,
    parent?.clip,
    [path, style.overflowX, style.overflowY, style.borderRadius].join("|"),
    () => ({ path, overflow }),
  );
  const mask = maskImage(style);
  const effect = branch(
    prior?.effect,
    parent?.effect,
    [
      style.opacity,
      style.filter,
      style.mixBlendMode,
      style.backdropFilter,
      mask,
      path.startsWith("url("),
    ].join("|"),
    () => ({
      opacity: Number(style.opacity),
      group:
        Boolean(style.backdropFilter && style.backdropFilter !== "none") ||
        path.startsWith("url(") ||
        mask !== "none" ||
        style.mixBlendMode !== "normal" ||
        style.filter !== "none" ||
        style.opacity !== "1",
    }),
  );
  const result = { basis: axes, transform, scroll, clip, effect };
  history.set(node, result);
  if (!batch) batches.set(reads, (batch = new Map()));
  batch.set(node, result);
  return result;
}

export function scrollOffset(node: Element, reads: BackdropReads) {
  return batches.get(reads)?.get(node)?.scroll.value ?? { x: node.scrollLeft, y: node.scrollTop };
}
