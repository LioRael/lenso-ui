import "@lenso/tokens/theme.css";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Glass, GlassContainer, GlassButton, Menu, ThemeScope } from "@lenso/ui";

const query = new URLSearchParams(location.search);
const root = createRoot(document.getElementById("app"));
const absolute = { position: "absolute" };
function Workload() {
  return (
    <ThemeScope glassRefraction="on">
      <main
        style={{
          position: "relative",
          width: 360,
          height: 580,
          overflow: "hidden",
          background: "linear-gradient(120deg,#96d7ff,#ffbfaa)",
        }}
      >
        <section
          id="feed"
          style={{ ...absolute, inset: 0, overflow: "auto", scrollbarWidth: "none" }}
        >
          {Array.from({ length: 64 }, (_, i) => (
            <article
              key={i}
              style={{
                height: 72,
                boxSizing: "border-box",
                margin: 8,
                padding: 12,
                background: "linear-gradient(125deg,hsl(" + i * 47 + " 72% 69%),#fcf2db)",
                borderRadius: 18,
                border: "2px solid #fff9",
                boxShadow: "0 3px 5px #1234",
              }}
            >
              <strong>Album {i + 1}</strong>
              <div style={{ fontSize: 14 }}>Collection · {20 + i} tracks</div>
            </article>
          ))}
        </section>
        <div
          id="swatch"
          style={{
            ...absolute,
            left: 62,
            top: 162,
            width: 94,
            height: 94,
            borderRadius: 28,
            background: "#8944dd",
            boxShadow: "0 6px 16px #1348",
          }}
        />
        <Glass
          id="drag"
          style={{ ...absolute, top: 146, left: 24, width: 164, height: 92, borderRadius: 34 }}
        />
        <GlassButton id="play" style={{ ...absolute, left: 118, top: 294 }}>
          Play album
        </GlassButton>
        <GlassContainer
          spacing={18}
          style={{ ...absolute, left: 22, top: 382, width: 316, height: 154 }}
        >
          {Array.from({ length: 10 }, (_, i) => (
            <GlassContainer.Item
              key={i}
              data-cell={i}
              style={{
                ...absolute,
                left: (i % 5) * 63,
                top: Math.floor(i / 5) * 69,
                width: 58,
                height: 58,
                borderRadius: i % 2 ? 20 : 29,
              }}
            />
          ))}
        </GlassContainer>
        <div style={{ ...absolute, left: 22, top: 26 }}>
          <Menu>
            <Menu.Trigger render={<GlassButton id="actions" />}>Actions</Menu.Trigger>
            <Menu.Content aria-label="Playback">
              <Menu.Item onClick={() => (document.body.dataset.selected = "yes")}>
                <Menu.Item.Label>Play next</Menu.Item.Label>
              </Menu.Item>
              <Menu.Item>
                <Menu.Item.Label>Share</Menu.Item.Label>
              </Menu.Item>
            </Menu.Content>
          </Menu>
        </div>
      </main>
    </ThemeScope>
  );
}
const mount = () => flushSync(() => root.render(<Workload />));
const unmount = () => flushSync(() => root.render(null));
const one = (s) => document.querySelector(s);
const frame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
const now = () => performance.now();
const renderer = "canvas[data-glass-renderer]";
function audit() {
  const canvases = [...document.querySelectorAll(renderer)];
  return {
    nodes: document.getElementsByTagName("*").length,
    canvases: document.querySelectorAll("canvas").length,
    tiles: canvases.map((c) => [
      c.dataset.glassBackend,
      c.dataset.glassRenderer,
      c.width,
      c.height,
      c.hidden,
    ]),
    fused: document.querySelectorAll("[data-lenso-glass-fused]").length,
    heap: performance.memory?.usedJSHeapSize ?? null,
  };
}
async function until(test, timeout = 7000) {
  const start = now();
  while (!test()) {
    if (now() - start > timeout) throw Error("Timed out waiting for " + test);
    await frame();
  }
}
const data = {
  visibility: [],
  timeOrigin: performance.timeOrigin,
  userAgent: navigator.userAgent,
  dpr: devicePixelRatio,
  viewport: [innerWidth, innerHeight],
  cores: navigator.hardwareConcurrency,
  phases: [],
  issues: window.issues,
};
document.addEventListener("visibilitychange", () =>
  data.visibility.push([now(), document.visibilityState]),
);
function checkpoint(name) {
  if (query.has("report"))
    fetch("./checkpoint", {
      method: "POST",
      body: JSON.stringify({
        name,
        time: now(),
        last: data.phases.at(-1)?.name,
        issues: window.issues,
      }),
    }).catch(() => {});
}
async function phase(name, run) {
  checkpoint(name);
  const samples = [],
    events = [];
  const start = now();
  let request;
  const tick = (ts) => {
    samples.push([ts, now()]);
    request = requestAnimationFrame(tick);
  };
  request = requestAnimationFrame(tick);
  performance.mark(name + "-start");
  await run(events);
  cancelAnimationFrame(request);
  performance.mark(name + "-end");
  data.phases.push({ name, start, end: now(), samples, events, ...audit() });
}
async function motion(write, duration = 1500) {
  const start = now();
  let f = 0;
  do {
    await frame();
    f = Math.min(1, (now() - start) / duration);
    write(Math.sin(Math.PI * f) ** 2);
  } while (f < 1);
  await frame();
}
const ready = () => one("#drag " + renderer) && one("[data-lenso-glass-fusion] " + renderer);
async function checkMount(events) {
  const start = now();
  await until(() => document.querySelectorAll("[data-lenso-glass-fused]").length === 10, 15000);
  const mounted = now();
  while (!ready() && now() - mounted < 1200) await frame();
  await frame();
  events.push({ start, mounted, settled: now(), hasFusion: !!ready(), ...audit() });
}
async function run() {
  await phase("cold", async (events) => {
    mount();
    const start = now();
    while (!ready() && now() - start < 5000) await frame();
    events.push({ ready: ready() ? now() : null });
    await frame();
    await frame();
  });
  await motion(() => {}, 500);
  await phase("idle", () => motion(() => {}));
  await phase("menu", async (events) => {
    for (let i = 0; i < 4; i++) {
      const start = now();
      one("#actions").click();
      await until(() => one('[role="menu"]')?.getBoundingClientRect().height > 0);
      const visible = now();
      const nextFrame = await frame();
      events.push({ start, visible, nextFrame });
      await motion(() => {}, 380);
      const item = one('[role="menuitem"]');
      if (!item) throw Error("Menu item missing");
      item.click();
      await until(() => !one('[role="menu"]')?.getBoundingClientRect().height);
      await motion(() => {}, 180);
    }
    if (!document.body.dataset.selected) throw Error("Menu did not activate");
  });
  const feed = one("#feed"),
    drag = one("#drag"),
    swatch = one("#swatch"),
    cell = one('[data-cell="2"]');
  await phase("scroll", () => motion((t) => (feed.scrollTop = t * 1600)));
  await phase("drag", () =>
    motion((t) => (drag.style.transform = "translateX(" + t * 144 + "px)")),
  );
  await phase("dynamic", () =>
    motion((t) => (swatch.style.background = "hsl(" + t * 300 + " 80% 48%)")),
  );
  await phase("fusion", () =>
    motion((t) => (cell.style.transform = "translateY(" + t * 34 + "px)")),
  );
  await phase("remount", async (events) => {
    for (let i = 0; i < 8; i++) {
      checkpoint("cycle-" + i);
      unmount();
      await frame();
      await frame();
      events.push({ unmounted: audit() });
      mount();
      await checkMount(events);
    }
  });
  await phase("release", async () => {
    unmount();
    await motion(() => {}, 600);
  });
  data.navigation = performance.getEntriesByType("navigation")[0]?.toJSON();
}
window.workload = { run, mount, unmount, audit, data };
if (query.has("run")) {
  try {
    await run();
  } catch (error) {
    data.error = String(error);
    data.last = audit();
  }
  window.result = data;
  if (query.has("report")) await fetch("./report", { method: "POST", body: JSON.stringify(data) });
} else mount();
