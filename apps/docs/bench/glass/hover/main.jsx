import "@lenso/tokens/theme.css";
import { Glass } from "@lenso/ui";
import { createRoot } from "react-dom/client";
createRoot(document.getElementById("app")).render(
  <main style={{ position: "relative", width: 420, height: 2400 }}>
    <div id="back" style={{ height: 2400, background: "white", paddingTop: 560 }}>
      <a href="#example" className="lettering">
        GLASS <span>COLOR</span>
        <br />
        GLASS COLOR
        <br />
        GLASS COLOR
        <br />
        GLASS COLOR
      </a>
    </div>
    <Glass
      id="lens"
      style={{ position: "fixed", top: 24, left: 40, width: 220, height: 96, borderRadius: 32 }}
    />
  </main>,
);
