---
"@lenso/glass": patch
"@lenso/tokens": patch
"@lenso/ui": patch
---

Floating glass panels retain their lens shadow through motion and settling. React Menu labels sharpen as the panel opens and fade with its size on return. Standalone circular menu triggers briefly narrow and tilt, with the native backdrop following the same contour. Existing component props continue to work.

AlertDialog samples separate entry and exit springs. Its text becomes fully opaque within 90ms while the backdrop and panel finish opening.

React Switch grows from 65% to 100% scale on press and Slider from 60% to 100%. Both cast a soft downward shadow. Their original knob materials paint the edge, with a 1px track overlap to close the pale seam under the lifted thumb. CSS properties tune each track's bend and the thickness of the line seen through Slider.
