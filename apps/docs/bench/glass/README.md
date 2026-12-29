# Glass production workload

Use the same harness and lockfile for both revisions. Archive each build outside
the checkout before switching revisions. From each source tree, run
`bun install --frozen-lockfile` and `bun x turbo run build --filter=@lenso/ui-docs`.
The fixture imports the public UI package and uses production StyleX extraction.
Check the fixture's generated CSS and JS hashes as well as the source snapshot.
Run these commands from apps/docs with absolute paths in A and B.

```sh
node bench/glass/build.mjs "$A"
# Repeat the build in the candidate tree with "$B".
# Omit "$B" during the initial baseline. Use a new output directory per campaign.
SIM="$UDID" node bench/glass/run.mjs ios-sim "$OUT" 2 "$A" "$B"
ANDROID_SERIAL="$SERIAL" node bench/glass/run.mjs android "$OUT" 2 "$A" "$B"
HEADED=1 INPUT=1 node bench/glass/run.mjs mobile-chromium "$OUT" 2 "$A" "$B"
HEADED=1 INPUT=1 node bench/glass/run.mjs desktop-chromium "$OUT" 2 "$A" "$B"
node bench/glass/summarize.mjs "$OUT"
```

Keep each browser foregrounded. Run modes sequentially. Two rounds give ABBA.
The server uses a fresh loopback port and path, no-store responses and Android
reverse forwarding. iOS Simulator uses the booted Safari instance. Android uses
Chrome. Both keep browser processes warm. Cold measures navigation to the
first observed drag and fusion canvases, including fetching and module startup.
A null value means they were missing after the five-second observation window.
Playwright launches a fresh browser per sample. Mobile Chromium emulates a
390 × 844 CSS viewport, DPR 3 and touch on the host. Desktop uses 1280 × 800
at DPR 2. The corresponding WebKit modes use the same viewport settings.

Every run exercises 64 gradient cards, four menu opens and activations, four
1.5-second motion phases and eight unmount/remount cycles. Motion advances by
elapsed time on each animation callback. The number of writes varies with
throughput. A complete steady state has four visible renderer canvases and ten
fused members. Compare backends, dimensions, output pixels and restoration
counts before interpreting timing differences. A missing tile can reduce work.
The remount probe waits up to 1.2 seconds after membership returns. Release
counts cover attached nodes only.

Intervals use successive performance.now() readings inside rAF callbacks within
each phase. Raw rAF timestamps are also saved. Percentiles use nearest rank
over pooled intervals. Missed slots sum max(0, round(interval / 16.667 ms) - 1).
These numbers cannot establish hardware frame presentation. Synthetic menu
activation measures time to layout and the following callback. INPUT adds
a separate Playwright navigation with trusted clicks or taps, screenshots
and browser Event Timing entries above the 16 ms threshold where available.
Those durations are quantized estimates including presentation delay.
Renderer TaskDuration covers main-thread tasks during the workload. JS heap
is sampled before garbage collection. Neither measures whole-device usage.
GPU time, physical input-to-photon latency, power and thermal measurements
require separate instrumentation.

Chromium also records per-process CPU seconds from CDP, converted to milliseconds
for processes still alive at the end of the run. CPU spent by the GPU process
excludes device execution time. A second heap sample follows explicit garbage
collection after the timed run and before the trusted input probe.

Use `node bench/glass/profile.mjs "$OUT"/*.cpuprofile` to inspect the separate
Chromium remount probe. Compare matching static, menu and remounted screenshots
using `node bench/glass/pixels.mjs "$A_PNG" "$B_PNG"`. Compare baseline repeats
first to identify nondeterministic pixels. The changed count includes any
channel difference. over8 counts pixels where any RGBA channel differs by
more than eight code values.

Desktop opens the menu with Enter and clicks the first item. Touch uses two
taps. Pressing and releasing a mouse over the trigger can release over the
overlapping popup and close it before the activation check. INPUT_ONLY runs
just this interaction in Playwright. TRACE_INPUT adds event logging for
diagnosis. Keep both unset for comparisons.

