// Splits a CSS list at its top-level commas.
export function split(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && !depth) {
      parts.push(list.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(list.slice(from).trim());
  return parts;
}

// Keep computed percentage and pixel terms together, even for positions
// measured from the far edge (e.g. right 12px).
export function dimensions(value: string) {
  return value.match(/calc\([^()]+\)|[^ ]+/g) ?? [];
}
export function offset(value: string, extent: number, scale = 1) {
  const calc = /^calc\((-?[\d.]+)% ([+-]) ([\d.]+)px\)$/.exec(value);
  if (calc)
    return (Number(calc[1]) * extent) / 100 + (calc[2] === "-" ? -1 : 1) * Number(calc[3]) * scale;
  return value.endsWith("%") ? (parseFloat(value) * extent) / 100 : parseFloat(value) * scale;
}

export function decodeString(text: string) {
  return text.replace(
    /\\(?:([a-f\d]{1,6})\s?|(.))/gi,
    (_, hex: string | undefined, literal: string) => {
      if (!hex) return literal;
      const code = parseInt(hex, 16);
      return String.fromCodePoint(
        !code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? 0xfffd : code,
      );
    },
  );
}

// Older Blink and WebKit expose only the prefixed declarations. An absent
// mask must not turn every box into a separate compositing group.
export function maskImage(css: CSSStyleDeclaration) {
  return css.maskImage || css.getPropertyValue("-webkit-mask-image") || "none";
}
