// The inverse divisor is linear in screen space. Test its minimum over
// the measured bounds before considering corners behind the camera.
export function touchesHorizon(inverse: DOMMatrixReadOnly, rect: DOMRect) {
  return (
    inverse.m44 +
      inverse.m14 * (inverse.m14 < 0 ? rect.right : rect.left) +
      inverse.m24 * (inverse.m24 < 0 ? rect.bottom : rect.top) <=
    0
  );
}

// Once the perspective divisor changes sign, a screen edge can touch
// either end of a line. Recover candidate rectangles from those contacts
// and compare the projected bounds of all four corners to browser layout.
// Text runs have a measured length. For a wrapping inline only its line
// thickness is known, so a third contact determines the opposite end.
export function horizonBox(
  map: DOMMatrixReadOnly,
  rect: DOMRect,
  axes: DOMMatrixReadOnly | undefined,
  vertical: boolean,
  thickness: number,
  length?: number,
  hint?: { start: number; length: number },
) {
  const a = axes?.a ?? 1,
    b = axes?.b ?? 0,
    c = axes?.c ?? 0,
    d = axes?.d ?? 1;
  const ux = vertical ? c : a,
    uy = vertical ? d : b,
    vx = vertical ? a : c,
    vy = vertical ? b : d;
  const xu = map.a * ux + map.c * uy,
    xv = map.a * vx + map.c * vy;
  const yu = map.b * ux + map.d * uy,
    yv = map.b * vx + map.d * vy;
  const wu = map.m14 * ux + map.m24 * uy,
    wv = map.m14 * vx + map.m24 * vy;
  function edge(u: number, v: number, t: number, value: number) {
    return { u: u - value * wu, v: v - value * wv, rhs: value * map.m44 - t };
  }
  const edges = [
    edge(xu, xv, map.e, rect.left),
    edge(xu, xv, map.e, rect.right),
    edge(yu, yv, map.f, rect.top),
    edge(yu, yv, map.f, rect.bottom),
  ];
  let best = Infinity,
    result: DOMRect | undefined;
  function score(start: number, end: number, top: number) {
    if (!Number.isFinite(start + end + top)) return;
    let left = Infinity,
      right = -Infinity,
      low = Infinity,
      high = -Infinity;
    for (let k = 0; k < 4; k++) {
      const u = k & 1 ? end : start,
        v = k & 2 ? top + thickness : top;
      const w = wu * u + wv * v + map.m44;
      const x = (xu * u + xv * v + map.e) / w,
        y = (yu * u + yv * v + map.f) / w;
      left = Math.min(left, x);
      right = Math.max(right, x);
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    // A short and a long line can have identical projected extrema.
    // Use layout evidence only to break close matches in screen space.
    const penalty = hint
      ? Math.min(
          1,
          (Math.abs(Math.min(start, end) - hint.start) +
            Math.abs(Math.abs(end - start) - hint.length)) *
            0.04,
        )
      : 0;
    const error =
      penalty +
      Math.max(
        Math.abs(left - rect.left),
        Math.abs(right - rect.right),
        Math.abs(low - rect.top),
        Math.abs(high - rect.bottom),
      );
    if (!(error < best)) return;
    const u = (start + end) / 2,
      v = top + thickness / 2;
    const width = vertical ? thickness : Math.abs(end - start),
      height = vertical ? Math.abs(end - start) : thickness;
    result = new DOMRect(ux * u + vx * v - width / 2, uy * u + vy * v - height / 2, width, height);
    best = error;
  }
  for (let i = 0; i < 3; i++)
    for (let j = i + 1; j < 4; j++) {
      const p = edges[i]!,
        q = edges[j]!;
      const det = p.u * q.v - p.v * q.u;
      if (Math.abs(det) < 1e-9) continue;
      for (let k = 0; k < (length === undefined ? 4 : 16); k++) {
        const s = p.rhs - (k & 1 ? p.v * thickness : 0) - (k & 4 ? p.u * length! : 0);
        const t = q.rhs - (k & 2 ? q.v * thickness : 0) - (k & 8 ? q.u * length! : 0);
        const start = (s * q.v - t * p.v) / det,
          top = (p.u * t - q.u * s) / det;
        if (hint) {
          score(start, start + hint.length, top);
          score(start - hint.length, start, top);
        }
        if (length !== undefined) score(start, start + length, top);
        else
          for (let h = 0; h < 4; h++) {
            if (h === i || h === j) continue;
            const other = edges[h]!;
            if (Math.abs(other.u) < 1e-9) continue;
            score(start, (other.rhs - other.v * top) / other.u, top);
            score(start, (other.rhs - other.v * (top + thickness)) / other.u, top);
          }
      }
      if (best < 0.001) return result;
    }
  return result;
}
