// Mount the demo against the dev server's real modules and styles. The docs
// router can replace an injected fixture when hydration or navigation finishes.
export async function openMenuFixture(page, base) {
  const url = new URL("/test/menu-fixture.html", base).href;
  await page.route(url, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><head><script type="module" src="/@id/@vitejs/plugin-react/preamble"></script><link rel="stylesheet" href="/src/styles/global.css"><link rel="stylesheet" href="/virtual:stylex.css"></head><body><div id="fixture"></div></body></html>',
    }),
  );
  await page.goto(url);
}
