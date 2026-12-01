import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { ComboBox, Sidebar, ScrollEdge } from "@lenso/ui";
import { DevStyleX } from "../src/components/dev-stylex";
import "../src/styles/global.css";
function Fixture() {
  const scrollRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <DevStyleX />
      {location.search.includes("sidebar") ? (
        <div id="host" style={{ width: "90%" }}>
          <Sidebar.Layout
            label="Library navigation"
            navigation={
              <Sidebar aria-label="Library">
                <Sidebar.Item href="#notes">Notes</Sidebar.Item>
              </Sidebar>
            }
          >
            <input aria-label="Document title" defaultValue="Notes" />
          </Sidebar.Layout>
        </div>
      ) : location.search.includes("edge") ? (
        <div
          id="edge-frame"
          style={{
            position: "relative",
            width: 320,
            height: 150,
            background: "white",
            color: "#161616",
          }}
        >
          <div
            ref={scrollRef}
            style={{ height: "100%", overflowY: "scroll", font: "12px/16px system-ui" }}
          >
            {Array.from({ length: 50 }, (_, i) => (
              <div key={i}>Minimum line height · Illinois 0123456789</div>
            ))}
          </div>
          <ScrollEdge variant="soft" edge="top" scrollRef={scrollRef} style={{ height: 64 }} />
        </div>
      ) : (
        <div style={{ position: "absolute", top: "57vh", left: 24, width: 240 }}>
          <ComboBox presentation="popover">
            <ComboBox.InputGroup>
              <ComboBox.Input aria-label="Find a city" style={{ fontSize: 16 }} />
              <ComboBox.Trigger aria-label="Cities" />
            </ComboBox.InputGroup>
            <ComboBox.Content>
              <ComboBox.List>
                {[
                  "Paris",
                  "London",
                  "Berlin",
                  "Seoul",
                  "Tokyo",
                  "Rome",
                  "Boston",
                  "Denver",
                  "Oslo",
                  "Dublin",
                  "Lisbon",
                  "Madrid",
                ].map((x) => (
                  <ComboBox.Item key={x} value={x}>
                    {x}
                  </ComboBox.Item>
                ))}
              </ComboBox.List>
            </ComboBox.Content>
          </ComboBox>
        </div>
      )}
    </>
  );
}
createRoot(document.querySelector("#fixture")!).render(<Fixture />);
