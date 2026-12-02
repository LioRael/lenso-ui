# @lenso/ui

## 0.12.1

### Patch Changes

- Updated dependencies [287f6db]
  - @lenso/glass@0.3.1
  - @lenso/tokens@0.12.1

## 0.12.0

### Minor Changes

- 85c4ce2: GlassMagnifier accepts the Glisse lens controls `--lg-glass-depth` (a fraction of half the short side), `--lg-glass-bend` (signed edge strength), `--lg-glass-dispersion` (0–3), and `--lg-glass-zoom` (magnification from 1×). Use `--lg-blur` for frost and CSS width and height for size.

  Dragging now stops at the resting lens edge. Layouts that relied on dragging half the lens outside its parent should provide extra travel space. Make a draggable magnifier focusable and give it an accessible name for 10px arrow-key movement or 40px with Shift.

- 85c4ce2: Add a container-responsive Sidebar layout. Keep ComboBox results anchored during filtering and within the visible keyboard viewport. Restore single-level Escape navigation for stacked menus and scale soft scroll-edge blur with scroll distance.
- 85c4ce2: Set `glassRefraction="off"` on ThemeScope for frosted surfaces without background bending. Glass and its controls inherit the setting. Nested scopes can enable bending with `glassRefraction="on"`. Existing callers retain their current rendering by default.
- 46e0840: Update Swipe Actions to use capsule buttons and round the revealed edge of the row. Set `labelPlacement` on actions with an icon to display the label inline, beneath the capsule, or only as its accessible name. Existing calls need no changes.
- d000b05: Add `layout="vertical"` to TabBar for icon-only side navigation with accessible labels and an inset current-page indicator. Vertical groups do not use horizontal scroll minimization.

### Patch Changes

- 4b5db40: Reduce the white brightening layer on light menu panels so backdrop colors show through more clearly.
- 85c4ce2: Anchored React ComboBox results expand from the input and sharpen on entry. An indeterminate ProgressBar sweeps one track length in the reading direction, with value changes settling in 200ms.
- 85c4ce2: Adopt Glisse’s bottom-sheet spring and release thresholds across the four framework bindings. Short flicks advance one stop, and the upper edge stretches against the sheet size. Use the native `physics` prop to override individual values. Svelte and Solid now give scrollable content the same default priority as React and Vue.

  Give the centered sheet grabber a 36 × 5px mark and a 116 × 24px hit area. All bindings support a custom accessible name and content for the handle.

- 85c4ce2: Ordinary Glass uses 3px frost and a tunable bevel. Safari refracts marked media across the surface and marked DOM along the rim.
- 85c4ce2: Floating glass panels retain their lens shadow through motion and settling. React Menu labels sharpen as the panel opens and fade with its size on return. Standalone circular menu triggers briefly narrow and tilt, with the native backdrop following the same contour. Existing component props continue to work.

  AlertDialog samples separate entry and exit springs. Its text becomes fully opaque within 90ms while the backdrop and panel finish opening.

  React Switch grows from 65% to 100% scale on press and Slider from 60% to 100%. Both cast a soft downward shadow. Their original knob materials paint the edge, with a 1px track overlap to close the pale seam under the lifted thumb. CSS properties tune each track's bend and the thickness of the line seen through Slider.

- 85c4ce2: Fade and progressively blur scrolling Sheet and Sidebar content beneath measured header and footer bars.
- a3804ec: Share TabBar and pill Toast motion, table windowing and drag and drop, list-data actions, menu preview placement, and icon shapes across framework adapters. React retains its existing component and hook entry points.
- 11d363d: Share tab overflow measurement and TabBar scroll tracking with the Solid components.
- fc7878f: Expose the sheet snap-point presentation tracker through `@lenso/primitives/sheet/core`. React and Vue can now share the same floating-to-attached transition and cleanup behavior.
- 11d363d: Share table column sizing with Solid, including fixed, percentage, fractional, and bounded column widths.
- 85c4ce2: Restore smooth opening and closing of React Sidebar disclosure panels, including reversals, while keeping each row at its natural height.
- 3d006ac: Enable press lift, vertical drag, and spring settling for the vertical TabBar selection indicator while retaining its resting inset and native link navigation.

  Vertical TabBars now honor `minimized`, `defaultMinimized`, and `autoMinimize`. Scroll minimization remains off unless enabled; consumers that share a controlled state across layouts can pass `false` in vertical mode to keep the rail expanded.

- Updated dependencies [4b5db40]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [a3804ec]
- Updated dependencies [c662474]
- Updated dependencies [11d363d]
- Updated dependencies [fc7878f]
- Updated dependencies [11d363d]
- Updated dependencies [85c4ce2]
- Updated dependencies [46e0840]
- Updated dependencies [85c4ce2]
- Updated dependencies [d000b05]
- Updated dependencies [3d006ac]
  - @lenso/tokens@0.12.0
  - @lenso/glass@0.3.0
  - @lenso/primitives@0.10.0

## 0.11.5

### Patch Changes

- 94b7431: Release host-ref cleanup, resilient spring scheduling, worker-backed light
  contours and bounded backdrop copies. Preserve native focus and interaction
  contracts without changing public APIs or optical formulas.
- ca216d3: Update UI SDK to beta.8 and restore `exactOptionalPropertyTypes` support for
  `@lenso/primitives`, including its packed declarations. This does not change
  the supported TypeScript settings for the full `@lenso/ui` package.
- Updated dependencies [94b7431]
- Updated dependencies [ca216d3]
  - @lenso/glass@0.2.5
  - @lenso/primitives@0.9.2
  - @lenso/tokens@0.11.5
