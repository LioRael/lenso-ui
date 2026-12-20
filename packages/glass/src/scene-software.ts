import { desktopToneParameters, toneParameters, toneTables } from "./material-tone.js";
import { transmissionProfile } from "./scene-plan.js";
import { peakTransmissionBend } from "./scene-scatter.js";
import type { LensSample, SceneTexture, Stage } from "./scene-plan.js";

const stages = new WeakMap<Document, Stage>();
const clamp = (n: number) => Math.min(1, Math.max(0, n));

// The software stage shares the source, damage tracking, lens coordinates and
// presentation contract with the shaders. Build only the levels in use.
export function softwareStage(doc: Document): Stage {
  const previous = stages.get(doc);
  if (previous) return previous;
  const textures = new WeakMap<SceneTexture, (level: number) => ImageData>();
  function surface() {
    const pen = doc.createElement("canvas").getContext("2d", { willReadFrequently: true });
    if (!pen) throw new Error("Canvas 2D unavailable");
    return pen;
  }
  const stage: Stage = {
    backend: "canvas2d",
    maximum: 8192,
    failed: new Set(),
    allocate() {
      const source = surface();
      const levels = new Map<number, ImageData>();
      const texture: SceneTexture = {
        upload(input, w, h) {
          source.canvas.width = w;
          source.canvas.height = h;
          source.drawImage(input, 0, 0, w, h);
          levels.clear();
          return true;
        },
        patchSource(input, { left, top, right, bottom }) {
          source.clearRect(left, top, right - left, bottom - top);
          source.drawImage(
            input,
            left,
            top,
            right - left,
            bottom - top,
            left,
            top,
            right - left,
            bottom - top,
          );
          levels.clear();
        },
        patch(input, x, y) {
          source.clearRect(x, y, input.width, input.height);
          source.drawImage(input, x, y);
          levels.clear();
        },
        dispose() {
          levels.clear();
          source.canvas.width = 0;
          textures.delete(texture);
        },
      };
      textures.set(texture, (level) => {
        const lod = Math.max(0, Math.round(level));
        const cached = levels.get(lod);
        if (cached) return cached;
        const pen = lod ? surface() : source;
        if (lod) {
          pen.canvas.width = Math.max(1, Math.round(source.canvas.width / 2 ** lod));
          pen.canvas.height = Math.max(1, Math.round(source.canvas.height / 2 ** lod));
          pen.imageSmoothingQuality = "high";
          pen.drawImage(source.canvas, 0, 0, pen.canvas.width, pen.canvas.height);
        }
        const image = pen.getImageData(0, 0, pen.canvas.width, pen.canvas.height);
        levels.set(lod, image);
        return image;
      });
      return texture;
    },
    draw(tiles, width, height) {
      const pen = surface();
      pen.canvas.width = width;
      pen.canvas.height = height;
      let offset = 0;
      for (const tile of tiles) {
        const p = tile.params;
        const level = textures.get(tile.texture)!;
        const out = pen.createImageData(p.width, p.height);
        refract(out, p, level(p.finest + p.soft), p.transmission ? level(p.finest) : undefined);
        pen.putImageData(out, offset, 0);
        tile.present(pen.canvas, offset, 0);
        offset += p.width;
      }
    },
  };
  stages.set(doc, stage);
  return stage;
}

function sample(image: ImageData, u: number, v: number, c: number) {
  const { width, height, data } = image;
  const x = Math.max(0, Math.min(width - 1, u * width - 0.5)),
    y = Math.max(0, Math.min(height - 1, v * height - 0.5));
  const i = Math.floor(x),
    j = Math.floor(y),
    a = x - i,
    b = y - j;
  const at = 4 * (i + j * width) + c,
    right = i + 1 < width ? 4 : 0,
    down = j + 1 < height ? 4 * width : 0;
  return (
    ((1 - a) * data[at]! + a * data[at + right]!) * (1 - b) +
    ((1 - a) * data[at + down]! + a * data[at + down + right]!) * b
  );
}

