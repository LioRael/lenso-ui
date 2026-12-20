import type { BackdropReads } from "./backdrop-scheduler.js";
import { decodeString } from "./scene-css.js";

function format(n: number, kind: string) {
  switch (kind) {
    case "decimal":
      return String(n);
    case "decimal-leading-zero":
      return (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(2, "0");
    case "lower-latin":
    case "upper-latin":
    case "lower-alpha":
    case "upper-alpha": {
      if (n < 1) return String(n);
      let text = "";
      for (let x = n; x > 0; x = Math.floor((x - 1) / 26))
        text = String.fromCharCode(65 + ((x - 1) % 26)) + text;
      return kind.startsWith("lower") ? text.toLowerCase() : text;
    }
    case "lower-roman":
    case "upper-roman": {
      if (n < 1 || n > 3999) return String(n);
      let text = "";
      for (const [value, symbol] of [
        [1000, "M"],
        [900, "CM"],
        [500, "D"],
        [400, "CD"],
        [100, "C"],
        [90, "XC"],
        [50, "L"],
        [40, "XL"],
        [10, "X"],
        [9, "IX"],
        [5, "V"],
        [4, "IV"],
        [1, "I"],
      ] as const)
        while (n >= value) {
          text += symbol;
          n -= value;
        }
      return kind === "lower-roman" ? text.toLowerCase() : text;
    }
    case "disc":
      return "•";
    case "circle":
      return "◦";
    case "square":
      return "▪";
    case "lower-greek": {
      if (n < 1) return String(n);
      let text = "";
      for (let x = n; x > 0; x = Math.floor((x - 1) / 24))
        text = "αβγδεζηθικλμνξοπρστυφχψω"[(x - 1) % 24] + text;
      return text;
    }
    case "none":
      return "";
  }
}

// Read only browser-parsed, accessible rules. A batch can include lenses in
// different documents or shadow trees with different rules of the same name.
type Scope = Document | ShadowRoot;
const sheets = new WeakMap<BackdropReads, Map<Scope, Map<string, CSSCounterStyleRule>>>();
function definitions(reads: BackdropReads, root: Scope) {
  let cache = sheets.get(reads);
  if (!cache) sheets.set(reads, (cache = new Map()));
  const prior = cache.get(root);
  if (prior) return prior;
  const result = new Map<string, CSSCounterStyleRule>();
  cache.set(root, result);
  const view = ("host" in root ? root.ownerDocument : root).defaultView;
  if (!view) return result;
  const visiting = new Set<CSSStyleSheet>();
  function scan(rules: CSSRuleList) {
    for (const rule of rules) {
      if ("symbols" in rule && "system" in rule) {
        const custom = rule as CSSCounterStyleRule;
        result.set(custom.name, custom);
      } else if (rule instanceof view!.CSSImportRule) {
        if (
          rule.styleSheet &&
          (!rule.media.mediaText || view!.matchMedia(rule.media.mediaText).matches)
        )
          read(rule.styleSheet);
      } else if (rule instanceof view!.CSSGroupingRule) {
        if (rule instanceof view!.CSSMediaRule && !view!.matchMedia(rule.conditionText).matches)
          continue;
        if (rule instanceof view!.CSSSupportsRule && !view!.CSS.supports(rule.conditionText))
          continue;
        scan(rule.cssRules);
      }
    }
  }
  function read(sheet: CSSStyleSheet) {
    if (
      sheet.disabled ||
      (sheet.media.mediaText && !view!.matchMedia(sheet.media.mediaText).matches)
    )
      return;
    if (visiting.has(sheet)) return;
    visiting.add(sheet);
    try {
      scan(sheet.cssRules);
    } catch (error) {
      if (!(error instanceof view!.DOMException && error.name === "SecurityError")) throw error;
    } finally {
      visiting.delete(sheet);
    }
  }
  for (const sheet of root.styleSheets) read(sheet);
  for (const sheet of root.adoptedStyleSheets) read(sheet);
  return result;
}

function symbols(value: string) {
  const result: string[] = [];
  const next = /(?:"((?:[^"\\]|\\.)*)"|([^\s,()"]+))[\s,]*/gy;
  while (next.lastIndex < value.length) {
    const match = next.exec(value);
    if (!match) return;
    result.push(decodeString(match[1] ?? match[2]!));
  }
  return result;
}

