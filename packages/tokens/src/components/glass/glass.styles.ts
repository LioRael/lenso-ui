// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Modified: native StyleX composition; caller overrides remain last.
import { optical } from "../../optical.stylex.const.js";
import * as stylex from "@stylexjs/stylex";

export const glassStyles = stylex.create({
  elastic: { scale: "var(--lg-press-scale, 1 1)", translate: "var(--lg-press-translate, 0px 0px)" },
  root: {
    "--lg-material": "apple",
    "--apple-material-profile": "small",
    "--lg-blur": "var(--lenso-glass-small-blur, 3px)",
    "--lg-saturation": "1",
    position: "relative",
    backgroundColor: "transparent",
  },
  optics: {
    isolation: { default: null, ':is([data-copy="image"])': "isolate" },
    color: { default: null, ":is([data-lenso-glass-opaque])": "var(--lenso-label-primary)" },
    backgroundImage:
      "var(--lenso-fusion-rim, var(--lg-rim, none)), var(--lenso-fusion-preference-paint, var(--lenso-glass-preference-paint, none))",
    backgroundSize: "var(--lenso-fusion-rim-size, 100% 100%)",
    backgroundPosition: "var(--lenso-fusion-rim-position, 0 0)",
    backgroundRepeat: "no-repeat",
    backdropFilter: {
      default:
        "blur(var(--lg-blur, 15.3px)) var(--lenso-fusion-filter, var(--lg-filter, saturate(1))) opacity(calc(var(--lenso-glass-face-opacity, 1) * var(--lenso-fusion-opacity, 1)))",
      ':is([data-material-paints], [data-copy]:not([data-copy="rim"]))': "none",
      ':is([data-copy="rim"], [data-lenso-live-glass]:not([data-copy], [data-material-paints]))':
        "blur(var(--lg-blur, 15.3px)) saturate(var(--lg-saturation, 1)) opacity(var(--lenso-glass-face-opacity, 1))",
      ":is([data-lenso-glass-opaque])": "none",
    },
    boxShadow:
      "var(--lenso-fusion-shadow, var(--lg-foreground-shadow, inset 0 0 0 .5px var(--lenso-material-control-edge), 0 1px 3px var(--lenso-material-control-drop)))",
  },
  foreground: {
    "::before": {
      content: '""',
      display: {
        default: "none",
        ":is([data-lenso-glass-foreground-rim]):not([data-lenso-glass-opaque], [data-lenso-glass-fused], [data-material-live-rim])":
          "block",
      },
      position: "absolute",
      inset: -1,
      pointerEvents: "none",
      backgroundImage: "var(--lg-foreground-rim, none)",
      backgroundSize: "100% 100%",
      backgroundRepeat: "no-repeat",
    },
  },
  copyLayer: {
    display: {
      default: null,
      ":has(+ :is([data-lenso-glass-fused], [data-lenso-fusion-moving]))": "none",
    },
    position: "absolute",
    top: 0,
    left: 0,
    margin: 0,
    overflow: "hidden",
    transformOrigin: "0 0",
    pointerEvents: "none",
  },
  // The filtered input stays unpromoted; composite only its unfiltered output shell.
  copyOutput: {
    display: {
      default: null,
      ":has(+ :is([data-lenso-glass-fused], [data-lenso-fusion-moving]))": "none",
    },
    position: "absolute",
    top: 0,
    left: 0,
    margin: 0,
    transformOrigin: "0 0",
    pointerEvents: "none",
    // The overscanned filter input must not enlarge WebKit's document scroll bounds.
    overflow: "clip",
    willChange: "transform",
  },
  // Keep the browser's live backdrop in the middle. Only the displaced perimeter is replayed.
  copyRim: {
    maskRepeat: "no-repeat",
    maskSize: "100% 100%",
    zIndex: -1,
  },
  textureOutput: {
    // WebKit can composite the changing bitmap independently of the live blur and static rim.
    willChange: "transform",
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    borderRadius: "inherit",
    zIndex: -1,
    maskSize: "100% 100%",
  },
  copySurface: { width: "100%", height: "100%" },
  copyViewport: { position: "absolute", overflow: "hidden", contain: "paint" },
  copyFrame: { position: "absolute", top: 0, left: 0, transformOrigin: "0 0" },
  hotspot: {
    "::after": {
      display: { default: null, ":is([data-lenso-glass-opaque])": "none" },
      content: '""',
      position: "absolute",
      inset: 0,
      borderRadius: "inherit",
      pointerEvents: "none",
      backgroundImage: optical.pointerHighlight,
      opacity: { default: 0, ":is([data-lenso-pressed], [data-pressed])": 1 },
      transitionProperty: "opacity",
      transitionTimingFunction: "ease-in-out",
      transitionDuration: { default: "220ms", ":is([data-lenso-pressed], [data-pressed])": "0s" },
    },
  },
});
