import { split } from "./scene-css.js";

export function shadows(style: CSSStyleDeclaration) {
  return split(style.textShadow)
    .slice(0, 32)
    .reverse()
    .flatMap((value) => {
      const m = /^(.+?) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px$/.exec(value);
      return m ? [{ color: m[1]!, x: Number(m[2]), y: Number(m[3]), blur: Number(m[4]) }] : [];
    });
}

export function blurCaster(
  ctx: CanvasRenderingContext2D,
  layer: { color: string; blur: number },
  x: number,
  y: number,
  span: number,
) {
  // Move an opaque caster past the canvas edge. Its shadow remains
  // visible even for transparent text, without painting the caster.
  const m = ctx.getTransform();
  const scale = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
  const distance = Math.max(1, Math.ceil(m.a * x + m.c * y + m.e + span * scale));
  m.e -= distance;
  ctx.setTransform(m);
  ctx.shadowOffsetX = distance;
  ctx.shadowColor = layer.color;
  ctx.shadowBlur = layer.blur * scale;
}
