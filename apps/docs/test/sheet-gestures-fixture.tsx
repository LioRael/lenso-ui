import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Sheet, ThemeScope } from "@lenso/ui";

function Example() {
  const [override, setOverride] = useState(false);
  return (
    <ThemeScope>
      <Sheet
        snapPoints={[0.25, 0.5, 0.75, 1]}
        defaultSnapPoint={0.5}
        physics={override ? { minFlingVelocity: 100 } : undefined}
      >
        <Sheet.Trigger render={<Button />}>Open places</Sheet.Trigger>
        <Sheet.Backdrop />
        <Sheet.Content>
          <Sheet.Handle aria-label="Resize places" />
          <Sheet.Header>
            <Sheet.Title>Places</Sheet.Title>
          </Sheet.Header>
          <Sheet.Body>
            <button onClick={() => setOverride(!override)}>
              Fling override {override ? "on" : "off"}
            </button>
            {Array.from({ length: 60 }, (_, index) => (
              <p key={index}>Destination {index + 1}</p>
            ))}
          </Sheet.Body>
          <Sheet.Footer>
            <Sheet.Close>Close places</Sheet.Close>
          </Sheet.Footer>
        </Sheet.Content>
      </Sheet>
    </ThemeScope>
  );
}

export function mount(node: HTMLElement) {
  const root = createRoot(node);
  root.render(<Example />);
  return () => root.unmount();
}
