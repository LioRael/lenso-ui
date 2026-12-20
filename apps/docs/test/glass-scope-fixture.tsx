import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Glass, GlassButton, GlassContainer, Modal, Switch, ThemeScope } from "@lenso/ui";
import { AnimalPicker } from "../src/demos/en/combo-box/shared";

function Fixture() {
  const [enabled, setEnabled] = useState(false);
  return (
    <ThemeScope glassRefraction={enabled ? "on" : "off"}>
      <Button onClick={() => setEnabled(!enabled)}>Change scope</Button>
      <Glass data-testid="outer-glass" style={{ width: 100, height: 80, borderRadius: 20 }} />
      <ThemeScope glassRefraction="on">
        <div style={{ position: "relative", width: 120 }}>
          <div data-testid="backdrop-scene" style={{ position: "absolute", inset: 0 }}>
            Glass 01234
          </div>
          <Glass data-testid="inner-glass" style={{ width: 100, height: 80, borderRadius: 20 }} />
        </div>
      </ThemeScope>
      <Switch aria-label="Playback">
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch>
      <Modal>
        <Modal.Trigger render={<Button />}>Choose animal</Modal.Trigger>
        <Modal.Content>
          <Modal.Title>Animal settings</Modal.Title>
          <Modal.Body>
            <AnimalPicker />
          </Modal.Body>
        </Modal.Content>
      </Modal>
    </ThemeScope>
  );
}
export function mount(element: HTMLElement) {
  const root = createRoot(element);
  root.render(<Fixture />);
  return () => root.unmount();
}

export function mountScene(element: HTMLElement, poll = false) {
  const root = createRoot(element);
  root.render(
    <ThemeScope glassRefraction="on">
      <div style={{ position: "relative", width: 600, height: 200 }}>
        <canvas
          data-testid="scene"
          data-lenso-backdrop={poll ? "" : "frames"}
          width={1200}
          height={400}
          style={{ position: "absolute", inset: 0, width: 600, height: 200 }}
        />
        {[0, 1].map((i) => (
          <Glass
            key={i}
            data-lenso-layer={i}
            data-testid={"layer-" + i}
            style={{
              position: "absolute",
              left: 40 + i * 350,
              top: 50,
              width: 140,
              height: 60,
              borderRadius: 30,
            }}
          />
        ))}
      </div>
    </ThemeScope>,
  );
  return () => root.unmount();
}

export function mountGrid(host: HTMLElement, dense = false) {
  const root = createRoot(host);
  root.render(
    <ThemeScope glassRefraction="on">
      <div style={{ position: "relative", width: 600, height: 360 }}>
        <canvas
          data-lenso-backdrop="frames"
          width={1200}
          height={720}
          style={{ width: 600, height: 360 }}
        />
        <div data-testid="grid" style={{ position: "absolute", inset: 0, overflow: "auto" }}>
          {Array.from({ length: dense ? 72 : 16 }, (_, i) => (
            <Glass
              key={i}
              render={<button type="button" aria-label={`Item ${i}`} />}
              onClick={(event) => {
                event.currentTarget.dataset["clicked"] = "yes";
              }}
              data-testid={`cell-${i}`}
              style={{
                position: "absolute",
                left: dense ? 6 + (i % 8) * 75 : 10 + (i % 4) * 146,
                top: dense ? 4 + Math.floor(i / 8) * 40 : 10 + Math.floor(i / 4) * 86,
                width: dense ? 64 : 124,
                height: dense ? 32 : 60,
                borderRadius: dense ? 12 : 22,
                border: "none",
                padding: 0,
                appearance: "none",
                overflow: "visible",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <svg aria-hidden="true" width="16" height="16">
                <circle cx="8" cy="8" r="5" />
              </svg>
              {!dense && <span>Item {i}</span>}
            </Glass>
          ))}
        </div>
      </div>
    </ThemeScope>,
  );
  return () => root.unmount();
}

// Use the public entry so the producer and the dynamically loaded lens renderer
// must resolve to the same scene registry in the consumer build.
export { createGlassScene, prewarmGlass } from "@lenso/glass";

export function mountAutomatic(host: HTMLElement) {
  const root = createRoot(host);
  root.render(
    <div
      data-testid="background"
      style={{ position: "relative", width: 600, height: 240, backgroundColor: "red" }}
    >
      <Glass
        data-testid="lens"
        style={{
          position: "absolute",
          left: 64,
          top: 80,
          width: 128,
          height: 60,
          borderRadius: 30,
        }}
      />
      <GlassButton style={{ position: "absolute", left: 320, top: 80 }}>Continue</GlassButton>
    </div>,
  );
  return () => root.unmount();
}

export function mountLargeUnion(host: HTMLElement) {
  const root = createRoot(host);
  const paint = (count: number) =>
    root.render(
      <ThemeScope glassRefraction="on">
        <div
          data-testid="large-union"
          style={{ position: "relative", padding: 30, width: 450, height: 270, background: "red" }}
        >
          <GlassContainer spacing={18} style={{ position: "relative", width: 366, height: 216 }}>
            {Array.from({ length: count }, (_, i) => (
              <GlassContainer.Item
                key={i}
                style={{
                  position: "absolute",
                  left: (i % 6) * 60,
                  top: Math.floor(i / 6) * 54,
                  width: 56,
                  height: 50,
                  borderRadius:
                    i % 3 === 1
                      ? "65% 20% 15% 30% / 30% 40% 10% 20%"
                      : i % 2
                        ? "18px 6px 12px 9px"
                        : "25px",
                }}
              />
            ))}
          </GlassContainer>
        </div>
      </ThemeScope>,
    );
  paint(16);
  return { paint, stop: () => root.unmount() };
}
