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
    page.evaluate(() =>
      Number(/^oklch\(([\d.]+)/u.exec(getComputedStyle(document.body).backgroundColor)?.[1]),
    );
  await page.goto("/");

  await page.emulateMedia({ colorScheme: "light" });
  expect(await lightness()).toBeGreaterThan(0.9);
  await page.emulateMedia({ colorScheme: "dark" });
  expect(await lightness()).toBeLessThan(0.2);
});

test("the page refuses an injected script and is isolated", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const script = document.createElement("script");
    script.textContent = 'document.title = "injected"';
    document.body.append(script);
  });

  await expect(page).toHaveTitle("rdlit");
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
});

test("another site cannot frame the page", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
});

test("browsers keep hashed assets and revalidate the page", async ({ page }) => {
  const script = page.waitForResponse(/\/_app\/immutable\/.*\.js$/u);
  const response = await page.goto("/");

  expect((await script).headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(response?.headers()["cache-control"]).toContain("must-revalidate");
});

test("an unknown path answers 404", async ({ page }) => {
  const response = await page.goto("/unknown/path");
  expect(response?.status()).toBe(404);
  await expect(page.getByText("Not Found")).toBeVisible();
});
