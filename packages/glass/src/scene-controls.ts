import { textInk } from "./scene-ink.js";
import type { BackdropReads } from "./backdrop-scheduler.js";
import { verticalLayout } from "./scene-vertical.js";
import { shadows } from "./scene-text-shadow.js";
import { decorationExtent } from "./scene-decoration.js";
import { textLines } from "./scene-text.js";
import { generatedFont } from "./scene-generated.js";

export type LiveControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

// Native lists can contain thousands of selected items. Only poll the
// option faces retained by the latest capture, without reading layout.
const paintedOptions = new WeakMap<HTMLSelectElement, HTMLOptionElement[]>();

// No DOM mutation or input event accompanies a programmatic value assignment.
// Read only live state, never geometry, on the shared animation tick.
export function controlState(node: LiveControl) {
  if ("selectedIndex" in node) {
    if (!node.multiple) return node.selectedIndex;
    const rows = paintedOptions.get(node);
    if (rows && node.options.length > 512)
      return node.selectedOptions.length + "/" + rows.map((o) => Number(o.selected)).join("");
    return Array.from(node.selectedOptions, (option) => option.index).join(",");
  }
  if ("checked" in node) {
    if (node.type === "password" || node.type === "file") return null;
    if (node.type === "checkbox" || node.type === "radio")
      return node.indeterminate ? "mixed" : node.checked;
  }
  return node.value;
}

function label(
  pen: CanvasRenderingContext2D,
  style: CSSStyleDeclaration,
  box: DOMRect,
  text: string,
  multiline = false,
  wrap = false,
  left = 0,
  top = 0,
  field?: HTMLInputElement | HTMLTextAreaElement,
) {
  generatedFont(pen, style);
  pen.fillStyle = style.webkitTextFillColor || style.color;
  const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
  const vertical = style.writingMode !== "horizontal-tb";
  const scroll = vertical ? (style.writingMode.endsWith("-rl") ? -left : left) : top;
  const extent = vertical ? box.width : box.height;
  let window;
  if (multiline && line > 0) {
    const pad =
      Math.max(
        line,
        parseFloat(style.fontSize),
        decorationExtent(style),
        (parseFloat(style.webkitTextStrokeWidth) || 0) / 2,
      ) +
      Math.max(
        0,
        ...shadows(style).map((s) => Math.max(Math.abs(s.x), Math.abs(s.y)) + 2 * s.blur),
      );
    window = {
      first: Math.max(0, Math.floor((scroll - pad) / line)),
      end: Math.ceil((scroll + extent + pad) / line),
      // Native soft wraps can differ from measured breaks. Pin the final
      // visible rows to the field when the user reaches the scroll end.
      tail:
        !vertical &&
        wrap &&
        !!field &&
        top > line &&
        top + field.clientHeight >= field.scrollHeight - 1,
    };
  }
  if (vertical) {
    const layout = verticalLayout(pen, style, [text], box.height, wrap, window);
    if (!layout) return false;
    layout.paint(pen, box, false, left, top, !multiline);
    return true;
  }
  pen.textBaseline = "middle";
  const align = style.textAlign;
  const right =
    align === "right" ||
    (align === "start" && style.direction === "rtl") ||
    (align === "end" && style.direction !== "rtl");
  pen.textAlign = align === "center" ? "center" : right ? "right" : "left";
  const x = (align === "center" ? box.x + box.width / 2 : right ? box.right : box.x) - left;
  const ink = textInk(pen, style);
  function draw(value: string, y: number) {
    let anchor = x;
    if (
      field &&
      !wrap &&
      value.length > 4096 &&
      left &&
      !text.includes("\n") &&
      style.direction === "ltr"
    ) {
      // The native editor and canvas accumulate different subpixel advances
      // over long lines. Match their scroll ranges at both endpoints.
      const range = field.scrollWidth - field.clientWidth;
      if (range > 0)
        anchor += left * (1 - Math.max(0, pen.measureText(value).width - box.width) / range);
    }
    ink.label(value, anchor, y);
  }
  if (!multiline) {
    draw(text, box.y + box.height / 2);
    ink.finish();
    return true;
  }
  const rows = textLines(pen, text, box.width, wrap, undefined, window);
  if (!rows) return false;
  for (const [i, value] of rows.entries()) {
    const y = window?.tail
      ? box.height - (rows.length - i - 0.5) * line
      : ((window?.first ?? 0) + i + 0.5) * line - top;
    draw(value, box.y + y);
  }
  ink.finish();
  return true;
}

