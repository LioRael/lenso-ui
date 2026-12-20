"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { StyleXProps } from "./styled.js";

export type Theme = "light" | "dark";
export interface ThemeScopeProps extends StyleXProps<React.ComponentPropsWithRef<"div">> {
  theme?: Theme;
  /** Legacy opacity: 0 is solid; 1 retains the appearance selected by glassTint. Inherited by nested scopes. */
  glassTransparency?: number;
  /** 0 is more clear, 0.5 is the reference recipe, and 1 is more tinted. */
  glassTint?: number;
  /** Disable background bending locally while retaining frost and edge lighting. */
  glassRefraction?: "on" | "off";
  contrast?: "standard" | "increased";
  level?: "base" | "elevated";
  "data-contrast"?: "standard" | "increased";
  "data-level"?: "base" | "elevated";
}

const AppearanceContext = React.createContext<{
  contrast?: "standard" | "increased";
  level?: "base" | "elevated";
}>({});

export function ThemeScope({
  theme,
  glassTransparency,
  glassTint,
  glassRefraction,
  contrast,
  level,
  xstyle,
  style,
  children,
  ref,
  ...props
}: ThemeScopeProps) {
  const inherited = React.useContext(AppearanceContext);
  const appearance = {
    contrast: contrast ?? props["data-contrast"] ?? inherited.contrast,
    level: level ?? props["data-level"] ?? inherited.level,
  };
  const compiled = stylex.props(xstyle);

  return (
    <AppearanceContext value={appearance}>
      <div
        {...props}
        {...compiled}
        data-theme={theme}
        data-contrast={appearance.contrast}
        data-level={appearance.level}
        ref={ref}
        style={mergeThemeStyle(
          {
            ...compiled.style,
            ...(glassRefraction && { "--lenso-glass-refraction-mode": glassRefraction }),
            ...(glassTint === undefined
              ? {}
              : {
                  "--lenso-glass-tint-amount": Number.isFinite(glassTint)
                    ? Math.max(0, Math.min(1, glassTint))
                    : 0.5,
                }),
            ...(glassTransparency === undefined
              ? {}
              : {
                  "--lenso-glass-transparency": Number.isFinite(glassTransparency)
                    ? Math.max(0, Math.min(1, glassTransparency))
                    : 1,
                }),
          } as React.CSSProperties,
          style,
        )}
      >
        {children}
      </div>
    </AppearanceContext>
  );
}

function mergeThemeStyle(
  compiled: React.CSSProperties | undefined,
  style: React.CSSProperties | undefined,
): React.CSSProperties {
  return { ...compiled, ...style };
}
