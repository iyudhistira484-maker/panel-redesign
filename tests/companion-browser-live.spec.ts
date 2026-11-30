import { WingsClient } from "../api/wings/client";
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
  test.setTimeout(55_000);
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
      const incidents = page.getByRole("region", { name: "Pusat Insiden" });
      const note = "Staging: pemeriksaan koneksi selesai.";
      await expect(
        incidents.getByText("2 catatan gangguan.", { exact: true }),
      ).toBeVisible();
      if (width === 1280) {
        await incidents.getByLabel("Catatan insiden").fill(note);
        await incidents.getByRole("button", { name: "Simpan catatan" }).click();
        await expect(incidents.getByText(note, { exact: true })).toBeVisible();
        await incidents
          .getByRole("button", { name: "Senyapkan notifikasi" })
          .click();
        await expect(
          incidents.getByText("Notifikasi disenyapkan.", { exact: true }),
        ).toBeVisible();
        const exportResult = await context.request.get(
          `${origin}/api/v1/companion/servers/${id}/incident-export`,
        );
        expect(exportResult.headers()["content-disposition"]).toContain(
          "attachment",
        );
        expect(await exportResult.json()).toMatchObject({
          serverId: id,
          notes: [expect.objectContaining({ note })],
          activity: expect.arrayContaining([
            expect.objectContaining({ status: "unreachable" }),
          ]),
        });
        const quick = page.getByRole("region", { name: "Aksi cepat" });
        const actionUrl = `${origin}/api/v1/companion/servers/${id}/quick-start`;
        const wings = new WingsClient({
          origin: "http://127.0.0.1:18080",
          tokenId: process.env.RELAY_WINGS_TEST_TOKEN_ID ?? "",
          token: process.env.RELAY_WINGS_TEST_TOKEN ?? "",
        });
        expect(await wings.state(id)).toBe("offline");
        try {
          await quick
            .getByRole("button", { name: "Mulai server", exact: true })
            .click();
          const action = page.waitForResponse(
            (response) => response.url() === actionUrl,
          );
          await quick.getByRole("button", { name: "Konfirmasi mulai" }).click();
          const reply = await action;
          expect(reply.status()).toBe(202);
          const pending = await reply.json();
          await expect(
            quick.getByText("Mulai belum terkonfirmasi."),
          ).toBeVisible();
          const replay = await context.request.post(actionUrl, {
            headers: { origin, "x-relay-request": "1" },
            data: { requestId: pending.requestId, confirm: true },
          });
          expect(replay.status()).toBe(202);
          expect(await replay.json()).toEqual(pending);
          await expect
            .poll(() => wings.state(id), { timeout: 10000 })
            .toBe("running");
          const conflict = await context.request.post(actionUrl, {
            headers: { origin, "x-relay-request": "1" },
            data: { requestId: crypto.randomUUID(), confirm: true },
          });
          expect(conflict.status()).toBe(409);
          await page.reload();
          await expect(
            quick.getByText("Mulai belum terkonfirmasi."),
          ).toBeVisible();
          await expect(
            quick.getByRole("button", { name: "Mulai server", exact: true }),
          ).toHaveCount(0);
          await quick
            .getByRole("button", { name: "Periksa hasil mulai" })
            .click();
          await expect(
            quick.getByText("Server teramati berjalan."),
          ).toBeVisible();
        } finally {
          if ((await wings.state(id)) !== "offline")
            await wings.power(id, "stop");
          await expect
            .poll(() => wings.state(id), { timeout: 12000 })
            .toBe("offline");
        }
      } else {
        await expect(incidents.getByText(note, { exact: true })).toBeVisible();
        await expect(
          incidents.getByRole("button", { name: "Simpan catatan" }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("region", { name: "Aksi cepat" }),
        ).toHaveCount(0);
        expect(
          (
            await context.request.post(
              `${origin}/api/v1/companion/servers/${id}/quick-start`,
              {
                headers: { origin, "x-relay-request": "1" },
                data: { requestId: crypto.randomUUID(), confirm: true },
              },
            )
          ).status(),
        ).toBe(403);
        const headers = { origin, "x-relay-request": "1" };
        expect(
          (
            await context.request.post(
              `${origin}/api/v1/companion/servers/${id}/incident-note`,
              { headers, data: { note: "unauthorized" } },
            )
          ).status(),
        ).toBe(403);
        expect(
          (
            await context.request.get(
              `${origin}/api/v1/companion/servers/${second}/incident-export`,
            )
          ).status(),
        ).toBe(404);
      }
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
