// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Adapted from Glisse's laid-out text capture and image positioning.
import { properties, scrollOffset } from "./scene-properties.js";
import { rasterBox } from "./scene-raster.js";
import { boxPaint, textCommands } from "./scene-paint-tree.js";
import { textDecoration } from "./scene-decoration.js";
import { textWindows } from "./scene-text-window.js";
import { textInk } from "./scene-ink.js";
import { completedFace, generated, intrudes, opticalLayer } from "./automatic-backdrop.js";
import { localStack, type BackdropLayer } from "./scene-stack.js";
import { paintControl, type LiveControl } from "./scene-controls.js";
import { isBackdropOutput, type BackdropReads } from "./backdrop-scheduler.js";
import {
  orientedAxes,
  paintBox,
  paintAxes,
  layerMatrix,
  unboundedProjection,
} from "./scene-transform.js";
import { fitDensity } from "./scene-plan.js";
import { DepthStack } from "./scene-depth.js";
import {
  projectBackdrop,
  projectionBounds,
  drawProjection,
  localBox,
  projectLayer,
  type Projection,
} from "./scene-projection.js";
import {
  contentImage,
  generatedBox,
  generatedFont,
  generatedContent,
  generatedLines,
  paintMarker,
} from "./scene-generated.js";
import { paintFragments } from "./scene-fragments.js";
import { paintVerticalText, verticalLayout } from "./scene-vertical.js";
import { mixedLayout } from "./scene-mixed.js";
import { paintSVGPath, svgPathData, svgSurface, paintSVG } from "./scene-svg.js";
import { shadowReaches, corners, shadowList, paintShadows } from "./scene-shadow.js";
import { drawFiltered } from "./scene-filter.js";
import { applyClip, area, clipBox } from "./scene-clip.js";
import { loadImage, mediaSize, placedImage, canSampleImage } from "./scene-media.js";
import { borderReaches, paintBorderImage } from "./scene-border-image.js";
import { paintBorder } from "./scene-border.js";
import { paintGradient } from "./scene-gradient.js";
import { paintTiles } from "./scene-tiles.js";
import { maskImage, split, offset } from "./scene-css.js";

// A transformed ancestor makes fixed backgrounds scroll with the box.
// Walk the composed tree so transforms on a slot or shadow host also count.
function fixedArea(node: Element, css: CSSStyleDeclaration, reads: BackdropReads) {
  const root = node.ownerDocument.documentElement;
  const transformed = (s: CSSStyleDeclaration) =>
    s.transform !== "none" ||
    s.rotate !== "none" ||
    s.scale !== "none" ||
    s.translate !== "none" ||
    s.perspective !== "none";
  if (node !== root && transformed(css)) return;
  for (let at: Element | null = node; at && at !== root;) {
    const parent: Element | null = at.assignedSlot ?? at.parentElement;
    const tree: Node | null = parent ? null : at.getRootNode();
    at = parent ?? (tree && "host" in tree ? (tree.host as Element) : null);
    if (at && transformed(reads.style(at))) return;
  }
  return new DOMRect(0, 0, root.clientWidth, root.clientHeight);
}

function localArea(
  node: Element,
  css: CSSStyleDeclaration,
  box: DOMRect,
  kind: string,
  reads: BackdropReads,
) {
  const scroll = scrollOffset(node, reads);
  // scrollWidth and scrollHeight include padding, but not the border.
  const left = parseFloat(css.borderLeftWidth),
    top = parseFloat(css.borderTopWidth);
  const full = new DOMRect(
    box.x +
      node.clientLeft -
      left -
      scroll.x -
      (css.direction === "rtl" ? node.scrollWidth - node.clientWidth : 0),
    box.y + node.clientTop - top - scroll.y,
    node.scrollWidth + left + parseFloat(css.borderRightWidth),
    node.scrollHeight + top + parseFloat(css.borderBottomWidth),
  );
  return area(css, full, kind);
}

// The current path is the CSS border box. Keep clipping in viewport
// coordinates even when an elliptical gradient needs a scaled paint space.
function paintBackground(
  target: CanvasRenderingContext2D,
  node: Element,
  css: CSSStyleDeclaration,
  box: DOMRect,
  refresh: () => void,
  reads: BackdropReads,
  watchViewport: () => void,
  textBuffer: (index: number) => CanvasRenderingContext2D | undefined,
  glyphs: (mask: CanvasRenderingContext2D) => boolean,
  slot = "background",
) {
  let pen = target;
  const layers = split(css.backgroundImage);
  const clips = split(css.backgroundClip);
  const attachments =
    css.backgroundAttachment === "scroll" ? ["scroll"] : split(css.backgroundAttachment);
  const local =
    slot === "background" &&
    attachments.includes("local") &&
    [css.overflowX, css.overflowY].some((value) => value !== "visible" && value !== "clip");
  const viewport = attachments.includes("fixed") ? fixedArea(node, css, reads) : undefined;
  if (viewport) watchViewport();
  // The glyph mask is shared across text-clipped layers. Apply it to each
  // source separately, before blending into the already painted backdrop.
  let mask: CanvasRenderingContext2D | undefined;
  let scratch: CanvasRenderingContext2D | undefined;
  function begin(index: number, blend = "normal") {
    pen = target;
    target.save();
    if (blend !== "normal") {
      target.globalCompositeOperation = blend as GlobalCompositeOperation;
      if (target.globalCompositeOperation !== blend) return false;
    }
    if (clips[index % clips.length] !== "text") return clipLayer(index);
    if (!mask) {
      mask = textBuffer(0);
      if (!mask) return false;
      if (!glyphs(mask)) return false;
    }
    scratch ??= textBuffer(1);
    if (!scratch) return false;
    pen = scratch;
    pen.save();
    pen.resetTransform();
    pen.clearRect(0, 0, pen.canvas.width, pen.canvas.height);
    pen.setTransform(target.getTransform());
    const radii = corners(css, box);
    if (!radii) return false;
    pen.beginPath();
    pen.roundRect(box.x, box.y, box.width, box.height, radii);
    return true;
  }
  function end() {
    if (pen !== target) {
      pen.resetTransform();
      pen.globalCompositeOperation = "destination-in";
      pen.drawImage(mask!.canvas, 0, 0);
      pen.restore();
      target.resetTransform();
      target.drawImage(pen.canvas, 0, 0);
    }
    target.restore();
  }
  // The color uses the last image's clip. The positioning area is
  // independent, including when a tile extends into a transparent border.
  function clipLayer(index: number) {
    const clip = clips[index % clips.length]!;
    const kind =
      local && attachments[index % attachments.length] === "local" && clip === "border-box"
        ? "padding-box"
        : clip;
    if (kind === "border-box") return true;
    if (kind !== "content-box" && kind !== "padding-box") return false;
    return clipBox(pen, css, box, area(css, box, kind));
  }
  if (css.backgroundColor !== "rgba(0, 0, 0, 0)") {
    if (!begin(layers.length - 1)) return false;
    pen.fillStyle = css.backgroundColor;
    pen.fill();
    end();
  }
  if (css.backgroundImage === "none") return true;
  if (layers.length > 32) return false;
  const sizes = split(css.backgroundSize),
    positions = split(css.backgroundPosition),
    repeats = split(css.backgroundRepeat),
    blends = split(css.backgroundBlendMode),
    origins = split(css.backgroundOrigin);
  for (let i = layers.length - 1; i >= 0; i--) {
    const blend = blends[i % blends.length]!;
    if (!begin(i, blend)) return false;
    const attachment = attachments[i % attachments.length];
    const origin = origins[i % origins.length]!;
    const position =
      attachment === "fixed" && viewport
        ? viewport
        : attachment === "local" && local
          ? localArea(node, css, box, origin, reads)
          : area(css, box, origin);
    const ok = paintLayer(
      pen,
      node,
      {
        backgroundImage: layers[i]!,
        backgroundPosition: positions[i % positions.length]!,
        backgroundSize: sizes[i % sizes.length]!,
        backgroundRepeat: repeats[i % repeats.length]!,
      },
      position,
      refresh,
      slot + "-" + i,
    );
    end();
    if (!ok) return false;
  }
  return true;
}

