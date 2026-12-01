# @lenso/primitives

## 0.10.0

### Minor Changes

- 85c4ce2: Adopt Glisse’s bottom-sheet spring and release thresholds across the four framework bindings. Short flicks advance one stop, and the upper edge stretches against the sheet size. Use the native `physics` prop to override individual values. Svelte and Solid now give scrollable content the same default priority as React and Vue.

  Give the centered sheet grabber a 36 × 5px mark and a 116 × 24px hit area. All bindings support a custom accessible name and content for the handle.

- fc7878f: Expose the sheet snap-point presentation tracker through `@lenso/primitives/sheet/core`. React and Vue can now share the same floating-to-attached transition and cleanup behavior.

### Patch Changes

- a3804ec: Share TabBar and pill Toast motion, table windowing and drag and drop, list-data actions, menu preview placement, and icon shapes across framework adapters. React retains its existing component and hook entry points.
- 11d363d: Share table column sizing with Solid, including fixed, percentage, fractional, and bounded column widths.

## 0.9.2

### Patch Changes

- ca216d3: Update UI SDK to beta.8 and restore `exactOptionalPropertyTypes` support for
  `@lenso/primitives`, including its packed declarations. This does not change
  the supported TypeScript settings for the full `@lenso/ui` package.

## 0.7.0

### Minor Changes

- fd07759: Add a TanStack Table-based Data Grid primitive for cell ranges, sorting, selection, and atomic edit events, plus a styled editable grid component.

## 0.6.0

## 0.5.0

## 0.4.0

## 0.3.0

### Minor Changes

- 4328a44: Add an accessible, layout-independent Resize Handle primitive and a Linear-inspired styled adapter.

## 0.2.1

## 0.2.0
