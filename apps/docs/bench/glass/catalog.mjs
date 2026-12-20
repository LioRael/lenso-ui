import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "../../../../packages/ui/src/components");
const [audit, web] = process.argv.slice(2);
const load = (dir, n) =>
  dir && existsSync(dir + "/" + n + ".json")
    ? JSON.parse(readFileSync(dir + "/" + n + ".json", "utf8"))
    : null;
const unique = (items) => Array.from(new Set(items)).join(", ");
function summarize(j) {
  if (!j) return "unverified";
  const states = Object.entries(j).filter(([, v]) => v?.rows);
  const lines = [];
  for (const [k, v] of states) {
    const modes = unique(
      v.rows
        .filter((r) => r.visible)
        .map((r) =>
          r.fieldBackground
            ? "native field background"
            : r.textureVisible && Array.isArray(r.pixels) && r.pixels[0]
              ? r.backend + "/" + r.renderer
              : r.reason === "native filter"
                ? r.filter?.includes("url(")
                  ? "filter+map"
                  : "filter"
                : r.reason === "texture"
                  ? r.textureVisible
                    ? "no pixel proof"
                    : "hidden lens"
                  : r.reason === "no direct texture"
                    ? ""
                    : r.reason,
        )
        .filter(Boolean)
        .concat(v.ink?.length ? ["ink filter"] : [])
        .concat(
          v.rows.some((r) => r.rimVisible && Array.isArray(r.rim) && r.rim[0])
            ? ["painted rim"]
            : [],
        )
        .concat(v.rows.some((r) => r.visible && r.shadow !== "none") ? ["CSS shadow"] : []),
    );
    if (modes) lines.push(k + " (" + modes + ")");
  }
  return [
    lines.join("<br>") || "No visible optical output identified",
    j.errors?.length ? "**run error**" : "",
    j.skipped?.length ? "skipped " + j.skipped.join(", ") : "",
  ]
    .filter(Boolean)
    .join(" ");
}
console.log(
  "# React catalog and production examples\n\nScope includes components without stories. Source hits identify candidates only. GPU rows require a sampled nontransparent output. A URL filter indicates a bound graph. No entry establishes fidelity or implies that untested states are covered. See per-state JSON for layer hashes, computed styles, focus and visibility.\n",
);
console.log(
  "| Component | Source references | States sampled | Chromium | WebKit |\n|---|---|---|---|---|",
);
for (const entry of readdirSync(root, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const n = entry.name,
    folder = resolve(root, n);
  const files = readdirSync(folder, { recursive: true }).filter(
    (f) => /\.tsx?$/.test(f) && !f.includes("test"),
  );
  const hits = files.flatMap(
    (f) =>
      readFileSync(resolve(folder, f), "utf8").match(
        /\b(?:Glass(?:Button|Container|ToggleButton|Magnifier)?|useGlassRef|MaterialBackground|KnobMaterial|useMaterialRef|glass-(?:small|medium|large|clear)|ScrollEdge|createControlLens|createTabBarRefraction|createLabelRefraction)\b/g,
      ) ?? [],
  );
  const j = load(audit, n),
    w = load(web, n);
  console.log(
    "| " +
      [
        n,
        unique(hits) || "No direct match",
        Object.keys(j ?? {})
          .filter((k) => j[k]?.rows)
          .join(", ") || "—",
        summarize(j),
        summarize(w),
      ].join(" | ") +
      " |",
  );
}
