// Keep the pointer down until the press spring settles near a suspect pose.
// A merged outline can rise above the DOM box even without temporal lag.
import { chromium } from "playwright";
import { startStaticServer } from "../../test/static-server.mjs";
import { mkdir, writeFile } from "node:fs/promises";
const [site, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const server = await startStaticServer(site);
const browser = await chromium.launch({ headless: false });
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  await page.goto(server.base + "/cn/glass-lab", { waitUntil: "domcontentloaded" });
  const item = page.getByRole("button", { name: "拖动收藏按钮" });
  await item.waitFor();
  await page.waitForTimeout(1400);
  const separate = page.getByRole("button", { name: "分开", exact: true });
  if (await separate.count()) await separate.first().click();
  await item.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  const box = await item.boundingBox(),
    x = box.x + box.width / 2,
    y = box.y + box.height / 2;

  const samples = [];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const [dx, dy] of [
    [-84, 0],
    [-45, 44],
    [50, 80],
    [83.75, 20],
    [89.5, 22],
    [90, 22],
    [95, 0],
    [102, 0],
    [-80, 0],
  ]) {
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.waitForTimeout(650);
    samples.push(
      await page.evaluate(() => {
        const n = document.querySelector('[aria-label="拖动收藏按钮"]'),
          root = n.parentElement;
        const edge = root.querySelector("[data-lenso-glass-outline]");
        const box = n.getBoundingClientRect(),
          r = edge?.getBoundingClientRect();
        let peak = null;
        if (r?.width && edge.width && edge.height) {
          const ctx = edge.getContext("2d");
          const x = Math.floor(((box.x + box.width / 2 - r.x) * edge.width) / r.width);
          if (ctx && x >= 0 && x < edge.width) {
            const data = ctx.getImageData(x, 0, 1, edge.height).data;
            let max = 0;
            for (let i = 0; i < data.length; i += 4) {
              const y = r.y + ((i / 4 + 0.5) * r.height) / edge.height - box.y;
              if (Math.abs(y) < 16 && data[i + 3] > max) {
                max = data[i + 3];
                peak = y;
              }
            }
          }
        }

        return {
          box: box.toJSON(),
          peak,
          neighbors: [...root.querySelectorAll("[data-lenso-glass-fused]")]
            .filter((a) => a !== n)
            .map((a) => a.getBoundingClientRect().toJSON()),
        };
      }),
    );
    await page.screenshot({ path: out + "/" + samples.length + ".png" });
  }
  await page.mouse.up();
  await page.waitForTimeout(800);
  await page.screenshot({ path: out + "/rest.png" });
  await writeFile(out + "/poses.json", JSON.stringify(samples));
} finally {
  await browser.close();
  await server.close();
}
