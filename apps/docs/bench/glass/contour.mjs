// Run with Bun. Approximate the stationary contour from measured member boxes.
// Axis-aligned pill model only. Do not infer physical frame alignment from it.
import { fusionGeometry } from "../../../../packages/glass/src/fusion-geometry.ts";
import { readFileSync, readdirSync } from "node:fs";
const dir = process.argv[2];
for (const name of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
  const d = JSON.parse(readFileSync(dir + "/" + name, "utf8"));
  const poses = d.lab?.poses ?? d;
  const deltas = [];
  let missing = 0,
    large = 0;
  for (const { box, peak, others, neighbors } of poses) {
    if (peak == null) {
      missing++;
      continue;
    }
    const [left, right] = others ?? neighbors;
    if (!left || !right) {
      missing++;
      continue;
    }
    const members = [left, box, right].map((s) => ({
      ...s,
      radius: Math.min(s.width, s.height) / 2,
    }));
    const field = fusionGeometry(members, 28).signedDistance;
    let y = -32;
    while (y < 32 && field(box.x + box.width / 2, box.y + y) < 0) y += 0.025;
    deltas.push(Math.abs(y - peak));
    if (Math.abs(peak) > 3) large++;
  }
  deltas.sort((a, b) => a - b);
  console.log(
    name,
    poses.length,
    "missing",
    missing,
    "peak>3",
    large,
    "residual>3",
    deltas.filter((v) => v > 3).length,
    "p50/p95/max",
    ...[0.5, 0.95, 1].map((q) => deltas[Math.ceil(q * deltas.length) - 1]?.toFixed(2)),
  );
}
