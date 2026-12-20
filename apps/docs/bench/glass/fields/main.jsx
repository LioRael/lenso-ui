import "@lenso/tokens/theme.css";
import { Input, TextArea } from "@lenso/ui";
import { createRoot } from "react-dom/client";
import { useState } from "react";
function Fields() {
  const [glass, set] = useState(true);
  const base = { position: "absolute", left: 40, width: 280 };
  return (
    <main style={{ position: "relative", height: 380, width: 360 }}>
      <div
        id="scene"
        style={{
          position: "absolute",
          inset: 0,
          background: "repeating-linear-gradient(90deg,#f53,#26c 34px)",
        }}
      />
      <Input glass={glass} aria-label="Title" style={{ ...base, top: 40 }} />
      <TextArea glass={glass} aria-label="Notes" style={{ ...base, top: 140, height: 128 }} />
      <button style={{ position: "absolute", top: 320 }} onClick={() => set(!glass)}>
        Toggle
      </button>
    </main>
  );
}
createRoot(document.querySelector("#app")).render(<Fields />);
