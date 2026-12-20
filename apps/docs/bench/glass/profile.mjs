import { readFileSync } from "node:fs";
import { basename } from "node:path";
for (const file of process.argv.slice(2)) {
  const { nodes, samples, timeDeltas } = JSON.parse(readFileSync(file, "utf8"));
  const frames = new Map(nodes.map((n) => [n.id, n.callFrame]));
  const parents = new Map(nodes.flatMap((n) => n.children?.map((child) => [child, n.id]) ?? []));
  const costs = new Map();
  for (const [i, sample] of samples.entries()) {
    const chain = [];
    for (let id = sample; id && chain.length < 5; id = parents.get(id)) {
      const { url, functionName, lineNumber, columnNumber } = frames.get(id);
      chain.push(
        (functionName || "anonymous") +
          (url ? "@" + basename(url) + ":" + (lineNumber + 1) + ":" + (columnNumber + 1) : ""),
      );
    }
    const key = chain.join(" <- ");
    costs.set(key, (costs.get(key) ?? 0) + timeDeltas[i]);
  }
  console.log(basename(file), samples.length, "samples");
  for (const [chain, us] of [...costs].sort((a, b) => b[1] - a[1]).slice(0, 15))
    console.log((us / 1000).toFixed(1), "ms", chain);
}
