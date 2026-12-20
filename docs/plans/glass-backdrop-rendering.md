# Shared glass rendering for live pages and owned backgrounds

Implementation notes · 2026-12-19 · Baseline b6df3ad1 (@lenso/glass 0.3.1)

## Implementation status

The [package guide](../../packages/glass/README.md#shared-backdrop-scenes)
describes default background discovery and optional producer controls. The original proposal below records the
research, alternatives and wider release acceptance criteria.

| Phase | Implementation                                        | Scope                                                                                |
| ----- | ----------------------------------------------------- | ------------------------------------------------------------------------------------ |
| P0    | `test:glass-scenes` and `test:glass-refraction-scope` | Pixel witnesses, uploads, mirror copies, tile redraws and deletion                   |
| P1    | `scene-frames`, `scene-webgl`                         | One visible Canvas producer and shared strip output                                  |
| P2    | `marked-texture-source`, `backdrop-video`             | Placed media, shared decode clock and bounded DOM rim                                |
| P3    | `scene-plan`, `marked-texture`                        | Explicit frame events, conservative damage, local output reuse and allocation limits |
| P4    | `scene-layers`                                        | Explicit bare-lens order and dependency groups, full base refresh for ordered passes |
| P5    | `scene-webgpu`, `material-tone`                       | Opt-in WebGPU and separate macOS calibration                                         |
| P6    | `scene-drawable`                                      | Experimental single drawable child with native event ownership                       |

Direct media no longer falls back to a per-lens mirror. The first producer
contract uses DOM events instead of exporting a new framework API. Resource
caps govern logical pixels and do not measure the GPU process resident set.
The WebGL backend regenerates mips after a patch. WebGPU scopes each mip write
to the affected region. Layer dependencies cover the declared interiors only.
Browser tests and simulator measurements do not certify physical iPhone
thermals, arbitrary page capture or device-specific compositor pacing.

## Original proposal

## Decision

Keep the browser in charge of arbitrary page content. Give every visible lens over a
known source access to the same version of its pixels. Start with dynamic Canvas
on WebKit using the existing WebGL 2 stage. Keep Chromium's live SVG backdrop,
the current image and DOM paths, and the existing WebGPU path where they work.
Select a renderer **after** resolving what the lens can actually sample.

A user should be able to put a floating toolbar over an ordinary article without
preparing the article. It should remain legible and track scrolling everywhere.
Full displacement is conditional. An editor or map that owns its scene can also
supply complete pixels and get shared refraction. A marked ancestor alone cannot
prove that the scene contains all the paint behind an overlay.

This targets [main at b6df3ad1](https://github.com/LioRael/lenso-ui/tree/b6df3ad1a3ed65299903b95db1ee008b966a7077/packages/glass/src)
and `@lenso/glass@0.3.1`. The checkout at `06f36b0c` has 0.2.5. Implement on
the newer baseline to retain its shared texture stage and Safari fixes.

## What Glassloom actually shares

Review target [552c76bc](https://github.com/cloakyard/glassloom/tree/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web).
The browser port is experimental. Its techniques transfer independently of its
desktop framework and macOS calibration.

1. [The host](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web/surface.mjs#L181-L216)
   coalesces invalidations, measures the art canvas, caps density at 3, calls
   `paintBackdrop`, applies layer contributions and reads DOM anchors in order.
   The app supplies color. Anchors supply geometry. Even the
   [scrolling example](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/site/src/pages/showcase/scroll-bars.astro#L89-L119)
   measures option rectangles and repaints labels, fills and selection dots.
   The [library](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/site/src/pages/showcase/library.astro#L117-L129)
   draws a landscape from application state. Neither samples page compositing.
2. [Layer planning](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web/glass.mjs#L110-L191)
   distinguishes the scissored write rectangle from the wider sampling footprint.
   A later read intersecting an earlier write starts a new batch. The first
   snapshot includes future readers. Later batches patch preceding writes.
   Overlap of **sampling footprints alone** does not require a new batch.
3. [WebGPU](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web/glass.mjs#L336-L394)
   uploads the entire art canvas into the visible frame on each draw, copies
   sampling regions, updates needed mip levels and submits one command buffer.
   There are still multiple draws, passes and potentially foreground uploads.
   [WebGL 2](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web/webgl.mjs#L119-L188)
   uploads the source, copies regions into a separate texture, generates mips as
   needed, scissors each draw and blits the frame. Both avoid sampling the
   current render target while writing it. A full-frame blit is appropriate
   because the host owns the scene. It would obscure unrelated DOM in Lenso.
4. [The shader](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/shaders/glass.wgsl)
   combines shape distance, normals, displaced multi-scale samples, luminance
   and chroma responses, coverage and directional rim lighting. The
   [web port](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/ports/web/README.md)
   checks generated GLSL against WGSL. Adopt the dependency model and cross-backend
   fixtures. Keep Lenso's optical equations and StyleX material inputs initially.
   Glassloom's [macOS reference](https://github.com/cloakyard/glassloom/blob/552c76bc23362c19cf3a3df34f1383660acebb32/README.md)
   cannot establish iOS fidelity. No upstream code or asset is required.

## The DOM boundary

Three different operations matter. The browser can filter a composited backdrop
inside its [backdrop root](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/backdrop-filter).
A filter on an element can distort that element's own pixels. A custom shader
requires a texture that the application may legally and accurately produce.
[Ordinary WebGPU uploads](https://developer.mozilla.org/en-US/docs/Web/API/GPUQueue/copyExternalImageToTexture)
do not accept a general HTMLElement.

A local, headed Playwright check used a 320 × 120 CSS pixel split field at 1×.
The red/blue boundary moved from x=160 to x=208. A constant SVG displacement
map requested a 20 px shift. The table gives the measured shift at both positions.

| Operation                                                                | Chromium 158 | WebKit 27.2 | Firefox 159 |
| ------------------------------------------------------------------------ | ------------ | ----------- | ----------- |
| CSS.supports for URL backdrop                                            | true         | true        | true        |
| SVG applied directly to backdrop                                         | 20 px        | 0 px        | 0 px        |
| Same SVG on explicitly redrawn content copy                              | 20 px        | 20 px       | 20 px       |
| DIV passed to drawImage, createImageBitmap or copyExternalImageToTexture | TypeError    | TypeError   | TypeError   |
| 2D drawElementImage exposed                                              | yes          | no          | no          |

Adding blur and moving the SVG filter between the same element, parent and
child did not recover displacement in WebKit. The local copy was rebuilt after
each color change. That test proves filter behavior only. It says nothing about
replaying arbitrary text, animations, layout or the cost of keeping copies live.
Use pixel tests in browser CI. Do not choose a production route from syntax
support, device name or an invisible screenshot probe. Keep the tested
`refractsBackdrop()` policy conservative until a replacement has better evidence.

[HTML-in-Canvas](https://developer.chrome.com/blog/html-in-canvas-ot-changes)
is useful for application-owned subtrees. In Chromium 158 a canvas with
`content="drawable"` drew a marked descendant including its blue child and
reflected a green-to-magenta change. Drawing an external marked sibling failed,
as did independently drawing the unmarked child. Nested drawable elements
require separate composition. A future [WebGPU adapter](https://developer.chrome.com/docs/web-platform/html-in-canvas/webgpu)
could crop the rasterization. Only the 2D path was exercised. Test capability,
pixels, geometry, hit testing and accessibility before enabling it. Never
reparent a consumer's DOM or silently move an entire application into a canvas.

Reject general-purpose capture as a default. DOM-to-canvas libraries and SVG
foreignObject recreate a scene with incomplete paint semantics. Mutation records
miss canvas draws, decoder frames and compositor-only changes. A worker can
process known pixels but cannot recover missing paint. [Element Capture](https://developer.chrome.com/docs/web-platform/element-capture)
requires [user-initiated display capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia)
and isolates a subtree. Never ask for screen sharing to render a control.
Do not export page pixels, traverse foreign frames or bypass origin checks.

## Routing by source

| Input and proof                                               | Preferred result                                                                                                | When proof fails                                                         |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Ordinary page, portals, complex stacking, live editors        | Keep tested browser displacement where available. Otherwise use live native blur, material and directional rim. | Opaque or supported material per preferences. Never clone the page.      |
| Existing marked image covering the sampling region            | Retain shared decoded texture, placement and full lens output on supported paths.                               | Existing safe copy or native paint on decode, CORS or placement failure. |
| Bounded marked DOM                                            | Keep native center. Use the supported paint subset for rim sampling.                                            | Existing bounded inert replay where valid, otherwise native.             |
| Owned opaque Canvas or video with a valid frame and placement | Share one frame per source revision. Render per-lens output tiles.                                              | Native material when the source is unavailable.                          |
| Owned stable scene via GlassBackdropSource                    | Keep the current cancellable snapshot contract.                                                                 | Immediately restore native on invalidation.                              |
| Owned dynamic scene specified by application                  | Prototype explicit frame invalidation and complete source coverage.                                             | Do not present stale pixels or infer missing layers.                     |
| Local labels, selection, magnifiers and fusion                | Keep the existing specialized owner.                                                                            | Existing behavior and preference rules apply.                            |

Respect explicit `data-lenso-backdrop="live"` boundaries. Keep the current
meaning of `data-lenso-backdrop` and the existing discovery order. A matching
rectangle is a candidate, not proof of paint order. For new paths require an
explicit source relationship or a supported marked topology. A translucent
canvas over a photo, an intervening sticky header, a clipped source ending at
the lens, or a blend against an unknown ancestor invalidates full coverage.
A simple z-index sort or elementsFromPoint cannot certify the paint stack.
If only the center is known, do not invent the rim. If only a bounded rim can
be represented, keep the center native. Never claim exact replay for a subset.

## Implementation against the existing package

Paths below are under `packages/glass/src` on the target revision.

| Existing owner                                                     | Change                                                                                                                                                                           |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `refraction.ts` and `backdrop.ts`                                  | Keep attach, visibility, discovery, material and cleanup ownership. Resolve a candidate at the existing copy branch before creating a mirror. Record a reason when declining it. |
| `backdrop-scheduler.ts`                                            | Use its shared reads and change records. Add source-frame generations and per-document scheduling. Do not install a second page observer or a clock per lens.                    |
| `marked-texture.ts`                                                | Extend its source-keyed scene, texture revision, strip batching and local output. Separate upload eligibility from full-face versus rim output.                                  |
| `marked-texture-source.ts`                                         | Keep the 256-node bound, supported tags, style checks and image placement. Do not broaden it into a CSS engine. Preserve the live center and output mask.                        |
| `backdrop-canvas.ts` and `backdrop-video.ts`                       | Feed one visible producer into the stage. Keep one video decoder and its presentation clock. Retain mirror code for supported fallback.                                          |
| `gpu-backdrop.ts`, `gpu-capture.ts`, `gpu-pipeline.ts`             | Preserve shared device, atlas, groups and recovery. Consume the same frame description only after WebGL and WebGPU agree on pixels and cost.                                     |
| `backdrop-snapshot.ts` and `backdrop-perimeter.ts`                 | Leave stable preparation, cancellation, checkpoints and disposal intact. Do not call snapshot preparation at animation frequency.                                                |
| `core-optics.ts`, `optical-fields.ts`, material and fusion modules | Supply geometry and calibrated optical parameters. Keep contour generation, motion, theme, preference and interaction owners unchanged.                                          |

Today `copyBackdrop` excludes a top-level Canvas from the image and rim fast
path. `mirrorBackdropCanvas` shares a clock but runs one full-size drawImage per
visible target. The image path already uploads once per dirty scene, packs
tiles and copies them to local canvases. This distinction changes the first
implementation task from building a renderer to adding a source type.

### First vertical slice

1. At discovery accept a single explicitly owned, origin-clean, opaque 2D canvas
   with stable dimensions, axis-aligned mapping and no intervening paint. Require
   an owner guarantee for opacity and completeness. Do not acquire a new context
   on an unknown canvas to infer its type. Exclude WebGL drawing buffers with
   unknown presentation lifetime, animated images, protected media, perspective,
   unsupported masks and multiple coordinate spaces until specifically tested.
2. Add a private frame reader next to the existing scene. Key by owner document,
   source identity, backend device/context and format. Keep a monotonic generation
   on replacement or context loss. Each frame carries revision, physical extent,
   CSS-to-source mapping, valid region, color space, alpha mode and lifetime.
   Share the source texture across materials. Keep optics and output keys separate.
3. Accept owner invalidation after a paint. For a legacy marked canvas with
   no signal and otherwise proven coverage, poll once per visible source per
   animation tick. Count each poll as dirty. Stop on hide, last detach or pagehide.
   Never use DOM mutations as a canvas frame clock. For video use decoded-frame
   callbacks where available, plus seek, pause, poster and size transitions.
4. Allocate texture storage on size or format change. Upload the live frame once
   before the first dependent lens. Use a full upload first. Add dirty rectangles
   only with trustworthy damage information and measured benefit. Updating pixels
   must increment the revision even when dimensions and the DOM are unchanged.
   Rebuild required mip levels or use the current blur path. Avoid GPU readback.
5. Draw into the shared stage, then present only the lens-sized tiles inside
   each original stacking context. Keep outputs inert, hidden from accessibility,
   pointer-transparent and excluded from discovery. Preserve the output canvas
   promotion on affected Safari versions. Keep the native material until a valid
   tile commits. Remove any prior copy in the same commit to avoid double tint.
6. On unsupported input, invalidation, device loss, upload failure or a late
   completion, discard stale work. Restore the original style, then select the
   best already-supported path. Failures are scoped to one source generation.
   Retry on meaningful source or device change, never every frame.

### Frame planning and overlap

Collect all reads before writes. Resolve the lens box, clip, scroll offsets,
source placement including object-fit and position, and transforms in CSS space.
Map corners into physical source pixels using the actual backing size. Round
outwards once. The existing marked stage caps source density at 3 and lens
output at 2. Do not silently change either when comparing fidelity at 3×.

For each lens compute a write bound including shadow and foreground, and a read
bound expanded by maximum displacement, chromatic taps, blur footprint,
minification, interpolation and mip support. Derive these from the same optics
as the shader. A clip limits writes, not necessarily reads. Use the full source
when no tighter bound is proven. Invalidate old and new footprints when moving.
A geometry-only change on a stable supplied frame needs new draws, no upload.

Within an explicitly ordered scene, use the following planning rule.

```text
for lens in paint order
  if lens reads any pending write
    finish the batch and update affected snapshot levels
  append lens to the current batch
  accumulate its write region
finish the final batch
```

Seed the first snapshot with the union of all required reads, including later
batches. Preserve submission order for overlapping writes. Include foreground
only if its pixels belong to the scene. Two controls over the same background
may share an immutable texture if neither samples the other. If a higher lens
must see a lower DOM label or intervening DOM paint that is not available, use
native compositing for that dependency chain. Never infer layer order from
React mount order. Do not flatten portals into a global overlay. Keep fusion
as a single optical shape where the existing component requests it.

### Limits and lifetime

For a 1440 × 1080 RGBA8 frame, sixteen full-size mirrors represent 94.92 MiB of
logical destination pixels per update. One source plus sixteen 288 × 120 tiles
represents 8.04 MiB before scratch space, mipmaps, composite copies and browser
buffers. These are allocation estimates, not measured traffic or speedups.
Track actual texture allocations, retained surfaces and copy area separately.
The current 8,388,608-pixel per-image and per-strip guards are not a total budget.
Keep them and add an aggregate per-document budget covering all stages, scratch,
mips and outputs. Evict unused resources first, split strips, then decline new
work before exceeding the configured bound. Set device budgets from traces.
Never silently lower optical density to pass a benchmark.

Keep one outstanding preparation and the newest waiting revision per source.
A late result must match source generation, revision, placement, material and
lens lifetime. Release borrowed images after the last consumer has finished
encoding the copy. Never close caller-owned video frames. Clear pending work
on navigation, lost contexts and reduced transparency. Recheck visibility,
preferences and capabilities on restoration. Do not retry a failing GPU
backend through a canvas already bound to an incompatible context.

## Public integration

No component prop changes in the first experiment. Preserve `attachGlass`,
`prewarmGlass`, `GlassBackdropSourceContext` and framework bindings. The existing
`GlassBackdropSource` returns a stable snapshot provider. Do not overload its
`ready` to mean a continuously changing stream. Prototype a private opt-in
registration for the owned scene first. A potential public extension follows
only if independent consumers need it.

```ts
// Proposed contract for a producer, not an exported API.
interface CanvasScene {
  source: HTMLCanvasElement;
  // The owner supplies the complete, opaque background in this coordinate space.
  subscribe(painted: (damageInSourcePixels?: DOMRectReadOnly) => void): () => void;
  // A false result immediately invalidates any previously presented frame.
  covers(sampleInSourcePixels: DOMRectReadOnly): boolean;
}
```

Subscribe once, schedule an initial frame, and return a disposer from registration.
Keep subscriptions scoped to the registered subtree and document. The application
retains the canvas. A host can redraw its existing scene from the same model as
the visible view, including clipping and scroll offsets. Avoid asking every app
to recreate its UI. A paint callback or drawable subtree is justified only where
the app already owns that rendering. No framework should install capture logic.

## Validation and rollout

Use a fixed production consumer with real toolbar, tab bar, glass buttons and
a scrolling article. Compare current main, native-only, the proposed stage and
Glassloom on the same owned input. Compare arbitrary DOM only between paths
that can actually consume it. Record the active backend, source kind, fallback
reason and a pixel witness for each run. Discard opaque or missing output from
refraction rankings. Include its occurrence in availability results.

| Step                             | Evidence required before advancing                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Instrument and reproduce      | Extend the WebKit coverage in `apps/docs/test/glass-refraction-scope.mjs`. The current checks see a repaint but cannot detect N full-size copies. Count source revisions, uploads, mirror draws, tile area and loss of paint.                                                                                                 |
| 2. WebKit Canvas                 | For one, six and sixteen visible lenses require one shared full source upload per new revision, zero full-size mirrors on the selected path, and no upload on geometry-only updates with explicit invalidation. Exercise source swaps, removal, late readiness and stale frames. Assert visible distortion after each change. |
| 3. Images, DOM and video         | Preserve image reuse and DOM rim parity. Check decoded-frame sharing, seeks and pauses. Test font loading, text changes, sticky overlays, nested scroll, object-fit, cross-origin failure, unsupported transforms and closed UI boundaries. Require native fallback on incomplete paint.                                      |
| 4. Overlap and presentation      | Compare sparse versus full ordered redraws with odd texture sizes, shadows, overlap, gaps narrower than the blur radius and reversed order. Include a negative case with an intervening DOM label. Exercise tabs, pointer targeting, focus, selection, IME and reduced transparency.                                          |
| 5. Backend and profile selection | Measure the same inputs on WebGL 2 and WebGPU. Compare iOS and macOS separately against platform-native references. Enable a route only for cases it wins without fidelity or interaction regressions. Keep HTML-in-Canvas experimental.                                                                                      |

Warm and cold runs must be separate. Alternate order, record versions, hardware,
DPR, viewport, refresh rate and scene hashes. Use repeated runs with median and
tail frame intervals, first visible result, input-to-visible latency, source age,
renderer and GPU-process CPU time, GPU timings when available, retained bytes and
idle work. Count actual presented frames when the platform exposes them. RAF
cadence alone is insufficient. Reject a path if its apparent speed comes from
a missing effect, stale background or reduced resolution. Compare each target
with its own measured refresh interval and repeated baseline variation.

Use Chromium, Firefox and WebKit for regression coverage, macOS Safari for
desktop acceptance, the iOS simulator for reproducible SwiftUI reference frames,
and physical iPhone Safari for frame pacing, memory pressure and thermal checks.
Measure internal and rim regions separately across Regular and Clear, light and
dark, edges, grids, text and photos. Add displacement and highlight profiles to
RGB error. Keep held-out backgrounds and a motion sequence. The previous four
light capsules do not establish a universal fidelity ranking.

Ship paths independently behind internal selection with an immediate return to
the prior supported route. Verify teardown on repeated mount, pagehide, restore
and device loss. Require no surviving clocks or detached textures after the last
owner. A successful experiment does not authorize package publication.

## Can the background and glass share the same WebGL texture?

Research update, 2026-12-19. Keep the existing output path by default.
This experiment changed no public API.

A renderer that owns both passes can write the background into an RGBA8
[framebuffer attachment](https://developer.mozilla.org/en-US/docs/Web/API/WebGLRenderingContext/framebufferTexture2D)
and bind the same texture for all lenses after detaching the draw target.
An existing [2D canvas cannot switch context types](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext).
A separate WebGL context cannot supply its texture handle to this pass.
Arbitrary DOM elements expose no WebGL texture handle either. Keep their
capture and browser compositing strategies independent.

The prototype moves an opaque image into a persistent 1080 × 1800 texture
using an integer-offset blit. The image enters WebGL once on asset replacement.
The scene regenerates mipmaps, draws the unchanged glass shaders into the
producer's drawing buffer, copies the glass atlas into the normal DOM output,
then restores the visible background with a second blit before compositing.
The producer retains ownership of the texture. Releasing the last lens must
neither delete that texture nor resize its canvas.

### Measurement

The control uses a Canvas 2D producer. Both paths signal completed frames,
preserve uncovered image strips and use the same shared-output eligibility
rules. Sixteen 136 × 48 CSS px DOM buttons with text and SVG icons sit on a
360 × 600 CSS px background at DPR 3. Motion runs during a 0.8 s warmup and
3 s sample. Values below are medians of three runs with alternating order.
Each cell lists the control followed by the shared texture prototype.

| Environment        | Motion              |         FPS | Submit time (ms) | P95 frame interval (ms) |
| ------------------ | ------------------- | ----------: | ---------------: | ----------------------: |
| iOS 27.2 simulator | One button          | 50.3 → 44.8 |       11.9 → 1.7 |             24.0 → 27.0 |
| iOS 27.2 simulator | Drag across sibling | 47.8 → 42.9 |       12.5 → 2.0 |             25.0 → 27.0 |
| iOS 27.2 simulator | Group translation   | 51.3 → 45.3 |       12.0 → 2.2 |             23.0 → 26.0 |
| iOS 27.2 simulator | Container scroll    | 51.3 → 44.7 |       11.4 → 1.8 |             23.0 → 27.0 |
| Desktop WebKit     | One button          | 60.0 → 60.0 |        8.9 → 1.1 |             18.0 → 18.0 |
| Desktop WebKit     | Drag across sibling | 60.0 → 60.0 |        8.5 → 1.4 |             18.0 → 18.0 |
| Desktop WebKit     | Group translation   | 60.0 → 60.0 |        9.2 → 1.3 |             18.0 → 18.0 |
| Desktop WebKit     | Container scroll    | 60.0 → 60.0 |        8.6 → 0.8 |             18.0 → 18.0 |

Submit time spans the background update through a nested microtask checkpoint
and includes synchronous browser waits. It excludes the preceding motion
write and subsequent compositor work. FPS measures requestAnimationFrame
cadence. Neither metric measures GPU execution time. Simulator runs shared
the host with background processes, so treat the numbers as directional.

The shared path made zero texture uploads during steady animation. The
control made one per frame. Both issued 16 lens draws and generated one
mipmap chain per frame. A separate WebGL background context still required
one upload per frame. In an additional simulator test, disabling drawing
buffer preservation produced 46.7 and 47.1 FPS against 46.8 and 46.5 FPS
with preservation, while Canvas 2D reached 54.6 and 55.5 FPS.

Each engine passed a 48-frame alternating red/blue test at a moving lens
center. Across 12 matched screenshots per engine, at most 36 of 1,944,000
pixels changed per image. The largest single-channel difference was 1/255.
The comparison included shifted stripes, two photos, reordering, overlap,
scrolling and foreground changes. It compared the two web paths only.

### Decision

Saving an upload does not by itself justify sharing the visible drawing
buffer. The prototype still hands the glass output to Canvas 2D and restores
the background at full size. A dedicated optics stage can size its buffer
to the atlas. The experiment does not isolate which GPU or compositor
operation dominates. Test presentation separately before adopting this
design. A useful next experiment would composite eligible optics directly
in a GPU pass while leaving interactive content and stacking in the DOM.
Keep the current path wherever ordering, clipping or foreground interleaving
prevents that. Recheck frame pacing and energy use on physical hardware.

This fixed-size, opaque experiment does not cover resize, device loss,
wide gamut, transparency, third-party GL state or the ordered layer mode
that writes patches back to its working texture. Never apply those patches
to a producer-owned background.

## Direct GPU composition for owned backgrounds

Follow-up experiment, 2026-12-19. The prototype lives outside the shipping
package. The earlier resident-texture experiment still copied an atlas to
Canvas 2D and restored the background into the same visible drawing buffer.
This test changed how the final image reaches the screen.

The background producer writes a texture in an exclusive WebGL 2 context.
The existing 16 optical draws sample that texture and write to a private
RGBA8 framebuffer at the usual 2× lens resolution. One instanced draw
presents the opaque background and the non-intersecting lenses to the 3×
visible buffer. Sample positions clamp within each tile before filtering.
A rounded rectangle coverage calculation takes the place of the CSS clip
for the optical image. The DOM still owns controls, labels, icons, shadows
and highlights.

When two controls cross, placing both optical faces behind all foregrounds
would expose lower text through the upper face. The pair keeps local
outputs while its guarded bounds intersect. During geometry-only updates
the prototype retains the other faces in a scene map. It rejoins the
separated lenses on the next eligible frame.

### Matched performance runs

Three runs per case, 0.8 s warmup and 3 s sampling per run, rotating the
three primary paths. The current path draws a moving stripe image into
Canvas 2D. The previous prototype and the new one move the same image by
integer offsets on the GPU. Each uses the same 16 labeled buttons and
frame notifications as the previous experiment. The final row per engine
uses an animated fragment shader writing directly into the background
texture, with one moving control. The two GPU routes were measured
separately for that workload.

| Environment        | Motion               | Current FPS | Shared texture FPS | Direct FPS | Direct P95 (ms) | Direct submit (ms) |
| ------------------ | -------------------- | ----------: | -----------------: | ---------: | --------------: | -----------------: |
| iOS 27.2 simulator | One button           |        53.0 |               48.2 |       60.0 |              17 |               0.50 |
| iOS 27.2 simulator | Drag across sibling  |        52.5 |               46.5 |       60.0 |              17 |               1.21 |
| iOS 27.2 simulator | Group translation    |        53.2 |               47.0 |       60.0 |              17 |               0.64 |
| iOS 27.2 simulator | Container scroll     |        53.3 |               46.8 |       60.0 |              17 |               0.40 |
| iOS 27.2 simulator | Generated background |           — |               48.8 |       60.0 |              17 |               0.39 |
| Desktop WebKit     | One button           |        60.0 |               60.0 |       60.0 |              18 |               1.24 |
| Desktop WebKit     | Drag across sibling  |        60.0 |               60.0 |       60.0 |              18 |               1.32 |
| Desktop WebKit     | Group translation    |        60.0 |               60.0 |       60.0 |              18 |               1.53 |
| Desktop WebKit     | Container scroll     |        60.0 |               60.0 |       60.0 |              18 |               0.69 |
| Desktop WebKit     | Generated background |           — |               60.0 |       60.0 |              18 |               0.93 |

The figures are medians. P95 describes animation callback intervals.
Submission covers the background update through a nested microtask
checkpoint, including synchronous browser waits. GPU execution, actual
display cadence and energy use require separate measurements. Simulator
load varied. Compare paths within this run.

### Transfer and fidelity checks

The moving asset costs one input blit in the direct path. The shader
producer removes this last blit. In the non-overlap generated case, the
instrumented WebGL upload, framebuffer blit and Canvas 2D output copy
counts were all zero per steady frame. The producer, mipmap chain,
16 optical draws and final instanced draw still run. Asset replacement,
initial mounting, local overlap and internal browser copies are separate
costs. On the simulator the drag averaged about 1.1 local copies per
frame over the tested motion, down from three on the current path.

- iOS simulator showed a maximum RGB channel difference of 23/255 overall and 1/255 outside a two CSS pixel band around each outline.
- Desktop WebKit showed a maximum RGB channel difference of 15/255 overall and 7/255 outside a two CSS pixel band around each outline.

Both engines used 12 fixed keyframes covering stripes, two photographs,
translations, overlap, stacking, radius changes and scrolling. A separate
48-frame alternating color test sampled a moving lens center. The direct
path passed every sample. The web controls remain in their original DOM
order. This test compared web paths without a SwiftUI reference.

Caching the browser's Path2D coverage at the physical size for each
distinct width, height and radius reduced the simulator peak to 2/255
on 11 of 12 scenes. A single moving face retained a 21/255 peak at the
edge. The current path gives that face an independent DOM canvas. On
desktop WebKit, the same mask increased peak errors on a stripe and a
photo, so these measurements do not justify one universal mask policy.
The separate simulator mask runs used fixed shape dimensions after warmup.
The three-run median was 60 FPS for each of the five mask workloads,
with no steady uploads. New dimensions can incur rasterization and upload
costs. Three additional generated-background keyframes compared the two
GPU paths, including a crossing. WebKit and Chromium hit tests reached the
front button before and after reversing z-order. Both engines returned all
16 buttons to direct output when they separated, and keyboard activation
continued to work.

### Adoption boundary

Keep direct composition experimental. A parent compositor needs a complete
paint-order contract before flattening any optical faces into the background.
The test assumes fixed extents, opaque content and translations. It budgets
an additional full-size RGBA8 attachment (about 7.4 MiB at 1080 × 1800).
A production design needs bounded atlas allocation, cleanup on removal and
context loss, handling of masks and clipping, and a fallback for unsupported
transforms, interleaved content, nested contexts and ordered refraction.
Require edge review and sustained physical-device tests before selection.

## Package integration and acceptance run

The experiment above is historical. The package now exports
`createGlassScene(canvas, foreground, options)` for dedicated opaque WebGL 2
producers. Ordinary marked backgrounds keep their prior selection rules.
The producer owns all pixels behind a transparent adjacent foreground and
grants Glass exclusive use of the context. See the package README for the
coordinate, repaint and teardown contract.

Non-intersecting faces share one instanced presentation. A one CSS pixel
guard separates nearby faces into local outputs before their DOM foregrounds
can conflict. Geometry is re-evaluated so separated faces can rejoin. There
is room for 31 direct faces plus the background. Unsupported groups use
local presentation. Allocation or rendering failures can leave the native
material in place. A lost context detaches its scene and restoration requires
a fresh producer frame. The application supplies an independent background
when the producer itself is unavailable.

A 1024 × 512 RGBA8 mask texture on iOS caches path coverage by physical
width, height and radius. Analytic coverage handles shapes without space
and is the default on desktop. The optical atlas retains the same two-pixel
density ceiling as ordinary lenses. A production pilot exposed WebKit
flushing microtasks between intersection callbacks. Mount-only batches
now coalesce before presentation while producer frames still flush together.

### Measured package build

The fixture imported the built public entry. Each engine ran 42 timed
trials across 16 labelled controls at DPR 3, with 800 ms warmup and 3 s of
measurement per trial. Entries show three-run medians of FPS / P95 interval
in ms / submission time in ms. The previous texture column uses the frozen
research producer. The generated scene has no Canvas 2D control.

| Engine             | Motion      | Canvas 2D         | Previous texture | Direct           |
| ------------------ | ----------- | ----------------- | ---------------- | ---------------- |
| iOS 27.2 Simulator | Single      | 53.3 / 22 / 11.44 | 44.5 / 26 / 2.03 | 60.0 / 17 / 0.94 |
| iOS 27.2 Simulator | Crossing    | 52.6 / 22 / 11.35 | 43.2 / 27 / 2.18 | 60.0 / 17 / 2.51 |
| iOS 27.2 Simulator | Translation | 52.6 / 22 / 11.94 | 46.1 / 25 / 2.25 | 60.0 / 17 / 1.01 |
| iOS 27.2 Simulator | Scrolling   | 50.0 / 23 / 11.64 | 43.6 / 27 / 1.68 | 60.0 / 17 / 0.82 |
| iOS 27.2 Simulator | Generated   | —                 | 45.8 / 25 / 1.99 | 60.0 / 17 / 0.97 |
| Desktop WebKit     | Single      | 60.0 / 18 / 8.31  | 60.0 / 18 / 1.06 | 60.0 / 18 / 1.69 |
| Desktop WebKit     | Crossing    | 60.0 / 18 / 8.64  | 60.0 / 18 / 1.15 | 60.0 / 18 / 2.14 |
| Desktop WebKit     | Translation | 60.0 / 18 / 8.75  | 60.0 / 18 / 1.38 | 60.0 / 18 / 2.25 |
| Desktop WebKit     | Scrolling   | 60.0 / 18 / 8.48  | 60.0 / 18 / 0.85 | 60.0 / 18 / 1.36 |
| Desktop WebKit     | Generated   | —                 | 60.0 / 18 / 1.35 | 60.0 / 18 / 2.15 |

The generated direct workload recorded no steady texture uploads, blits
or Canvas 2D handoffs. Moving an image still costs one blit per frame.
The iOS crossing averaged 1.12 local handoffs per frame. Scrolling recorded
an extra presentation in some windows (181 draws over 180 producer frames).
Counters include all observed calls during sampling. Submission covers the
producer through two microtask checkpoints, excluding the preceding motion
write and later system composition. Neither a GPU timer nor physical device
power measurements were used.

Both engines passed the 48-frame alternating color and position probe.
For twelve matched image-based frames per engine, iOS had a maximum
channel difference of 21/255, falling to 1/255 outside a two CSS pixel
contour band. Desktop WebKit reached 15/255 and 7/255 respectively.
Three additional generated frames compared with the previous texture
producer peaked at 22/255 on iOS and 12/255 on desktop. These tests compare
Web renderers, with no claim of native SwiftUI parity or physical iPhone
performance. Retain explicit opt-in until sustained device testing.
