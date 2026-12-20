// Hover can move between unrelated nodes while the pointer stays still on
// scroll. Reject a restyle only if neither changed ancestry can be a subject
// of any :hover rule. Unknown grammar and unreadable sheets fail open.
export function hoverSubjects(selector: string, subjects: Set<string>) {
  if (!/:hover/i.test(selector)) return true;
  // Strip only predicates without hover. For :is(:hover, …) the hovered
  // subject is the outer compound when the branch is exactly :hover.
  let s = selector
    .replace(/:hover\b/gi, ":hover")
    .replace(/:(?:is|where)\(:hover,\s*:[\w-]+(?:,\s*:[\w-]+)*\)/g, ":hover");
  for (;;) {
    const next = s.replace(/:(?:has|is|where|not)\(([^()]*)\)/g, (part: string, body: string) =>
      body.includes(":hover") ? part : "",
    );
    if (next === s) break;
    s = next;
  }
  for (const hit of s.matchAll(/:hover/g)) {
    const before = s.slice(0, hit.index);
    const candidate = /(?:^|[ (>,+~])([a-zA-Z][\w-]*|(?:\.[\w-]+|\[[\w-]+(?:="[\w-]+")?\])+)$/.exec(
      before,
    );
    if (!candidate) return false;
    // StyleX ancestor selectors target descendants carrying an atomic class.
    // An unrelated link with no such descendant cannot change this rule.
    const descendant = /(?:^|, )([.][\w-]+):is\(([a-zA-Z][\w-]*)$/.exec(before);
    if (descendant && s.startsWith(":hover *)", hit.index)) {
      subjects.add(descendant[2] + ":has(" + descendant[1] + ")");
    } else subjects.add(candidate[1]!);
  }
  return true;
}
function inspect(rules: CSSRuleList, subjects: Set<string>, colors: Set<string>): boolean {
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i]!;
    if (rule.type === CSSRule.IMPORT_RULE) return false;
    if (rule instanceof CSSStyleRule) {
      const selector = rule.selectorText;
      if (selector.includes(":hover")) {
        // Only direct color rules can be localized. StyleX appends
        // :not(#\#) for specificity. Other rules keep their full scope.
        const direct = /^(\.[\w-]+):hover(?::not\(#\\#\))*$/.exec(selector);
        if (
          direct &&
          !rule.cssRules?.length &&
          rule.style.length === 1 &&
          rule.style.item(0) === "color"
        )
          colors.add(direct[1]!);
        else if (!hoverSubjects(selector, subjects)) return false;
      }
    }
    if ("cssRules" in rule && !inspect(rule.cssRules as CSSRuleList, subjects, colors))
      return false;
  }
  return true;
}
export function hoverChange(event: Event) {
  if (
    !(event instanceof PointerEvent) ||
    !(event.target instanceof Element) ||
    !(event.relatedTarget instanceof Element)
  )
    return true;
  const a = event.target,
    b = event.relatedTarget;
  if (
    a.getRootNode() !== document ||
    b.getRootNode() !== document ||
    a.shadowRoot ||
    b.shadowRoot ||
    a.assignedSlot ||
    b.assignedSlot
  )
    return true;
  try {
    // Recheck live rules, including CSSOM edits without mutation records.
    const subjects = new Set<string>(),
      colors = new Set<string>();
    for (const sheet of document.styleSheets)
      if (!inspect(sheet.cssRules, subjects, colors)) return true;
    for (const sheet of document.adoptedStyleSheets)
      if (!inspect(sheet.cssRules, subjects, colors)) return true;
    subjects.add("label,option");
    const selector = Array.from(subjects).join(","),
      local = Array.from(colors).join(",");
    const changed = new Set<Element>();
    for (const start of [a, b]) {
      const other = start === a ? b : a;
      for (let n: Element | null = start; n && !n.contains(other); n = n.parentElement) {
        if (n.matches(selector) || n.shadowRoot || n.assignedSlot) return true;
        if (local && n.matches(local)) changed.add(n);
      }
    }
    return changed.size ? changed : false;
  } catch {
    return true;
  }
}

// Color inherits. Bound only simple text and inline labels without effects
// that can carry the change beyond their boxes. Never crop a layout edit.
export function colorDamage(
  nodes: Set<Element>,
  bounds: DOMRect,
  density: number,
  reads: import("./backdrop-scheduler.js").BackdropReads,
) {
  let left = bounds.right,
    top = bounds.bottom,
    right = bounds.left,
    bottom = bounds.top;
  for (const root of nodes) {
    if (!root.matches("a,span,p,div,li,strong,em,b,i") || root.childElementCount > 8) return;
    for (let n: Element | null = root.parentElement; n; n = n.parentElement) {
      const s = reads.style(n);
      if (
        s.filter !== "none" ||
        s.transform !== "none" ||
        s.perspective !== "none" ||
        s.scale !== "none" ||
        s.position === "sticky" ||
        s.position === "fixed"
      )
        return;
    }
    for (const node of [root, ...root.children]) {
      if (node !== root && (!node.matches("span,strong,em,b,i") || node.childElementCount)) return;
      const s = reads.style(node);
      if (
        node.shadowRoot ||
        s.textShadow !== "none" ||
        s.boxShadow !== "none" ||
        s.filter !== "none" ||
        s.transform !== "none" ||
        s.scale !== "none" ||
        s.position === "fixed" ||
        s.position === "sticky" ||
        s.display === "contents" ||
        s.outlineStyle !== "none" ||
        !(parseFloat(s.fontSize) <= 32)
      )
        return;
      for (const pseudo of ["::before", "::after"])
        if (!["none", "normal"].includes(getComputedStyle(node, pseudo).content)) return;
      const r = reads.box(node);
      left = Math.min(left, r.left - 64);
      top = Math.min(top, r.top - 64);
      right = Math.max(right, r.right + 64);
      bottom = Math.max(bottom, r.bottom + 64);
    }
  }
  return {
    left: Math.floor((Math.max(bounds.left, left) - bounds.left) * density),
    top: Math.floor((Math.max(bounds.top, top) - bounds.top) * density),
    right: Math.ceil((Math.min(bounds.right, right) - bounds.left) * density),
    bottom: Math.ceil((Math.min(bounds.bottom, bottom) - bounds.top) * density),
  };
}