function refract(out: ImageData, p: LensSample, broad: ImageData, detail?: ImageData) {
  const [offsetX, offsetY] = p.anchor ?? [0, 0];
  const [kx, ky] = p.perspective ?? [0, 0];
  const [a, b, cx, d] = p.axes ?? [1, 0, 0, 1];
  const hw = p.width / 2,
    hh = p.height / 2;
  const desktop = p.mac ? desktopToneParameters(p.dark, p.clarity) : undefined;
  const tone = toneParameters({ mode: "light", size: p.size, clarity: p.dark ? 1 : p.clarity });
  const tables = toneTables(p.size);
  const rgb = [0, 0, 0];
  const { falloff } = transmissionProfile(p);
  for (let y = 0, i = 0; y < p.height; y++)
    for (let x = 0; x < p.width; x++, i += 4) {
      const dx = x + 0.5 - hw,
        dy = y + 0.5 - hh;
      const ax = Math.abs(dx) - hw,
        ay = Math.abs(dy) - hh;
      const qx = Math.max(0, ax + p.turn),
        qy = Math.max(0, ay + p.turn);
      const length = Math.sqrt(qx * qx + qy * qy);
      const field = p.fusion?.sample((x + 0.5) / p.scale, (y + 0.5) / p.scale);
      const nx = field?.nx ?? Math.sign(dx) * (length ? qx / length : +(ax > ay)),
        ny = field?.ny ?? Math.sign(dy) * (length ? qy / length : +(ay >= ax));
      const distance = field
        ? field.distance * p.scale
        : p.radius -
          Math.hypot(Math.max(0, ax + p.radius), Math.max(0, ay + p.radius)) -
          Math.min(0, Math.max(ax, ay) + p.radius);
      const t = clamp(distance / Math.max(0.001, p.depth));
      const pull = p.bend * (1 - Math.sqrt((2 - t) * t));
      const u = (p.originX + hw) / p.spanX,
        v = (p.originY + hh) / p.spanY;
      const px = dx / p.zoom - offsetX,
        py = dy / p.zoom - offsetY;
      const tx = (a * px + cx * py) / p.spanX,
        ty = (b * px + d * py) / p.spanY;
      const mx = (a * nx + cx * ny) / p.spanX,
        my = (b * nx + d * ny) / p.spanY;
      const w = 1 + kx * px + ky * py,
        dw = kx * nx + ky * ny;
      const du = mx * pull,
        dv = my * pull;
      const shift = detail ? 0 : 1;
      const ray = Math.min(1, t * falloff);
      const transmitted =
        p.bend * (1 - ray) ** 3 * (peakTransmissionBend - ray * (0.65 - 0.55 * ray));
      const direct = p.perspective ? 1 / Math.max(0.00001, w - dw * transmitted) : 1;
      for (let c = 0; c < 3; c++) {
        const s = shift + (p.rim ? 1 - c * 0.5 : c - 1) * p.split;
        const inv = p.perspective ? 1 / Math.max(0.00001, w - dw * pull * s) : 1;
        const value = sample(broad, u + (tx - du * s) * inv, v + (ty - dv * s) * inv, c);
        rgb[c] =
          (detail
            ? value +
              (sample(
                detail,
                u + (tx - mx * transmitted) * direct,
                v + (ty - my * transmitted) * direct,
                c,
              ) -
                value) *
                p.transmission
            : value) / 255;
      }
      const alpha = p.perspective ? 1 / Math.max(0.00001, w - dw * pull * shift) : 1;
      out.data[i + 3] = sample(
        broad,
        u + (tx - du * shift) * alpha,
        v + (ty - dv * shift) * alpha,
        3,
      );
      if (desktop) {
        const gray = (rgb[0]! + rgb[1]! + rgb[2]!) / 3;
        const base = gray * desktop.gain + desktop.bias;
        for (let c = 0; c < 3; c++)
          out.data[i + c] = 255 * clamp(base + (rgb[c]! - gray) * desktop.chroma);
        continue;
      }
      const luma = (rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722) * 8;
      const lo = Math.min(7, Math.floor(luma)),
        f = luma - lo;
      const brightness = tables.brightness[lo]! * (1 - f) + tables.brightness[lo + 1]! * f;
      const chroma = tables.chroma[lo]! * (1 - f) + tables.chroma[lo + 1]! * f;
      let grey = 0;
      for (let c = 0; c < 3; c++) {
        const value = rgb[c]!;
        const linear = clamp(clamp((value - 0.5) * tone.contrast + 0.5) * tone.brightness);
        if (p.dark) out.data[i + c] = 255 * clamp(brightness + (value - luma / 8) * chroma);
        rgb[c] = linear;
        grey += linear * (c === 0 ? 0.2126 : c === 1 ? 0.7152 : 0.0722);
      }
      for (let c = 0; c < 3; c++) {
        const value = 255 * clamp(grey + (rgb[c]! - grey) * tone.saturation);
        out.data[i + c] = p.dark ? out.data[i + c]! * (1 - p.clarity) + value * p.clarity : value;
      }
    }
}
