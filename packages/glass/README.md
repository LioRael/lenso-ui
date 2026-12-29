# @lenso/glass

Shared glass rendering and motion, extracted from Lenso UI. This workspace package
is not yet published. `@lenso/ui` uses it as a dependency; existing UI imports and
component props are unchanged.

| Entry                 | Responsibility                                                   |
| --------------------- | ---------------------------------------------------------------- |
| `@lenso/glass`        | DOM optics, optional map prewarming and material backdrop paints |
| `@lenso/glass/motion` | Analytic springs, elastic press, drag and velocity deformation   |
| `@lenso/glass/react`  | Optional React refs binding the same runtime                     |

The core and motion entries do not import React, React DOM or UI SDK. Importing
them is safe during server rendering; attaching optics and running motion require
a browser. React 19.2–19.x is an optional peer for the React entry.

Material recipes and themes remain in `@lenso/tokens`. Load
`@lenso/tokens/styles.css` in the rendering document and compile the tokens
declaration modules in the official StyleX build. This package adds no independent
theme, stylesheet or component interaction system. Native control behavior,
keyboard handling, focus and portals belong to the consuming component.

## DOM lifecycle

```ts
import { attachGlass, prewarmGlass } from "@lenso/glass";

// `surface` is mounted, sized and styled with the desired glass recipe.
const pending = new AbortController();
const prepared = prewarmGlass(surface, { signal: pending.signal });

// Activation need not await prewarming. Both calls use the same bounded cache.
const detach = attachGlass(surface, { profileKey: "glass-small" });

// On disposal:
pending.abort();
detach();
await prepared;
```

`attachGlass(element, options?)` returns a cleanup function. Options are
`selection`, `profileKey`, `sourceAnchor`, `liveBackdrop` and `liveGeometry`.
These select the existing Lenso optical path; sizing and optical coefficients
come from computed theme/StyleX properties. Use one attachment per element.
`attachContentRefraction(element)` handles a transparent foreground lens.
`paintMaterialBackdrop(element, liquid?)` attaches backdrop paints without
requiring refraction.

Initial optical-map preparation waits until an attached surface approaches the
viewport, so mounting offscreen examples does not interrupt another control.
After that first preparation, the existing resize and theme lifecycle continues.
Use `prewarmGlass` when the caller knows a surface will be shown soon; explicit
prewarming also works outside the viewport.

Moving fusion planes share one module worker for optical-field preparation.
Each plane keeps one calculation in flight and coalesces waiting geometry to
its newest state. The live contour and decoded-field publication remain on the
rendering thread. Worker and synchronous paths use the same material equations
and optical resolution; unavailable or blocked workers retain the synchronous
path. The last active plane releases the worker. Consumer bundlers must retain
the packaged root `fusion-worker.js` entry referenced by the shared runtime's
standard `new Worker(new URL(..., import.meta.url))` expression. No component
prop or application setup changes are required with the supported Vite pipeline.

Worker WebGL 2 prepares displacement at the same optical density. It shares
the scene renderer's geometry for grouped transitions, asymmetric and elliptical
corners, and groups larger than 16 members. Pixels near quantization boundaries are recalculated with
the original double-precision sampler before lossless PNG encoding. Unsupported
materials, oversized textures, unavailable WebGL and lost contexts retain the CPU
field path. Detached transient filter graphs are reused within an eight-graph,
4 MiB budget, after their previous owner releases them. Generated optical SVG
resources do not invalidate unrelated backdrop consumers.

### Local control lenses

`createControlLens(glass, content, options, replaces?)` refracts a control's own
labels or track. Call `setActive(true)` while held, `update(amount)` after its
existing motion paints, `refit()` after layout changes, and `destroy()` on
disposal. `amount` is clamped to 0–1. Optional replacement elements are masked
only beneath active lenses, and their original inline masks are restored on
release. Multiple range thumbs share the same content filter.

