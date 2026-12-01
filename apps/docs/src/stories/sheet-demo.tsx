"use client";

import { useState } from "react";
import { createDrawerController } from "@ui-sdk/core/drawer";
import { Button, GlassButton, Sheet } from "@lenso/ui";
import { IconChevronDown, IconChevronUp } from "@lenso/ui/icons";
import { useStoryLocale } from "./story-context";

export function SheetStory({
  detent = "medium",
  dim = true,
  grabber = true,
  threeStage = true,
}: {
  detent?: "small" | "medium" | "large";
  dim?: boolean;
  grabber?: boolean;
  threeStage?: boolean;
}) {
  return (
    <SheetExample
      key={`${detent}-${threeStage}`}
      detent={detent}
      dim={dim}
      grabber={grabber}
      threeStage={threeStage}
    />
  );
}

function SheetExample({
  detent,
  dim,
  grabber,
  threeStage,
}: {
  detent: "small" | "medium" | "large";
  dim: boolean;
  grabber: boolean;
  threeStage: boolean;
}) {
  const [snapPoint, setSnapPoint] = useState<React.ComponentProps<typeof Sheet>["snapPoint"]>(
    detent === "large" ? 1 : detent === "small" && threeStage ? 0.25 : 0.525,
  );
  const [controller] = useState(() => createDrawerController());
  const cn = useStoryLocale() === "cn";
  const expanded = snapPoint === 1;
  const expandLabel = cn ? "展开面板" : "Expand sheet";
  const collapseLabel = cn ? "收起面板" : "Collapse sheet";
  return (
    <Sheet
      dim={dim}
      snapPoints={threeStage ? [0.25, 0.525, 1] : undefined}
      edgeAttachedSnapPoints={threeStage ? [0.25, 1] : undefined}
      controller={controller}
      defaultSnapPoint={detent === "large" ? 1 : detent === "small" && threeStage ? 0.25 : 0.525}
      onSnapPointChange={setSnapPoint}
    >
      <Sheet.Trigger render={<Button />}>{cn ? "打开面板" : "Open sheet"}</Sheet.Trigger>
      <Sheet.Backdrop />
      <Sheet.Content>
        {grabber && <Sheet.Handle aria-label={cn ? "调整面板高度" : "Resize sheet"} />}
        <Sheet.Header>
          <Sheet.Close aria-label={cn ? "关闭" : "Close"} />
          <Sheet.Title>{cn ? "详情" : "Details"}</Sheet.Title>
          <GlassButton
            isIconOnly
            variant="prominent"
            style={{ width: 44, height: 44 }}
            aria-label={expanded ? collapseLabel : expandLabel}
            icon={expanded ? <IconChevronDown /> : <IconChevronUp />}
            onClick={() =>
              controller.setSnapPoint(
                threeStage
                  ? snapPoint === 0.25
                    ? 0.525
                    : expanded
                      ? 0.25
                      : 1
                  : expanded
                    ? 0.525
                    : 1,
              )
            }
          />
        </Sheet.Header>
        <Sheet.Body>
          <Sheet.Description>
            {cn
              ? "拖动顶部调整高度。轻甩一下可以切换一档，也可以聚焦把手后按上下方向键。"
              : "Drag the header to adjust the height. Flick to move one stop, or focus the handle and use the arrow keys."}
          </Sheet.Description>
        </Sheet.Body>
      </Sheet.Content>
    </Sheet>
  );
}