// Native options follow block order. Their viewport rectangles include
// scroll snapping, group headings and variable row heights, even on WebKit
// where option.offsetHeight is zero. Search past hidden options without
// assuming that every index occupies a row.
function listRows(
  node: HTMLSelectElement,
  style: CSSStyleDeclaration,
  box: DOMRect,
  reads: BackdropReads,
  axes?: DOMMatrixReadOnly,
) {
  const vertical = style.writingMode !== "horizontal-tb";
  const reverse = style.writingMode.endsWith("-rl");
  const parent = reads.box(node);
  const extent = vertical ? box.width : box.height;
  const scale = vertical ? parent.width / node.offsetWidth : parent.height / node.offsetHeight;
  const inset = vertical
    ? reverse
      ? parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight)
      : parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft)
    : parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
  const inverse = axes?.inverse();
  const dimension = vertical ? node.offsetWidth : node.offsetHeight;
  function position(item: Element) {
    const rect = reads.box(item);
    if (axes && inverse && Number.isFinite(inverse.a)) {
      // The projected rectangle retains its center. Recover the block
      // size from both spans, using the inline extent near 45 degrees
      // where those equations become dependent.
      const dx = rect.x - parent.x + (rect.width - parent.width) / 2;
      const dy = rect.y - parent.y + (rect.height - parent.height) / 2;
      const delta = vertical ? inverse.a * dx + inverse.c * dy : inverse.b * dx + inverse.d * dy;
      const a = Math.abs(axes.a),
        b = Math.abs(axes.b),
        c = Math.abs(axes.c),
        d = Math.abs(axes.d);
      const det = a * d - b * c;
      const length =
        Math.abs(det) > 0.001
          ? (vertical ? rect.width * d - rect.height * c : rect.height * a - rect.width * b) / det
          : vertical
            ? (rect.width - box.height * c) / a
            : (rect.height - box.width * b) / d;
      if (Number.isFinite(length))
        return {
          start: (dimension - length) / 2 + (reverse ? -delta : delta) - inset,
          length: Math.max(0, length),
        };
    }
    const offset = vertical
      ? reverse
        ? parent.right - rect.right
        : rect.left - parent.left
      : rect.top - parent.top;
    return { start: offset / scale - inset, length: (vertical ? rect.width : rect.height) / scale };
  }
  function visible<T extends Element>(options: ArrayLike<T>) {
    const rows: { option: T; row: DOMRect }[] = [];
    let lo = 0,
      hi = options.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      let probe = mid;
      while (probe < hi && !position(options[probe]!).length) probe++;
      if (probe === hi) {
        hi = mid;
        continue;
      }
      const { start, length } = position(options[probe]!);
      if (start + length <= 0) lo = probe + 1;
      else hi = mid;
    }
    for (let i = lo; i < options.length; i++) {
      const option = options[i]!;
      const { start, length } = position(option);
      if (!length || start + length <= 0) continue;
      if (start >= extent) break;
      const row = vertical
        ? new DOMRect(
            reverse ? box.right - start - length : box.left + start,
            box.y,
            length,
            box.height,
          )
        : new DOMRect(box.x, box.y + start, box.width, length);
      rows.push({ option, row });
    }
    return rows;
  }
  const groups = visible(node.getElementsByTagName("optgroup")).map(({ option, row }) => {
    // Blink includes member rows in the group bounds. WebKit may
    // expose just the header. Stop the label at the first visible child.
    const heading = new DOMRect(row.x, row.y, row.width, row.height);
    for (const child of option.children) {
      if (child.localName !== "option") continue;
      const member = position(child);
      if (!member.length) continue;
      const start = vertical
        ? reverse
          ? box.right - row.right
          : row.left - box.left
        : row.top - box.top;
      const length = Math.max(0, member.start - start);
      if (vertical) {
        heading.width = Math.min(row.width, length);
        if (reverse) heading.x = row.right - heading.width;
      } else heading.height = Math.min(row.height, length);
      break;
    }
    return { group: option, row, heading };
  });
  return { groups, rows: visible(node.options) };
}

