import { expect, test } from "bun:test";
import { rimDamage } from "../src/live-rim-gpu.js";
import { fusionSample } from "../src/scene-fusion.js";
import { fusionPath } from "../src/fusion-geometry.js";

const lens = { x: 12, y: 12, width: 40, height: 40, radius: 20 };
const shapes = [lens, { ...lens, x: 160 }, { ...lens, x: 384 }];

// Sampling one peak cannot catch a ghost at a member's previous position.
test("rim damage covers both footprints and blend support without touching distant members", () => {
  const old = fusionSample(shapes, 12, false);
  const next = fusionSample([lens, { ...lens, x: 222 }, shapes[2]!], 12, false);
  const area = rimDamage(old.geometry, next, 440.25, 65.25);
  expect(area.x).toBeGreaterThan(110);
  expect(area.x).toBeLessThan((160 - 12) * 2);
  expect(area.x + area.w).toBeGreaterThan((222 + 40 + 12) * 2);
  expect(area.x + area.w).toBeLessThan(384 * 2);
  expect(area.y).toBe(0);
  expect(area.h).toBe(135);
  expect(rimDamage(next.geometry, next, 440.25, 65.25).w).toBe(0);
  const curved = fusionSample(
    [lens, { ...lens, x: 222, cornersY: [19, 19, 19, 19] }, shapes[2]!],
    12,
    false,
  );
  expect(rimDamage(next.geometry, curved, 440.25, 65.25).w).toBeGreaterThan(80);
});

// Traversal flags and edge order reuse storage across different grid strides.
test("a smaller intermediate contour cannot leave stale links in the next outline", () => {
  const full = () => fusionPath(440, 66, shapes, 12);
  const first = full();
  expect(first.match(/M/g)).toHaveLength(3);
  fusionPath(65, 66, [lens], 0);
  expect(full()).toBe(first);
});
