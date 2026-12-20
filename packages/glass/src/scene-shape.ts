import { dimensions, offset, split } from "./scene-css.js";

type Point = { x: number; y: number };
const origin = { x: 0, y: 0 };

// Convert computed CSS shape commands to absolute SVG path data. Path2D
// handles smooth tangent reflection, endpoint arcs and subpath winding.
export function shapePath(value: string, box: DOMRect) {
  const commands = split(value);
  if (commands.length > 1024) return;
  const { width, height } = box;
  function point(value: string, base: Point) {
    const parts = dimensions(value);
    if (parts.length !== 2) return;
    const x = base.x + offset(parts[0]!, width);
    const y = base.y + offset(parts[1]!, height);
    if (Number.isFinite(x + y)) return { x, y };
  }
  const first = commands.shift();
  if (!first?.startsWith("from ")) return;
  const start = point(first.slice(5), origin);
  if (!start) return;
  let current: Point = start,
    subpath: Point = start;
  const path: (string | number)[] = ["M", start.x, start.y];
  for (const command of commands) {
    if (command === "close") {
      current = subpath;
      path.push("Z");
      continue;
    }
    const match = /^(move|line|hline|vline|curve|smooth|arc) (by|to) (.+)$/.exec(command);
    if (!match) return;
    const kind = match[1],
      base = match[2] === "by" ? current : origin;
    const [target, details] = match[3]!.split(/ (?:with|of) /);
    if (kind === "hline" || kind === "vline") {
      const horizontal = kind === "hline";
      const n = horizontal ? base.x + offset(target!, width) : base.y + offset(target!, height);
      if (!Number.isFinite(n)) return;
      current = horizontal ? { x: n, y: current.y } : { x: current.x, y: n };
      path.push(horizontal ? "H" : "V", n);
      continue;
    }
    const end = point(target!, base);
    if (!end) return;
    if (kind === "move") {
      subpath = end;
      path.push("M");
    } else if (kind === "line") path.push("L");
    else if (kind === "arc") {
      if (!details) return;
      const args: string[] = dimensions(details);
      const rx = args.shift();
      if (!rx) return;
      const ry =
        args[0] && !/^(cw|ccw|large|small|rotate)$/.test(args[0]) ? args.shift() : undefined;
      const a = offset(rx, ry ? width : Math.hypot(width, height) / Math.SQRT2);
      const b = ry ? offset(ry, height) : a;
      const angle = args.includes("rotate") ? parseFloat(args.at(-1)!) : 0;
      if (!Number.isFinite(a + b + angle)) return;
      path.push(
        "A",
        Math.abs(a),
        Math.abs(b),
        angle,
        Number(args.includes("large")),
        Number(args.includes("cw")),
      );
    } else {
      const controls = details?.split(" / ") ?? [];
      if (controls.length > 2 || (kind === "smooth" ? controls.length > 1 : !controls.length))
        return;
      path.push(
        kind === "smooth" ? (controls.length ? "S" : "T") : controls.length === 2 ? "C" : "Q",
      );
      for (const control of controls) {
        const [coords, anchor] = control.split(" from ");
        const p = point(
          coords!,
          anchor === "end"
            ? end
            : anchor === "start"
              ? current
              : anchor === "origin"
                ? origin
                : base,
        );
        if (!p) return;
        path.push(p.x, p.y);
      }
    }
    path.push(end.x, end.y);
    current = end;
  }
  return new Path2D(path.join(" "));
}
