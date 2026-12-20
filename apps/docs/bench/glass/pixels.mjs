import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const [a, b] = process.argv.slice(2);
if (!a || !b) throw Error("pixels.mjs <reference.png> <candidate.png>");
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const stats = await page.evaluate(
    async (sources) => {
      const images = await Promise.all(
        sources.map(async (src) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          return image;
        }),
      );
      const { width, height } = images[0];
      if (width !== images[1].width || height !== images[1].height)
        throw Error("Different dimensions");
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const [left, right] = images.map((image) => {
        ctx.clearRect(0, 0, width, height);
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, width, height).data;
      });
      let changed = 0,
        over8 = 0,
        max = 0,
        sum = 0;
      for (let i = 0; i < left.length; i += 4) {
        let peak = 0;
        for (let j = i; j < i + 4; j++) {
          const d = Math.abs(left[j] - right[j]);
          sum += d;
          peak = Math.max(peak, d);
        }
        max = Math.max(max, peak);
        if (peak) changed++;
        if (peak > 8) over8++;
      }
      return { width, height, changed, over8, max, meanAbsolute: sum / left.length };
    },
    [a, b].map((f) => "data:image/png;base64," + readFileSync(f, "base64")),
  );
  console.log(stats);
} finally {
  await browser.close();
}
