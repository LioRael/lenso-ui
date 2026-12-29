import { initFromDevice, type Gpu } from "vgpu";

// One vgpu resource graph per device. The manager owns device destruction.
// Workers have independent realms and cannot share a window's GPUDevice.
const contexts = new WeakMap<GPUDevice, Promise<Gpu>>();
export function runtime(device: GPUDevice) {
  let pending = contexts.get(device);
  if (!pending) {
    pending = initFromDevice(device).then((gpu) => {
      void device.lost.then(() => {
        contexts.delete(device);
        gpu.dispose();
      });
      return gpu;
    });
    contexts.set(device, pending);
  }
  return pending;
}

let worker: Promise<Gpu> | undefined;
export function workerRuntime() {
  return (worker ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw Error("No worker WebGPU adapter");
    const device = await adapter.requestDevice();
    void device.lost.then(() => {
      worker = undefined;
    });
    return runtime(device);
  })());
}
