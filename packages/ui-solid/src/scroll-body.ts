import { createComponent, createSignal, createEffect, merge, type ComponentProps } from "solid-js";
import { bindScrollBars } from "@lenso/glass";
import { scrollBarStyles } from "@lenso/tokens/materials";
import { htmlPart } from "./parts.js";
import type { StyleXArgument } from "./styled.js";
export function scrollBodyPart<Tag extends "div" | "nav">(
  tag: Tag,
  slot: string,
  family: "sheet" | "sidebar",
  appearance: StyleXArgument,
) {
  const Part = htmlPart(tag, slot, () => [appearance, scrollBarStyles.body]);
  return (props: ComponentProps<typeof Part>) => {
    const [node, setNode] = createSignal<HTMLElement>();
    createEffect(node, (element) => (element ? bindScrollBars(element, family) : undefined));
    return createComponent(
      Part,
      merge(props, {
        get ref() {
          return [setNode, props.ref];
        },
      }) as ComponentProps<typeof Part>,
    );
  };
}