function paintLayer(
  pen: CanvasRenderingContext2D,
  node: Element,
  style: Pick<
    CSSStyleDeclaration,
    "backgroundImage" | "backgroundSize" | "backgroundPosition" | "backgroundRepeat"
  >,
  box: DOMRect,
  refresh: () => void,
  key: string,
) {
  const value = style.backgroundImage;
  if (value === "none") return true;
  const repeat = style.backgroundRepeat;
  const size = style.backgroundSize;
  const url = /^url\(["']?(.*?)["']?\)$/.exec(value)?.[1];
  if (url) {
    const image = loadImage(node, key, url, refresh);
    if (!image) return false;
    return paintTiles(pen, image, box, size, style.backgroundPosition, repeat);
  }
  return paintTiles(pen, value, box, size, style.backgroundPosition, repeat);
}

/** Browser text layout supplies wrapping, spacing and the position of each run. */
function paintText(
  pen: CanvasRenderingContext2D,
  node: Text,
  style: CSSStyleDeclaration,
  reads: BackdropReads,
  area: DOMRect,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
  mask = false,
) {
  if (node.length <= 4096)
    return paintRun(pen, node, style, reads, 0, node.length, axes, projection, mask);
  const windows = textWindows(node, style, area);
  return (
    !!windows &&
    windows.every(({ start, end }) =>
      paintRun(pen, node, style, reads, start, end, axes, projection, mask),
    )
  );
}

function paintRun(
  pen: CanvasRenderingContext2D,
  node: Text,
  style: CSSStyleDeclaration,
  reads: BackdropReads,
  from: number,
  to: number,
  axes?: DOMMatrixReadOnly,
  projection?: Projection,
  mask = false,
) {
  const data = node.data.slice(from, to);
  if (!data.trim()) return true;
  pen.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  pen.fillStyle = mask ? "black" : style.webkitTextFillColor || style.color;
  pen.letterSpacing = style.letterSpacing === "normal" ? "0px" : style.letterSpacing;
  const paint = mask
    ? undefined
    : textDecoration(pen, node, style, reads, from, to, axes, projection);
  paint?.(false);
  if (style.writingMode !== "horizontal-tb") {
    const ok = paintVerticalText(pen, node, style, from, to, axes, projection, mask);
    paint?.(true);
    return ok;
  }
  const ink = textInk(pen, style, mask);
  const metrics = pen.measureText("x");
  const draw = (text: string, rect: DOMRect) => {
    pen.save();
    if (projection)
      rect = localBox(
        projection,
        rect,
        pen.measureText(text).width,
        metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
        axes,
      );
    const box = axes
      ? paintBox(
          pen,
          rect,
          axes,
          pen.measureText(text).width,
          metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent,
        )
      : rect;
    const baseline =
      box.y + (box.height + metrics.fontBoundingBoxAscent - metrics.fontBoundingBoxDescent) / 2;
    ink.draw(text, box.x, baseline);
    pen.restore();
  };
  for (const { text, box, fragment } of textCommands(node, reads, from, to)) {
    const value = fragment
      ? text
      : style.textTransform === "uppercase"
        ? text.toUpperCase()
        : style.textTransform === "lowercase"
          ? text.toLowerCase()
          : text;
    draw(value, box);
  }
  ink.finish();
  paint?.(true);
  return true;
}

export type SceneInput =
  | HTMLCanvasElement
  | HTMLVideoElement
  | ShadowRoot
  | Document
  | LiveControl
  | SVGAnimationElement
  | SVGSVGElement;

/** Return to native replay when the canvas painter cannot represent a source. */
export function captureMarkedDOM(
  source: HTMLElement,
  reads: BackdropReads,
  density: number,
  backgroundOnly = false,
  layers?: BackdropLayer[],
  refresh: () => void = () => {},
  track?: (media: SceneInput) => void,
  windowBox?: DOMRect,
  watchViewport: () => void = () => {},
  card?: Projection,
  retained?: import("./scene-retention.js").CaptureRegion,
  blocked?: (node: Element) => void,
) {
  const sourceBox = card?.box ?? reads.box(source);
  const bounds = windowBox ?? sourceBox;
  // Layout culling and text ranges use viewport coordinates even when
  // the texture itself is painted in a projected card's local space.
  const patch = retained?.patch;
  const screen = card
    ? reads.box(source)
    : patch
      ? new DOMRect(
          bounds.x + patch.left / density,
          bounds.y + patch.top / density,
          (patch.right - patch.left) / density,
          (patch.bottom - patch.top) / density,
        )
      : bounds;
  const vicinity = new DOMRect(
    screen.left - 64,
    screen.top - 64,
    screen.width + 128,
    screen.height + 128,
  );
  const layout = { remaining: 32768 };
  let canvas = retained?.reuse ?? document.createElement("canvas");
  let projection: Projection | undefined = card;
  let depthStack: DepthStack | undefined;
  if (!retained?.reuse) {
    canvas.width = Math.ceil(bounds.width * density);
    canvas.height = Math.ceil(bounds.height * density);
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  let pen = context;
  if (patch) {
    pen.save();
    pen.resetTransform();
    if (retained?.shift) {
      pen.globalCompositeOperation = "copy";
      pen.drawImage(canvas, 0, retained.shift);
      pen.globalCompositeOperation = "source-over";
    }
    pen.beginPath();
    pen.rect(patch.left, patch.top, patch.right - patch.left, patch.bottom - patch.top);
    pen.clip();
    pen.clearRect(patch.left, patch.top, patch.right - patch.left, patch.bottom - patch.top);
  }
  pen.setTransform(density, 0, 0, density, -bounds.x * density, -bounds.y * density);
  function borderLayer(
    node: Element,
    style: CSSStyleDeclaration,
    box: DOMRect,
    slot = "background",
  ) {
    if (!style.borderImageSource || style.borderImageSource === "none")
      return paintBorder(pen, style, box);
    const graphic = contentImage(style.borderImageSource);
    const image = graphic?.url
      ? loadImage(node, slot + "-border", graphic.url, refresh)
      : graphic?.gradient;
    return !!image && paintBorderImage(pen, style, box, image);
  }
  // A full capture-sized paint consumes 64 units, a small cell as little
  // as one. Retain the former 512 full-plane limit while allowing dense
  // tables and charts to spend the budget on their actual painted area.
  let paintUnits = 32768;
  function charge(rect: DOMRect) {
    const area = Math.min(rect.width, bounds.width) * Math.min(rect.height, bounds.height);
    paintUnits -= Math.max(1, Math.ceil((64 * area) / (bounds.width * bounds.height)));
    return paintUnits >= 0;
  }
  let allocated = 0;
  // Text masks are consumed synchronously. Reuse the two temporary
  // surfaces for all labels in the same capture, including layered fills.
  const textBuffers: CanvasRenderingContext2D[] = [];
  function textBuffer(index: number) {
    const ctx = textBuffers[index];
    if (ctx && ctx.canvas.width === canvas.width && ctx.canvas.height === canvas.height) return ctx;
    const next = buffer();
    if (next) textBuffers[index] = next;
    return next;
  }
  function cachedGlyphs(draw: (mask: CanvasRenderingContext2D) => boolean) {
    // All lines of one element share the same viewport-space text mask.
    let ready = false;
    return (mask: CanvasRenderingContext2D) => {
      if (ready) return true;
      mask.save();
      mask.resetTransform();
      mask.clearRect(0, 0, mask.canvas.width, mask.canvas.height);
      mask.setTransform(pen.getTransform());
      ready = draw(mask);
      mask.restore();
      return ready;
    };
  }
  function textMask(
    mask: CanvasRenderingContext2D,
    node: HTMLElement,
    style: CSSStyleDeclaration,
    axes?: DOMMatrixReadOnly,
    space?: DOMMatrix,
  ): boolean {
    if (space) mask.setTransform(space);
    // Range positions already include scroll and inline layout. Independent
    // positioned layers and replaced content don't form part of the text.
    const view = node.ownerDocument.defaultView;
    if (!view) return false;
    if (node.matches("input,textarea,select,canvas,video,img,iframe")) return false;
    const children =
      node instanceof view.HTMLSlotElement
        ? node.assignedNodes({ flatten: true })
        : (node.shadowRoot ?? node).childNodes;
    layout.remaining -= children.length;
    if (layout.remaining < 0) return false;
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE && style.visibility === "visible") {
        if (!paintText(mask, child as Text, style, reads, vicinity, axes, projection, true))
          return false;
      } else if (child instanceof view.HTMLElement && !opticalLayer(child)) {
        const css = reads.style(child);
        if (
          css.display === "none" ||
          css.position === "absolute" ||
          css.position === "fixed" ||
          css.opacity === "0" ||
          child.matches(
            "input,textarea,select,canvas,video,img,iframe,[data-lenso-glass-surface],[data-glass=true]",
          )
        )
          continue;
        const next = paintAxes(css, axes);
        if (next === null || !textMask(mask, child, css, next)) return false;
      }
    }
    return true;
  }
  // A local background is a paint layer, not a snapshot of its descendants.
  let sourceAxes: DOMMatrixReadOnly | undefined;
  let sourceSpace: DOMMatrix | undefined;
  let localBoxRect = sourceBox;
  if (backgroundOnly) {
    // The opaque source can stop discovery inside a scaled ancestor.
    // Recover its cumulative scale even when the source itself has no
    // transform. Ignore the rounding inherent in integer offset sizes.
    const { width, height } = reads.size(source);
    const sx = width && Math.abs(sourceBox.width - width) > 0.5 ? sourceBox.width / width : 1;
    const sy = height && Math.abs(sourceBox.height - height) > 0.5 ? sourceBox.height / height : 1;
    const space = pen.getTransform();
    sourceAxes = card ? undefined : orientedAxes(source, reads);
    if (sourceAxes) {
      localBoxRect = paintBox(pen, sourceBox, sourceAxes, width, height);
      sourceSpace = pen.getTransform();
    } else if (sx !== 1 || sy !== 1) {
      sourceAxes = new DOMMatrixReadOnly([sx, 0, 0, sy, 0, 0]);
      localBoxRect = paintBox(
        pen,
        sourceBox,
        sourceAxes,
        sourceBox.width / sx,
        sourceBox.height / sy,
      );
      sourceSpace = pen.getTransform();
    }
    const css = reads.style(source);
    pen.beginPath();
    const radii = corners(css, localBoxRect);
    if (!radii) return;
    pen.roundRect(localBoxRect.x, localBoxRect.y, localBoxRect.width, localBoxRect.height, radii);
    if (
      !paintBackground(
        pen,
        source,
        css,
        localBoxRect,
        refresh,
        reads,
        watchViewport,
        textBuffer,
        cachedGlyphs((mask) => textMask(mask, source, css, sourceAxes, space)),
      )
    )
      return;
    if (css.boxShadow.includes("inset")) {
      const shadows = shadowList(css.boxShadow);
      if (!shadows) return;
      paintShadows(pen, shadows, localBoxRect, radii, true);
    }
    if (!borderLayer(source, css, localBoxRect)) return;
    if (!layers) return canvas;
    if (
      css.overflowX !== "visible" &&
      css.overflowY !== "visible" &&
      !clipBox(pen, css, localBoxRect, area(css, localBoxRect, "padding-box"))
    )
      return;
    if (sourceAxes) pen.setTransform(space);
  }
  function surface(
    node: HTMLElement,
    style: CSSStyleDeclaration,
    box: DOMRect,
    backdrop?: HTMLCanvasElement,
    slot?: string,
    glyphs: (mask: CanvasRenderingContext2D) => boolean = cachedGlyphs((mask) =>
      textMask(mask, node, style),
    ),
  ) {
    if (!slot) {
      const command = boxPaint(node, style, box, reads);
      if (command) return rasterBox(pen, box, command);
    }
    const radii = corners(style, box);
    if (!radii) return false;
    pen.beginPath();
    pen.roundRect(box.x, box.y, box.width, box.height, radii);
    const shadows = style.boxShadow === "none" ? [] : shadowList(style.boxShadow);
    if (!shadows) return false;
    paintShadows(pen, shadows, box, radii, false);
    if (style.backdropFilter && style.backdropFilter !== "none" && backdrop) {
      pen.save();
      pen.clip();
      pen.resetTransform();
      if (!drawFiltered(pen, backdrop, style.backdropFilter, density)) return false;
      pen.restore();
    }
    if (
      !paintBackground(
        pen,
        node,
        style,
        box,
        refresh,
        reads,
        watchViewport,
        textBuffer,
        glyphs,
        slot,
      )
    )
      return false;
    paintShadows(pen, shadows, box, radii, true);
    return borderLayer(node, style, box, slot);
  }
  function pseudo(node: HTMLElement, which: "::before" | "::after", parent: DOMRect) {
    const style = getComputedStyle(node, which);
    const graphic = contentImage(style.content);
    const image = graphic?.url
      ? loadImage(node, which + "-content", graphic.url, refresh)
      : undefined;
    if (graphic?.url !== undefined && !image) return false;
    const content = graphic
      ? ""
      : generatedContent(style, reads, node, which, (url, index) =>
          loadImage(node, which + "-run-" + index, url, refresh),
        );
    if (content === undefined) return false;
    let mixed: ReturnType<typeof mixedLayout> | ReturnType<typeof verticalLayout>;
    const vertical = style.writingMode !== "horizontal-tb" && (content !== "" || !!image);
    if (vertical) {
      generatedFont(pen, style);
      const available =
        style.height === "auto" || style.display === "inline"
          ? node.clientHeight
          : parseFloat(style.height);
      const limit =
        style.boxSizing === "border-box"
          ? area(style, new DOMRect(0, 0, 0, available), "content-box").height
          : available;
      mixed = verticalLayout(
        pen,
        style,
        image ? [image] : typeof content === "string" ? [content] : content,
        limit,
      );
      if (!mixed) return false;
    } else if (typeof content !== "string") {
      generatedFont(pen, style);
      const available =
        style.width === "auto" || style.display === "inline"
          ? node.clientWidth
          : parseFloat(style.width);
      const limit =
        style.boxSizing === "border-box"
          ? area(style, new DOMRect(0, 0, available, 0), "content-box").width
          : available;
      mixed = mixedLayout(pen, style, content, limit);
      if (!mixed) return false;
    }
    const value = !vertical && typeof content === "string" ? content : "";
    const box = generatedBox(pen, node, which, parent, reads, style, value, mixed ?? image);
    if (!box) return false;
    const { x, y, width, height } = box;
    if (!width || !height) return true;
    const matrix = layerMatrix(style);
    if (matrix === null) return false;
    if (style.translate !== "none") {
      const [tx = "0", ty = "0"] = style.translate.split(" ");
      if (!Number.isFinite(offset(tx, width) + offset(ty, height))) return false;
      pen.translate(offset(tx, width), offset(ty, height));
    }
    if (matrix) {
      const [ox = "0", oy = "0", oz = "0"] = style.transformOrigin.split(" ");
      const cx = x + offset(ox, width),
        cy = y + offset(oy, height),
        z = parseFloat(oz);
      pen.translate(cx, cy);
      pen.transform(
        matrix.a,
        matrix.b,
        matrix.c,
        matrix.d,
        matrix.e - z * matrix.m31,
        matrix.f - z * matrix.m32,
      );
      pen.translate(-cx, -cy);
    }
    if (style.clipPath !== "none" && !applyClip(pen, style, box)) return false;
    const parentPen = pen;
    if (needsGroup(style)) {
      const group = buffer();
      if (!group) return false;
      pen = group;
    }
    const label = (pen: CanvasRenderingContext2D, mask: boolean) => {
      if (!mask && (style.overflowX !== "visible" || style.overflowY !== "visible")) pen.clip();
      if (mixed) {
        generatedFont(pen, style);
        pen.fillStyle = mask ? "black" : style.webkitTextFillColor || style.color;
        mixed.paint(pen, area(style, box, "content-box"), mask);
      } else if (value) {
        const inner = area(style, box, "content-box");
        generatedFont(pen, style);
        pen.fillStyle = mask ? "black" : style.webkitTextFillColor || style.color;
        const line =
          style.display === "inline"
            ? inner.height
            : parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
        const rows = generatedLines(pen, style, value, inner.width);
        if (!rows) return false;

        pen.textBaseline = "middle";
        const right =
          style.textAlign === "right" ||
          (style.textAlign === "start" && style.direction === "rtl") ||
          (style.textAlign === "end" && style.direction === "ltr");
        pen.textAlign = style.textAlign === "center" ? "center" : right ? "right" : "left";
        const anchor =
          style.textAlign === "center"
            ? inner.x + inner.width / 2
            : right
              ? inner.right
              : inner.left;
        const ink = textInk(pen, style, mask);
        for (const [i, row] of rows.entries()) ink.label(row, anchor, inner.top + (i + 0.5) * line);
        ink.finish();
      }
      return true;
    };
    if (
      !surface(
        node,
        style,
        box,
        parentPen.canvas,
        which,
        cachedGlyphs((ctx) => label(ctx, true)),
      )
    )
      return false;
    if (graphic && !vertical) {
      const inner = area(style, box, "content-box");
      if (style.overflowX !== "visible" || style.overflowY !== "visible") pen.clip();
      if (image) {
        // Generated images are inline children of the pseudo box. Its
        // width controls alignment, not the size of the image.
        const remaining = inner.width - image.naturalWidth;
        const right =
          style.textAlign === "right" ||
          (style.textAlign === "start" && style.direction === "rtl") ||
          (style.textAlign === "end" && style.direction === "ltr");
        const dx = style.textAlign === "center" ? remaining / 2 : right ? remaining : 0;
        pen.drawImage(image, inner.x + dx, inner.y);
      } else {
        const path = new Path2D();
        path.rect(inner.x, inner.y, inner.width, inner.height);
        if (!graphic.gradient || !paintGradient(pen, graphic.gradient, inner, path)) return false;
      }
    } else if (!label(pen, false)) return false;
    if (pen === parentPen) return true;
    const group = pen;
    pen = parentPen;
    return composite(node, style, group, undefined, box, which);
  }
  function needsGroup(style: CSSStyleDeclaration) {
    return (
      (style.backdropFilter && style.backdropFilter !== "none") ||
      style.clipPath.startsWith("url(") ||
      maskImage(style) !== "none" ||
      style.mixBlendMode !== "normal" ||
      style.filter !== "none" ||
      style.opacity !== "1"
    );
  }

  function buffer() {
    allocated += canvas.width * canvas.height;
    if (allocated > 16_777_216) return;
    const layer = document.createElement("canvas");
    layer.width = canvas.width;
    layer.height = canvas.height;
    const ctx = layer.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(pen.getTransform());
    return ctx;
  }
  function projected(node: HTMLElement, next: Projection, shared: boolean) {
    const area = projectionBounds(next, reads, screen);
    if (!area) return false;
    const style = reads.style(node);
    const filter = style.backdropFilter && style.backdropFilter !== "none";
    const blend = style.mixBlendMode;
    // The same local density is used for the layer, its filters and masks.
    // Leave space for temporary planes when the group needs isolation.
    const planes =
      1 +
      Number(needsGroup(style)) +
      Number(style.clipPath.startsWith("url(")) +
      Number(Boolean(filter)) +
      (maskImage(style) === "none" ? 0 : 2);
    const budget = Math.min(4194304, Math.floor((16777216 - allocated) / planes));
    if (budget <= 0) return false;
    const scale = fitDensity(area, density, 8192, budget);
    const width = Math.ceil(area.width * scale),
      height = Math.ceil(area.height * scale);
    if (!width || !height || width * height > budget) return false;
    const layer = document.createElement("canvas");
    layer.width = width;
    layer.height = height;
    const local = layer.getContext("2d", { willReadFrequently: true });
    if (!local) return false;
    local.setTransform(scale, 0, 0, scale, -area.left * scale, -area.top * scale);
    const parent = pen;
    const outer = projection,
      prior = depthStack;
    const stack = shared
      ? prior
      : next.preserve
        ? new DepthStack(parent, outer?.inverse)
        : undefined;
    const index = stack?.faces.length;
    const frame = stack ? stack.frame : outer?.inverse;
    const drawLocal = (input: CanvasRenderingContext2D) => {
      const background = filter ? projectBackdrop(input, local, next, frame) : undefined;
      if (filter && !background) return false;
      const savedDensity = density,
        savedStack = depthStack,
        savedProjection = projection,
        savedPen = pen;
      density = scale;
      depthStack = stack;
      projection = next;
      pen = local;
      canvas = layer;
      const cost = width * height * (background ? 2 : 1);
      allocated += cost;
      if (background) {
        // A face crossing another plane can be drawn at multiple depths.
        local.save();
        local.resetTransform();
        local.clearRect(0, 0, width, height);
        local.restore();
      }
      const ok = background ? isolate(node, style, undefined, background) : visit(node);
      allocated -= cost;
      density = savedDensity;
      pen = savedPen;
      canvas = savedPen.canvas;
      projection = savedProjection;
      depthStack = savedStack;
      return ok;
    };
    if (shared && stack && filter)
      return drawProjection(stack.pen, local, next, area, frame, stack, index, blend, drawLocal);
    if (!drawLocal(parent)) return false;
    if (stack) {
      if (!drawProjection(stack.pen, local, next, area, frame, stack, index, blend)) return false;
      return shared || stack.paint();
    }
    // A blend mode belongs to the final composite, after projection.
    if (blend !== "normal") {
      parent.save();
      parent.globalCompositeOperation = blend as GlobalCompositeOperation;
    }
    const painted =
      (blend === "normal" || parent.globalCompositeOperation === blend) &&
      drawProjection(parent, local, next, area, frame);
    if (blend !== "normal") parent.restore();
    return painted;
  }
  function layerBox(node: Element, axes?: DOMMatrixReadOnly | null) {
    if (projection?.node === node) return projection.box;
    const rect = reads.box(node);
    return projection && node instanceof HTMLElement
      ? localBox(projection, rect, node.offsetWidth, node.offsetHeight, axes ?? undefined)
      : rect;
  }
  function isolate(
    node: Element,
    style: CSSStyleDeclaration,
    parentAxes?: DOMMatrixReadOnly,
    background?: HTMLCanvasElement,
  ) {
    const parent = pen;
    const group = buffer();
    if (!group) return false;
    pen = group;
    const ok = visit(node, parentAxes, background ?? parent.canvas);
    pen = parent;
    return ok && composite(node, style, group, parentAxes);
  }
  function composite(
    node: Element,
    style: CSSStyleDeclaration,
    group: CanvasRenderingContext2D,
    parentAxes?: DOMMatrixReadOnly,
    generatedBox?: DOMRect,
    slot = "",
  ) {
    function maskBox(layer: CanvasRenderingContext2D) {
      const axes = projection?.node === node ? undefined : paintAxes(style, parentAxes);
      const rect = layerBox(node, axes);
      return (
        generatedBox ??
        (axes && "offsetWidth" in node
          ? paintBox(
              layer,
              rect,
              axes,
              (node as HTMLElement).offsetWidth,
              (node as HTMLElement).offsetHeight,
            )
          : rect)
      );
    }
    function applyMask(mask: CanvasRenderingContext2D) {
      group.resetTransform();
      group.globalCompositeOperation = "destination-in";
      group.drawImage(mask.canvas, 0, 0);
      allocated -= canvas.width * canvas.height;
    }
    if (style.clipPath.startsWith("url(")) {
      const clip = svgSurface(node, style.clipPath, slot);
      const mask = buffer();
      if (!clip || !mask) return false;
      const cost = paintSVG(
        mask,
        clip.svg,
        reads,
        density,
        refresh,
        paintUnits,
        track,
        maskBox(mask),
        clip,
      );
      if (cost === undefined) return false;
      paintUnits -= cost;
      applyMask(mask);
    }
    if (maskImage(style) !== "none") {
      const images = split(maskImage(style));
      if (images.length > 32) return false;
      const mask = buffer();
      if (!mask) return false;
      const layer = images.length === 1 ? mask : buffer();
      if (!layer) return false;
      const box = maskBox(layer);
      const item = (list: string, i: number) => {
        const values = split(list);
        return values[i % values.length]!;
      };
      // CSS combines each source with the accumulated layers below it.
      // Draw complete transparent planes so source-in/out also clear pixels
      // outside a positioned or non-repeating image.
      if (mask !== layer) mask.resetTransform();
      for (let i = images.length - 1; i >= 0; i--) {
        if (i < images.length - 1) {
          layer.save();
          layer.resetTransform();
          layer.clearRect(0, 0, canvas.width, canvas.height);
          layer.restore();
        }
        const mode = item(
          style.maskMode || style.getPropertyValue("-webkit-mask-mode") || "match-source",
          i,
        );
        const key = slot + "mask-" + i;
        const source = svgSurface(node, images[i]!, key, mode);
        if (source) {
          // SVG masks resolve their own region and convert luminance to
          // alpha in the decoder, before CSS combines the mask layers.
          const cost = paintSVG(
            layer,
            source.svg,
            reads,
            density,
            refresh,
            paintUnits,
            track,
            box,
            source,
          );
          if (cost === undefined) return false;
          paintUnits -= cost;
        } else {
          const clip = area(
            style,
            box,
            item(style.maskClip || style.getPropertyValue("-webkit-mask-clip"), i),
          );
          const origin = area(
            style,
            box,
            item(style.maskOrigin || style.getPropertyValue("-webkit-mask-origin"), i),
          );
          layer.beginPath();
          layer.rect(clip.x, clip.y, clip.width, clip.height);
          if (
            !paintLayer(
              layer,
              node,
              {
                backgroundImage: images[i]!,
                backgroundPosition: item(
                  style.maskPosition || style.getPropertyValue("-webkit-mask-position"),
                  i,
                ),
                backgroundSize: item(
                  style.maskSize || style.getPropertyValue("-webkit-mask-size"),
                  i,
                ),
                backgroundRepeat: item(
                  style.maskRepeat || style.getPropertyValue("-webkit-mask-repeat"),
                  i,
                ),
              },
              origin,
              refresh,
              key,
            )
          )
            return false;
          if (mode === "luminance") {
            const pixels = layer.getImageData(0, 0, canvas.width, canvas.height);
            const d = pixels.data;
            for (let j = 0; j < d.length; j += 4)
              d[j + 3] =
                (d[j + 3]! * (0.2126 * d[j]! + 0.7152 * d[j + 1]! + 0.0722 * d[j + 2]!)) / 255;
            layer.putImageData(pixels, 0, 0);
          }
        }
        if (mask === layer) break;
        const op =
          i === images.length - 1
            ? "add"
            : item(style.maskComposite || style.getPropertyValue("-webkit-mask-composite"), i);
        switch (op) {
          case "add":
          case "source-over":
            mask.globalCompositeOperation = "source-over";
            break;
          case "subtract":
          case "source-out":
            mask.globalCompositeOperation = "source-out";
            break;
          case "intersect":
          case "source-in":
            mask.globalCompositeOperation = "source-in";
            break;
          case "exclude":
          case "xor":
            mask.globalCompositeOperation = "xor";
            break;
          default:
            return false;
        }
        mask.drawImage(layer.canvas, 0, 0);
      }
      if (mask !== layer) allocated -= canvas.width * canvas.height;
      applyMask(mask);
    }
    pen.save();
    pen.resetTransform();
    pen.globalAlpha = Number(style.opacity);
    if (style.mixBlendMode !== "normal" && (projection?.node !== node || slot)) {
      pen.globalCompositeOperation = style.mixBlendMode as GlobalCompositeOperation;
      if (pen.globalCompositeOperation !== style.mixBlendMode) return false;
    }
    if (style.filter === "none") pen.drawImage(group.canvas, 0, 0);
    else if (!drawFiltered(pen, group.canvas, style.filter, density)) return false;
    pen.restore();
    allocated -= canvas.width * canvas.height;
    return true;
  }
  function paintHTML(host: SVGForeignObjectElement, box: DOMRect): string | undefined {
    const matrix = host.getScreenCTM();
    if (!matrix) return;
    const { a, b, c, d } = matrix;
    const axes = new DOMMatrixReadOnly([a, b, c, d, 0, 0]);
    const inverse = axes.inverse();
    if (!Number.isFinite(inverse.a)) return;
    const budget = Math.min(1048576, 16777216 - allocated);
    if (budget <= 0) return;
    const scale = fitDensity(
      box,
      density * Math.max(Math.hypot(a, b), Math.hypot(c, d)),
      4096,
      budget,
    );
    const layer = document.createElement("canvas");
    layer.width = Math.ceil(box.width * scale);
    layer.height = Math.ceil(box.height * scale);
    const cost = layer.width * layer.height;
    if (!cost || cost > budget) return;
    const local = layer.getContext("2d");
    if (!local) return;
    // HTML layout is measured in viewport coordinates. Undo the SVG axes
    // around the measured center so the decoder applies them exactly once.
    const rect = reads.box(host);
    local.translate(layer.width / 2, layer.height / 2);
    local.scale(layer.width / box.width, layer.height / box.height);
    local.transform(inverse.a, inverse.b, inverse.c, inverse.d, 0, 0);
    local.translate(-rect.x - rect.width / 2, -rect.y - rect.height / 2);
    const style = reads.style(host);
    const stack = localStack(style, host);
    for (const child of host.childNodes) {
      if (child.nodeType === Node.ELEMENT_NODE) stack.add(child, reads.style(child as Element));
      else if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) stack.add(child);
    }
    const parent = pen,
      outer = projection,
      prior = depthStack,
      savedDensity = density;
    allocated += cost;
    pen = local;
    canvas = layer;
    projection = undefined;
    depthStack = undefined;
    density = scale;
    try {
      if (!children(stack.sorted(), style, axes.isIdentity ? undefined : axes)) return;
      const data = layer.toDataURL();
      if (data.startsWith("data:image/png")) return data;
    } catch {
      return;
    } finally {
      allocated -= cost;
      pen = parent;
      canvas = parent.canvas;
      projection = outer;
      depthStack = prior;
      density = savedDensity;
    }
  }
  let active: { node: Element; branches: ReturnType<typeof properties> } | undefined;
  function visit(
    node: Element,
    parentAxes?: DOMMatrixReadOnly,
    backdrop?: HTMLCanvasElement,
  ): boolean {
    if (isBackdropOutput(node)) return true;
    const plane = retained?.planes?.get(node);
    if (plane) {
      const at = reads.box(node);
      pen.save();
      pen.resetTransform();
      pen.drawImage(plane, (at.x - bounds.x) * density, (at.y - bounds.y) * density);
      pen.restore();
      return true;
    }
    const view = node.ownerDocument.defaultView;
    if (!view) return false;
    if (node.matches('[data-lenso-backdrop="live"]')) return false;
    const style = reads.style(node);
    if (style.display === "none" || style.opacity === "0") return true;
    retained?.colors?.set(node, style.color);
    const previous = active;
    const branches = properties(
      node,
      style,
      reads,
      previous?.node === node ? undefined : previous?.branches,
      parentAxes,
    );
    active = { node, branches };
    try {
      return paintNode(node, view, style, branches, parentAxes, backdrop);
    } finally {
      active = previous;
    }
  }
  function paintNode(
    node: Element,
    view: Window & typeof globalThis,
    style: CSSStyleDeclaration,
    branches: ReturnType<typeof properties>,
    parentAxes?: DOMMatrixReadOnly,
    backdrop?: HTMLCanvasElement,
  ): boolean {
    if (paintUnits <= 0) return false;
    if (node.matches('[data-lenso-glass-surface],[data-glass="true"]')) {
      if (!charge(reads.box(node))) return false;
      // Discovery admits only a preceding sibling. Read its completed tile
      // and ordinary foreground, never its optical implementation children.
      if (!layers?.includes(node)) {
        blocked?.(node);
        return false;
      }
      if (node.childNodes.length > 256 || style.transform !== "none") return false;
      const face = completedFace(node);
      if (!face) return false;
      track?.(face);
      const rect = reads.box(face);
      pen.save();
      pen.globalAlpha *= branches.effect.value.opacity * Number(reads.style(face).opacity);
      pen.drawImage(face, rect.x, rect.y, rect.width, rect.height);
      pen.restore();
      const stack = localStack(style, node);
      for (const child of node.childNodes) {
        if (child instanceof Element && opticalLayer(child)) continue;
        stack.add(child, child instanceof Element ? reads.style(child) : undefined);
      }
      return children(stack.sorted(), style);
    }
    if (
      node.ownerDocument === source.ownerDocument &&
      (style.overflow === "hidden" ||
        style.overflow === "clip" ||
        (!node.childNodes.length && !node.shadowRoot))
    ) {
      const at = reads.box(node);
      if (
        (at.right < screen.left - 64 ||
          at.bottom < screen.top - 64 ||
          at.left > screen.right + 64 ||
          at.top > screen.bottom + 64) &&
        !shadowReaches(style, at, screen) &&
        !borderReaches(style, at, screen) &&
        !(node instanceof view.HTMLElement && unboundedProjection(node, style))
      )
        return true;
    }
    // A leaf with a single solid fill needs no isolated opacity buffer.
    // Preserve stacking order and the existing clip on the destination.
    if (
      !projection &&
      !parentAxes &&
      !backdrop &&
      node instanceof view.HTMLElement &&
      !node.childNodes.length &&
      !node.shadowRoot &&
      node.matches("div,span,i,b,td,th,section,article") &&
      style.backgroundImage === "none" &&
      style.backgroundClip === "border-box" &&
      style.boxShadow === "none" &&
      style.borderWidth === "0px" &&
      style.borderImageSource === "none" &&
      style.content === "normal" &&
      style.transform === "none" &&
      style.scale === "none" &&
      style.rotate === "none" &&
      style.transformStyle === "flat" &&
      style.filter === "none" &&
      maskImage(style) === "none" &&
      style.clipPath === "none" &&
      style.mixBlendMode === "normal" &&
      (!style.backdropFilter || style.backdropFilter === "none") &&
      !style.display.includes("list-item") &&
      !generated(node)
    ) {
      const box = reads.box(node);
      if (!charge(box)) return false;
      if (
        style.visibility !== "visible" ||
        !box.width ||
        !box.height ||
        style.backgroundColor === "rgba(0, 0, 0, 0)"
      )
        return true;
      pen.save();
      pen.globalAlpha *= branches.effect.value.opacity;
      const command = box.width * box.height >= 4096 && boxPaint(node, style, box, reads);
      if (command) {
        const ok = rasterBox(pen, box, command);
        pen.restore();
        return ok;
      }
      pen.fillStyle = style.backgroundColor;
      if (style.borderRadius === "0px") pen.fillRect(box.x, box.y, box.width, box.height);
      else {
        const radii = corners(style, box);
        if (!radii) return false;
        const path = new Path2D();
        path.roundRect(box.x, box.y, box.width, box.height, radii);
        pen.fill(path);
      }
      pen.restore();
      return true;
    }
    if (
      branches.effect.value.group ||
      style.transformStyle === "preserve-3d" ||
      style.transform.includes("matrix3d")
    ) {
      paintUnits -= 64;
      if (paintUnits < 0) return false;
    } else if (!charge(reads.box(node))) return false;
    if (
      node instanceof view.SVGSVGElement &&
      !node.ownerSVGElement &&
      (projection ||
        node.querySelector(
          "defs,use,text,image,feImage,foreignObject,animate,animateTransform,animateMotion,set,linearGradient,radialGradient,clipPath,mask,pattern,filter,marker,symbol,[fill*='url('],[stroke*='url('],[clip-path],[mask]",
        ))
    ) {
      if (style.mixBlendMode !== "normal") return false;
      // SVG screen matrices already contain the outer perspective. Decode
      // in local coordinates so the projection is applied exactly once.
      const axes = branches.transform.value;
      if (axes === null) return false;
      const width = node.clientWidth,
        height = node.clientHeight;
      let box = reads.box(node);
      if (projection) box = localBox(projection, box, width, height, axes);
      pen.save();
      if (axes) box = paintBox(pen, box, axes, width, height);
      const visited = paintSVG(
        pen,
        node,
        reads,
        density,
        refresh,
        paintUnits,
        track,
        box,
        undefined,
        paintHTML,
      );
      pen.restore();
      if (visited === undefined) return false;
      paintUnits -= visited;
      return true;
    }
    if (node instanceof view.HTMLElement && projection?.node !== node) {
      const parent = node.assignedSlot ?? node.parentElement;
      const css = parent ? reads.style(parent) : undefined;
      const camera = parent && css && css.perspective !== "none" ? parent : undefined;
      const preserve = style.transformStyle === "preserve-3d";
      const shared = Boolean(projection?.preserve && parent === projection.node);
      if (
        camera ||
        preserve ||
        shared ||
        style.transform.includes("matrix3d") ||
        style.backfaceVisibility === "hidden"
      ) {
        const m = layerMatrix(style, true);
        if (m === null) return false;
        const depth = style.translate.split(" ").length === 3;
        if (
          preserve ||
          (shared && (depth || m)) ||
          (camera && (depth || (m && !m.is2D))) ||
          (m && (m.m14 || m.m24 || m.m34 || m.m44 !== 1))
        ) {
          let basis = shared ? projection?.full : projection?.map;
          let eye;
          if (camera && css) {
            const rect = layerBox(camera, parentAxes);
            // paintBox flattens the parent's axes around its measured center.
            // Place the camera in that same untransformed coordinate space.
            if (parentAxes) {
              const cx = rect.x + rect.width / 2,
                cy = rect.y + rect.height / 2;
              const axes = new DOMMatrixReadOnly()
                .translate(cx, cy)
                .multiply(parentAxes)
                .translate(-cx, -cy);
              basis = basis ? basis.multiply(axes) : axes;
              eye = {
                style: css,
                rect: new DOMRect(
                  cx - camera.offsetWidth / 2,
                  cy - camera.offsetHeight / 2,
                  camera.offsetWidth,
                  camera.offsetHeight,
                ),
              };
            } else eye = { style: css, rect };
          } else if (parentAxes) basis = basis ? basis.multiply(parentAxes) : parentAxes;
          const next = projectLayer(
            node,
            style,
            m ?? new DOMMatrixReadOnly(),
            reads.box(node),
            eye,
            basis,
          );
          if (next === "hidden") return true;
          return next ? projected(node, next, shared) : false;
        }
        if (style.backfaceVisibility === "hidden") {
          const reversed = Boolean(m && !m.is2D && m.inverse().m33 < 0);
          if (reversed !== Boolean(shared && projection?.reversed)) return true;
        }
      }
    }
    if (!backdrop && branches.effect.value.group) return isolate(node, style, parentAxes);
    pen.save();
    if (node instanceof view.SVGGraphicsElement) {
      if (branches.clip.value.path !== "none" && !applyClip(pen, style, reads.box(node)))
        return false;
      const matrix = node.getScreenCTM();
      if (!matrix) return false;
      if (node instanceof view.SVGSVGElement || node instanceof view.SVGGElement) {
        for (const child of node.children) {
          if (child.matches("title,desc,metadata,style")) continue;
          if (!visit(child)) return false;
        }
      } else {
        if (style.fill.includes("url(") || style.stroke.includes("url(")) return false;
        const path =
          node instanceof view.SVGPathElement ? new Path2D(svgPathData(node, style)) : new Path2D();
        // baseVal ignores stylesheet geometry. getBBox resolves it in
        // local SVG units, before the screen matrix applied below.
        if (node instanceof view.SVGCircleElement || node instanceof view.SVGEllipseElement) {
          const { x, y, width, height } = node.getBBox();
          if (width && height)
            path.ellipse(x + width / 2, y + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        } else if (node instanceof view.SVGRectElement) {
          const { x, y, width, height } = node.getBBox();
          const radius = (key: "rx" | "ry", extent: number) => {
            const value = style.getPropertyValue(key);
            if (!value) return node.hasAttribute(key) ? node[key].baseVal.value : undefined;
            return value === "auto" ? undefined : offset(value, extent);
          };
          const rx = radius("rx", width),
            ry = radius("ry", height);
          if (width && height)
            path.roundRect(x, y, width, height, {
              x: Math.min(width / 2, rx ?? ry ?? 0),
              y: Math.min(height / 2, ry ?? rx ?? 0),
            });
        } else if (node instanceof view.SVGLineElement) {
          path.moveTo(node.x1.baseVal.value, node.y1.baseVal.value);
          path.lineTo(node.x2.baseVal.value, node.y2.baseVal.value);
        } else if (
          node instanceof view.SVGPolygonElement ||
          node instanceof view.SVGPolylineElement
        ) {
          if (node.points.numberOfItems > 2048) return false;
          for (let i = 0; i < node.points.numberOfItems; i++) {
            const { x, y } = node.points.getItem(i);
            if (i) path.lineTo(x, y);
            else path.moveTo(x, y);
          }
          if (node instanceof view.SVGPolygonElement) path.closePath();
        } else if (!(node instanceof view.SVGPathElement)) return false;
        paintSVGPath(pen, node, style, path, matrix);
      }
      pen.restore();
      return true;
    }
    if (
      !(node instanceof view.HTMLElement) ||
      /^(EMBED|OBJECT|AUDIO)$/.test(node.tagName) ||
      (node instanceof view.HTMLInputElement &&
        (node.type === "password" ||
          node.type === "file" ||
          (style.getPropertyValue("-webkit-text-security") || "none") !== "none"))
    )
      return false;
    const axes = projection?.node === node ? undefined : branches.transform.value;
    if (axes === null) return false;
    const space = axes ? pen.getTransform() : undefined;
    const rect = layerBox(node, axes);
    const box = axes ? paintBox(pen, rect, axes, node.offsetWidth, node.offsetHeight) : rect;
    if (branches.clip.value.path !== "none" && !applyClip(pen, style, box)) return false;
    const replacement = contentImage(style.content);
    if (style.visibility === "visible" && box.width && box.height) {
      const glyphs = cachedGlyphs((mask) => textMask(mask, node, style, axes, space));
      const paint = (part: DOMRect) => surface(node, style, part, backdrop, undefined, glyphs);
      const inline =
        style.display === "inline" &&
        projection?.node !== node &&
        !replacement &&
        node.childNodes.length > 0;
      if (inline) {
        if (!paintFragments(pen, node, style, box, paint, axes, projection)) return false;
      } else if (!paint(box)) return false;
      const media =
        node instanceof view.HTMLImageElement ||
        node instanceof view.HTMLCanvasElement ||
        node instanceof view.HTMLVideoElement;
      if (media || replacement || (!inline && branches.clip.value.overflow)) pen.clip();
      if (media || replacement) {
        // Ordinary elements use the replacement as the entire content
        // box, with the same fitting and clipping as an image element.
        let sourceImage;
        if (replacement?.url) sourceImage = loadImage(node, "content", replacement.url, refresh);
        else if (!replacement && media) {
          if (!(node instanceof view.HTMLImageElement)) track?.(node);
          if (node instanceof view.HTMLVideoElement && (node.controls || node.readyState < 2))
            return false;
          sourceImage = node;
        }
        const content = area(style, box, "content-box");
        const clip = new Path2D();
        clip.rect(content.x, content.y, content.width, content.height);
        pen.save();
        pen.clip(clip);
        if (sourceImage) {
          if (!canSampleImage(style, true) || mediaSize(sourceImage).some((n) => !n)) return false;
          const placed = placedImage(sourceImage, style, content, true);
          pen.drawImage(sourceImage, placed.x, placed.y, placed.width, placed.height);
        } else if (!replacement?.gradient || !paintGradient(pen, replacement.gradient, content))
          return false;
        pen.restore();
      }
    }
    if (replacement) {
      pen.restore();
      return true;
    }
    if (node instanceof view.HTMLIFrameElement) {
      // contentDocument is null across the origin boundary. Never fetch a
      // frame URL, clone its document or request screen capture.
      if (node.hasAttribute("sandbox") && !node.sandbox.contains("allow-same-origin")) return false;
      const doc = node.contentDocument;
      if (!doc?.body || !doc.defaultView || doc.readyState === "loading") return false;
      track?.(doc);
      pen.clip();
      pen.translate(box.x + node.clientLeft, box.y + node.clientTop);
      pen.beginPath();
      pen.rect(0, 0, node.clientWidth, node.clientHeight);
      pen.clip();
      const html = reads.style(doc.documentElement),
        body = reads.style(doc.body);
      if (
        html.backgroundImage === "none" &&
        html.backgroundColor === "rgba(0, 0, 0, 0)" &&
        body.backgroundColor.startsWith("rgb(")
      ) {
        pen.fillStyle = body.backgroundColor;
        pen.fill();
      }
      if (!visit(doc.documentElement)) return false;
    } else if (
      node instanceof view.HTMLInputElement ||
      node instanceof view.HTMLTextAreaElement ||
      node instanceof view.HTMLSelectElement ||
      node instanceof view.HTMLProgressElement ||
      node instanceof view.HTMLMeterElement
    ) {
      if (style.visibility === "visible" && box.width && box.height) {
        if ("placeholder" in node || "selectedIndex" in node) track?.(node);
        if (!paintControl(pen, node, style, area(style, box, "content-box"), reads, axes))
          return false;
      }
    } else {
      if (
        style.display.includes("list-item") &&
        style.visibility === "visible" &&
        !paintMarker(pen, node, style, area(style, box, "content-box"), reads, (url, index) =>
          loadImage(node, "marker-" + index, url, refresh),
        )
      )
        return false;
      const shadow = node.shadowRoot;
      if (shadow) track?.(shadow);
      const contents =
        node instanceof view.HTMLSlotElement
          ? node.assignedNodes({ flatten: true })
          : (shadow ?? node).childNodes;
      layout.remaining -= contents.length;
      if (layout.remaining < 0) return false;
      const stack = localStack(style, node);
      stack.generated(node, "::before");
      for (const child of contents) {
        if (child.nodeType !== Node.ELEMENT_NODE) {
          if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) stack.add(child);
          continue;
        }
        const element = child as Element;
        if (isBackdropOutput(element)) continue;
        const css = reads.style(element);
        if (css.display === "none" || css.opacity === "0") continue;
        if (
          node.ownerDocument === source.ownerDocument &&
          element instanceof view.HTMLElement &&
          (contents.length > 8 || bounds !== sourceBox)
        ) {
          const at = reads.box(element);
          if (
            (at.right < vicinity.left ||
              at.bottom < vicinity.top ||
              at.left > vicinity.right ||
              at.top > vicinity.bottom) &&
            !shadowReaches(css, at, vicinity) &&
            !intrudes(element, vicinity, layout, css, at)
          )
            continue;
        }
        stack.add(child, css);
      }
      stack.generated(node, "::after");
      // Descendant rectangles include the transform. Generated boxes use
      // the local coordinate system of their originating element.
      const local = space ? pen.getTransform() : undefined;
      if (space) pen.setTransform(space);
      if (!children(stack.sorted(), style, axes, local, box)) return false;
    }
    pen.restore();
    return true;
  }
  function children(
    nodes: BackdropLayer[],
    style: CSSStyleDeclaration,
    axes?: DOMMatrixReadOnly,
    local?: DOMMatrix,
    box?: DOMRect,
  ) {
    for (const child of nodes) {
      if (!("nodeType" in child)) {
        pen.save();
        if ("shadowOnly" in child) {
          const host = child.host;
          const css = reads.style(host);
          const shadowAxes = paintAxes(css, axes);
          if (shadowAxes === null) return false;
          const rect = reads.box(host);
          const box = shadowAxes
            ? paintBox(pen, rect, shadowAxes, host.offsetWidth, host.offsetHeight)
            : rect;
          const radii = corners(css, box);
          const shadows = shadowList(css.boxShadow);
          if (!radii || !shadows) return false;
          pen.globalAlpha *= Number(css.opacity);
          paintShadows(pen, shadows, box, radii, false);
        } else if ("below" in child) {
          const host = child.host;
          const css = reads.style(host);
          const next = paintAxes(css, axes);
          const measured = layerBox(host, next ?? undefined);
          if (next === null) return false;
          const space = pen.getTransform();
          const rect = next
            ? paintBox(pen, measured, next, host.offsetWidth, host.offsetHeight)
            : measured;
          const parent = pen;
          const filtered = css.backdropFilter && css.backdropFilter !== "none";
          if (filtered) {
            const layer = buffer();
            if (!layer) return false;
            pen = layer;
          }
          if (!surface(host, css, rect, filtered ? parent.canvas : undefined)) return false;
          if (filtered) {
            const group = pen;
            pen = parent;
            // The backdrop filter changes the input behind the glass.
            // The host's own filter, opacity, clipping and blend mode
            // remain on the DOM ancestor and apply to both together.
            pen.save();
            pen.resetTransform();
            pen.drawImage(group.canvas, 0, 0);
            pen.restore();
            allocated -= canvas.width * canvas.height;
          }
          if (
            css.overflow !== "visible" &&
            !clipBox(pen, css, rect, area(css, rect, "padding-box"))
          )
            return false;
          const childSpace = next ? pen.getTransform() : undefined;
          if (next) pen.setTransform(space);
          if (!children(child.below, css, next, childSpace, rect)) return false;
        } else {
          if (local) pen.setTransform(local);
          if (!pseudo(child.host, child.pseudo, box ?? reads.box(child.host))) return false;
        }
        pen.restore();
        continue;
      }
      if (child.nodeType === Node.ELEMENT_NODE && !visit(child as Element, axes)) return false;
      if (
        child.nodeType === Node.TEXT_NODE &&
        style.visibility === "visible" &&
        paintText(pen, child as Text, style, reads, vicinity, axes, projection) === false
      )
        return false;
    }
    return true;
  }
  if (
    layers
      ? children(layers, reads.style(source), sourceAxes, sourceSpace, localBoxRect)
      : visit(source)
  ) {
    if (patch) context.restore();
    return canvas;
  }
}
