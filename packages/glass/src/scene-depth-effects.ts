// A filtered face needs the paint behind it at each sample. A single face
// can occupy several depth ranks when it intersects its neighbors.
export type DepthEffect = (backdrop: CanvasRenderingContext2D) => ImageData | null | false;
export interface Face {
  width: number;
  height: number;
  left: number;
  top: number;
  dx: number;
  dy: number;
  origin: number;
  pixels?: ImageData;
  filter?: DepthEffect;
  blend: string;
}

function buffer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
}

export class DepthEffects {
  private readonly passes: Map<Face, Path2D>[] = [];
  cover(rank: number, face: Face, x: number, y: number, width: number) {
    const pass = (this.passes[rank] ??= new Map());
    let coverage = pass.get(face);
    if (!coverage) {
      coverage = new Path2D();
      pass.set(face, coverage);
    }
    coverage.rect(x, y, width, 1);
  }

  paint(
    parent: CanvasRenderingContext2D,
    group: CanvasRenderingContext2D,
    left: number,
    top: number,
  ) {
    const { width, height } = group.canvas;
    const source = buffer(width, height);
    if (!source) return false;
    let background;
    for (const pass of this.passes) {
      // Snapshot the completed lower ranks once. Faces at the same rank
      // cannot feed their own paint into a neighbor's blur.
      if ([...pass.keys()].some((face) => face.filter)) {
        background ??= buffer(width, height);
        if (!background) return false;
        background.resetTransform();
        background.clearRect(0, 0, width, height);
        background.drawImage(parent.canvas, -left, -top);
        background.drawImage(group.canvas, 0, 0);
        background.setTransform(
          new DOMMatrix().translate(-left, -top).multiply(parent.getTransform()),
        );
      }
      for (const [face, coverage] of pass) {
        const pixels = face.filter ? face.filter(background!) : face.pixels;
        if (pixels === false) return false;
        if (!pixels) continue;
        source.putImageData(pixels, 0, 0);
        group.save();
        group.clip(coverage);
        const op =
          face.blend === "normal" ? "source-over" : (face.blend as GlobalCompositeOperation);
        group.globalCompositeOperation = op;
        if (group.globalCompositeOperation !== op) return false;
        group.drawImage(
          source.canvas,
          0,
          0,
          face.width,
          face.height,
          face.left - left,
          face.top - top,
          face.width,
          face.height,
        );
        group.restore();
      }
    }
    return true;
  }
}
