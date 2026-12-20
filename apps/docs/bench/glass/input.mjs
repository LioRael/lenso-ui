// Separate navigation keeps instrumentation out of the timed animation phases.
export async function measureInput(page, url, mobile, filename) {
  if (process.env.TRACE_INPUT) {
    page.on("console", (m) => console.log(m.text().slice(0, 150)));
    await page.addInitScript(() => {
      for (const event of ["pointerdown", "pointerup", "click", "focusin", "focusout"])
        addEventListener(
          event,
          (e) =>
            console.log(
              performance.now(),
              event,
              e.target.tagName,
              e.target.id,
              e.target.getAttribute("role"),
              document.querySelector("#actions")?.getAttribute("aria-expanded"),
            ),
          true,
        );
    });
  }
  await page.goto(url.split("?")[0]);
  await page.waitForSelector("[data-lenso-glass-fusion] canvas[data-glass-renderer]");
  await page.evaluate(() => {
    window.inputEvents = [];
    if (PerformanceObserver.supportedEntryTypes.includes("event")) {
      window.eventObserver = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.interactionId) window.inputEvents.push({ ...e.toJSON(), targetId: e.target?.id });
        }
      });
      window.eventObserver.observe({ type: "event", durationThreshold: 16 });
    }
  });
  await page.waitForTimeout(500);
  await page.screenshot({ path: filename + ".png" });
  for (let i = 0; i < 4; i++) {
    const trigger = page.locator("#actions");
    if (mobile) await trigger.tap();
    else await trigger.press("Enter");
    await page.getByRole("menu").waitFor({ timeout: 5000 });
    await page.waitForTimeout(400);
    if (i === 0) await page.screenshot({ path: filename + "-menu.png" });
    const item = page.getByRole("menuitem").first();
    if (mobile) await item.tap();
    else await item.click();
    await page.getByRole("menu").waitFor({ state: "hidden" });
    await page.waitForTimeout(400);
    if ((await page.locator("body").getAttribute("data-selected")) !== "yes")
      throw Error("Item did not activate");
    await page.evaluate(() => delete document.body.dataset.selected);
  }
  return page.evaluate(() => ({
    events: window.inputEvents,
    supported: !!window.eventObserver,
    issues: window.issues,
    audit: window.workload.audit(),
  }));
}

// Always last. Sampling the JS stack perturbs timings.
export async function profileMount(page, session, filename) {
  const { writeFile } = await import("node:fs/promises");
  await page.evaluate(() => window.workload.unmount());
  await page.waitForTimeout(200);
  await session.send("Profiler.enable");
  await session.send("Profiler.start");
  const mount = await page.evaluate(async () => {
    const start = performance.now();
    window.workload.mount();
    const sync = performance.now() - start;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { sync, twoCallbacks: performance.now() - start, ...window.workload.audit() };
  });
  const { profile } = await session.send("Profiler.stop");
  await session.send("Profiler.disable");
  await writeFile(filename + ".cpuprofile", JSON.stringify(profile));
  await page.waitForTimeout(1300);
  await page.screenshot({ path: filename + "-remount.png" });
  return { mount, settled: await page.evaluate(() => window.workload.audit()) };
}
