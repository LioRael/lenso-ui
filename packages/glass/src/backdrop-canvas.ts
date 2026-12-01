// Canvas bitmap changes do not emit DOM mutations. Sample only while a mirror is visible.
const mirrors = new Map<HTMLCanvasElement, Set<CanvasRenderingContext2D>>();
let frame = 0;

function paint() {
  for (const [source, targets] of mirrors) {
    if (!source.width || !source.height) continue;
    for (const context of targets) {
      const { canvas } = context;
      if (canvas.width !== source.width) canvas.width = source.width;
      if (canvas.height !== source.height) canvas.height = source.height;
      context.globalCompositeOperation = "copy";
      context.drawImage(source, 0, 0);
    }
  }
  frame = mirrors.size ? requestAnimationFrame(paint) : 0;
}

export function mirrorBackdropCanvas(source: HTMLCanvasElement, target: HTMLCanvasElement) {
  const context = target.getContext("2d");
  if (!context) return () => {};
  let targets = mirrors.get(source);
  if (!targets) mirrors.set(source, (targets = new Set()));
  targets.add(context);
  frame ||= requestAnimationFrame(paint);
  return () => {
    targets.delete(context);
    if (!targets.size) mirrors.delete(source);
    if (!mirrors.size) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}
