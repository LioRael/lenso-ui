// One presentation clock per original video. Optical copies never create media players.
const sources = new WeakMap<HTMLVideoElement, ReturnType<typeof watchVideo>>();

function watchVideo(video: HTMLVideoElement) {
  const targets = new Set<CanvasRenderingContext2D>();
  const listeners = new Set<() => void>();
  const view = video.ownerDocument.defaultView!;
  let cancelFrame: (() => void) | undefined;
  let poster: HTMLImageElement | undefined;
  const decodedFrames = typeof video.requestVideoFrameCallback === "function";
  let lastTime = -1;
  const style = view.getComputedStyle(video);
  let width = video.clientWidth;
  let height = video.clientHeight;
  const resize = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const box = entry.contentRect;
    if (box.width === width && box.height === height) return;
    width = box.width;
    height = box.height;
    draw();
  });
  resize.observe(video);

  function draw() {
    if (video.ownerDocument.hidden) return;
    for (const notify of listeners) notify();
    if (!targets.size) return;
    let input: CanvasImageSource = video;
    let w = video.videoWidth,
      h = video.videoHeight;
    if (video.poster && video.paused && !video.played.length && !video.currentTime) {
      if (poster?.src !== video.poster) {
        poster = new Image();
        poster.onload = draw;
        poster.src = video.poster;
      }
      input = poster;
      w = poster.naturalWidth;
      h = poster.naturalHeight;
    } else if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
      w = h = 0;
    }
    if (!w || !h) {
      for (const target of targets)
        target.clearRect(0, 0, target.canvas.width, target.canvas.height);
      return;
    }
    const scale =
      style.objectFit === "none" || style.objectFit === "scale-down"
        ? 1
        : Math.min(1, Math.max(width / w, height / h) * (view.devicePixelRatio || 1));
    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    for (const context of targets) {
      const { canvas } = context;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      context.globalCompositeOperation = "copy";
      context.drawImage(input, 0, 0, w, h);
      // Sample the decoded media once. The remaining lenses receive the same pixels.
      if (input === video || input === poster) input = canvas;
    }
  }

  function schedule() {
    if (cancelFrame || video.paused || video.ended || video.ownerDocument.hidden) return;
    const next = () => {
      cancelFrame = undefined;
      if (decodedFrames || lastTime !== video.currentTime) {
        lastTime = video.currentTime;
        draw();
      }
      schedule();
    };
    if (decodedFrames) {
      const id = video.requestVideoFrameCallback(next);
      cancelFrame = () => video.cancelVideoFrameCallback(id);
    } else {
      const id = view.requestAnimationFrame(next);
      cancelFrame = () => view.cancelAnimationFrame(id);
    }
  }
  function sync() {
    cancelFrame?.();
    cancelFrame = undefined;
    draw();
    schedule();
  }
  const events = ["loadeddata", "playing", "pause", "ended", "seeked", "emptied", "resize"];
  for (const event of events) video.addEventListener(event, sync);
  video.ownerDocument.addEventListener("visibilitychange", sync);
  return {
    add(target: CanvasRenderingContext2D | (() => void)) {
      if (typeof target === "function") listeners.add(target);
      else targets.add(target);
      draw();
      schedule();
    },
    remove(target: CanvasRenderingContext2D | (() => void)) {
      if (typeof target === "function") listeners.delete(target);
      else targets.delete(target);
      if (targets.size || listeners.size) return;
      cancelFrame?.();
      resize.disconnect();
      if (poster) poster.onload = null;
      for (const event of events) video.removeEventListener(event, sync);
      video.ownerDocument.removeEventListener("visibilitychange", sync);
      sources.delete(video);
    },
  };
}

export function mirrorBackdropVideo(video: HTMLVideoElement, canvas: HTMLCanvasElement) {
  const target = canvas.getContext("2d");
  if (!target) return () => {};
  return watchVideoFrames(video, target);
}
export function watchVideoFrames(
  video: HTMLVideoElement,
  target: CanvasRenderingContext2D | (() => void),
) {
  let source = sources.get(video);
  if (!source) sources.set(video, (source = watchVideo(video)));
  source.add(target);
  return () => source.remove(target);
}
