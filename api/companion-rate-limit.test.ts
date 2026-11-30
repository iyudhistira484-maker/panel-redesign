import assert from "node:assert/strict";
import { test } from "node:test";
import { createApp } from "./app";

test("anonymous companion requests are denied and overflow is throttled per address", async () => {
  const app = await createApp({
    pool: {} as never, // Anonymous requests must not need the database.
    origin: "https://relay.example.test",
    key: Buffer.alloc(32, 1),
    pepper: Buffer.alloc(32, 2),
    deliverReset: async () => {},
    pterodactylCompanion: {
      origin: "https://panel.example.test",
      credentials: async () =>
        assert.fail("Anonymous request attempted to resolve a credential"),
    },
  });
  try {
    const read = (remoteAddress: string) =>
      app.inject({ url: "/api/v1/companion/servers", remoteAddress });
    for (let count = 0; count < 20; count++) {
      assert.equal((await read("127.0.0.9")).statusCode, 401);
    }
    const overflow = await Promise.all(
      Array.from({ length: 4 }, () => read("127.0.0.9")),
    );
    for (const reply of overflow) {
      assert.equal(reply.statusCode, 429);
      assert.deepEqual(reply.json(), { error: "rate_limited" });
    }
    assert.equal((await read("127.0.0.10")).statusCode, 401);
  } finally {
    await app.close();
  }
});
