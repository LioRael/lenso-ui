import "@lenso/tokens/theme.css";
import { createRoot } from "react-dom/client";
import { Glass, ThemeScope } from "@lenso/ui";
import { flushSync } from "react-dom";
// Same spatial frequencies for a small control and a larger panel. The
// grid exposes bending at the edge, while the text reveals scatter.
const mount = document.querySelector("#app");
const small = location.search.includes("small");
const width = small ? 156 : 276,
  height = small ? 44 : 108,
  radius = small ? 22 : 36;
flushSync(() =>
  createRoot(mount).render(
    <ThemeScope theme={location.search.includes("dark") ? "dark" : "light"} glassRefraction="on">
      <main style={{ position: "relative", width: 400, height: 320 }}>
        <canvas
          data-lenso-backend={location.search.includes("explicit") ? "webgl" : undefined}
          width="400"
          height="320"
          id="under"
          style={{ display: "block" }}
        />
        <Glass
          style={{
            position: "absolute",
            left: 200 - width / 2,
            top: 160 - height / 2,
            width,
            height,
            borderRadius: radius,
          }}
          id="glass"
        />
      </main>
    </ThemeScope>,
  ),
);
const canvas = document.querySelector("#under");
const c = canvas.getContext("2d");
const g = c.createLinearGradient(0, 50, 395, 255);
for (const [pos, color] of [
  [0, "#071339"],
  [0.35, "#0585ae"],
  [0.5, "#ffd081"],
  [0.68, "#fc583b"],
  [1, "#64245a"],
])
  g.addColorStop(pos, color);
c.fillStyle = g;
c.fillRect(0, 0, 400, 320);
c.fillStyle = "rgba(255,255,255,.42)";
for (let i = 0; i < 400; i += 20) c.fillRect(i, 0, 1, 320);
for (let i = 0; i < 320; i += 20) c.fillRect(0, i, 400, 1);
c.fillStyle = "white";
c.font = "bold " + (small ? 36 : 78) + "px system-ui";
c.textAlign = "center";
c.textBaseline = "middle";
c.fillText("Glass", 200, 159);
