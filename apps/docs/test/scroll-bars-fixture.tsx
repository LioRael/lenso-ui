import { createRoot } from "react-dom/client";
import { Sheet, Sidebar } from "@lenso/ui";
import { DevStyleX } from "../src/components/dev-stylex";
import "../src/styles/global.css";

const query = new URLSearchParams(location.search);
const entries = Array.from(
  { length: query.has("short") ? 1 : 48 },
  (_, i) => "Field note " + String(i + 1).padStart(2, "0"),
);
function Collection() {
  return (
    <Sidebar
      aria-label="Collection"
      style={
        query.has("layout") ? undefined : { width: "100%", height: "min(62dvh, 460px)", padding: 0 }
      }
    >
      <Sidebar.Header>
        <strong>Field notes</strong>
      </Sidebar.Header>
      <Sidebar.Content>
        {entries.map((item) => (
          <Sidebar.Item key={item} href={"#" + item}>
            {item}
          </Sidebar.Item>
        ))}
      </Sidebar.Content>
      <Sidebar.Footer>Library collection</Sidebar.Footer>
    </Sidebar>
  );
}
function Notes() {
  return (
    <Sheet.Root snapPoints={[1]} defaultOpen>
      <Sheet.Content aria-label="Field notes">
        <Sheet.Handle />
        <Sheet.Header>
          <Sheet.Title>Field notes</Sheet.Title>
          <Sheet.Close />
        </Sheet.Header>
        <Sheet.Body>
          {entries.map((item) => (
            <p key={item} style={{ font: "16px/24px system-ui", margin: "0 0 12px" }}>
              {item}
              <br />
              <small>Distance · 4.2 km</small>
            </p>
          ))}
        </Sheet.Body>
        <Sheet.Footer>Library collection</Sheet.Footer>
      </Sheet.Content>
    </Sheet.Root>
  );
}
export function mount(container: HTMLElement) {
  createRoot(container).render(
    <>
      <DevStyleX />
      {query.has("layout") ? (
        <Sidebar.Layout label="Open collection" navigation={<Collection />}>
          <p>Notebook</p>
        </Sidebar.Layout>
      ) : query.has("sidebar") ? (
        <Collection />
      ) : (
        <Notes />
      )}
    </>,
  );
}
