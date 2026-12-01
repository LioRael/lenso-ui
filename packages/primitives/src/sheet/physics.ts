// Sheet motion parameters adapted from Glisse 1.0.2, MIT, Copyright (c) 2026 Kelvin Zhang.
import type { SheetPhysics } from "@ui-sdk/core/drawer";

// Glisse expresses its unit-mass spring as stiffness and damping. The SDK
// accepts a period in seconds and separate damping ratios for rests and flings.
const frequency = Math.sqrt(380);
const sheetPhysics = Object.freeze({
  response: (2 * Math.PI) / frequency,
  dampingRatio: 39 / (2 * frequency),
  momentumDampingRatio: 31 / (2 * frequency),
  minFlingVelocity: 0.4,
  skipSnapPoints: false,
  rubberBand: 0.55,
  rubberBandDimension: null,
  touchSlop: 4,
  mouseSlop: 4,
  velocityHorizon: 100,
} satisfies Partial<SheetPhysics>);

export function resolveSheetPhysics(overrides?: Partial<SheetPhysics>): Partial<SheetPhysics> {
  return overrides ? { ...sheetPhysics, ...overrides } : sheetPhysics;
}
