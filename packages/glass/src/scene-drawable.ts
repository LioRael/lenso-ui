// Experimental, producer-owned HTML-in-Canvas. The owner supplies a dedicated
// canvas and one drawable child. Never move nodes or capture sibling content.
export function drawableChild(canvas: HTMLCanvasElement) {
  const child = canvas.firstElementChild;
  if (
    canvas.getAttribute("content") !== "drawable" ||
    !child?.hasAttribute("drawable") ||
    canvas.childElementCount !== 1 ||
    child.querySelector("[drawable]")
  )
    return;
  return child;
}
export function drawableBackdrop(canvas: HTMLCanvasElement, painted: () => void) {
  if (!("drawElementImage" in CanvasRenderingContext2D.prototype)) return;
  const pen = canvas.getContext("2d") as
    | (CanvasRenderingContext2D & {
        drawElementImage?: (element: Element, x: number, y: number) => void;
      })
    | null;
  if (!pen?.drawElementImage) return;
  const draw = () => {
    const child = drawableChild(canvas);
    if (!child) return;
    if (!canvas.clientWidth || !canvas.clientHeight || canvas.ownerDocument.hidden) return;
    pen.save();
    try {
      pen.setTransform(
        canvas.width / canvas.clientWidth,
        0,
        0,
        canvas.height / canvas.clientHeight,
        0,
        0,
      );
      pen.globalCompositeOperation = "copy";
      pen.drawElementImage!(child, 0, 0);
      painted();
    } catch {
      // A layout snapshot might not exist until the first paint.
    } finally {
      pen.restore();
    }
  };
  canvas.addEventListener("paint", draw);
  canvas.ownerDocument.addEventListener("visibilitychange", draw);
  draw();
  try {
    (canvas as HTMLCanvasElement & { requestPaint?: () => void }).requestPaint?.();
  } catch {
    // Older implementations send the first paint automatically.
  }
  return () => {
    canvas.removeEventListener("paint", draw);
    canvas.ownerDocument.removeEventListener("visibilitychange", draw);
  };
}

// Native canvases already painted by the application retain their own
// context and event handlers. Read their completed backing store only.
// An ElementImage is bound to its source canvas, including for WebGL.
export function nativePaint(canvas: HTMLCanvasElement, notify: () => void) {
  const owner = canvas as HTMLCanvasElement & { requestPaint?: () => void };
  if (!drawableChild(canvas) || typeof owner.requestPaint !== "function" || !("onpaint" in owner))
    return;
  let pending = false,
    active = true;
  function delivered() {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      if (active && !canvas.ownerDocument.hidden) notify();
    });
  }
  const refresh = () => {
    if (!canvas.ownerDocument.hidden) owner.requestPaint?.();
  };
  try {
    refresh();
  } catch {
    return;
  }
  canvas.addEventListener("paint", delivered);
  canvas.ownerDocument.addEventListener("visibilitychange", refresh);
  return () => {
    active = false;
    canvas.removeEventListener("paint", delivered);
    canvas.ownerDocument.removeEventListener("visibilitychange", refresh);
  };
}
