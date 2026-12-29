---
"@lenso/glass": minor
---

Render existing glass controls and fused groups from local scenes by default. Sample layered text, CSS backgrounds, SVG shapes and live media. Use vgpu on WebGPU and load the WebGL 2 scene renderer only when WebGPU is absent. Use native CSS paint when both GPU stages are unavailable. Add size-dependent refraction and reflected edge highlights on both GPU paths. No component changes or scene setup are required. Remove per-lens media mirrors for standalone surfaces, support producer damage hints, and keep native paint when a source cannot be sampled.

Add `createVgpuScene` for direct composition with automatic overlap splitting. Use vgpu for live rims, captures, background rasterization and worker fusion fields. Retry a lost shared WebGPU device once. A WebGL hint cannot override WebGPU availability. The synchronous `createGlassScene` API accepts WebGL 2 producers only in environments without WebGPU.
