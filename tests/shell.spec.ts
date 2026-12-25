import { expect, test } from "@playwright/test";

test("the shell loads without an error or a failed request", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("requestfailed", (request) => problems.push(request.url()));
  page.on("response", (response) => {
    if (!response.ok()) problems.push(`${response.status()} ${response.url()}`);
  });

  await page.goto("/", { waitUntil: "networkidle" });

  await expect(page.getByRole("heading", { name: "rdlit" })).toBeVisible();
  expect(problems).toEqual([]);
});

test("the theme follows the system", async ({ page }) => {
  const lightness = () =>
    page.evaluate(() => {
      const [red = 0] = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/gu) ?? [];
      return Number(red) / 255;
    });
  await page.goto("/");

  await page.emulateMedia({ colorScheme: "light" });
  expect(await lightness()).toBeGreaterThan(0.9);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await lightness()).toBeLessThan(0.2);
});

test("the page refuses an injected script", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = 'document.title = "injected"';
    document.body.append(script);
  });

  await expect(page).toHaveTitle("rdlit");
});

test("another site cannot frame the page", async ({ page, baseURL }) => {
  await page.setContent(`<iframe src="${baseURL}"></iframe>`);
  await expect.poll(() => page.frames()[1]?.url()).toBe("chrome-error://chromewebdata/");
});

test("a second visit loads the hashed assets from the browser cache", async ({ page }) => {
  const transferredAssets = () =>
    page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .filter((entry) => entry instanceof PerformanceResourceTiming)
        .filter(({ name, transferSize }) => name.includes("/immutable/") && transferSize > 0)
        .map(({ name }) => name),
    );

  await page.goto("/", { waitUntil: "networkidle" });
  expect(await transferredAssets()).not.toEqual([]);
  await page.goto("/", { waitUntil: "networkidle" });
  expect(await transferredAssets()).toEqual([]);
});

test("an unknown path answers 404", async ({ page }) => {
  const response = await page.goto("/unknown/path");
  expect(response?.status()).toBe(404);
  await expect(page.getByText("Not Found")).toBeVisible();
});
