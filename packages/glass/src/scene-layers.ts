import {
  footprint,
  planLayers,
  intersects,
  maxPixels,
  type Stage,
  type Tile,
} from "./scene-plan.js";

// A host may declare a bottom-to-top stack of bare glass surfaces over an
// opaque canvas. Only the painted lens interiors are part of that scene.
// Native DOM foregrounds must never be guessed from registration order.
export interface Layer extends Tile {
  element: HTMLElement;
  output: HTMLCanvasElement;
  alpha: string;
  mount(): void;
  commit(): void;
}
function drawStrips(stage: Stage, tiles: Tile[]) {
  let start = 0;
  while (start < tiles.length) {
    let width = 0,
      height = 0,
      end = start;
    for (; end < tiles.length; end++) {
      const p = tiles[end]!.params;
      const tall = Math.max(height, p.height);
      if (width && (width + p.width > stage.maximum || (width + p.width) * tall > maxPixels)) break;
      width += p.width;
      height = tall;
    }
    stage.draw(tiles.slice(start, end), width, height);
    start = end;
  }
}

export function renderLayers(stage: Stage, tiles: Layer[], source: HTMLElement) {
  if (!(source instanceof HTMLCanvasElement) || source.dataset["lensoLayers"] !== "ordered") {
    drawStrips(stage, tiles);
    return;
  }
  const { width, height } = source;
  const ordered = tiles
    .map((tile) => ({
      ...tile,
      order: Number(tile.element.dataset["lensoLayer"]),
      ...footprint(tile.params, width, height),
    }))
    .sort((a, b) => a.order - b.order);
  if (
    ordered.some(
      (t, i) =>
        !Number.isFinite(t.order) ||
        ordered[i - 1]?.order === t.order ||
        t.element.textContent?.trim() ||
        Array.from(t.element.children).some((c) => c !== t.output),
    )
  )
    throw new Error("Incomplete glass layer order or foreground");
  const groups = planLayers(ordered);
  const painted: typeof ordered = [];
  for (const [index, group] of groups.entries()) {
    drawStrips(stage, group);
    if (index + 1 === groups.length) break;
    // Patch only areas visible to later sampling. Include intervening writes
    // under rounded corners. A separate upload avoids a texture feedback loop.
    for (const t of group) {
      const { left, top, right, bottom } = t.write;
      if (!ordered.some((l) => l.order > t.order && intersects(l.read, t.write))) continue;
      const patch = source.ownerDocument.createElement("canvas");
      patch.width = right - left;
      patch.height = bottom - top;
      if (
        left < 0 ||
        top < 0 ||
        right > width ||
        bottom > height ||
        patch.width * patch.height > maxPixels
      )
        throw new Error("Layer outside source");
      const pen = patch.getContext("2d");
      if (!pen) throw new Error("No patch surface");
      pen.drawImage(source, left, top, patch.width, patch.height, 0, 0, patch.width, patch.height);
      for (const layer of [...painted, t]) {
        if (!intersects(t.write, layer.write)) continue;
        const p = layer.params;
        pen.save();
        pen.setTransform(width / p.spanX, 0, 0, height / p.spanY, -left, -top);
        pen.beginPath();
        pen.roundRect(p.originX, p.originY, p.width, p.height, p.radius);
        pen.clip();
        pen.drawImage(layer.output, p.originX, p.originY, p.width, p.height);
        pen.restore();
      }
      t.texture.patch(patch, left, top);
      painted.push(t);
    }
  }
}
