// The initial contour is synchronous so a newly visible group has a rim.
// Reuse only immutable optical pixels across remounts, never DOM or worker buffers.
import {
  fusionContourPixels,
  type FusionContourImage,
  type FusionContourInput,
} from "./fusion-contour-pixels.js";
import type { GeometrySampler } from "./optical-fields.js";

const budget = 4 * 1024 * 1024;
const images = new Map<string, FusionContourImage>();
let bytes = 0;
export function initialContour(input: FusionContourInput, sample: GeometrySampler) {
  const { width, height, shape } = input;
  const key = JSON.stringify(input);
  const hit = images.get(key);
  if (hit) {
    images.delete(key);
    images.set(key, hit);
    return hit;
  }
  const image = fusionContourPixels(width, height, shape, sample);
  const size = image.data.byteLength + key.length * 2;
  if (size <= budget) {
    while (bytes + size > budget || images.size >= 16) {
      const [old, value] = images.entries().next().value!;
      bytes -= value.data.byteLength + old.length * 2;
      images.delete(old);
    }
    images.set(key, image);
    bytes += size;
  }
  return image;
}