// Native widget internals are not DOM children. Approximate their paint
// from the public value and accent, leaving custom CSS surfaces intact.
export function paintControl(
  pen: CanvasRenderingContext2D,
  node: LiveControl | HTMLProgressElement | HTMLMeterElement,
  style: CSSStyleDeclaration,
  box: DOMRect,
  reads: BackdropReads,
  axes?: DOMMatrixReadOnly,
) {
  pen.clip();
  const { x, y, width: w, height: h } = box;
  const cx = x + w / 2,
    cy = y + h / 2;
  const native = style.appearance !== "none";
  const accent = style.accentColor && style.accentColor !== "auto" ? style.accentColor : "#007aff";
  const rtl = style.direction === "rtl";
  const vertical = style.writingMode !== "horizontal-tb";
  const reverse = style.writingMode.endsWith("-rl");
  const backward = rtl !== (style.writingMode === "sideways-lr");
  function rounded(
    left: number,
    top: number,
    width: number,
    height: number,
    radius: number,
    color: string,
  ) {
    pen.beginPath();
    pen.roundRect(left, top, width, height, radius);
    pen.fillStyle = color;
    pen.fill();
  }
  if ("selectedIndex" in node) {
    if (node.multiple || node.size > 1) {
      const { rows, groups } = listRows(node, style, box, reads, axes);
      for (const { group, row, heading } of groups) {
        const css = reads.style(group);
        if (css.visibility !== "visible") continue;
        pen.fillStyle = css.backgroundColor;
        pen.fillRect(row.x, row.y, row.width, row.height);
        if (group.label && heading.width > 0 && heading.height > 0) {
          pen.save();
          pen.beginPath();
          pen.rect(heading.x, heading.y, heading.width, heading.height);
          pen.clip();
          const ok = label(pen, css, heading, group.label);
          pen.restore();
          if (!ok) return false;
        }
      }
      if (node.multiple)
        paintedOptions.set(
          node,
          rows.map((r) => r.option),
        );
      for (const { option, row } of rows) {
        const css = reads.style(option);
        if (css.display === "none" || css.visibility !== "visible") continue;
        pen.fillStyle =
          option.selected && css.backgroundColor === "rgba(0, 0, 0, 0)"
            ? "#ccc"
            : css.backgroundColor;
        pen.fillRect(row.x, row.y, row.width, row.height);
        const content = vertical
          ? new DOMRect(row.x, y + 2, row.width, Math.max(0, h - 4))
          : new DOMRect(x + 2, row.y, Math.max(0, w - 4), row.height);
        if (!label(pen, css, content, option.label)) return false;
      }
      return true;
    }
    if (native) {
      const arrow = vertical ? (backward ? y + 9 : box.bottom - 9) : rtl ? x + 9 : box.right - 9;
      pen.save();
      pen.translate(vertical ? cx : arrow, vertical ? arrow : cy);
      if (vertical) pen.rotate(reverse ? Math.PI / 2 : -Math.PI / 2);
      pen.strokeStyle = style.color;
      pen.lineWidth = 1.5;
      pen.beginPath();
      pen.moveTo(-4, -2);
      pen.lineTo(0, 2);
      pen.lineTo(4, -2);
      pen.stroke();
      pen.restore();
      box = vertical
        ? new DOMRect(x, y + (backward ? 18 : 0), w, Math.max(0, h - 18))
        : new DOMRect(x + (rtl ? 18 : 0), y, Math.max(0, w - 18), h);
      pen.beginPath();
      pen.rect(box.x, box.y, box.width, box.height);
      pen.clip();
    }
    return label(pen, style, box, node.selectedOptions[0]?.label ?? "");
  }
  if ("checked" in node) {
    if (node.type === "radio" || node.type === "checkbox") {
      if (!native) return true;
      const radio = node.type === "radio",
        size = Math.min(w, h),
        mixed = !radio && node.indeterminate;
      const active = mixed || node.checked;
      const radius = radio ? size / 2 : size * 0.2;
      rounded(cx - size / 2, cy - size / 2, size, size, radius, active ? accent : "#888");
      if (!active || radio) {
        const inner = active ? size * 0.42 : Math.max(0, size - 2);
        rounded(cx - inner / 2, cy - inner / 2, inner, inner, radius, "white");
      } else {
        pen.strokeStyle = "white";
        pen.lineWidth = size * 0.14;
        pen.beginPath();
        pen.moveTo(cx - size * 0.3, cy);
        if (!mixed) pen.lineTo(cx - size * 0.08, cy + size * 0.2);
        pen.lineTo(cx + size * 0.3, mixed ? cy : cy - size * 0.22);
        pen.stroke();
      }
      return true;
    }
    if (/^(date|time|month|week|datetime-local)$/.test(node.type)) {
      const date = node.valueAsDate;
      // Date and time inputs expose UTC fields. Avoid a local-time day shift.
      const options: Intl.DateTimeFormatOptions =
        node.type === "time"
          ? {
              hour: "numeric",
              minute: "2-digit",
              second: node.value.length > 5 ? "2-digit" : undefined,
            }
          : node.type === "month"
            ? { month: "long", year: "numeric" }
            : { year: "numeric", month: "2-digit", day: "2-digit" };
      const value =
        date && node.type !== "week"
          ? new Intl.DateTimeFormat(undefined, { ...options, timeZone: "UTC" }).format(date)
          : node.value.replace("T", " ");
      return label(pen, style, box, value);
    }
    if (node.type === "color") {
      pen.fillStyle = node.value;
      pen.fillRect(x, y, w, h);
      return true;
    }
    if (/^(button|reset|submit)$/.test(node.type)) return label(pen, style, box, node.value);
    if (!/^(text|search|url|tel|email|number|range)$/.test(node.type)) return false;
  }
  if ("wrap" in node || ("checked" in node && node.type !== "range")) {
    const state = reads.text(node);

    return label(
      pen,
      state.value ? style : node.ownerDocument.defaultView!.getComputedStyle(node, "::placeholder"),
      box,
      state.value || node.placeholder,
      "wrap" in node,
      "wrap" in node && node.wrap !== "off",
      state.left,
      state.top,
      node,
    );
  }
  if (!native) return true;
  const slider = "checked" in node;
  const min = slider ? Number(node.min) || 0 : "min" in node ? node.min : 0;
  const max = slider ? (node.max === "" ? 100 : Number(node.max)) : node.max;
  const value = slider ? node.valueAsNumber : node.value;
  const fraction = max > min ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
  const thumb = slider ? Math.min(w, h, 16) : 0;
  const height = Math.min(vertical ? w : h, slider ? 6 : 10);
  const span = (vertical ? h : w) - thumb;
  const start = cx - span / 2;
  const end = start + span * (backward ? 1 - fraction : fraction);
  pen.save();
  if (vertical) {
    pen.translate(cx, cy);
    pen.rotate(Math.PI / 2);
    pen.translate(-cx, -cy);
  }
  pen.save();
  rounded(start, cy - height / 2, span, height, height / 2, "#ddd");
  pen.clip();
  pen.fillStyle = "low" in node ? "#34c759" : accent;
  pen.fillRect(backward ? end : start, cy - height / 2, span * fraction, height);
  pen.restore();
  if (thumb) rounded(end - thumb / 2, cy - thumb / 2, thumb, thumb, thumb / 2, accent);
  pen.restore();
  return true;
}
