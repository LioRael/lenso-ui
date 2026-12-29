import { maskImage } from "./scene-css.js";
// Pseudo-elements participate in the same local paint order as siblings,
// but must never cause a recursive visit to their originating element.
export type GeneratedLayer = { host: HTMLElement; pseudo: "::before" | "::after" };
// Store only paint below the lens when walking out of a translucent
// ancestor. Visiting the entire ancestor would capture the lens itself.
export type BackdropLayer =
  | Node
  | GeneratedLayer
  | { host: HTMLElement; shadowOnly: true }
  | { host: HTMLElement; below: BackdropLayer[] };

// Retain ordered child indices without retaining removed children. A changed
// stacking level invalidates only its parent. Equal-level replacements use
// the current child at the same index, including slotted and generated boxes.
interface Order {
  levels: number[];
  order: number[];
  indices: number[];
}
const orders = new WeakMap<Element, Order>();
export function localStack(parent: CSSStyleDeclaration, owner?: Element) {
  const ordered = parent.display.includes("flex") || parent.display.includes("grid");
  const entries: { layer: BackdropLayer; level: number; order: number }[] = [];
  function level(css?: CSSStyleDeclaration) {
    if (!css) return 0;
    const z = ordered || css.position !== "static" ? Number(css.zIndex) || 0 : 0;
    if (z !== 0) return z > 0 ? z + 1 : z;
    // In-flow boxes paint below positioned and zero-level stacking contexts.
    return css.position !== "static" ||
      (ordered && css.zIndex !== "auto") ||
      css.isolation === "isolate" ||
      css.opacity !== "1" ||
      css.transform !== "none" ||
      css.perspective !== "none" ||
      css.transformStyle === "preserve-3d" ||
      css.translate !== "none" ||
      css.rotate !== "none" ||
      css.scale !== "none" ||
      css.filter !== "none" ||
      css.clipPath !== "none" ||
      maskImage(css) !== "none" ||
      css.mixBlendMode !== "normal" ||
      (css.backdropFilter && css.backdropFilter !== "none")
      ? 1
      : 0;
  }
  function add(layer: BackdropLayer, css?: CSSStyleDeclaration) {
    entries.push({ layer, level: level(css), order: ordered && css ? Number(css.order) : 0 });
  }
  function generated(host: HTMLElement, pseudo: GeneratedLayer["pseudo"]) {
    const css = getComputedStyle(host, pseudo);
    if (
      css.content === "none" ||
      css.content === "normal" ||
      css.display === "none" ||
      css.visibility === "hidden" ||
      css.opacity === "0"
    )
      return;
    add({ host, pseudo }, css);
  }
  function sorted(stop?: Node) {
    let tree = owner && orders.get(owner);
    if (
      !tree ||
      tree.indices.length !== entries.length ||
      entries.some((e, i) => e.level !== tree!.levels[i] || e.order !== tree!.order[i])
    ) {
      const indices = entries.map((_, i) => i);
      indices.sort(
        (a, b) => entries[a]!.level - entries[b]!.level || entries[a]!.order - entries[b]!.order,
      );
      tree = { indices, levels: entries.map((e) => e.level), order: entries.map((e) => e.order) };
      if (owner) orders.set(owner, tree);
    }
    const result: BackdropLayer[] = [];
    for (const index of tree.indices) {
      const layer = entries[index]!.layer;
      if (layer === stop) break;
      result.push(layer);
    }
    return result;
  }
  return { add, generated, sorted, level };
}
