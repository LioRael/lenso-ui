import * as stylex from "@stylexjs/stylex";
import { focusRing } from "../../focus-ring.stylex.const.js";
import { tokens } from "../../tokens.stylex.const.js";

export const alertDialogIconStyles = stylex.create({
  default: { backgroundColor: tokens.controlFill, color: tokens.labelPrimary },
  accent: { backgroundColor: tokens.controlTintSubtleFill, color: tokens.tintText },
  success: {
    backgroundColor: tokens.controlStatusSuccessSoftFill,
    color: tokens.statusSuccessText,
  },
  warning: {
    backgroundColor: tokens.controlStatusWarningSoftFill,
    color: tokens.statusWarningText,
  },
  danger: { backgroundColor: tokens.controlStatusErrorSoftFill, color: tokens.statusErrorText },
});

// Sampled Glisse Dialog springs, 520/42 on entry and 900/60 on exit.
const enter =
  "linear(0, 0.079, 0.24, 0.415, 0.571, 0.698, 0.795, 0.865, 0.914, 0.947, 0.968, 0.982, 0.991, 0.995, 0.998, 1, 1)";
const enterFace = "linear(0, 0.038, 0.131, 0.258, 0.4, 0.548, 0.692, 0.828, 0.952, 1)";
const exit = "linear(0, 0.122, 0.337, 0.537, 0.692, 0.801, 0.874, 0.922, 0.952, 0.971, 1)";
const exitFace = "linear(0, 0, 0, 0.229, 0.486, 0.668, 0.791, 0.87, 0.92, 0.952, 1)";

// Alert geometry from current Fill Variable symbols; motion is a Web adaptation.
export const alertDialogStyles = stylex.create({
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: tokens.zIndexOverlay,
    backgroundColor: "rgb(0 0 0 / .23)",
    opacity: { default: 1, ":is([data-starting-style],[data-ending-style])": 0 },
    transitionProperty: "opacity",
    transitionDuration: {
      default: "320ms",
      ":is([data-ending-style])": "200ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: { default: enter, ":is([data-ending-style])": exit },
  },
  undimmed: { backgroundColor: "transparent" },
  viewport: {
    position: "fixed",
    inset: 0,
    zIndex: tokens.zIndexOverlay,
    display: "flex",
    justifyContent: "center",
    alignItems: {
      default: "safe center",
      ':has([data-placement="top"])': "flex-start",
      ':has([data-placement="bottom"])': "safe flex-end",
    },
    padding: 16,
    paddingBottom: "max(16px, env(safe-area-inset-bottom))",
    boxSizing: "border-box",
    overflowY: "auto",
    height: "var(--visual-viewport-height, 100dvh)",
  },
  nativeContent: {
    visibility: {
      default: null,
      ":is([popover]:not(:popover-open),[data-closed]:not([data-ending-style]))": "hidden",
    },
    position: "fixed",
    inset: 16,
    margin: "auto",
    height: "max-content",
    maxWidth: "calc(100% - 32px)",
    maxHeight: "calc(100dvh - 32px)",
    overflow: "visible",
    zIndex: tokens.zIndexOverlay,
    marginBlockStart: { default: "auto", ":is([data-placement='top'])": 0 },
    marginBlockEnd: { default: "auto", ":is([data-placement='bottom'])": 0 },
  },
  popup: {
    borderWidth: 0,
    width: 300,
    maxWidth: "100%",
    flexShrink: 0,
    boxSizing: "border-box",
    borderRadius: 34,
    padding: 0,
    outline: "none",
    color: tokens.labelPrimary,
    fontSize: 17,
    lineHeight: "22px",
    backgroundColor: "transparent",
    transformOrigin: "center",
    transform: {
      default: "scale(1)",
      ":is([data-starting-style],[data-ending-style])": "scale(.92)",
    },
    opacity: { default: 1, ":is([data-starting-style],[data-ending-style])": 0 },
    transitionProperty: "transform, opacity",
    transitionDuration: {
      default: "320ms, 90ms",
      ":is([data-ending-style])": "200ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: {
      default: `${enter}, ${enterFace}`,
      ":is([data-ending-style])": `${exit}, ${exitFace}`,
    },
  },
  scroller: {
    maxHeight: "inherit",
    overflowY: "auto",
    boxSizing: "border-box",
    borderRadius: "inherit",
    padding: 14,
  },
  header: {
    display: "flex",
    flexDirection: "column",
    gap: 10,
    paddingTop: 8,
    paddingInline: 8,
    paddingBottom: 24,
  },
  title: {
    margin: 0,
    fontSize: 17,
    lineHeight: "22px",
    fontWeight: 600,
    color: tokens.labelPrimary,
  },
  description: {
    margin: 0,
    fontSize: 17,
    lineHeight: "22px",
    fontWeight: 400,
    color: tokens.labelPrimary,
  },
  footer: {
    display: "flex",
    gap: 8,
    flexDirection: {
      default: "row",
      ':is([data-layout="stacked"])': "column",
      ':is([data-layout="auto"]):has(> :nth-child(3))': "column",
    },
  },
  body: { paddingInline: 8, paddingBottom: 24, minWidth: 0 },
  fields: { paddingBottom: 19 },
  trigger: {
    cursor: tokens.cursorInteractive,
    outline: "none",
    boxShadow: { default: "none", ":focus-visible": focusRing.outer },
  },
  transparent: { backgroundColor: "transparent" },
  opaque: { backgroundColor: "rgb(0 0 0 / .23)" },
  blur: { backgroundColor: "rgb(0 0 0 / .23)", backdropFilter: "blur(4px)" },
  inside: {},
  xs: { width: 280 },
  sm: { width: 300 },
  md: { width: 300 },
  lg: { width: 512, maxWidth: 512 },
  cover: { width: 480 },
  close: { position: "absolute", top: 12, right: 12 },
  icon: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    width: 40,
    height: 40,
    flexShrink: 0,
  },

  action: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flex: "1 1 0",
    minWidth: 0,
    minHeight: 48,
    boxSizing: "border-box",
    borderWidth: 0,
    borderRadius: 100,
    paddingBlock: 13,
    paddingInline: 16,
    fontFamily: "inherit",
    fontSize: 17,
    fontWeight: 600,
    lineHeight: "22px",
    color: tokens.labelPrimary,
    backgroundColor: {
      default: tokens.fillTertiary,
      "@media (hover: hover)": { ":hover": tokens.fillSecondary },
    },
    cursor: tokens.cursorInteractive,
    outline: "none",
    boxShadow: { default: "none", ":focus-visible": focusRing.outer },
    opacity: { default: 1, ":disabled": 0.4 },
    transform: { default: "scale(1)", ":active:not(:disabled)": "scale(.98)" },
    transitionProperty: "transform, background-color",
    transitionDuration: { default: "160ms", "@media (prefers-reduced-motion: reduce)": "0ms" },
  },
  defaultAction: {
    backgroundColor: {
      default: tokens.tint,
      "@media (hover: hover)": { ":hover": tokens.controlTintHoverFill },
    },
    color: tokens.constantWhite,
  },
  destructive: { color: tokens.systemRed },
});
