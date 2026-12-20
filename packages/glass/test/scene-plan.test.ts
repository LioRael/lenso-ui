// Browser color probes cannot detect an underestimated read footprint on an
// odd-size mip chain or a reservation leaked after a rejected resize.
import assert from "node:assert/strict";
import { test } from "bun:test";
import {
  sceneDiffusion,
  sameLens,
  uniforms,
  transmissionProfile,
  damageRect,
  mergeDamage,
  footprint,
  planLayers,
  reservePixels,
  maxPixels,
  fitDensity,
  type LensSample,
} from "../src/scene-plan.js";

test("round damage outward and discard invalid producer hints", () => {
  assert.deepEqual(damageRect({ x: -1.1, y: 1.1, width: 4.2, height: 20 }, 9, 5), {
    left: 0,
    right: 4,
    top: 1,
    bottom: 5,
  });
  for (const width of [NaN, Infinity, 0, -1])
    assert.equal(damageRect({ x: 0, y: 0, width, height: 1 }, 9, 5), undefined);
});
// Single-rectangle rounding does not catch lost edits or a full refresh
// incorrectly narrowed by the next paint in the same animation frame.
test("coalesce pending damage without narrowing unbounded paints", () => {
  const a = { left: 7, top: 2, right: 15, bottom: 4 };
  const b = { left: 1, top: 5, right: 4, bottom: 9 };
  assert.deepEqual(mergeDamage(a, b), { left: 1, top: 2, right: 15, bottom: 9 });
  assert.equal(mergeDamage(a, undefined), undefined);
  assert.equal(mergeDamage(undefined, b), undefined);
});
test("batch independent lenses and split across a sampling gap", () => {
  const lens: LensSample = {
    width: 30,
    height: 30,
    originX: 0,
    originY: 5,
    spanX: 200,
    spanY: 50,
    radius: 15,
    turn: 15,
    depth: 8,
    bend: 6,
    split: 0.3,
    zoom: 1,
    soft: 1,
    transmission: 0,
    finest: 1,
    rim: false,
    size: 1,
    clarity: 0,
    dark: false,
    mac: false,
    scale: 1,
  };
  // Center probes miss damage at the ends of a rotated, elongated lens.
  const rotated = footprint(
    { ...lens, originX: 50, originY: 20, height: 10, axes: [0, 1, -1, 0] },
    200,
    50,
  );
  assert.deepEqual(rotated.write, { left: 60, right: 70, top: 10, bottom: 40 });
  assert.ok(rotated.read.top < 10 && rotated.read.bottom > 40);
  // A perspective ray can reach the horizon before the visible edge.
  const tilted = { ...lens, originX: 85, spanX: 200, perspective: [1 / 30, 0] as const };
  const near = footprint(tilted, 200, 50);
  assert.equal(near.write.left, 70);
  assert.ok(near.read.left <= 10);
  assert.deepEqual(footprint({ ...tilted, bend: 20 }, 200, 50).read, {
    left: 0,
    top: 0,
    right: 200,
    bottom: 50,
  });
  const at = (originX: number) => footprint({ ...lens, originX }, 401, 101);
  const a = at(0),
    b = at(110),
    c = at(34);
  assert.ok(c.write.left > a.write.right);
  assert.deepEqual(planLayers([a, b, c]), [[a, b], [c]]);
  assert.deepEqual(planLayers([c, b, a]), [[c, b], [a]]);
});
test("failed growth preserves reservations until the last owner releases", () => {
  const doc = {} as Document;
  const a = reservePixels(doc),
    b = reservePixels(doc);
  assert.ok(a(maxPixels * 3) && b(maxPixels));
  assert.equal(b(maxPixels + 1), false);
  assert.equal(a(maxPixels * 3 + 1), false);
  assert.ok(b(0) && a(maxPixels * 4));
});

// A sharp center probe cannot detect a stale halo when a producer edits
// pixels outside the transmission footprint. Budget the full scattering lobe.
test("regular media widens the read region without changing the output box", () => {
  const lens: LensSample = {
    width: 140,
    height: 60,
    originX: 450,
    originY: 350,
    spanX: 1200,
    spanY: 800,
    radius: 30,
    turn: 30,
    depth: 8,
    bend: 6,
    split: 0.3,
    zoom: 1,
    finest: 0,
    rim: false,
    size: 1,
    clarity: 0,
    dark: false,
    mac: false,
    scale: 1,
    ...sceneDiffusion(3, 1, 0, false),
  };
  const regular = { ...lens, ...sceneDiffusion(3, 1, 1, false) };
  const narrow = footprint(lens, 1200, 800),
    wide = footprint(regular, 1200, 800);
  assert.deepEqual(wide.write, narrow.write);
  assert.ok(wide.read.left < narrow.read.left && wide.read.right > narrow.read.right);
  assert.ok(regular.transmission > 0 && regular.transmission < 1);
  // The broad blur above can hide missed updates from the direct ray.
  // A narrow kernel and outward bend expose its maximum excursion.
  const ray = footprint({ ...regular, soft: 0, bend: -60, split: 0 }, 1200, 800);
  assert.ok(ray.read.left <= ray.write.left - 78);
  assert.equal(lens.transmission, 0);
  assert.deepEqual(sceneDiffusion(0, 1, 1, true), { soft: 0, transmission: 0 });
});

