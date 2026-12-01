import * as stylex from "@stylexjs/stylex";

export const scrollBarStyles = stylex.create({
  body: {
    ":is([data-scroll-bars])": {
      marginBlockStart: "calc(0px - var(--bar-top-inset))",
      marginBlockEnd: "calc(0px - var(--bar-bottom-inset))",
      scrollPaddingBlockStart: "var(--bar-top)",
      scrollPaddingBlockEnd: "var(--bar-bottom)",
      filter: "var(--bar-filter, none)",
      maskImage:
        "linear-gradient(to bottom, rgb(0 0 0 / .4) 0, rgb(0 0 0 / .5) calc(var(--bar-top) * .6), rgb(0 0 0 / .8) calc(var(--bar-top) * .85), black var(--bar-top), black calc(100% - var(--bar-bottom)), rgb(0 0 0 / .8) calc(100% - var(--bar-bottom) * .85), rgb(0 0 0 / .5) calc(100% - var(--bar-bottom) * .6), rgb(0 0 0 / .4) 100%)",
    },
  },
  layer: (share: number, end: number, bottom: boolean) => ({
    position: "absolute",
    inset: 0,
    pointerEvents: "none",
    zIndex: -1,
    opacity: "var(--bar-scroll-progress, 0)",
    backdropFilter: `blur(calc(var(--bar-blur) * ${share}))`,
    maskImage: `linear-gradient(to ${bottom ? "top" : "bottom"}, black ${end - 40}%, transparent ${end}%)`,
  }),
});
