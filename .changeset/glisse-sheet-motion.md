---
"@lenso/primitives": minor
"@lenso/tokens": patch
"@lenso/ui": patch
"@lenso/ui-svelte": patch
"@lenso/ui-vue": patch
"@lenso/ui-solid": patch
---

Adopt Glisse’s bottom-sheet spring and release thresholds across the four framework bindings. Short flicks advance one stop, and the upper edge stretches against the sheet size. Use the native `physics` prop to override individual values. Svelte and Solid now give scrollable content the same default priority as React and Vue.

Give the centered sheet grabber a 36 × 5px mark and a 116 × 24px hit area. All bindings support a custom accessible name and content for the handle.