Run VERIFY=1 separately on Playwright to inspect transferred bitmaps, scroll
reuse, single-layer edits and release across a remount. With REQUIRE_GPU=1
the check also requires a GPU reply, actual drawImage reuse and all four
canvases after remount. Keep this instrumentation out of timed runs.

## Production pages and optical checks

Save each docs build from apps/docs/out as an independent directory (DOCS_A
and DOCS_B). Use a clean OUT directory. Run timing passes sequentially, with
an unobscured browser and an unchanged monitor, power mode and browser version.
The page runner labels the second directory B regardless of its actual name.
Use one directory and one round before editing for the initial baseline.

```sh
for mode in mobile desktop; do
  TRACE=1 node bench/glass/pages.mjs "$mode" "$OUT/pages" 2 "$DOCS_A" "$DOCS_B"
done
node bench/glass/page-results.mjs "$OUT/pages" > "$OUT/pages.md"
ALLOC=1 TRACE=1 node bench/glass/pages.mjs mobile "$OUT/allocation" 1 "$DOCS_B"
node bench/glass/group.mjs "$OUT/groups" "$A" "$B"
node bench/glass/pose.mjs "$DOCS_B" "$OUT/pose"
for mode in chromium webkit; do
  node bench/glass/sync.mjs "$DOCS_B" "$OUT/sync-$mode" "$mode"
  VARIANTS=1 node bench/glass/audit.mjs "$DOCS_B" "$OUT/audit-$mode" "$mode"
done
node bench/glass/catalog.mjs "$OUT/audit-chromium" "$OUT/audit-webkit" > "$OUT/catalog.md"
```

The page probes use /cn and /cn/glass-lab without feature flags. Chromium
Display::FrameDisplayed events describe compositor output. The trace includes
settling time. DroppedFrame counts can include partial updates. Neither this
trace nor a callback proves panel refresh, touch latency or GPU execution time.
Use external display capture and device profiling for those. Group runs vary
only the number of fixture cells. Allocation sampling perturbs frame timing.

The separate visual pass measures a vertical alpha peak relative to the
dragged button. An offset over three CSS pixels is a review signal. Compare
the settled pose and adjacent members before attributing it to delay. The
scroll probe compares moving canvas samples with stationary references at the
same scroll offset. Identical backgrounds can make timing indeterminate.
TabBar screenshots isolate the label filter while holding the press. Catalog
entries describe the sampled previews, including missing states and errors.
A bound filter alone does not establish visible displacement.

## Consumer upgrade

From apps/docs, use a local H.264 test clip and the same packaged component
imports for both unmarked and marked cases. Safari opens a local report page
using macOS Launch Services. WebKit runs separately through Playwright.

```sh
node bench/glass/build.mjs "$OUT/consumer" consumer
ffmpeg -f lavfi -i testsrc2=size=320x260:rate=12:duration=2 -c:v libx264 -pix_fmt yuv420p -movflags faststart "$OUT/consumer/stripes.mp4"
for mode in safari chromium webkit; do
  node bench/glass/consumer.mjs "$OUT/consumer" "$OUT/$mode.json" "$mode"
done
```

Run `bun bench/glass/contour.mjs "$OUT/pages"` for stationary pill-model
residuals. For a separate GPU command diagnostic use
`GPU_TIMER=1 node bench/glass/pages.mjs mobile "$OUT/timers" 1 "$DOCS_A" "$DOCS_B"`.
Inspect each phase's gpu.stats for issued, ready and disjoint queries. Each
row contains the command start time, command name and GPU elapsed milliseconds.
Group by callback interval only for an estimate. Main-world WebGL2 commands
exclude workers, Canvas2D, native filters and the browser compositor. Keep
these measurements separate from the trace runs.

Native editors need a separate check because the DOM can contain an invisible
canvas with valid pixels. Build the public component example and compare the
normal, isolated and restored images for both fields. The test also edits
values, changes the background and removes the glass property.

