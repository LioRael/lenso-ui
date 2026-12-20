// CSS filter functions operate in sRGB. Keep alpha unpremultiplied while
// working on ImageData. Each operation clamps before the next one.
function colorMatrix(name: string, a: number) {
  switch (name) {
    case "brightness":
      return [a, 0, 0, 0, 0, a, 0, 0, 0, 0, a, 0];
    case "contrast":
    case "invert": {
      const scale = name === "invert" ? 1 - 2 * a : a;
      const bias = (1 - scale) * 127.5;
      return [scale, 0, 0, bias, 0, scale, 0, bias, 0, 0, scale, bias];
    }
    case "sepia":
      return [
        1 - 0.607 * a,
        0.769 * a,
        0.189 * a,
        0,
        0.349 * a,
        1 - 0.314 * a,
        0.168 * a,
        0,
        0.272 * a,
        0.534 * a,
        1 - 0.869 * a,
        0,
      ];
    case "grayscale":
    case "saturate": {
      const t = name === "grayscale" ? a : 1 - a;
      const r = 0.2126 * t,
        g = 0.7152 * t,
        b = 0.0722 * t;
      return [r + 1 - t, g, b, 0, r, g + 1 - t, b, 0, r, g, b + 1 - t, 0];
    }
    case "hue-rotate": {
      const c = Math.cos((a * Math.PI) / 180),
        s = Math.sin((a * Math.PI) / 180);
      return [
        0.213 + 0.787 * c - 0.213 * s,
        0.715 - 0.715 * c - 0.715 * s,
        0.072 - 0.072 * c + 0.928 * s,
        0,
        0.213 - 0.213 * c + 0.143 * s,
        0.715 + 0.285 * c + 0.14 * s,
        0.072 - 0.072 * c - 0.283 * s,
        0,
        0.213 - 0.213 * c - 0.787 * s,
        0.715 - 0.715 * c + 0.715 * s,
        0.072 + 0.928 * c + 0.072 * s,
        0,
      ];
    }
  }
}

export function drawFiltered(
  pen: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  filter: string,
  density: number,
) {
  if (filter.includes("url(")) return false;
  if (typeof pen.filter === "string") {
    pen.filter = filter.replace(/([\d.]+)px/g, (_, px) => Number(px) * density + "px");
    if (pen.filter !== "none") {
      pen.drawImage(source, 0, 0);
      return true;
    }
  }
  // WebKit can lack Canvas filters. Preserve operation order, and shrink
  // the work surface at blur boundaries before processing later colors.
  const parts = filter.match(/[a-z-]+\((?:[^()]|\([^()]*\))*\)/g);
  if (!parts || parts.length > 16 || parts.join(" ") !== filter) return false;
  let current = source;
  let work: CanvasRenderingContext2D | undefined;
  let pixels: ImageData | undefined;
  function flush() {
    if (pixels) work!.putImageData(pixels, 0, 0);
    pixels = undefined;
  }
  for (const part of parts) {
    const shadow = /^drop-shadow\(([^()]+\([^)]+\)) (-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px\)$/.exec(
      part,
    );
    const fn = /^([a-z-]+)\((-?[\d.]+)(px|deg|%)?\)$/.exec(part);
    if (!fn && !shadow) return false;
    const amount = fn ? Number(fn[2]) / (fn[3] === "%" ? 100 : 1) : 0;
    const blur = fn?.[1] === "blur";
    if (!work || blur || shadow) {
      flush();
      const ratio = blur ? Math.max(1, amount * density * 2) : 1;
      const out = document.createElement("canvas");
      out.width = shadow ? source.width : Math.ceil(current.width / ratio);
      out.height = shadow ? source.height : Math.ceil(current.height / ratio);
      const ctx = out.getContext("2d");
      if (!ctx) return false;
      ctx.imageSmoothingQuality = "high";
      if (shadow) {
        ctx.shadowColor = shadow[1]!;
        ctx.shadowOffsetX = Number(shadow[2]) * density;
        ctx.shadowOffsetY = Number(shadow[3]) * density;
        ctx.shadowBlur = Number(shadow[4]) * density * 2;
      }
      ctx.drawImage(current, 0, 0, out.width, out.height);
      work = ctx;
      current = out;
    }
    if (blur || shadow) continue;
    const name = fn![1]!;
    pixels ??= work.getImageData(0, 0, current.width, current.height);
    const d = pixels.data;
    if (name === "opacity") {
      for (let i = 3; i < d.length; i += 4) d[i] = d[i]! * amount;
      continue;
    }
    const m = colorMatrix(name, amount);
    if (!m) return false;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i]!,
        g = d[i + 1]!,
        b = d[i + 2]!;
      d[i] = m[0]! * r + m[1]! * g + m[2]! * b + m[3]!;
      d[i + 1] = m[4]! * r + m[5]! * g + m[6]! * b + m[7]!;
      d[i + 2] = m[8]! * r + m[9]! * g + m[10]! * b + m[11]!;
    }
  }
  flush();
  pen.drawImage(current, 0, 0, source.width, source.height);
  return true;
}
