// Copyright (c) 2026 Kelvin Zhang. SPDX-License-Identifier: MIT.
// Glisse optical profiles, attached to Lenso's existing control motion.
import { createControlLens } from "../control-lens.js";

export function createLabelRefraction(element: HTMLElement) {
  return createControlLens(element, element, {
    strength: 0.3,
    dispersion: 0.1,
    depth: 2.5,
    dome: 0,
    splay: 1,
    ink: true,
    paintsLight: true,
    pill: true,
  });
}

/** The lifted TabBar lens spreads and softens label ink along a wider rim. */
export function createTabBarRefraction(element: HTMLElement) {
  return createControlLens(element, element, {
    strength: 0.2,
    strengthProperty: "--lg-tab-bend",
    dispersion: 4,
    dispersionProperty: "--lg-tab-dispersion",
    depth: 4,
    dome: 0,
    splay: 1,
    ink: true,
    blur: 3,
    lightLifts: true,
    pill: true,
  });
}