```sh
node bench/glass/build.mjs "$OUT/fields" fields
node bench/glass/fields.mjs "$OUT/fields" "$OUT/field-qa"
```

The desktop route run puts the pointer at (436, 414) before settling. Keep it
there through the forward and reverse traces. Links crossing a stationary
pointer can cause hover changes and router module preloads. Older runs with
an uncontrolled pointer are useful for diagnosis only. Run the same harness
against both archived production sites.

The hover fixture checks inherited text color as a page scrolls under a fixed
public Glass component. It samples the actual texture after hover and exit,
then compares each with a forced repaint at the same position. An unchanged
blank texture fails the test.

```sh
node bench/glass/build.mjs "$OUT/hover" hover
for mode in chromium webkit; do
  node bench/glass/hover.mjs "$OUT/hover" "$OUT/hover-$mode" "$mode"
done
```

The library includes generated numeric corner, shadow and gradient values.
After changing static StyleX literals run `bun scripts/paint-descriptors.ts`
in packages/glass. Its typecheck verifies the generated output. Unknown or
overridden values take the computed-style path.

For 3, 5 and 10 moving-group comparisons use distinct directories. Each mode
runs A, B, B, A with identical transforms. Set DESKTOP=1 for 1280 × 850 DPR 2,
or omit it for the mobile viewport. GPU queries and compositor traces run
separately. The timer covers page-context WebGL commands only. Use successive
frame timestamps as bin boundaries and exclude incomplete edge intervals.

```sh
node bench/glass/group.mjs "$OUT/groups" "$A" "$B"
GPU_TIMER=1 node bench/glass/group.mjs "$OUT/group-gpu" "$A" "$B"
```

Run `node bench/glass/seek.mjs "$B"` separately. It reads back the outer
contour of a sleeping group after a paused seek, a keyframe edit and cancellation.

### Checking the shared renderer

Run instrumentation separately from timed comparisons. This checks all four
outputs, including fusion, and logs WebGPU queue submissions, external copies,
uploaded pixels and six-vertex lens draws independently of mip generation.
The WebGPU run also destroys the live device and checks that all four outputs
recover on a new WebGPU device without loading the WebGL 2 module. The WebGL run hides WebGPU before loading the same bundle.

```sh
HEADED=1 VERIFY=1 GLASS_BACKEND=webgpu node bench/glass/run.mjs mobile-chromium "$OUT/gpu" 1 "$B"
HEADED=1 VERIFY=1 GLASS_BACKEND=webgl node bench/glass/run.mjs mobile-chromium "$OUT/gl" 1 "$B"
```

### Optical reference

Use the same fixture on each revision. Capture a static gradient, grid and
lettering under small and large surfaces in both color schemes. Set
`GLASS_BACKEND` to the expected default for that build. Separate navigations
check that a WebGL hint cannot override WebGPU, unavailable WebGPU, adapter rejection and
native CSS paint with both GPU stages blocked. The test records requested
scene modules in `backends.json` and checks that the WebGPU path skips the
WebGL 2 scene module. Compare matching PNGs with `pixels.mjs`.

```sh
node bench/glass/build.mjs "$OUT/optics-site" optics
GLASS_BACKEND=webgpu node bench/glass/optics.mjs "$OUT/optics-site" "$OUT/optics"
node bench/glass/pixels.mjs "$OUT/optics/default-large.png" "$OUT/optics/explicit-large.png"
```

### Chromium context audit

Run `HEADED=1 node test/glass-vgpu.mjs` from `apps/docs` after building the
documentation site. Repeat with `CHANNEL=chrome` for installed Chrome.
The test instruments HTML and offscreen canvas requests in the page and
workers before application code runs. It checks ordinary lenses, fusion
fields, direct composition, overlap and nested menus. Any WebGL request
fails the run, including requests that return no context. Keep this
instrumentation separate from latency measurements.
