import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const groups = new Map();
for (const file of readdirSync(dir)
  .filter((f) => /-\d+-[AB]\.json$/.test(f))
  .sort()) {
  const { meta, result } = JSON.parse(readFileSync(join(dir, file), "utf8"));
  if (
    result.error ||
    result.issues.length ||
    result.visibility.length ||
    result.phases.length !== 9 ||
    meta.input?.issues.length
  )
    throw Error("Invalid " + file);
  const key = meta.mode + " " + meta.id.slice(-1);
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key).push({ meta, result });
}
const round = (n) => Number(n.toFixed(2));
function distribution(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  const p = (q) => round(v[Math.ceil(q * v.length) - 1]);
  return v.length ? [v.length, p(0.5), p(0.95), p(1)] : null;
}
function metrics({ meta }, name) {
  const read = (k) => meta[k]?.metrics.find((m) => m.name === name)?.value;
  return [read("before"), read("after"), read("collected")];
}
function processCpu({ meta }, type) {
  if (!meta.processEnd) return null;
  const processes = meta.processEnd.filter((p) => p.type === type);
  if (!processes.length) return null;
  return round(
    1000 *
      processes.reduce(
        (sum, p) =>
          sum + p.cpuTime - (meta.processStart.find((start) => start.id === p.id)?.cpuTime ?? 0),
        0,
      ),
  );
}
for (const [key, runs] of groups) {
  const phases = (name) => runs.map((r) => r.result.phases.find((p) => p.name === name));
  const events = (name) => phases(name).flatMap((p) => p.events);
  const mounts = events("remount").filter((e) => !e.unmounted);
  const timing = runs.flatMap(
    ({ meta }) => meta.input?.events.filter((e) => e.name === "click").map((e) => e.duration) ?? [],
  );
  console.log(key, runs.length, "runs. Distributions are [n, median, p95, max] in ms.");
  console.log({
    navigationToReady: distribution(events("cold").map((e) => e.ready)),
    menuLayout: distribution(events("menu").map((e) => e.visible - e.start)),
    menuNextRAF: distribution(events("menu").map((e) => e.nextFrame - e.start)),
    trustedClickEventTiming: distribution(timing),
    trustedKeyEventTiming: distribution(
      runs.flatMap(
        ({ meta }) =>
          meta.input?.events.filter((e) => e.name === "keydown").map((e) => e.duration) ?? [],
      ),
    ),
    mounts: mounts.length,
    complete: mounts.filter((e) => e.hasFusion && e.tiles.length === 4).length,
    unmountsWithCanvases: events("remount").filter((e) => e.unmounted?.canvases).length,
    release: phases("release").map((p) => [p.nodes, p.canvases]),
    rendererTaskMs: runs.map((r) => {
      const [a, b] = metrics(r, "TaskDuration");
      return a == null ? null : round((b - a) * 1000);
    }),
    gpuProcessCpuMs: runs.map((r) => processCpu(r, "GPU")),
    rendererProcessCpuMs: runs.map((r) => processCpu(r, "renderer")),
    jsHeapCollectedMiB: runs.map((r) => {
      const [, , b] = metrics(r, "JSHeapUsedSize");
      return b == null ? null : round(b / 1048576);
    }),
    jsHeapEndMiB: runs.map((r) => {
      const [, b] = metrics(r, "JSHeapUsedSize");
      return b == null ? null : round(b / 1048576);
    }),
  });
  console.log(
    "phase | callback intervals | estimated missed 60Hz slots | tiles per run | fusion members",
  );
  for (const { name } of runs[0].result.phases) {
    const list = phases(name);
    const gaps = list.flatMap((p) => p.samples.slice(1).map((s, i) => s[1] - p.samples[i][1]));
    console.log(
      name,
      distribution(gaps),
      gaps.reduce((sum, gap) => sum + Math.max(0, Math.round(gap * 0.06) - 1), 0),
      list.map((p) => p.tiles.length),
      list.map((p) => p.fused),
    );
  }
}
