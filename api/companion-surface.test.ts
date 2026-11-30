import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "./app";

test("companion-only mode rejects unrelated registered operations before authentication", async () => {
  const app = await createApp({
    companionOnly: true,
    pool: {} as never,
    origin: "https://relay.example.test",
    key: Buffer.alloc(32),
    pepper: Buffer.alloc(32, 1),
    deliverReset: async () => {},
  });
  try {
    for (const [method, url] of [
      ["GET", "/api/v1/account/application-keys"],
      ["GET", "/api/v1/account/keys"],
      ["POST", "/api/v1/auth/forgot-password"],
    ] as const) {
      const reply = await app.inject({ method, url });
      assert.equal(reply.statusCode, 404);
      assert.deepEqual(reply.json(), { error: "not_found" });
    }
    assert.equal(
      (await app.inject({ url: "/api/v1/account" })).statusCode,
      401,
    );
  } finally {
    await app.close();
  }
});
