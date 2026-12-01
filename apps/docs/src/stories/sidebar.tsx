"use client";
import { useState } from "react";
import { Sidebar } from "@lenso/ui";
import { ChevronDown } from "@gravity-ui/icons";
import { sidebarStyles } from "@lenso/tokens/sidebar";
import * as stylex from "@stylexjs/stylex";
const styles = stylex.create({ scrollable: { height: 320 } });
export interface SidebarStoryProps {
  disabled: boolean;
}
export function SidebarStory({ disabled }: SidebarStoryProps) {
  const [selected, setSelected] = useState("library");
  const navigation = (
    <Sidebar aria-label="Library navigation" xstyle={styles.scrollable}>
      <Sidebar.Header>
        <strong>Library</strong>
      </Sidebar.Header>
      <Sidebar.Content>
        <Sidebar.Group aria-label="Collections">
          {["library", "favorites", "recent"].map((value) => (
            <Sidebar.Item
              key={value}
              href={`#${value}`}
              selected={selected === value}
              disabled={disabled}
              onClick={(event) => {
                event.preventDefault();
                setSelected(value);
              }}
            >
              <Sidebar.Text>
                {value[0]?.toUpperCase()}
                {value.slice(1)}
              </Sidebar.Text>
            </Sidebar.Item>
          ))}
        </Sidebar.Group>
        <Sidebar.Disclosure defaultOpen>
          <Sidebar.DisclosureTrigger>
            <Sidebar.Text>Folders</Sidebar.Text>
            <ChevronDown
              aria-hidden="true"
              width={16}
              height={16}
              {...stylex.props(sidebarStyles.disclosureIndicator)}
            />
          </Sidebar.DisclosureTrigger>
          <Sidebar.DisclosurePanel>
            {[
              "Archive",
              "Articles",
              "Books",
              "Clippings",
              "Ideas",
              "Projects",
              "Research",
              "Travel",
            ].map((folder) => (
              <Sidebar.Item
                key={folder}
                href={`#${folder.toLowerCase()}`}
                indent={1}
                selected={selected === folder.toLowerCase()}
                disabled={disabled}
                onClick={(event) => {
                  event.preventDefault();
                  setSelected(folder.toLowerCase());
                }}
              >
                {folder}
              </Sidebar.Item>
            ))}
          </Sidebar.DisclosurePanel>
        </Sidebar.Disclosure>
      </Sidebar.Content>
      <Sidebar.Footer>Personal library</Sidebar.Footer>
    </Sidebar>
  );
  return (
    <Sidebar.Layout label="Library navigation" breakpoint={480} navigation={navigation}>
      <p aria-live="polite">Viewing {selected}</p>
    </Sidebar.Layout>
  );
}
