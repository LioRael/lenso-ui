import { expect, test } from "bun:test";
import { afterMenuPlacement } from "../../src/motion/menu-placement.js";
import { owners, type OwnedStage } from "../../src/scene-owner.js";

// Settled screenshots miss a redundant frame or an early start before a
// collision changes the popup side without changing its dimensions.
test("scene menus confirm the mount position on the first frame and recheck flips", async () => {
  const host = document.createElement("div");
  host.innerHTML =
    '<canvas></canvas><div><button data-lenso-slot="menu-trigger" aria-controls="panel"></button><div id="panel" data-lenso-slot="menu-popup"></div></div>';
  const canvas = host.querySelector("canvas")!;
  const popup = host.querySelector<HTMLElement>("#panel")!;
  const nav = canvas.ownerDocument.defaultView!.navigator;
  const agent = Object.getOwnPropertyDescriptor(nav, "userAgent");
  const raf = globalThis.requestAnimationFrame;
  const frames: FrameRequestCallback[] = [];
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  const step = () => frames.shift()!(0);
  let ready = 0;
  const start = () => afterMenuPlacement(popup, () => ready++);
  popup.getBoundingClientRect = () => new DOMRect(10, 20, 120, 90);
  owners.set(canvas, { foreground: popup.parentElement, bookPlacement() {} } as OwnedStage);
  try {
    start();
    expect(ready).toBe(0);
    step();
    expect(ready).toBe(1);

    start();
    popup.dataset["side"] = "top";
    step();
    expect(ready).toBe(1);
    step();
    expect(ready).toBe(2);

    popup.setAttribute("data-nested", "");
    start();
    step();
    expect(ready).toBe(2);
    step();
    expect(ready).toBe(3);

    popup.removeAttribute("data-nested");
    Object.defineProperty(nav, "userAgent", { configurable: true, value: "iPhone" });
    // Reading during the mount flushes pending style writes. Deferral must
    // also respect cancellation before the microtask and late collision shifts.
    let reads = 0,
      y = 226;
    popup.getBoundingClientRect = () => {
      reads++;
      return new DOMRect(10, y, 120, 90);
    };
    start();
    expect(reads).toBe(0);
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(ready).toBe(3);
    step();
    expect(ready).toBe(4);
    reads = 0;
    const cancel = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = () => {
      frames.pop();
    };
    try {
      const stop = start();
      stop();
      await Promise.resolve();
      expect(reads).toBe(0);
    } finally {
      globalThis.cancelAnimationFrame = cancel;
    }
    start();
    expect(reads).toBe(0);
    await Promise.resolve();
    expect(reads).toBe(1);
    expect(ready).toBe(4);
    step();
    expect(ready).toBe(5);
    start();
    await Promise.resolve();
    y = 192;
    step();
    expect(ready).toBe(5);
    step();
    expect(ready).toBe(6);
  } finally {
    if (agent) Object.defineProperty(nav, "userAgent", agent);
    else Reflect.deleteProperty(nav, "userAgent");
    owners.delete(canvas);
    globalThis.requestAnimationFrame = raf;
  }
});

// Settled geometry alone cannot tell whether we waited a redundant frame,
// trusted a stale stack offset, or measured a cancelled child.
test("stack placement confirms the post-mount offset and releases pending reads", async () => {
  const panel = document.createElement("div");
  panel.dataset["menuMotion"] = "stacked";
  panel.setAttribute("data-nested", "");
  const raf = globalThis.requestAnimationFrame;
  const cancel = globalThis.cancelAnimationFrame;
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0,
    reads = 0,
    ready = 0,
    y = 200;
  panel.getBoundingClientRect = () => {
    reads++;
    return new DOMRect(10, y, 180, 120);
  };
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (frame) => {
    frames.delete(frame);
  };
  const step = () => {
    const callback = frames.get(id)!;
    frames.delete(id);
    callback(0);
  };
  // Counting callbacks alone cannot catch handing off the pre-flip position.
  const positions: number[] = [];
  const start = () =>
    afterMenuPlacement(panel, (box) => {
      positions.push(box.y);
      ready++;
    });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 10));
  try {
    start();
    expect(reads).toBe(0);
    panel.style.marginTop = "-60px";
    y = 140;
    await flush();
    expect(reads).toBe(1);
    expect(ready).toBe(0);
    step();
    expect(ready).toBe(1);

    start();
    panel.style.marginTop = "-80px";
    y = 120;
    await flush();
    y = 100;
    step();
    expect(ready).toBe(1);
    step();
    expect(ready).toBe(2);

    expect(positions).toEqual([140, 100]);
    const stop = start();
    const before = reads;
    panel.style.marginTop = "-100px";
    stop();
    await flush();
    expect(reads).toBe(before);
    expect(frames.size).toBe(0);
  } finally {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = cancel;
  }
});
