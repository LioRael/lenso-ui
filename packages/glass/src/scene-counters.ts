import { renderCounter } from "./scene-counter-style.js";
import type { BackdropReads } from "./backdrop-scheduler.js";

type Side = "::before" | "::after" | "::marker";
type Counter = { value: number; depth: number };
type Snapshot = Map<Element, Partial<Record<Side, number[]>>>;

// A read batch may paint the same numbering scope through several lenses.
const batches = new WeakMap<BackdropReads, Map<Element, Map<string, Snapshot>>>();

function amount(property: string, name: string, initial: number) {
  if (!property || property === "none") return;
  const tokens = property.split(" ");
  let total: number | undefined;
  for (let i = 0; i < tokens.length;) {
    const key = tokens[i++];
    const value = /^[+-]?\d+$/.test(tokens[i] ?? "") ? Number(tokens[i++]) : initial;
    if (key === name) total = initial === 1 ? (total ?? 0) + value : value;
  }
  return total;
}

function listRoot(node: Element) {
  return node.localName === "ol" || node.localName === "ul" || node.localName === "menu";
}

// Collect in tree order, independently of clipping, z-index and the order
// the two pseudo-elements happen to be painted. A nested reset only affects
// that element, its descendants and subsequent siblings at the same level.
function collect(root: Element, name: string, reads: BackdropReads) {
  const result: Snapshot = new Map();
  const list = name === "list-item";
  let remaining = 32768;
  function visit(node: Element, scope: Counter[], depth: number, step: number) {
    if (--remaining < 0 || depth > 256) {
      remaining = -1;
      return;
    }
    const css = reads.style(node);
    if (css.display === "none") return;
    if (node.childElementCount > remaining) {
      remaining = -1;
      return;
    }
    function apply(style: CSSStyleDeclaration, stack: Counter[], level: number, side?: Side) {
      let reset = amount(style.counterReset, name, 0);
      let increment = amount(style.counterIncrement, name, 1);
      let set = amount(style.counterSet, name, 0);
      if (list && !side) {
        if (listRoot(node)) {
          step = node.hasAttribute("reversed") ? -1 : 1;
          if (reset === undefined) {
            const start = node.getAttribute("start");
            reset =
              start !== null && /^[+-]?\d+$/.test(start)
                ? Number(start) - step
                : step === 1
                  ? 0
                  : [...node.children].filter((c) => reads.style(c).display.includes("list-item"))
                      .length + 1;
          }
        }
        if (style.display.includes("list-item")) {
          increment ??= step;
          const value = node.getAttribute("value");
          if (node.localName === "li" && value !== null && /^[+-]?\d+$/.test(value))
            set ??= Number(value);
        }
      }
      const referenced =
        side && ((side === "::marker" && list) || /counters?\(/.test(style.content));
      if (
        reset !== undefined ||
        (!stack.length && (increment !== undefined || set !== undefined || referenced))
      ) {
        if (stack.at(-1)?.depth === level) stack.pop();
        stack.push({ depth: level, value: reset ?? 0 });
      }
      const active = stack.at(-1);
      if (!active) return;
      active.value = set ?? active.value + (increment ?? 0);
      if (referenced && side) {
        let snapshot = result.get(node);
        if (!snapshot) result.set(node, (snapshot = {}));
        snapshot[side] = stack.map((c) => c.value);
      }
    }
    apply(css, scope, depth);
    // Shallow copies share increments while keeping new scopes local.
    const children = scope.slice();
    function pseudo(side: Side) {
      const style = getComputedStyle(node, side);
      if (
        style.display !== "none" &&
        (side === "::marker" || style.content !== "normal") &&
        style.content !== "none"
      )
        apply(style, children, depth + 1, side);
    }
    if (css.display.includes("list-item")) pseudo("::marker");
    pseudo("::before");
    for (const child of node.children) {
      if (remaining <= 0) return;
      visit(child, children, depth + 1, step);
    }
    if (remaining >= 0) pseudo("::after");
  }
  visit(root, [], 0, 1);
  return result;
}

export function counterText(
  reads: BackdropReads,
  node: Element,
  side: Side,
  name: string,
  separator: string | undefined,
  kind = "decimal",
  marker = false,
) {
  let root = node;
  let boundary: Element | undefined;
  for (let at: Element | null = node; at; at = at.parentElement) {
    root = at;
    if (
      (name === "list-item" && listRoot(at)) ||
      amount(reads.style(at).counterReset, name, 0) !== undefined
    ) {
      boundary = at;
      if (separator === undefined) break;
    }
  }
  root = boundary ?? root;
  let scopes = batches.get(reads);
  if (!scopes) batches.set(reads, (scopes = new Map()));
  let counters = scopes.get(root);
  if (!counters) scopes.set(root, (counters = new Map()));
  let snapshot = counters.get(name);
  if (!snapshot) {
    if (counters.size >= 32) return;
    counters.set(name, (snapshot = collect(root, name, reads)));
  }
  const values = snapshot.get(node)?.[side];
  if (!values || !values.every(Number.isSafeInteger)) return;
  const parts = (separator === undefined ? values.slice(-1) : values).map((n) =>
    renderCounter(n, kind, node, reads, marker),
  );
  if (
    parts.every((p) => p !== undefined) &&
    (!separator || (parts.length - 1) * separator.length < 32768)
  )
    return parts.join(separator);
}