function represent(system: string, rule: CSSCounterStyleRule, n: number) {
  const items = symbols(system === "additive" ? rule.additiveSymbols : rule.symbols);
  if (!items?.length) return;
  const base = items.length;
  if (system.startsWith("fixed")) return items[n - Number(system.split(" ")[1] ?? 1)];
  if (system === "cyclic") return items[(((n - 1) % base) + base) % base];
  if (system === "symbolic") {
    if (n <= 0) return;
    const token = items[(n - 1) % base]!;
    const count = Math.ceil(n / base);
    if (count <= 32768 && token.length * count <= 32768) return token.repeat(count);
    return;
  }
  if (system === "numeric" || system === "alphabetic") {
    const shift = system === "alphabetic" ? 1 : 0;
    if (base < 2 || n < shift) return;
    let text = "";
    do {
      n -= shift;
      const token = items[n % base]!;
      if (token.length + text.length > 32768) return;
      text = token + text;
      n = Math.floor(n / base);
    } while (n);
    return text;
  }
  if (system === "additive") {
    let text = "";
    for (let i = 0; i < base; i += 2) {
      const weight = Number(items[i]),
        token = items[i + 1];
      if (token === undefined || !Number.isSafeInteger(weight) || weight < 0) return;
      if (!weight) return n === 0 ? text || token : undefined;
      const count = Math.floor(n / weight);
      if (count > 32768 || text.length + count * token.length > 32768) return;
      text += token.repeat(count);
      n %= weight;
      if (!n && text) return text;
    }
  }
}

export function renderCounter(
  n: number,
  kind: string,
  node: Element,
  reads: BackdropReads,
  marker = false,
): string | undefined {
  const plain = format(n, kind);
  if (plain !== undefined) return marker ? plain + ". " : plain;
  const scope = node.getRootNode();
  if (!("styleSheets" in scope)) return;
  const rules = definitions(reads, scope as Scope);
  // Resolve inheritance separately from fallback. Marker punctuation
  // belongs to the requested style, even if another style supplied digits.
  function resolve(name: string, seen: Set<string>, decorate: boolean): string | undefined {
    const builtin = format(n, name);
    if (builtin !== undefined) return builtin;
    if (seen.has(name) || seen.size >= 32) return String(n);
    seen.add(name);
    const chain: CSSCounterStyleRule[] = [];
    let rule = rules.get(name);
    if (!rule) return;
    while (rule) {
      if (chain.includes(rule) || chain.length >= 32) return String(n);
      chain.push(rule);
      if (!rule.system.startsWith("extends ")) break;
      rule = rules.get(rule.system.slice(8));
    }
    const base = chain.at(-1)!;
    function descriptor(key: "range" | "prefix" | "suffix" | "negative" | "pad" | "fallback") {
      return chain.find((r) => r[key])?.[key] ?? "";
    }
    const system = base.system || "symbolic";
    const range = descriptor("range");
    const signed = !system.startsWith("fixed") && system !== "cyclic";
    const valid =
      range && range !== "auto"
        ? range.split(",").some((pair) => {
            const [lo, hi] = pair.trim().split(/\s+/);
            return (lo === "infinite" || n >= Number(lo)) && (hi === "infinite" || n <= Number(hi));
          })
        : system === "alphabetic" || system === "symbolic"
          ? n >= 1
          : system === "additive"
            ? n >= 0
            : true;
    const magnitude = signed ? Math.abs(n) : n;
    let value = valid
      ? system.startsWith("extends ")
        ? format(magnitude, system.slice(8))
        : represent(system, base, magnitude)
      : undefined;
    if (value === undefined) value = resolve(descriptor("fallback") || "decimal", seen, false);
    else {
      if (value.length > 32768) return;
      const negative = n < 0 && signed ? symbols(descriptor("negative") || '"-"') : [];
      if (!negative) return;
      const [start = "", end = ""] = negative;
      const pad = symbols(descriptor("pad"));
      if (pad?.length === 2) {
        const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
        const count = Number(pad[0]) - [...segmenter.segment(start + value + end)].length;
        if (count > 32768 || count * pad[1]!.length > 32768) return;
        if (count > 0) value = pad[1]!.repeat(count) + value;
      }
      value = start + value + end;
    }
    if (!decorate || value === undefined) return value;
    const prefix = symbols(descriptor("prefix") || '""'),
      suffix = symbols(descriptor("suffix") || '". "');
    if (prefix && suffix) return prefix[0] + value + suffix[0];
  }
  return resolve(kind, new Set(), marker);
}
