import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const folder = process.argv[2];
const modes = new Map();
for (const file of readdirSync(folder).sort()) {
  const match = /^(.+)-(\d+)-([AB])\.json$/.exec(file);
  if (!match) continue;
  const { meta, result } = JSON.parse(readFileSync(join(folder, file), "utf8"));
  assert(
    !result.error &&
      !result.visibility.length &&
      !result.issues.length &&
      !meta.input?.issues.length,
    file,
  );
  assert.equal(result.phases.length, 9);
  if (!modes.has(meta.mode)) modes.set(meta.mode, { A: [], B: [] });
  modes.get(meta.mode)[match[3]].push({ meta, result });
}
function p(list, q) {
  const sorted = list.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted[Math.ceil(q * sorted.length) - 1];
}
const ms = (n) => (Number.isFinite(n) ? n.toFixed(1) : "—");
function change(a, b) {
  if (!a || !Number.isFinite(b)) return "—";
  const percent = (b / a - 1) * 100;
  return (percent > 0 ? "+" : "") + percent.toFixed(1) + "%";
}
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const triple = (list) => [0.5, 0.95, 1].map((q) => ms(p(list, q))).join(" / ");
for (const [mode, { A, B }] of modes) {
  assert(A.length && A.length === B.length);
  const environment = ({ meta, result }) => [
    meta.cpu,
    meta.os,
    meta.release,
    meta.headless,
    meta.version,
    result.dpr,
    result.viewport,
    result.userAgent,
  ];
  for (const run of [...A, ...B]) assert.deepEqual(environment(run), environment(A[0]));
  const phases = (runs, name) => runs.map((r) => r.result.phases.find((p) => p.name === name));
  const events = (runs, name) => phases(runs, name).flatMap((p) => p.events);
  console.log("\n## " + mode + "\n");
  const status = (runs) => phases(runs, "idle").map((p) => p.tiles.filter((t) => !t[4]).length);
  const quality = (runs) => phases(runs, "idle").map((p) => p.tiles);
  const stable = [...A, ...B].every((r) =>
    r.result.phases
      .slice(1, 7)
      .every((p) => p.tiles.length === 4 && p.tiles.every((t) => !t[4]) && p.fused === 10),
  );
  console.log("Visible idle tiles A / B", status(A).join(", "), "/", status(B).join(", ") + ".");
  if (!stable || JSON.stringify(quality(A)) !== JSON.stringify(quality(B)))
    console.log("Coverage or dimensions differ. Timings are diagnostic only.");
  console.log(
    "\nCallback intervals in ms with estimated missed 60 Hz slots across " +
      A.length +
      " runs per version.\n",
  );
  console.log("|Phase|A median / p95 / max|B median / p95 / max|Median change|Missed A / B|");
  console.log("|---|---:|---:|---:|---:|");
  for (const { name } of A[0].result.phases) {
    const gaps = (runs) =>
      phases(runs, name).flatMap((p) => p.samples.slice(1).map((s, i) => s[1] - p.samples[i][1]));
    const missed = (g) => g.reduce((s, t) => s + Math.max(0, Math.round(t * 0.06) - 1), 0);
    const a = gaps(A),
      b = gaps(B);
    console.log(
      "|" +
        [
          name,
          triple(a),
          triple(b),
          change(p(a, 0.5), p(b, 0.5)),
          missed(a) + " / " + missed(b),
        ].join("|") +
        "|",
    );
  }
  console.log("\n|Metric|A|B|Change|\n|---|---:|---:|---:|");
  function metric(label, measure, delta = true) {
    const a = measure(A),
      b = measure(B);
    console.log("|" + [label, ms(a), ms(b), delta ? change(a, b) : "—"].join("|") + "|");
  }
  metric("Navigation to canvases, mean ms", (runs) =>
    mean(events(runs, "cold").map((e) => e.ready ?? NaN)),
  );
  metric("Synthetic open to next rAF, median ms", (runs) =>
    p(
      events(runs, "menu").map((e) => e.nextFrame - e.start),
      0.5,
    ),
  );
  for (const event of ["keydown", "click"]) {
    const samples = (runs) =>
      runs.flatMap(
        (r) => r.meta.input?.events.filter((e) => e.name === event).map((e) => e.duration) ?? [],
      );
    if (samples(A).length || samples(B).length)
      metric("Event Timing " + event + ", median ms", (runs) => p(samples(runs), 0.5));
  }
  metric("All eight remounts, mean ms", (runs) =>
    mean(phases(runs, "remount").map((p) => p.end - p.start)),
  );
  metric(
    "Complete remounts out of " + A.length * 8,
    (runs) =>
      events(runs, "remount").filter(
        (e) => e.hasFusion && e.tiles.length === 4 && e.tiles.every((t) => !t[4]),
      ).length,
    false,
  );
  metric(
    "Remaining canvases, max",
    (runs) => Math.max(...phases(runs, "release").map((p) => p.canvases)),
    false,
  );
  if (A[0].meta.after) {
    const read = (m, k) => m.metrics.find((x) => x.name === k).value;
    metric("Renderer task time, mean s", (runs) =>
      mean(
        runs.map(({ meta: m }) => read(m.after, "TaskDuration") - read(m.before, "TaskDuration")),
      ),
    );
    for (const kind of ["GPU", "renderer"])
      metric(kind + " process CPU time, mean s", (runs) =>
        mean(
          runs.map(({ meta: m }) =>
            m.processEnd
              .filter((q) => q.type === kind)
              .reduce(
                (t, q) => t + q.cpuTime - (m.processStart.find((x) => x.id === q.id)?.cpuTime ?? 0),
                0,
              ),
          ),
        ),
      );
    for (const key of ["after", "collected"])
      metric("JS heap " + key + ", mean MiB", (runs) =>
        mean(runs.map(({ meta: m }) => read(m[key], "JSHeapUsedSize") / 1048576)),
      );
  }
}
