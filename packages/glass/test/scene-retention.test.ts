import { hoverSubjects } from "../src/scene-hover.js";
import { simpleGroup, fusionSample } from "../src/scene-fusion.js";
import { shadowList } from "../src/scene-shadow.js";
import { test, expect } from "bun:test";
import { scrollDamage } from "../src/scene-retention.js";
import { mipPatch } from "../src/scene-mip-damage.js";
import { fieldCells } from "../src/scene-field-cache.js";
import { fusionGeometry, fusionPath } from "../src/fusion-geometry.js";

// Full-frame snapshots cannot tell if a partial redraw omitted the last texel.
test("reverse scrolling reveals the opposite strip and rejects lossy reuse", () => {
  expect(scrollDamage(32, 24, -7)).toEqual({ left: 0, right: 32, top: 17, bottom: 24 });
  expect(scrollDamage(32, 24, 7)).toEqual({ left: 0, right: 32, top: 0, bottom: 7 });
  for (const shift of [0, 1.5, 24, -25]) expect(scrollDamage(32, 24, shift)).toBeUndefined();
});
test("mip damage includes adjacent blocks and stops at odd levels", () => {
  const r = { left: 31, right: 33, top: 63, bottom: 65 };
  expect(mipPatch(256, 256, r)).toEqual({ left: 0, top: 32, width: 64, height: 64, levels: 5 });
  expect(mipPatch(252, 256, r)?.levels).toBe(2);
  expect(mipPatch(251, 256, r)).toBeUndefined();
});
test("fusion tiles keep both contributors at a neck, and reject skew", () => {
  const f = {
    count: 2,
    rects: new Float32Array([0, 0, 52, 52, 58, 0, 52, 52]),
    axes: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1]),
    gradients: new Float32Array(8),
    radii: new Float32Array(8).fill(26),
    radiiY: new Float32Array(8).fill(-1),
    blend: 18,
    progress: 1,
  };
  expect(fieldCells(f, 128, 64, 1)?.[0]?.bits).toBe(3);
  f.rects[4] = 500;
  expect(fieldCells(f, 128, 64, 1)?.[0]?.bits).toBe(1);
  f.axes[1] = 0.25;
  expect(fieldCells(f, 128, 64, 1)).toBeUndefined();
});
test("skipping empty cells preserves the contour during split and merge", () => {
  for (const x of [38, 52, 62, 100]) {
    const pair = [0, x].map((left) => ({ x: left, y: 3, width: 50, height: 50, radius: 25 }));
    const full = pair.map((s) => ({
      ...s,
      axes: [1, 0, 0, 1] as [number, number, number, number],
    }));
    expect(fusionPath(162, 60, pair, 18)).toEqual(fusionPath(162, 60, full, 18));
  }
});

// The box cull only applies to the scalar path. Compare with full optical
// samples to catch missing contributions from stretched corners and necks.
test("scalar contour agrees with the normal field on deformed pills", () => {
  const item = {
    x: 0,
    y: 0,
    width: 106,
    height: 59,
    radius: 29,
    corners: [31, 31, 31, 31] as const,
    cornersY: [29, 29, 29, 29] as const,
  };
  for (const x of [62, 99, 119, 178]) {
    const members = [item, { ...item, x, y: -20 }, { ...item, x: 210, y: 10 }];
    const reference = members.map((m) => ({ ...m, axes: [1, 0, 0, 1] as const }));
    expect(fusionPath(360, 95, members, 28)).toEqual(fusionPath(360, 95, reference, 28));
    const field = fusionGeometry([item, { ...item, x, y: -20 }, { ...item, x: 210, y: 10 }], 28);
    let error = 0;
    for (let y = -30; y < 80; y += 2)
      for (let u = -20; u < 340; u += 2)
        error = Math.max(error, Math.abs(field.signedDistance(u, y) - field(u, y).distance));
    expect(error).toBeLessThan(1e-6);
  }
});

// Full-page captures do not exercise rejected :hover rules or the exact
// transition from the specialized solver to transformed group geometry.
test("hover filtering preserves descendants, relational selectors and unknown subjects", () => {
  const keys = new Set<string>();
  expect(hoverSubjects(".row:is(a:hover *):not(#off), .box:has(.item:hover)", keys)).toBe(true);
  expect([...keys]).toEqual(["a:has(.row)", ".item"]);
  expect(hoverSubjects(".control:is(:hover, :focus-visible)", keys)).toBe(true);
  expect(keys.has(".control")).toBe(true);
  expect(hoverSubjects(":hover > article", keys)).toBe(false);
  expect(hoverSubjects(".a:hover :is(*:hover)", keys)).toBe(false);
});
test("axis shader rejects crossing arcs, perspective and an interpolating hull", () => {
  const shape = { x: 0, y: 0, width: 52, height: 48, radius: 24 };
  const f = fusionSample([shape, { ...shape, x: 63 }], 12, false);
  expect(simpleGroup(f)).toBe(true);
  f.radiiY.fill(24);
  expect(simpleGroup(f)).toBe(true);
  f.radiiY[7] = 24.1;
  expect(simpleGroup(f)).toBe(false);
  f.radiiY[7] = 24;
  f.gradients[4] = 0.001;
  expect(simpleGroup(f)).toBe(false);
  f.gradients[4] = 0;
  f.progress = 0.99;
  expect(simpleGroup(f)).toBe(false);
});
// A stale generated shadow can reverse stacking or keep a previous theme.
test("resolved multi-layer StyleX shadows retain their back-to-front paint order", () => {
  const list = shadowList(
    "rgba(0, 0, 0, 0.3) 0px 24px 80px -20px, rgba(0, 0, 0, 0.12) 0px 4px 20px -8px",
  );
  expect(list?.map((s) => [s.y, s.blur, s.spread])).toEqual([
    [4, 20, -8],
    [24, 80, -20],
  ]);
});

// Uniform pills do not exercise row insets at different horizontal and
// vertical radii. Identity axes force the full solver at every grid point.
test("unequal elliptical corners preserve every path vertex across a moving neck", () => {
  for (const spacing of [0, 5.5, 24]) {
    for (const offset of [-3.2, 2, 12.6, 38.4]) {
      const members = [0.35, 49 + offset, 104.7].map((x, i) => ({
        x,
        y: 3.75 + i * 4,
        width: 46,
        height: 37,
        radius: 15,
        corners: [0, 22, 16, 10] as const,
        cornersY: [13, 11, 17, 6] as const,
      }));
      const full = members.map((m) => ({ ...m, axes: [1, 0, 0, 1] as const }));
      expect(fusionPath(170, 54, members, spacing)).toEqual(fusionPath(170, 54, full, spacing));
    }
  }
});

// A shader that always uses the centroid path would silently lose wide
// dispersion. Check the branch boundary on the actual packed inputs.
test("narrow scatter keeps wide offsets, rim and clear glass on the general path", async () => {
  const { narrowScatter } = await import("../src/scene-webgl.js");
  const u = new Float32Array(32);
  u[9] = 32;
  u[10] = 0.12;
  u[12] = 5;
  u[19] = 0.255;
  expect(narrowScatter(u)).toBe(true);
  u[10] = -0.125;
  expect(narrowScatter(u)).toBe(false);
  u[10] = 0;
  u[14] = 1;
  expect(narrowScatter(u)).toBe(false);
  u[14] = 0;
  u[19] = 0;
  expect(narrowScatter(u)).toBe(false);
});
