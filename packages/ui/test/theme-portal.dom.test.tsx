import { expect, test } from "bun:test";
import { act, createRef, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { ThemeScope } from "../src/utils/theme-scope.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

// Testing the old snapshot helper alone missed the unused body hosts that every
// ThemeScope mounted, even when all overlays rendered in place.
test("nested theme scopes keep overrides local without mirroring styles to body hosts", async () => {
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  const ref = createRef<HTMLDivElement>();
  const render = (dark: boolean) =>
    act(() => {
      root.render(
        <ThemeScope
          theme="light"
          level="elevated"
          contrast="standard"
          dir={dark ? "rtl" : "ltr"}
          style={{ "--consumer-accent": dark ? "#123456" : "#abcdef" } as CSSProperties}
        >
          <ThemeScope
            ref={ref}
            theme={dark ? "dark" : "light"}
            glassTint={dark ? 0.8 : 0.4}
            style={{ "--consumer-content": dark ? '"consumer value"' : undefined } as CSSProperties}
          >
            <span />
          </ThemeScope>
        </ThemeScope>,
      );
    });
  try {
    await render(true);
    const inner = ref.current!;
    const outer = inner.parentElement!;
    expect(document.querySelector('[data-lenso-slot="theme-portal-host"]')).toBeNull();
    expect(inner.dataset["theme"]).toBe("dark");
    expect(inner.dataset["level"]).toBe("elevated");
    expect(inner.dataset["contrast"]).toBe("standard");
    expect(inner.style.getPropertyValue("--consumer-content")).toBe('"consumer value"');
    expect(inner.style.getPropertyValue("--lenso-glass-tint-amount")).toBe("0.8");
    expect(outer.style.getPropertyValue("--consumer-accent")).toBe("#123456");
    await render(false);
    expect(ref.current).toBe(inner);
    expect(outer.dir).toBe("ltr");
    expect(inner.dataset["theme"]).toBe("light");
    expect(inner.style.getPropertyValue("--consumer-content")).toBe("");
    expect(inner.style.getPropertyValue("--lenso-glass-tint-amount")).toBe("0.4");
    expect(outer.style.getPropertyValue("--consumer-accent")).toBe("#abcdef");
    expect(document.querySelector('[data-lenso-slot="theme-portal-host"]')).toBeNull();
  } finally {
    await act(() => root.unmount());
    mount.remove();
  }
  expect(ref.current).toBeNull();
});
