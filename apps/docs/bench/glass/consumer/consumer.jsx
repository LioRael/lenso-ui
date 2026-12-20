import "@lenso/tokens/theme.css";
import { Glass, GlassContainer, GlassButton, Menu, Surface, Card } from "@lenso/ui";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

const root = createRoot(document.getElementById("app"));
const wait = async (ms = 360) => {
  await new Promise((r) => setTimeout(r, ms));
  await new Promise(requestAnimationFrame);
};
const canvas = document.createElement("canvas");
canvas.width = 320;
canvas.height = 260;
const paint = (target, offset) => {
  const ctx = target.getContext("2d");
  for (let i = 0; i < 16; i++) {
    ctx.fillStyle = ["#ef4430", "#1248fb", "#f5d24c", "#10ccaa"][(i + offset) % 4];
    ctx.fillRect(20 * i, 0, 20, 260);
  }
};
paint(canvas, 0);
const src = canvas.toDataURL();
function Example({ kind, marked, bend }) {
  const photo = {
    position: "absolute",
    inset: 0,
    width: kind === "menu" ? "100vw" : 320,
    height: kind === "menu" ? "100vh" : 260,
  };
  const attrs = { id: "behind", style: photo, ...(marked ? { "data-lenso-backdrop": "" } : {}) };
  return (
    <div style={{ position: "relative", width: photo.width, height: photo.height }}>
      {kind === "drawable" ? (
        <canvas {...attrs} content="drawable" width={320} height={260}>
          <div
            drawable=""
            style={{
              width: 320,
              height: 260,
              background: "repeating-linear-gradient(90deg, red,blue 32px)",
            }}
          />
        </canvas>
      ) : kind === "canvas" ? (
        <canvas {...attrs} width={320} height={260} />
      ) : kind === "image" ? (
        <img {...attrs} src={src} alt="Stripes" />
      ) : kind === "video" ? (
        <video {...attrs} playsInline muted preload="auto" src="./stripes.mp4" />
      ) : (
        <div
          {...attrs}
          style={{
            ...photo,
            background: "linear-gradient(90deg,#ef4430,#1248fb)",
            overflow: "auto",
          }}
        >
          {Array.from({ length: 10 }, (_, i) => (
            <div
              key={i}
              style={{
                height: 54,
                background: i % 2 ? "#ffaa11" : "#1234ef",
                fontSize: 24,
                color: "white",
              }}
            >
              Track {i + 1}
            </div>
          ))}
        </div>
      )}
      {kind === "group" ? (
        <GlassContainer
          spacing={24}
          style={{ position: "absolute", left: 22, top: 80, width: 260, height: 70 }}
        >
          {[0, 1, 2].map((i) => (
            <GlassContainer.Item
              key={i}
              id={"part" + i}
              style={{
                position: "absolute",
                left: i * 72,
                top: 0,
                width: 64,
                height: 64,
                borderRadius: 32,
              }}
            />
          ))}
        </GlassContainer>
      ) : kind === "menu" ? (
        <Menu>
          <Menu.Trigger
            render={<GlassButton id="open" style={{ position: "absolute", left: 82, top: 80 }} />}
          >
            Open
          </Menu.Trigger>
          <Menu.Content aria-label="Playback">
            <Menu.Item onClick={() => (document.body.dataset.chosen = "yes")}>
              <Menu.Item.Label>Play</Menu.Item.Label>
            </Menu.Item>
          </Menu.Content>
        </Menu>
      ) : kind === "surface" ? (
        <Surface variant="glass" style={{ ...glass }}>
          Surface
        </Surface>
      ) : kind === "card" ? (
        <Card variant="glass" style={{ ...glass }}>
          Card
        </Card>
      ) : (
        <Glass id="lens" style={{ ...glass, "--lg-glass-bend": bend }} />
      )}
    </div>
  );
}
const glass = {
  position: "absolute",
  left: 50,
  top: 65,
  width: 220,
  height: 112,
  borderRadius: 35,
};
const one = (s) => document.querySelector(s);
function sample(kind) {
  const host = one(
    kind === "group"
      ? "[data-lenso-glass-fusion]"
      : kind === "menu"
        ? "[data-lenso-slot=menu-surface]"
        : kind === "card" || kind === "surface"
          ? "[data-material]"
          : "#lens",
  );
  const c = host?.querySelector("canvas[data-glass-renderer]");
  const meta = {
    layers:
      kind === "menu" && host
        ? [...host.querySelectorAll("[data-material-lens],canvas")].map((n) => [
            n.tagName,
            n.dataset.copy,
            n.dataset.glassBackend,
            getComputedStyle(n).backdropFilter?.slice(0, 80),
          ])
        : undefined,
    host: !!host,
    copy: host?.dataset.copy,
    backend: c?.dataset.glassBackend,
    renderer: c?.dataset.glassRenderer,
    material: host?.dataset.material,
    filter: host && getComputedStyle(host).backdropFilter?.slice(0, 80),
    width: c?.width,
    height: c?.height,
  };
  if (!c) return meta;
  const data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  let hash = 0,
    opaque = 0;
  const line = [];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]) opaque++;
    hash = (Math.imul(31, hash) + data[i] + data[i + 1] * 256 + data[i + 2] * 65536) | 0;
    if (i % (4 * c.width) === 4 * Math.floor(c.width * 0.5))
      line.push(data[i], data[i + 1], data[i + 2]);
  }
  return { ...meta, hash, opaque, line };
}
const results = [];
async function run() {
  for (const kind of [
    "image",
    "dom",
    "canvas",
    "drawable",
    "video",
    "group",
    "menu",
    "surface",
    "card",
  ]) {
    if (kind === "drawable" && !("drawElementImage" in CanvasRenderingContext2D.prototype))
      continue;
    for (const marked of [false, true]) {
      const render = (bend) =>
        flushSync(() => root.render(<Example kind={kind} marked={marked} bend={bend} />));
      const result = { kind, marked };
      results.push(result);
      try {
        render(2);
        const node = one("#behind");
        if (kind === "canvas") paint(node, 0);
        if (kind === "drawable") {
          const ctx = node.getContext("2d");
          node.onpaint = () => {
            ctx.drawElementImage(node.firstElementChild, 0, 0);
            result.paints = (result.paints ?? 0) + 1;
          };
          node.requestPaint();
        }
        if (kind === "video") {
          node.load();
          node.currentTime = 0.2;
        }
        if (kind === "menu") {
          await wait();
          one("#open").click();
        }
        await wait(620);
        result.before = sample(kind);
        if (kind === "dom") node.scrollTop = 61;
        if (kind === "image") one("#lens").style.transform = "translateX(20px)";
        if (kind === "canvas") paint(node, 1);
        if (kind === "drawable")
          node.firstElementChild.style.background =
            "repeating-linear-gradient(90deg, green,yellow 32px)";
        if (kind === "video") {
          node.currentTime = 1.2;
          result.video = node.readyState;
        }
        if (kind === "group") one("#part1").style.transform = "translate(30px,48px)";
        if (kind === "menu") {
          node.firstElementChild.parentElement.style.filter = "none";
          for (const child of node.children) child.style.background = "#106736";
          await wait();
          result.updated = sample(kind);
          one('[role="menuitem"]')?.click();
          result.chosen = document.body.dataset.chosen === "yes";
          delete document.body.dataset.chosen;
        }
        await wait();
        result.moved = sample(kind);
        if (["image", "dom", "canvas", "drawable", "video"].includes(kind)) {
          render(0);
          await wait();
          result.flat = sample(kind);
        }
      } catch (e) {
        result.error = String(e);
      }
      flushSync(() => root.render(null));
      await wait(75);
      result.left = document.querySelectorAll("canvas[data-glass-renderer]").length;
    }
  }
  return results;
}
run().then((results) => {
  window.result = { results, issues: window.issues, browser: navigator.userAgent };
  document.title = "Glass consumer completed";
  if (location.search.includes("report"))
    fetch("./report", { method: "POST", body: JSON.stringify(window.result) });
});
