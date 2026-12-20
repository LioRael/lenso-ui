// Canvas writes do not produce mutation records. Producers that signal completed
// frames can skip polling, including when only a lens is moving.
import { watchVideoFrames } from "./backdrop-video.js";
import { damageRect, type Region } from "./scene-plan.js";
import { drawableBackdrop, nativePaint } from "./scene-drawable.js";
export function watchFrames(
  source: HTMLCanvasElement | HTMLVideoElement,
  notify: (damage?: Region) => void,
) {
  if ("videoWidth" in source) return watchVideoFrames(source, notify);
  let stream = streams.get(source);
  if (!stream) {
    const subscribers = new Set([notify]);
    const stop = watchCanvas(source, (damage) => {
      for (const listener of subscribers) listener(damage);
    });
    streams.set(source, (stream = { subscribers, stop }));
  } else {
    stream.subscribers.add(notify);
    notify();
  }
  return () => {
    stream.subscribers.delete(notify);
    if (!stream.subscribers.size) {
      stream.stop?.();
      streams.delete(source);
    }
  };
}
type Paint = (damage?: Region) => void;
const streams = new WeakMap<
  HTMLCanvasElement,
  { subscribers: Set<Paint>; stop: (() => void) | undefined }
>();
// Only a continuously polled canvas guarantees a second notification in
// this rendering update. Signalled sources and videos may stay idle.
const polls = new WeakMap<HTMLCanvasElement, (realign: boolean) => boolean>();
export function hasCanvasPoll(source: HTMLCanvasElement) {
  return polls.has(source);
}
export function alignCanvasPoll(source: HTMLCanvasElement, realign = true) {
  return polls.get(source)?.(realign) ?? false;
}

function watchCanvas(source: HTMLCanvasElement, notify: Paint) {
  const doc = source.ownerDocument;
  const view = doc.defaultView!;
  const mode = source.dataset["lensoBackdrop"];
  if (mode === "drawable") return drawableBackdrop(source, notify);
  const stopNative = mode !== "frames" ? nativePaint(source, notify) : undefined;
  let frame = 0;
  let sampled: CSSNumberish | null = null;
  const tick = () => {
    frame = 0;
    if (doc.hidden) return;
    sampled = doc.timeline.currentTime;
    notify();
    frame = view.requestAnimationFrame(tick);
  };
  const sync = () => {
    view.cancelAnimationFrame(frame);
    frame = 0;
    if (doc.hidden) return;
    notify();
    if (mode !== "frames") frame = view.requestAnimationFrame(tick);
  };
  const paint = (event: Event) => {
    if (!doc.hidden) notify(damageRect((event as CustomEvent).detail, source.width, source.height));
  };
  if (mode === "frames") source.addEventListener("lenso-paint", paint);
  else
    polls.set(source, (realign) => {
      const now = doc.timeline.currentTime;
      if (!frame || sampled == null || now == null) return false;
      if (now !== sampled) return true;
      if (!realign) return false;
      // The producer ran after our sample. Refresh the bitmap as well as
      // the geometry, then move the next poll behind its animation callback.
      view.cancelAnimationFrame(frame);
      frame = view.requestAnimationFrame(tick);
      notify();
      return false;
    });
  doc.addEventListener("visibilitychange", sync);
  sync();
  return () => {
    stopNative?.();
    polls.delete(source);
    source.removeEventListener("lenso-paint", paint);
    doc.removeEventListener("visibilitychange", sync);
    view.cancelAnimationFrame(frame);
  };
}
