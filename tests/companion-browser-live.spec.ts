import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";

test.use({
  ignoreHTTPSErrors: true,
  trace: "off",
  screenshot: "off",
  video: "off",
});
test("companion desktop and mobile mirror scoped Pterodactyl inventory", async ({
  browser,
}) => {
  test.skip(
    process.env.RELAY_WINGS_BROWSER !== "1",
    "Disposable Pterodactyl staging only",
  );
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  const origin = "https://127.0.0.1:4443",
    base = `${origin}/companion/`;
  const {
    RELAY_BROWSER_FIXTURE_ID: id,
    RELAY_BROWSER_SECOND_FIXTURE_ID: second,
    RELAY_BROWSER_FIXTURE_PASSWORD: password,
  } = process.env;
  assert.ok(id && second && password);
  for (const [email, width] of [
    ["adoption@example.test", 1280],
    ["collaborator@example.test", 390],
  ] as const) {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width, height: 844 },
    });
    try {
      const page = await context.newPage();
      await page.goto(base);
      await page.getByLabel("Email", { exact: true }).fill(email);
      await page.getByLabel("Kata sandi", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Masuk", exact: true }).click();
      const list = page.getByRole("list", { name: "Daftar server" });
      await expect(list.locator(`a[href="#/server/${id}"]`)).toBeVisible();
      if (width === 390)
        await expect(list.locator(`a[href="#/server/${second}"]`)).toHaveCount(
          0,
        );
      const search = page.getByRole("searchbox", { name: "Cari server" });
      await search.fill("no-result-for-fixture");
      await expect(
        page.getByText("Tidak ada server yang cocok."),
      ).toBeVisible();
      await search.clear();
      await page
        .getByLabel("Status", { exact: true })
        .selectOption("suspended");
      await expect(
        page.getByText("Tidak ada server yang cocok."),
      ).toBeVisible();
      await page.getByLabel("Status", { exact: true }).selectOption("");
      await list.locator(`a[href="#/server/${id}"]`).click();
      await expect(
        page.getByRole("link", { name: "Buka di Pterodactyl" }),
      ).toHaveAttribute(
        "href",
        `http://127.0.0.1:13202/server/${id.slice(0, 8)}`,
      );
      const timeline = page.getByRole("region", { name: "Timeline Kesehatan" });
      for (const protocol of ["HTTP", "TCP"]) {
        await expect(
          timeline.getByText(`${protocol} · Sehat`, { exact: true }),
        ).toHaveCount(2);
        await expect(
          timeline.getByText(`${protocol} · Tidak terjangkau`, { exact: true }),
        ).toHaveCount(1);
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      if (width === 390) {
        await page.goto(`${base}#/server/${second}`);
        await expect(page.getByRole("alert")).toHaveText(
          "Server tidak ditemukan atau tidak diizinkan.",
        );
        await expect(
          page.getByRole("link", { name: "Buka di Pterodactyl" }),
        ).toHaveCount(0);
      } else {
        await page.route("**/api/v1/companion/servers", (route) =>
          route.fulfill({
            status: 502,
            json: { error: "upstream_unavailable" },
          }),
        );
        await page.getByRole("link", { name: /Semua server/ }).click();
        await expect(page.getByRole("alert")).toHaveText(
          "Pterodactyl tidak dapat dihubungi.",
        );
        await page.unroute("**/api/v1/companion/servers");
        await page.getByRole("button", { name: "Perbarui" }).click();
        await expect(list.locator(`a[href="#/server/${id}"]`)).toBeVisible();
      }
    } finally {
      await context.close();
    }
  }
});
