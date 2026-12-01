import { defineComponent, h, withDirectives, type ObjectDirective } from "vue";
import { bindScrollBars } from "@lenso/glass";
import { scrollBarStyles } from "@lenso/tokens/materials";
import { partAttributes, type HtmlPart, type StyleXArgument } from "./parts.js";
export function scrollBodyPart<Tag extends "div" | "nav">(
  tag: Tag,
  slot: string,
  family: "sheet" | "sidebar",
  appearance: StyleXArgument,
): HtmlPart<Tag> {
  const releases = new WeakMap<HTMLElement, () => void>();
  const directive: ObjectDirective<HTMLElement> = {
    mounted(node) {
      const stop = bindScrollBars(node, family);
      if (stop) releases.set(node, stop);
    },
    beforeUnmount(node) {
      releases.get(node)?.();
      releases.delete(node);
    },
  };
  return defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () =>
        withDirectives(
          h(
            tag,
            partAttributes(slot, [appearance, scrollBarStyles.body], attrs),
            slots["default"]?.(),
          ),
          [[directive]],
        );
    },
  }) as unknown as HtmlPart<Tag>;
}