// Single-size image probes miss a change in units or an abrupt switch
// between small and large surfaces during a resize.
test("the transmitted ray converges smoothly across sizes and densities", () => {
  const profile = (depth: number, scale = 1, height = depth / 0.3) =>
    transmissionProfile({
      width: 288 * scale,
      height: height * scale,
      depth: depth * scale,
      scale,
      ...sceneDiffusion(3, scale, 1, true),
    });
  assert.equal(profile(18).spread, 0);
  let previous = 0;
  for (let depth = 0; depth <= 48; depth += 0.25) {
    const a = profile(depth),
      b = profile(depth, 3);
    const reach = depth / a.falloff;
    assert.ok(reach >= previous && reach - previous <= 0.251);
    assert.equal(a.falloff, b.falloff);
    assert.ok(Math.abs(a.spread * 3 - b.spread) < 1e-6);
    assert.ok(a.detailLod <= sceneDiffusion(3, 1, 1, true).soft);
    previous = reach;
  }
  assert.ok(previous > 23 && previous < 24);
  assert.ok(profile(36).spread > profile(24).spread);
  assert.ok(profile(36, 1, 176).spread > profile(36, 1, 128).spread);
  assert.deepEqual(
    transmissionProfile({
      width: 288,
      height: 128,
      depth: 36,
      scale: 1,
      ...sceneDiffusion(3, 1, 0, false),
    }),
    { falloff: 1, spread: 0, detailLod: 0 },
  );
});

// Independent ceiling used to push a 12000 x 6000 projected card with
// padding 524 pixels over the allocation limit, dropping the entire scene.
test("fit fractional DOM planes inside both backing-store limits", () => {
  for (const [width, height] of [
    [12064, 6064],
    [9000.75, 100.25],
    [140.5, 14500.25],
    [3647.25, 2481.5],
  ] as const) {
    for (const budget of [4194304, maxPixels]) {
      const scale = fitDensity({ width, height }, 2, 8192, budget);
      const w = Math.ceil(width * scale),
        h = Math.ceil(height * scale);
      assert.ok(w * h <= budget && w <= 8192 && h <= 8192);
      assert.ok(w * h >= budget * 0.99 || Math.max(w, h) === 8192);
    }
  }
  assert.equal(fitDensity({ width: 600, height: 240 }, 2, 8192), 2);
});

// A cached key must notice every optical change, and buffer reuse must
// overwrite optional transforms when the next lens is axis-aligned.
test("uniform recycling clears old transforms and detects component changes", () => {
  const lens: LensSample = {
    width: 30,
    height: 30,
    originX: 0,
    originY: 5,
    spanX: 200,
    spanY: 50,
    radius: 15,
    turn: 15,
    depth: 8,
    bend: 6,
    split: 0.3,
    zoom: 1,
    soft: 1,
    transmission: 0,
    finest: 1,
    rim: false,
    size: 1,
    clarity: 0,
    dark: false,
    mac: false,
    scale: 1,
  };
  const moved = {
    ...lens,
    axes: [0, 1, -1, 0],
    anchor: [5, 7],
    perspective: [0.1, 0.2],
  } satisfies LensSample;
  const old = uniforms(moved);
  assert.equal(sameLens(moved, { ...moved, axes: [0, 1, -1, 0] }), true);
  assert.equal(sameLens(moved, { ...moved, anchor: [5, 8] }), false);
  assert.equal(sameLens(moved, { ...moved, perspective: undefined }), false);
  for (const [k, v] of Object.entries(lens)) {
    if (typeof v === "number" || typeof v === "boolean")
      assert.equal(sameLens(lens, { ...lens, [k]: typeof v === "boolean" ? !v : v + 1 }), false, k);
  }
  assert.equal(uniforms(lens, old), old);
  assert.deepEqual(old, uniforms(lens));
});
