# @lenso/tokens

## 0.12.1

### Patch Changes

- 287f6db: Share marked backdrop textures across ordinary WebKit glass surfaces and draw image refraction on high-density displays. The output canvas composites independently during motion, and visible lenses reuse the initial background capture.

## 0.12.0

### Minor Changes

- 46e0840: Update Swipe Actions to use capsule buttons and round the revealed edge of the row. Set `labelPlacement` on actions with an icon to display the label inline, beneath the capsule, or only as its accessible name. Existing calls need no changes.
- d000b05: Add `layout="vertical"` to TabBar for icon-only side navigation with accessible labels and an inset current-page indicator. Vertical groups do not use horizontal scroll minimization.

### Patch Changes

- 4b5db40: Reduce the white brightening layer on light menu panels so backdrop colors show through more clearly.
- 85c4ce2: Anchored React ComboBox results expand from the input and sharpen on entry. An indeterminate ProgressBar sweeps one track length in the reading direction, with value changes settling in 200ms.
- 85c4ce2: Restore the glass body on Safari when ordinary Glass surfaces sit over unmarked page content.
- 85c4ce2: Adopt Glisse’s bottom-sheet spring and release thresholds across the four framework bindings. Short flicks advance one stop, and the upper edge stretches against the sheet size. Use the native `physics` prop to override individual values. Svelte and Solid now give scrollable content the same default priority as React and Vue.

  Give the centered sheet grabber a 36 × 5px mark and a 116 × 24px hit area. All bindings support a custom accessible name and content for the handle.

- 85c4ce2: Ordinary Glass uses 3px frost and a tunable bevel. Safari refracts marked media across the surface and marked DOM along the rim.
- 85c4ce2: Floating glass panels retain their lens shadow through motion and settling. React Menu labels sharpen as the panel opens and fade with its size on return. Standalone circular menu triggers briefly narrow and tilt, with the native backdrop following the same contour. Existing component props continue to work.

  AlertDialog samples separate entry and exit springs. Its text becomes fully opaque within 90ms while the backdrop and panel finish opening.

  React Switch grows from 65% to 100% scale on press and Slider from 60% to 100%. Both cast a soft downward shadow. Their original knob materials paint the edge, with a 1px track overlap to close the pale seam under the lifted thumb. CSS properties tune each track's bend and the thickness of the line seen through Slider.

- 85c4ce2: Add a container-responsive Sidebar layout. Keep ComboBox results anchored during filtering and within the visible keyboard viewport. Restore single-level Escape navigation for stacked menus and scale soft scroll-edge blur with scroll distance.
- 85c4ce2: Fade and progressively blur scrolling Sheet and Sidebar content beneath measured header and footer bars.
- a3804ec: Share TabBar and pill Toast motion, table windowing and drag and drop, list-data actions, menu preview placement, and icon shapes across framework adapters. React retains its existing component and hook entry points.
- 85c4ce2: Restore smooth opening and closing of React Sidebar disclosure panels, including reversals, while keeping each row at its natural height.
- 3d006ac: Enable press lift, vertical drag, and spring settling for the vertical TabBar selection indicator while retaining its resting inset and native link navigation.

  Vertical TabBars now honor `minimized`, `defaultMinimized`, and `autoMinimize`. Scroll minimization remains off unless enabled; consumers that share a controlled state across layouts can pass `false` in vertical mode to keep the rail expanded.

## 0.11.5

No changes in this release.