This path adapts Glisse 0.5.0's
[local lens implementation at 46be5ba](https://github.com/0kzh/glisse/blob/46be5ba07b60eb507e887ff338ded7840576a79f/src/internal/lens.ts):
independent grayscale displacement axes, bounding-box filter coordinates for
WebKit, and separate color coverage for text. Lenso bounds the map cache to 32
entries and 8 MiB, keeps the existing control material and motion, and suspends
refraction for forced colors and reduced transparency. The filter should cover
small control content; this is not a full-page capture backend.

`prewarmGlass(element, { selection?, signal? })` prepares optical maps during
idle time and returns whether preparation completed while the element was still
connected and the request was not aborted. It does not change the element's
styles or hold a live filter. The existing cache retains at most 32 unused lenses
and 16 MiB of estimated encoded/decoded map storage. This retains a typical main
menu and submenu together through dismissal. Different geometry, theme,
optical parameters or pixel density require their own maps.

The element needs measurable layout; `display: none` and detached elements return
`false`. Cancellation skips queued work and releases an encode already in flight
when it completes. Prewarming does **not** prepare a background capture, GPU upload
or shader pipeline, and is not proof that a frame has appeared on screen. Do not
await it in the menu's activation path.

## Non-React fusion ownership

`@lenso/glass/fusion` exports `attachFusion`, the `FusionGroup` type,
`glassIsOpaque`, `observeGlassPreferences` and `bindPressHighlight` without a
React runtime. A renderer owns its container/surface nodes and its mutable member
set. Call `attachFusion(root, surface, group, spacing)` only while the container
is enabled and transparent, call `group.update()` when membership changes, and
release the returned cleanup before removing or rebinding member optics.
Preference and press-light subscriptions return their own cleanup functions.
This entry supplies rendering mechanics; the consuming renderer owns native
interaction, layout, member registration and lifecycle ordering.

The module-worker URL lives in a shared root chunk; keep the packaged root
`fusion-worker.js` and its imports together. The legacy React worker entry is
also shipped. Bundlers may rewrite these into their own worker assets. The Exact
adapter verifies relative worker URLs after staging into a nested consumer path.

## React binding

```tsx
import * as stylex from "@stylexjs/stylex";
import { glassStyles } from "@lenso/tokens/glass";
import { useGlassRef } from "@lenso/glass/react";

const styles = stylex.create({
  geometry: { width: 240, height: 120, borderRadius: 24 },
});

function Lens() {
  const ref = useGlassRef<HTMLDivElement>(undefined, true);
  return <div ref={ref} {...stylex.props(glassStyles.root, glassStyles.optics, styles.geometry)} />;
}
```

`useGlassRef(ref, enabled, selection?, profileKey?, sourceAnchor?, liveBackdrop?, liveGeometry?)`
preserves forwarded ref cleanup. `useContentRefractionRef(enabled)` binds a
foreground lens. `useElasticRef(ref, options?)` adds press feedback independently
of optics, with `enabled`, `shouldStart` and `propertyPrefix` options. These hooks
do not implement accessible controls; use `@lenso/ui` for those contracts.

## Motion and browser scope

`GlassProvider` in `@lenso/ui` owns the app's glass appearance preference.
`useGlassPreferences()` exposes `tint` and `setTint`. The range is 0 (more clear),
0.5 (the unchanged reference recipe), and 1 (more tinted, still glass).
`ThemeScope glassTint` overrides the inherited value for one subtree and its portals.
The numeric CSS property is `--lenso-glass-tint-amount`. Text and rims stay opaque.
The clear half fades the sampled face; the tinted half adds a neutral wash using
light/dark endpoint colors adapted from Glisse's iOS 27 branch. This Web transfer
curve is not a recovered Apple shader or native slider calibration.

Reduced transparency, increased contrast and forced colors take priority and
release refraction resources until the preference is restored. The legacy
`glassTransparency` / `--lenso-glass-transparency` API retains its distinct range:
0 is opaque and 1 is the selected recipe. Prefer `glassTint` for new appearance controls.

`createSpring(value, stiffness, damping, paint)` returns `paint`, `set`, `tune`
and `stop`. Springs share one animation-frame chain, can retarget without losing
velocity, and settle without continuing to schedule frames. Instant updates,
hidden documents and reduced motion use the existing immediate-set behavior.
Stopping the last spring or setting it immediately cancels its pending frame;
retargeting springs from paint callbacks still shares one frame chain.
The advanceSpring(state, seconds) primitive exposes the same analytical solver
for sampled trajectories. It advances value and velocity without scheduling a
frame or painting; existing spring callers need no changes.
`bindPress(element, options?)` adds elastic deformation. `bindPressHighlight(element)`
adds pointer and keyboard light, including on controls that stay stationary.
Both are available from `@lenso/glass/motion`, can be bound independently, and
return separate cleanup functions. Neither handles activation or focus.
Existing `press(...)` and `trackPressHighlight(element)` imports still work.

`glassMotion` and `createVelocityDeformation` retain their motion models and
cleanup. Drag presentation still has its own frame loop.
`bindIndicator(element, options)` shares lift and velocity stretch across Switch,
Slider, Tabs and TabBar. Call `move(pixels)` and `lift(held)` from the control's
own position and gesture handling. Tabs and TabBar read `lift` and `stretch`
in `onPaint` to draw their lens geometry. With a `property` prefix, the behavior
also writes the knob's `-lift-x`, `-lift-y` and `-face` CSS variables and removes
them on `destroy()`. A `scale: [rest, held]` pair sets the uniform knob scale
before velocity stretch. Selection, input handling and optics stay with the control.

React Switch and Slider keep a 5% white face over the track lens while held.
Their original track extends 1px beneath the rim so the two antialiased edges
meet cleanly while the thumb moves.
Set `--lg-switch-bend` (default 0.45) or `--lg-slider-bend` (default 0.75)
on the control to tune its displacement. On Slider, `--lg-slider-line`
sets the thickness of the track seen through the fully raised thumb (default
8px) in either orientation.

TabBar uses a separate lifted label lens with 4px optical depth and 3px rim
softening. Set `--lg-tab-bend` (default 0.2) and `--lg-tab-dispersion`
(default 4) on the group to tune it. Its position and width springs use
stiffness 1024 and damping 58.9 on release. Segmented controls use their own
narrower lens.

### Shared backdrop scenes

Existing controls such as `Glass` and `GlassButton` use shared scenes by
default. No provider, marker or `createGlassScene` call is needed. Glass keeps
labels and input in the DOM and samples the local background behind each
control. A single canvas, video, image or CSS layer can share a texture and
frame clock across controls. Automatically discovered images, canvases
and videos can have transparent pixels. Glass composites them with the
local background, including underlying ancestor paint, before refraction.
Lenses with the same single media layer and background share this render.
An unmarked canvas can become transparent on any frame, so this may cost
an additional draw even while it is opaque. Interleaved content is painted in a separate
texture per lens so controls at different depths see their own background.

A lens can extend outside the viewport or an overflow clip. Source
coverage is checked against the visible portion. The full lens still
determines the optical center, corner radii and sampling resolution.
At a rounded card's edge, the compositor includes the background visible
through its corners. Percentage and elliptical radii follow the card's
dimensions, including CSS scaling when adjacent corners overlap.
The browser applies opacity, filters, clipping, masks and blending on a
containing card to the completed group. The scene samples the card before
these effects and includes its backdrop filter in the input to the glass.
A containing card can translate, scale, rotate, mirror or skew in 2D.
Pixel stops stay in layout coordinates. The lens maps its samples and
refraction offsets into the same screen coordinates as the painted layers.
For a tilted card with a recoverable 3D projection, Glass uses its local
plane for the background and the lenses. This also works with nested
perspective cameras. The browser projects the finished card. When the
lens tilts independently, each refracted ray maps through the lens and
back into the background plane. Damage tracking includes the enlarged
sampling area near the camera. If a lens crosses the camera plane, the
painter clips its projected outline to the viewport before looking for
background layers. The visible side can still refract when the center is
behind the eye. Edge-on planes and inconsistent measured corners can
prevent reconstruction. In WebKit, the browser can composite a 3D element
that crosses the camera plane at a different position from its CSS
projection, even for an ordinary solid rectangle. Glass follows the
element’s transform and leaves its final placement to the browser.

For example, both controls use the same gradient without renderer setup.

```tsx
<div style={{ background: "linear-gradient(to right, red, blue)", padding: 60 }}>
  <GlassButton>Back</GlassButton>
  <GlassButton>Next</GlassButton>
</div>
```

The local painter supports text positioned by browser layout, nested boxes,
scroll clips, elliptical corners, gradients, CSS images, background blending
and embedded media. Text-clipped backgrounds can fill ordinary text, inline
descendants and generated labels with colors, gradients or readable images.
Clipping is applied per background layer before blending. Wrapped inline
elements use browser line or column rectangles. With `box-decoration-break:
slice`, a single continuous background is split across the fragments. With
`clone`, each fragment has its own background and borders. For lines on a
perspective plane the painter recovers individual fragment dimensions from
their projected bounds. Diagonal rotations can make the dimensions ambiguous,
so the painter estimates line thickness using font metrics, padding and
borders. When a line crosses the camera plane, Glass uses the projected
corner positions and font metrics to reconstruct the line. It keeps the
length of hidden lines for continuous gradients and clips pixels behind
the camera. WebKit can display some of those pixels in native paint.
Ambiguous bounds and independently positioned content can still differ.
For long DOM text, Glass divides browser ranges at grapheme boundaries and
skips fragments outside the capture and its ink margin. The 32,768 UTF-16
code unit budget per text node applies to retained fragments, including
nearby text needed for shadows. A very dense visible region can still
exceed that budget.
Text runs support up to 32 stacked shadows, transparent fills and text
strokes in either paint order. Offsets follow the text's transform. Shadow
blur and stroke edges can differ from browser rasterization.
Underline, overline and line-through follow browser line fragments across
spaces, wraps and inline descendants. Generated labels and form values
use measured advances. Solid, double, dotted, dashed and wavy lines use
the decoration color and thickness. Font-specific offsets and wave shapes
are approximate. Decorations cast text shadows but do not yet skip descenders.
Vertical DOM text uses browser range geometry for
columns, upright graphemes, sideways runs and combined horizontal text.
Generated labels and form values use measured content to lay out vertical
columns, including scrolled textareas. Long textareas retain visible rows
or columns and a margin for text effects. Measuring soft wraps before the
viewport can still take time. At the end of a horizontal textarea, the
last wrapped rows follow the native scroll limit. Single long unwrapped
left-to-right values use the native horizontal scroll range to compensate
for accumulated differences in glyph advances. Range and progress tracks follow
writing mode and direction. Mixed orientation, vertical punctuation and
native control interiors are approximate.
Borders can be solid, dotted, dashed, double, inset,
outset, groove or ridge, with independent widths and colors per side.
Border images use nine slices from a gradient or canvas-readable URL.
They support center fill, outsets and stretch, repeat, round or space tiling.
A single border image can draw up to 4,096 tiles. Large gradient images
are downsampled to at most 4,096 pixels per axis and about four megapixels.
Dash spacing around curves and relief shading approximate browser paint.
Each background layer can use `scroll`, `fixed` or `local` attachment. Fixed
layers follow the viewport unless a transform changes their reference frame.
Local layers follow the scrollable content. A marker outside an opaque panel
cannot override that panel's own background when they overlap. Linear, radial and
conic gradients can repeat, including inside masks. The painter handles
transition hints, offset tiles, `space` and `round` repeats and separate border, padding and content
clips per layer. Dense grids reuse a rasterized tile. It paints stacked outer
and inset shadows, including spread and shadows cast into a lens from a
neighboring box. Basic SVG paths draw directly. The painter follows CSS shape
geometry, normalized and percentage dash lengths, non-scaling strokes and
stroke order. Charts retain group transforms and the outer SVG's rotation
when a stylesheet or animation changes their placement. SVGs with gradients, clips,
text and local references use the browser's SVG image decoder. Shared symbols
and paint servers can live elsewhere in the same document or shadow tree.
HTML layers with `clip-path: url(#id)` use the same decoder to clip the group,
including its children, in local or object bounding box coordinates.
Local SVG masks in `mask-image` use the mask's own region and honor its
`mask-type` or the layer's explicit alpha or luminance mode. Changes
to referenced definitions outside the sampled stack refresh stationary lenses.
Only referenced definitions are copied. SVG `image` and `feImage` elements
can use embedded bitmaps, blob URLs and readable image files. The decoder
caches a static copy of external images and can reduce bitmap resolution
to fit the serialized SVG budget while preserving laid-out image bounds.
For inline SVG charts, Glass paints HTML inside a `foreignObject` with the
same DOM painter as the rest of the page. The result occupies the element's
viewport in SVG paint order, including group transforms and clipping.
The embedded bitmap is limited to that viewport and the SVG payload budget.
Glass samples SVG timeline changes, including paused seeks, for animated
paint, lengths, polygon points, motion paths, transforms and view boxes.
While a new SVG frame decodes, lenses can display the previous complete
frame at the same resolution. Fast animations can skip intermediate frames. Glass follows open shadow trees, assigned
slots, same-origin frames and nested 2D transforms. Flat layers can also use
3D translations, rotations and scales. The painter projects a card with
`perspective()` or a parent camera from its local plane, including text,
SVG and coplanar front and back faces with `backface-visibility: hidden`.
Both renderers use the same bounded Canvas 2D projection. Nested perspective
is resolved in each flat layer's coordinate system. In a `preserve-3d`
group, overlapping planes are sorted per pixel, including translucent faces.
A card crossing the eye paints only the portion in front of it. The painter
clips the local raster to visible bounds plus filter padding, then reduces
density if the plane still exceeds its allocation. Projected cards sample
the backdrop in local coordinates and blend after projection. When
intersecting faces filter their backdrops, each depth pass reads the
completed planes behind it. Blend modes combine with the lower faces in
the group. Singular transforms and exhausted buffer budgets still require
browser paint. Slotted lenses follow
the slot's painted ancestors. Translucent cards can layer their background,
border and blur over an outer source without capturing their own controls.
CSS clip paths support circles, ellipses, polygons, paths and rounded
insets, including rectangles serialized as insets. Percentage and pixel
terms in computed `calc()` lengths resolve against the local reference box.
Standalone content, padding, border and margin clips follow box corners.
CSS `shape()` clips use local absolute and relative positions, horizontal
and vertical lines, quadratic and cubic curves, smooth continuations,
elliptical arcs and multiple subpaths with either fill rule. Each clip
supports up to 1,024 commands including its initial position.
The painter also applies layered alpha and luminance masks (add,
subtract, intersect and exclude), positioned gradient tiles, group opacity, canvas
blend modes and CSS filter chains.
The painter follows text inputs, wrapped and scrolled textareas, select
options and common form controls, including programmatic value changes.
For native list boxes, Glass searches option rectangles in block order
and paints the rows inside the control. Large multi-select lists track
visible selections even when the first selected index and total count
stay unchanged. Group headings and backgrounds follow the group and first
visible option rectangles. Affine transforms use the local block direction
for row ordering. Font metrics, native highlights and row sizes near
diagonal rotations or under perspective remain approximate.
Password and file fields stay with the browser.
The painter orders local siblings by paint level, flex or grid order and
source order. Positioned `::before` and `::after` layers can supply boxes,
images and wrapped text. Quoted content supports escaped characters,
preserved line breaks, whitespace collapsing and grapheme-aware wrapping.
Inline labels can use adjacent text or inline element fragments for alignment.
A single URL or gradient in CSS `content` can paint a pseudo-element or
replace an element's children. Pseudo-element images retain their intrinsic
size and follow text alignment. Replaced elements use their content box
and object fitting. URLs require canvas-readable pixels.
Numbered labels support counter resets, increments and assignments, including
nested numbering. Ordered lists honor starting values, reversed order and
item values. Markers can use decimal, Latin, Greek or Roman labels, bullets,
quoted text or readable image URLs. Marker alignment and line breaking are
approximate. Readable CSS counter styles can define numeric, alphabetic,
symbolic, cyclic, fixed and additive text symbols, inherit styles, pad
values and choose fallback numbering outside a range. Generated labels and markers can combine readable image URLs,
strings and counters. Images align to the text baseline, and accessibility
alternatives do not occupy visual space. Complex bidirectional text,
fragmented generated labels and image-based counter symbols can still require
native paint.

Overlapping sibling lenses can read the lower
lens's completed tile and ordinary foreground in the same stack. A change
in that tile schedules a redraw without polling its canvas.
A sticky header can sample lower layers that follow it in DOM order,
including content scrolling under a masked, blurred edge. On browsers
without Canvas 2D filters, Glass applies color adjustments and opacity in
software, approximates blur at reduced resolution and draws drop shadows
using canvas shadows. This also works on filtered foreground groups. A badge can span both an avatar and
its surrounding background. The painter watches content changes, image
loading, scrolling and media frames. For large DOM textures owned by a single lens, it captures a window around
the refracted region, including space for blur. Long lists can have direct
or nested rows. Offscreen rows are checked for overflowing children and
shadows before being skipped. Layout scans are bounded at 32,768 nodes.
The paint budget accounts for element area. It can accommodate 512
full-size paints or up to 32,768 small cells. Group effects cost a full
layer, while a single translucent fill needs no separate buffer. Lenses
sampling the same SVG at the same size in a frame share its serialized
snapshot. The SVG decoder still limits serialized input to 1,048,576
characters.
This is a reconstruction of supported paint, so small differences in text,
transparency, filtering and antialiasing are possible.

Shared scenes use **vgpu on WebGPU** by default. The runtime loads the GPU
module on demand and shares a device across sources. It loads the WebGL 2
scene module only on an explicit request or if WebGPU is absent, fails to
initialize or loses its device. Both shaders use the same material generator
for refraction, dispersion, transmission, tone and edge reflections. The two GPU stages blend a convex superellipse profile with
the calibrated bevel. Snell refraction (index 1.5), Schlick reflection and a
pair of directional highlights give larger lenses more pronounced edges.
Small controls keep a stronger contribution from the original profile.
The profile adapts [vgpu-fluted-glass](https://github.com/antfu/vgpu-fluted-glass).
The package includes precomputed shader bindings. After changing WGSL bindings
run `bun run generate:scene` in `packages/glass`.

If neither GPU stage can draw, the control keeps its native CSS material,
including supported backdrop filters, tint and highlights. This path has no
scene canvas or sampled refraction. Canvas 2D still handles source capture,
masks and presentation of GPU output.

Fused surfaces sample the union of their
rounded shapes, including the bridge and grouped corners. WebGPU reads the geometry from a storage buffer.
WebGL passes up to 16 members as uniforms and uses a floating-point
texture for larger groups. Both GPU paths evaluate the same union, including
individual horizontal and vertical corner radii. CSS percentages resolve
against each axis. Oversized corners scale together, and elliptical arcs
can cross a member's midpoint. Members can rotate, mirror, skew and scale along
their local axes inside an axis-aligned container. The contour, normals and
press highlight follow each member's orientation. Parallel members with a
common orientation can close into a single rotated group. Different
orientations retain the smooth union of the individual shapes. On skewed
members, the inverse transpose maps normals to the paint plane. Distance
is exact along flat edges and approximated near curved corners. Nearly
singular transforms still use bounding rectangles. For a member tilted
with CSS perspective() or its parent's perspective, the renderer projects
the rim and its normals and samples material in local coordinates. Nested transforms follow each
ancestor's flattening or preserve-3d behavior. Hidden back faces and members
inside fully transparent wrappers leave the union. When matching faces flip,
the visible member takes over even if the outline stays unchanged.
Planes crossing the camera are clipped to the viewport before allocating
the paint surface. If the center is behind the eye, a visible vertex anchors
the projection. Inconsistent measured bounds can still prevent recovery.

The local painter includes media padding, borders and the exposed background
around letterboxed content. When a direct media source exceeds the texture
size or pixel budget, Glass can downsample it once per frame for all lenses
using that source. This trades source resolution for continued sampling.
Explicitly ordered layers and application-owned GPU surfaces keep their
original coordinate and size requirements.

The browser keeps painting when there is no safe sampling source. Examples
include isolated frames, inaccessible cross-origin pixels, protected video, ambiguous
stacking, cross-document SVG references, unsupported generated content and closed shadow
trees. An explicit media texture only contains its own pixels.
Upgrading existing Glass components requires no provider, marker or
`createGlassScene` call. Automatic discovery also runs on Safari. Portalled
panels can follow their trigger to a nearby source when coverage allows it.
A native moving panel may acquire a texture only after it settles. Refraction, reduced
transparency and forced color preferences still apply. Removing an explicit
marker resumes automatic discovery.

Explicit markers remain available for background producers. Mark an opaque
Canvas or video with `data-lenso-backdrop` only when its
pixels represent the complete background of the glass, including the sampling
margin. Keep it behind the lenses, with no intervening content. The owner is
responsible for paint order and coverage. Use `data-lenso-backdrop="live"` on
a boundary to keep the compositor in charge of mixed page content. Chromium
can apply SVG refraction to live pages. WebKit keeps live material blur and
rim lighting there. A bounded, supported marked DOM subtree can supply rim
pixels while the center stays live. No page screenshot or screen permission
is required.

The iOS Regular material samples a sharper transmitted image and a broader
scattering component from the same Canvas or video texture. The transmitted
image follows the refracted coordinates continuously through the bevel.
Dispersion affects only the scattered light. Opaque Regular media uses a
rotated, symmetric sampling grid and weights light relative to black in
light mode and white in dark mode. A luminance-dependent highlight follows
the contour in CSS pixels. Clear, image and DOM rim sampling keep
their own filtering. Damage bounds include the
broader component even when the center looks sharp.

Standalone glass surfaces share a GPU texture per source, including one
decoded frame clock per video. Canvas defaults to polling while visible. For
an editor that knows when its bitmap changes, signal completion instead.

```ts
canvas.dataset.lensoBackdrop = "frames";
canvas.dispatchEvent(new Event("lenso-paint")); // full refresh
// After a local edit, in backing-store pixels
canvas.dispatchEvent(
  new CustomEvent("lenso-paint", { detail: { x: 12, y: 40, width: 90, height: 48 } }),
);
```

The first frame, a resize or invalid bounds can force a full upload. Pending
local edits share one bounding rectangle. Edits outside all visible sampling
regions can wait until a lens needs them. Moving only a lens over an unchanged
signaled scene reuses the texture. When moving glass and updating a canvas
in the same animation callback, signal the completed frame after both edits
to give the renderer an explicit completion point.

With default canvas polling, a pending poll can collect position changes
and bitmap updates in one pass. If a lens moves after the poll, the renderer
resamples immediately and queues the next poll behind the animation callback.
That first frame can require an extra pass. Video and explicitly signaled
sources keep their own update schedules.

Eight or more non-overlapping, absolutely positioned glass siblings in a
dedicated parent can share one presentation layer over a canvas. Contained
labels and icons remain live DOM. Scrolling or translating the group preserves
the surface while relative geometry stays fixed. Individually transformed or
intersecting lenses keep their own outputs. The remaining lenses can still
share if enough qualify. Unsupported foreground layouts and ordered scenes
use independent outputs. The extra surface counts against the scene pixel
budget.

On full GPU updates, eligible lenses draw at their final positions and
the group is copied once. A one-pixel gutter preserves edge sampling when
the display scales the canvas. Independent lenses share a separate row in
the same pass when it fits. Before a split or partial update, the renderer
restores local images from the shared frame. Oversized batches fall back
to bounded strips.

Keep the background origin-clean. Unready, unsupported, lost or over-budget
standalone media returns to native paint. It never creates a second decoder
or a full canvas copy per lens. Embedded media in a composite DOM replay,
selection, labels, snapshots and fusion have separate compositing requirements.

Experimental controls for owned scenes

- `data-lenso-backend="webgl"` on a source skips WebGPU for compatibility.
  `"webgpu"` retains the default selection. Inspect `data-glass-backend` on
  the output canvas to see the active stage (`webgpu` or `webgl`). Native
  fallback leaves no scene canvas.
- `--lenso-glass-platform: macos` selects a macOS tone and blur calibration
  for texture rendering. iOS is the default.
- `data-lenso-layers="ordered"` on a canvas requires unique numeric
  `data-lenso-layer` values on bare lenses, from bottom to top. It composites
  covered interiors into the next sampling pass. It excludes DOM labels,
  shadows and other intervening paint. Supply those in the source or use
  live compositing. Changing the stack invalidates the ordered scene.
- For browsers exposing `drawElementImage`, a dedicated
  `<canvas content="drawable" data-lenso-backdrop="drawable">` can host
  one full-size `drawable` child. Feature-detect before creating that layout.
  The renderer never moves an existing subtree or synthesizes input events.

Shader/Rust/HTML-in-Canvas comparisons remain in
[`experiments/glass-route-lab`](../../experiments/glass-route-lab/README.md).
Those experimental renderers are not shipped by this package. The current
production optical model is an approximation, not Figma's recovered shader.
Safari first-frame preparation and continuous animation require separate measurement.

The default iOS 27 profile retains the Figma reference's directional inner shade
and opposing highlights in both themes. The light reference includes a +40 px
Linear Burn inner shadow; a flat interior is not the acceptance criterion.
The Web optical model approximates those effects and does not reproduce Figma's
closed GLASS shader pixel for pixel.

### Direct WebGL composition

Use `createGlassScene` when the application draws the entire opaque background
and can dedicate a WebGL 2 canvas to Glass. Create the scene before mounting
controls. Place the transparent foreground immediately after the canvas under
the same parent, with the controls as its direct children.

The scene loads its texture renderer with the background so a menu can open
before the trigger has painted its first lens. Keep the scene import inside
the route that uses it. Ordinary glass controls still load the renderer on demand.

```ts
import { createGlassScene } from "@lenso/glass";

// Size the backing store to the CSS size times devicePixelRatio first.
const scene = createGlassScene(canvas, foreground);
function repaint() {
  return (
    scene?.render((gl) => {
      gl.clearColor(0.1, 0.25, 0.6, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }) ?? false
  );
}
repaint();
// On teardown, unmount the controls and call scene?.dispose().
```

- The synchronous callback receives the context and the currently bound
  framebuffer. Draw a complete opaque frame with row zero at the **top**.
  Bind your own programs, textures and state each time. Do not retain the
  target, modify Glass resources, or render into the default framebuffer.
  A successful return accepts a frame for composition. Callback exceptions
  propagate to the caller.
- Optionally supply `scene.render(paint, paintScreen)`. When no visible lens
  needs a texture, Glass can call `paintScreen(gl)` instead, with the default
  framebuffer bound and row zero at the **bottom**. Draw the same opaque
  image, flipping the vertical axis as needed. This skips the full-frame
  blit during native backdrop animation. If a lens appears before the next
  paint, Glass captures the preserved frame once for sampling.
- Keep the source pixel-aligned and untransformed with no interleaved paint,
  including pseudo-elements. Keep ancestors free of transforms and effects.
  The application guarantees this paint order. Text, icons, shadows and
  interactions remain in the DOM. Overlapping controls return to individual
  outputs until separated. Mixed content, clipping or unsupported geometry
  can also require local outputs. When the optical atlas or the 32 instance
  slots fill up, Glass reuses them for the next batch in the same frame.
  Only the first batch paints the background.
- Inside an owned scene the Menu trigger and anchored main panel use the
  live texture on WebKit and Chromium. Opening and closing keep the same
  optical subscription. A panel can share presentation when its trigger
  has fully faded, both are the only foreground controls and the displayed
  corners resolve to circular arcs. Axis-aligned morphs and stacked parent
  scaling use fractional bounds with analytic coverage. The nested popup
  stays above the parent's text, rim and shadow in its own stacking context.
  When the scene can scroll independently of a fixed popup, the popup
  carries its own live texture output from the first frame. This keeps the
  glass, rim and text together during asynchronous and elastic scrolling.
  Rotation, interleaved paint and partial opacity also retain local presentation.
  Outside a sampleable scene, the browser can still supply native material.
- Wide Regular scattering can reuse neighboring samples in a half-resolution
  RGBA16F atlas. Each tile stores the broad color and edge response, with
  a border for dispersion. Transmission, refraction, highlights and final
  coverage still run at the original lens resolution. Unsupported contexts,
  pending shader links, narrow kernels and tiles that do not fit use the
  full-resolution shader. No pixels are reused across producer frames.
- Optical resolution follows the ordinary lens limit. The default
  `coverage: "auto"` caches rounded path coverage by physical size and radius
  on iOS and uses analytic antialiasing elsewhere. Explicit `"path"` and
  `"analytic"` select the strategy. Shapes that do not fit the bounded mask
  texture use analytic coverage.
- Repaint after backing size changes and after WebGL context restoration.
  Recreate your own GL resources on restoration. Handle an unavailable scene
  or a false render result by keeping an independent background available.
  A canvas that acquired WebGL cannot be reused for a 2D fallback. Dispose
  before replacing the source. Disposal is idempotent and restores the prior
  backdrop marker.

Ordinary marked canvases, videos and DOM content do not require this API.

## Registered backgrounds

An application that owns the complete paint behind a lens can supply
`GlassOptions.backdropSource`, or provide `GlassBackdropSourceContext` to its
React subtree. The source returns its element, readiness, a preparation function
and an optional change subscription for input that is invisible to DOM observers
(such as drawing to a canvas). Preparation receives an abort signal and a
checkpoint for yielding before more work.

`prepareGlassBackdrop` presents a detached input canvas at its original device
resolution and applies the lens's original material to it. The source gives the
lens origin in CSS pixels. If part of the source itself uses a browser material,
the source may also provide an inert replay and its painted regions in lens-local
CSS pixels. The renderer keeps native paint in those regions. Unknown input,
changed geometry, source changes, cancellation and disposal leave the original
lens in charge. The source owner must include the whole filter neighborhood and
must not pass a screenshot or an incomplete reconstruction. This interface does
not grant access to pixels of arbitrary DOM.

When there is room beside the lens, the renderer paints the owned source and
its complete optical filter in a separate region. An integer-pixel offset
presents that result at the lens position, so moving foreground content can
reuse the glass without changing its sampling resolution. In a tight viewport
the same material is painted in place.

## Rendering architecture

Glass uses TypeScript resource management, shared GPU shaders for sampleable
sources, DOM controls and native CSS/SVG paint for unsupported inputs.
The on-demand WebGL 2 scene module is separate from the dedicated WebGL
composition API, foreground rim rendering and worker paths.
`@lenso/glass` owns optics, resource lifetime and motion; UI SDK retains input,
focus, keyboard and accessibility behavior. Material recipes remain versioned in
`@lenso/tokens` and apply to every rendering path.

GPU work should share source captures, pipelines and bounded caches across lenses.
Prepare reusable resources outside input handlers, batch geometry reads before
writes, and render again only when geometry or source pixels change. A ready
native surface remains available while GPU resources are being prepared or when
a source cannot be represented faithfully. Animation retains the existing spring
model and interruption behavior.

WebKit and Chromium can both use shared scenes for eligible local backgrounds.
Chromium retains native SVG backdrop refraction for live pages. Broader GPU selection requires the same material,
interaction, lifecycle and performance checks on the actual browser. Native
Safari is a required acceptance target.

Rust/Wasm remains an experiment until a measured CPU workload justifies its
transfer and startup costs. The route lab's Rust and JavaScript implementations
run the same shader algorithm; changing the host language alone is not evidence
of faster rendering. HTML-in-Canvas remains an optional capture experiment, with
no dependency on it in the supported Safari path. The Aave-inspired full-backdrop
route remains comparison evidence; local control lenses use the bounded path
above without replacing the current material model.

Architecture selection and performance acceptance are separate. The fixed Docs
candidate must pass cold opening, repeated opening and continuous navigation at
the existing visual and motion standards before an optimization is accepted.

## Performance experiments

Keep three measurements separate: a first open after navigation, repeated opens
after resources are ready, and continuous interaction. Record input-to-visible
latency as well as frame intervals; a smooth animation can still start late.
The current extraction does not establish a first-frame improvement.

| Route              | Question to measure                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| DOM and compositor | Can batched layout reads and transform-based motion avoid repeated layout and paint while preserving the same shape?                  |
| Shared GPU         | Can cached pipelines, shared captures and bounded dirty regions reduce setup and per-frame work without stale backgrounds?            |
| Worker / Rust      | Does moving capture preparation or scene work off the main thread improve input latency after transfer and GPU synchronization costs? |
| HTML-in-Canvas     | Does browser-owned DOM capture improve the same scene where supported, with the existing Safari path retained?                        |

Start with Menu open, close and submenu transitions, then press/drag, interrupted
springs, moving backgrounds and multiple overlapping lenses. Include light/dark,
iOS 27 recipes, DPR 1/2, reduced motion, idle pages and repeated mount/dispose.
Use fixed production builds and serial browser runs. Compare Chromium, WebKit
and native Safari; WebKit automation alone is not native Safari performance proof.

Record capture/readback time, upload time, GPU submissions, layout reads, live
resources and frame P95/max separately. The former automated sustained-interaction
and first-open diagnostics have been retired. Their P95 < 34 ms and max < 150 ms
targets remain historical comparison criteria, not a currently verified gate.
First-open latency needs its own trace and baseline. Preserve the existing pixel
tolerances, animation timing and keyboard/focus contracts when comparing routes.

The former first-open trace recorded menu mounting, filter attachment, GPU
selection and frame callbacks separately, alongside device, pipeline and upload
completion spans. Canvas raster and asynchronous encoding spans can overlap and
must not be summed as CPU time. These milestones diagnose preparation; none proves
screen presentation or replaces native Safari acceptance.

## Development and licensing

```sh
bun run --filter @lenso/glass build
bun run --filter @lenso/glass typecheck
bun run --filter @lenso/glass test
bun run --filter @lenso/ui test
```

UI integration tests exercise the installed package entrypoints. Internal optical
reference tests retain source access without creating a public testing export.
The packed-consumer test installs this package together with UI and tokens.

The glass adaptations retain MIT attribution. The optional WebKit-derived WGSL
backend retains LGPL-2.0-or-later terms. Distributions include the full notices,
licenses and corresponding runtime sources/build configuration in `dist/source`.
Rebuild within this repository using its pinned toolchain and lockfile. Publishing
this package or its dependents requires a separately authorized release.

## Specialized optical core for marked backgrounds

Supported iOS/iPadOS 27 Small and Medium rounded rectangles now select the shared
TypeScript + WebGL2 optical core automatically. Existing `attachGlass`, React refs
and UI component props are unchanged; consumers do not choose a backend. The
existing DOM rim, highlights, foreground and interactions remain owned by their
components. The runtime uses its existing background scheduler, capture atlas,
visibility handling and dirty regions to feed the core. The comparison harness
uses the same kernel from `renderer`, rather than retaining another shader copy.

This specialized fast path requires default tint and optical settings, uniform circular
corners, DPR 1 or 2, unscaled axis-aligned geometry (allowing layout rounding), and self-contained opaque CSS
paint with its entire optical sampling neighbourhood inside the marked source.
Custom tints/optical parameters, fusion outlines, other profiles, transparent or
arbitrary DOM backgrounds, content lenses and unsupported capture remain on the
general rendering paths described above, including shared backdrop scenes.

The core initializes lazily, with TypeScript managing GPU resources and the
retained shared GLSL shaders performing the optical work. The default import
graph has no Wasm dependency. Applications need no Wasm URL, asset loader,
WebAssembly compilation permission or Rust installation. Missing WebGL2, allocation failures and context loss
retain/restore the existing complete copy. A lost group does not enter an
unbounded retry loop; remounting can initialize a new group. The fallback keeps
functionality and can have the original renderer's performance limitations.

The Rust/Wasm driver remains a comparison consumer of the same shaders. Its
binary has an enforced 48 KiB raw / 20 KiB gzip budget; debug names and producer
metadata are removed. Its Rust source, generated binary and tests live only in `experiments/glass-driver-comparison`; none ship in the npm package. To regenerate
only the TypeScript shader strings, with Bun and no Rust toolchain:

```sh
bun run --filter @lenso/glass generate:shaders
```

To also rebuild comparison Wasm after editing Rust or shaders:

```sh
bun experiments/glass-driver-comparison/build-wasm.ts
bun run --filter @lenso/glass build
```

Regeneration requires Rust 1.99+, the `wasm32-unknown-unknown` target and
wasm-bindgen CLI 0.2.127. `LENSO_CARGO` can select the Cargo executable. The source
and lockfile hash is checked by the experiment tests, alongside actual Wasm instantiation. Package tests check shader-source consistency. Normal package builds consume the checked-in generated shader strings.
Renderer source, notices and the regeneration script ship in `dist/source`.
The experimental Rust crate can be compiled with `default-features = false`; it is not a supported native rendering integration.

Browser integration fixture: run
`bun experiments/glass-shared-core/consumer-server.ts` from the checkout root,
then open its loopback URL. It uses the built `@lenso/ui` GlassButton and Glass
runtime, with controls for animation, context loss and unmount/remount. This is a
focused consumer fixture, not the documentation development entrypoint.
