# Glass

`Glass` is a presentation-only native div composed with UI SDK `renderElement`.
It fits the glass optical model to its actual geometry. Native
`render`, ref cleanup, runtime `style` and caller-last `xstyle` remain available.
It does not supply activation, selection, roles or keyboard behavior.

`elastic` (default false) adds pointer-driven enlargement and spring return
without adding activation semantics. Inside `GlassContainer`, rendered geometry
including this deformation participates in the shared fusion surface. Use
`GlassContainer.Item` with `render` to keep a custom control's native element.

Chromium can filter the live backdrop. For video, mark the `<video>` or its
containing sibling with `data-lenso-backdrop`. Where the browser uses a copy,
visible lenses share the original player's video frames. Playback, sound,
controls and seeking belong to that player. A paused seek refreshes the glass.
WebKit uses native blur and rim on ordinary glass over other content. The
magnifier can also refract a marked image or DOM scene through a copy.

Set dimensions and radius with StyleX. Place a semantic control inside when the
surface needs an action; do not add click handlers to a presentation div.

Use `GlassMagnifier` for the 210×150 magnifier preset. It accepts
`draggable` and `animated`, both enabled by default. Dragging now keeps
the resting lens inside its parent. For keyboard movement, supply a name
and `tabIndex={0}`. Arrow keys move by 10 CSS pixels or 40 with Shift.
Nested controls retain their own keyboard and pointer interaction.

Tune the magnifier with CSS width and height, `--lg-glass-depth` (0–1 of
half the shorter side), signed `--lg-glass-bend` (0 straightens the rim),
`--lg-glass-dispersion` (0–3), `--lg-glass-zoom` (1 or greater), and
`--lg-blur` (CSS pixels). The Glass Lab demonstrates these controls.

Place `glassRefraction="off"` on a `ThemeScope` to keep frosted glass, tint,
edge light and press feedback while disabling background displacement. A nested
scope can opt back in with `glassRefraction="on"`. The equivalent inherited
CSS setting is `--lenso-glass-refraction-mode: off`. The system transparency
and contrast preferences still take precedence. For an explicit portal target
outside the scope, set the same preference on the target.
