import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const dir = process.argv[2];
const read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
const diff = (a) => a.slice(1).map((v, i) => v - a[i]);
const sum = (a) => a.reduce((a, b) => a + b, 0);
const median = (a) => quantile(a, 0.5);
const quantile = (a, q) => a.slice().sort((a, b) => a - b)[Math.ceil(a.length * q) - 1];
const triple = (a) => [0.5, 0.95, 1].map((q) => quantile(a, q)?.toFixed(1) ?? "—").join(" / ");
const metrics = (record, k) => record.metrics.find((m) => m.name === k).value;
function sample(file, phase) {
  const data = read(file);
  const layer = phase === "drag" ? data.lab : data.home;
  const frames = layer.frames.filter((f) => f[0] === phase).map((f) => f[1]);
  const start = frames[0],
    end = frames.at(-1);
  const filter = (t) => t >= start && t <= end;
  const draws = layer.draws.filter((d) => filter(d[0]));
  const uploads = layer.uploads.filter((d) => filter(d[0]));
  const events = layer.events.filter(
    (e) => filter(e[1]) && e[0] === (phase === "drag" ? "pointermove" : "scroll"),
  );
  const delay = events
    .map(
      (e, i) =>
        draws.find(
          (d) => d[0] >= e[1] && d[0] < (events[i + 1]?.[1] ?? end) && d[1] === e[2],
        )?.[0] - e[1],
    )
    .filter(Number.isFinite);
  const { before, after } = data[phase];
  const cpu = (type) =>
    sum(
      after.processes
        .filter((q) => q.type === type)
        .map((q) => q.cpuTime - (before.processes.find((p) => p.id === q.id)?.cpuTime ?? 0)),
    );
  const trace = file.replace(".json", "-" + phase + ".trace");
  const stream =
    ["scroll", "reverse", "drag"].includes(phase) && readdirSync(dir).includes(trace)
      ? read(trace).traceEvents
      : [];
  const records = (name) => stream.filter((e) => e.name === name);
  const times = (name) =>
    records(name)
      .map((e) => e.ts / 1000)
      .sort((a, b) => a - b);
  const keys = (name) =>
    new Set(records(name).map((e) => [e.pid, e.args.layerTreeId, e.args.frameSeqId].join("/")));
  const begin = keys("BeginFrame");
  const misses = [...keys("DroppedFrame")].filter((k) => begin.has(k)).length;
  const poses = data.lab.poses;
  const unusual = poses.filter((p) => p.peak == null || Math.abs(p.peak) > 3);
  return {
    env: [data.browser, data.gpu],
    errors: data.errors,
    raf: diff(frames),
    delay,
    events: events.length,
    draws: draws.length,
    mp: sum(uploads.map((d) => d[2] * d[3])) / 1e6,
    uploads: uploads.length,
    fills: layer.text?.filter(filter).length ?? NaN,
    gc: records("MinorGC").length + records("MajorGC").length,
    gcTime: sum(
      stream
        .filter((e) => e.name === "MinorGC" || e.name === "MajorGC")
        .map((e) => (e.dur ?? 0) / 1000),
    ),
    renderer: cpu("renderer"),
    gpu: cpu("GPU"),
    heap: metrics(after, "JSHeapUsedSize") / 1048576,
    task: metrics(after, "TaskDuration") - metrics(before, "TaskDuration"),
    misses,
    begin: begin.size,
    viz: diff(times("Display::FrameDisplayed")),
    vsync: median(diff(times("BeginFrame"))),
    poses: poses.length,
    unusual: unusual.length,
  };
}
for (const mode of new Set(files.map((f) => f.replace(/-\d+-[AB].json$/, "")))) {
  console.log("## " + mode + "\n");
  for (const phase of ["idle", "scroll", "reverse", "drag"]) {
    const rows = files
      .filter((f) => f.startsWith(mode + "-"))
      .map((file) => ({ version: file.at(-6), ...sample(file, phase) }));
    const [a, b] = ["A", "B"].map((v) => rows.filter((s) => s.version === v));
    assert(a.length && a.length === b.length);
    for (const r of rows) {
      assert.deepEqual(r.env, rows[0].env);
      if (r.errors.length) console.warn(r.errors);
    }
    console.log("### " + phase + "\n\n| Measure | A | B |\n|---|---|---|");
    const metric = (name, fn) => console.log("| " + name + " | " + fn(a) + " | " + fn(b) + " |");
    const total = (runs, key) => sum(runs.map((r) => r[key]));
    for (const key of ["raf", "viz", "delay"])
      metric(key + " ms P50 / P95 / max", (r) => triple(r.flatMap((s) => s[key])));
    metric(
      "Event to matching draw samples",
      (r) => r.flatMap((s) => s.delay).length + " / " + total(r, "events"),
    );
    metric("DroppedFrame / BeginFrame", (r) => total(r, "misses") + " / " + total(r, "begin"));
    metric("BeginFrame median interval ms", (r) => r.map((s) => s.vsync?.toFixed(2)).join(", "));
    if (phase === "drag")
      metric(
        "Rim peak absent or >3 CSS px / samples",
        (r) => total(r, "unusual") + " / " + total(r, "poses"),
      );
    for (const k of [
      "draws",
      "uploads",
      "mp",
      "fills",
      "gc",
      "gcTime",
      "renderer",
      "gpu",
      "task",
      "heap",
    ])
      metric("Mean " + k, (r) => (total(r, k) / r.length).toFixed(2));
    console.log();
  }
}
