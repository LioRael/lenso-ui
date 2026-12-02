# @lenso/glass

## 0.3.1

### Patch Changes

- 287f6db: Share marked backdrop textures across ordinary WebKit glass surfaces and draw image refraction on high-density displays. The output canvas composites independently during motion, and visible lenses reuse the initial background capture.
- Updated dependencies [287f6db]
  - @lenso/tokens@0.12.1

## 0.3.0

### Minor Changes

- 85c4ce2: GlassMagnifier accepts the Glisse lens controls `--lg-glass-depth` (a fraction of half the short side), `--lg-glass-bend` (signed edge strength), `--lg-glass-dispersion` (0–3), and `--lg-glass-zoom` (magnification from 1×). Use `--lg-blur` for frost and CSS width and height for size.

  Dragging now stops at the resting lens edge. Layouts that relied on dragging half the lens outside its parent should provide extra travel space. Make a draggable magnifier focusable and give it an accessible name for 10px arrow-key movement or 40px with Shift.

- 85c4ce2: Set `glassRefraction="off"` on ThemeScope for frosted surfaces without background bending. Glass and its controls inherit the setting. Nested scopes can enable bending with `glassRefraction="on"`. Existing callers retain their current rendering by default.
- c662474: Expose `bindIndicator`, `bindPress`, and `bindPressHighlight` from `@lenso/glass/motion`. Bind elastic press and press highlights independently; existing press and highlight imports still work.

### Patch Changes

- 85c4ce2: Restore the glass body on Safari when ordinary Glass surfaces sit over unmarked page content.
- 85c4ce2: Keep marked video backdrops in sync across glass surfaces. Visible copies share video frames from the original player, update on paused seeks, and stop sampling when hidden or unmounted.
- 85c4ce2: Ordinary Glass uses 3px frost and a tunable bevel. Safari refracts marked media across the surface and marked DOM along the rim.
- 85c4ce2: Floating glass panels retain their lens shadow through motion and settling. React Menu labels sharpen as the panel opens and fade with its size on return. Standalone circular menu triggers briefly narrow and tilt, with the native backdrop following the same contour. Existing component props continue to work.

  AlertDialog samples separate entry and exit springs. Its text becomes fully opaque within 90ms while the backdrop and panel finish opening.

  React Switch grows from 65% to 100% scale on press and Slider from 60% to 100%. Both cast a soft downward shadow. Their original knob materials paint the edge, with a 1px track overlap to close the pale seam under the lifted thumb. CSS properties tune each track's bend and the thickness of the line seen through Slider.

- 85c4ce2: Fade and progressively blur scrolling Sheet and Sidebar content beneath measured header and footer bars.
- a3804ec: Share TabBar and pill Toast motion, table windowing and drag and drop, list-data actions, menu preview placement, and icon shapes across framework adapters. React retains its existing component and hook entry points.
- 11d363d: Share tab overflow measurement and TabBar scroll tracking with the Solid components.
- 85c4ce2: TabBar has a faster settling spring and its own lifted label lens, tunable with `--lg-tab-bend` and `--lg-tab-dispersion`.
- Updated dependencies [4b5db40]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [85c4ce2]
- Updated dependencies [a3804ec]
- Updated dependencies [85c4ce2]
- Updated dependencies [46e0840]
- Updated dependencies [d000b05]
- Updated dependencies [3d006ac]
  - @lenso/tokens@0.12.0

## 0.2.5

### Patch Changes

- 94b7431: Release host-ref cleanup, resilient spring scheduling, worker-backed light
  contours and bounded backdrop copies. Preserve native focus and interaction
  contracts without changing public APIs or optical formulas.
- @lenso/tokens@0.11.5
