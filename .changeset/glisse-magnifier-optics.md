---
"@lenso/glass": minor
"@lenso/ui": minor
"@lenso/ui-solid": minor
"@lenso/ui-svelte": minor
"@lenso/ui-vue": minor
---

GlassMagnifier accepts the Glisse lens controls `--lg-glass-depth` (a fraction of half the short side), `--lg-glass-bend` (signed edge strength), `--lg-glass-dispersion` (0–3), and `--lg-glass-zoom` (magnification from 1×). Use `--lg-blur` for frost and CSS width and height for size.

Dragging now stops at the resting lens edge. Layouts that relied on dragging half the lens outside its parent should provide extra travel space. Make a draggable magnifier focusable and give it an accessible name for 10px arrow-key movement or 40px with Shift.
