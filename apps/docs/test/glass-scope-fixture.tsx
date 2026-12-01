import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Glass, Modal, Switch, ThemeScope } from "@lenso/ui";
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
