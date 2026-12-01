import { useCallback, useState, type Ref } from "react";
import type { ComboboxContentProps } from "@ui-sdk/react/combobox";
import { useBindRef } from "./ref.js";

export function useComboBoxPlacement(
  ref: Ref<HTMLDivElement> | undefined,
  side: ComboboxContentProps["side"],
  padding: number,
) {
  const [openingSide, setOpeningSide] = useState<"top" | "bottom">();
  const bind = useCallback(
    (popup: HTMLDivElement) => {
      const view = popup.ownerDocument.defaultView!;
      const viewport = view.visualViewport;
      let frame = 0;
      const verticalSide = () => {
        if (!popup.hasAttribute("data-open") || popup.dataset["presentation"] !== "popover") return;
        const placed = popup.dataset["side"];
        return placed === "bottom" || placed === "top" ? placed : undefined;
      };
      // SDK supplies the final fixed coordinates. Limit the list to the visible
      // part of that layout viewport when the keyboard or pinch zoom covers it.
      const fit = () => {
        const placed = verticalSide();
        const top = Number.parseFloat(popup.style.top);
        const property = "--lenso-combobox-visible-room";
        if (
          !viewport ||
          !placed ||
          !Number.isFinite(top) ||
          viewport.height >= popup.ownerDocument.documentElement.clientHeight
        ) {
          popup.style.removeProperty(property);
          return;
        }
        const room =
          placed === "bottom"
            ? viewport.offsetTop + viewport.height - top
            : top + popup.offsetHeight - viewport.offsetTop;
        const height = Math.max(0, Math.floor(room - padding)) + "px";
        if (popup.style.getPropertyValue(property) !== height)
          popup.style.setProperty(property, height);
      };
      const reset = () => {
        view.cancelAnimationFrame(frame);
        setOpeningSide(undefined);
        frame = view.requestAnimationFrame(() => {
          if (side === undefined) setOpeningSide(verticalSide());
          fit();
        });
      };
      const presence = new MutationObserver(reset);
      presence.observe(popup, {
        attributes: true,
        attributeFilter: ["data-open", "data-presentation"],
      });
      const placement = new MutationObserver(fit);
      placement.observe(popup, { attributes: true, attributeFilter: ["data-side", "style"] });
      view.addEventListener("resize", reset);
      viewport?.addEventListener("resize", reset);
      viewport?.addEventListener("scroll", fit);
      reset();
      return () => {
        presence.disconnect();
        placement.disconnect();
        view.removeEventListener("resize", reset);
        viewport?.removeEventListener("resize", reset);
        viewport?.removeEventListener("scroll", fit);
        view.cancelAnimationFrame(frame);
        popup.style.removeProperty("--lenso-combobox-visible-room");
        setOpeningSide(undefined);
      };
    },
    [side, padding],
  );
  return [useBindRef(ref, bind), side ?? openingSide] as const;
}
