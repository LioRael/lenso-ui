// Pixel snapshots alone cannot tell if unchanged commands survived a scroll,
// or if a reused order retains a replaced sibling.
import { expect, test } from "bun:test";
import { boxPaint } from "../src/scene-paint-tree.js";
import { localStack } from "../src/scene-stack.js";
import { BackdropReads } from "../src/backdrop-scheduler.js";

test("placement and fill edits preserve only independent paint dependencies", () => {
  const element = {} as Element;
  const style = {
    backgroundClip: "border-box",
    backgroundImage: "none",
    borderImageSource: "none",
    borderWidth: "0px",
    borderTopWidth: "0px",
    boxShadow: "none",
    backgroundColor: "red",
    borderTopLeftRadius: "10%",
    borderTopRightRadius: "0px",
    borderBottomLeftRadius: "0px",
    borderBottomRightRadius: "0px",
  } as CSSStyleDeclaration;
  const draw = (x: number, width = 100) =>
    boxPaint(element, style, { x, width, height: 40 } as DOMRect, new BackdropReads())!;
  const a = draw(0);
  expect(draw(20)).toBe(a);
  style.backgroundColor = "blue";
  const b = draw(20);
  expect(b.fill).toBe("blue");
  expect(b.radii).toBe(a.radii);
  expect(draw(20, 200).radii[0]?.x).toBe(20);
});

test("level changes reorder current children and replacements discard old identities", () => {
  const owner = {} as Element;
  const a = {} as Node,
    b = {} as Node,
    c = {} as Node;
  const paint = (child: Node, z: number) => {
    const stack = localStack({ display: "block" } as CSSStyleDeclaration, owner);
    stack.add(a);
    stack.add(child, { position: "relative", zIndex: String(z) } as CSSStyleDeclaration);
    return stack.sorted();
  };
  expect(paint(b, -1)[0]).toBe(b);
  expect(paint(c, -1)[0]).toBe(c);
  expect(paint(c, 1)[0]).toBe(a);
});

// A composite screenshot cannot show whether a scroll also invalidated
// unrelated clip and effect chains on every descendant.
test("scroll, clip, effect and transform dependencies change independently", async () => {
  const { properties } = await import("../src/scene-properties.js");
  const parent = { scrollLeft: 0, scrollTop: 0 } as Element;
  const child = {} as Element;
  const style = {
    transformStyle: "flat",
    transform: "none",
    scale: "none",
    rotate: "none",
    overflowX: "auto",
    overflowY: "auto",
    clipPath: "none",
    opacity: "1",
    maskImage: "none",
    filter: "none",
    mixBlendMode: "normal",
  } as CSSStyleDeclaration;
  const sample = () => {
    const reads = new BackdropReads();
    const root = properties(parent, style, reads);
    return properties(child, style, reads, root);
  };
  const a = sample();
  parent.scrollTop = 30;
  const b = sample();
  expect(b.scroll.parent?.value.y).toBe(30);
  expect(a.scroll).not.toBe(b.scroll);
  expect(a.clip).toBe(b.clip);
  expect(a.transform).toBe(b.transform);
  expect(a.effect).toBe(b.effect);
  style.opacity = "0.5";
  const c = sample();
  expect(c.effect.value.group).toBe(true);
  expect(c.scroll).toBe(b.scroll);
  style.clipPath = "circle(40%)";
  const d = sample();
  expect(d.clip).not.toBe(c.clip);
  expect(d.transform).toBe(c.transform);
  expect(d.effect).toBe(c.effect);
});
