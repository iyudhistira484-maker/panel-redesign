import assert from "node:assert/strict";
import { test } from "node:test";
import { productionCompanionOptions } from "./companion-production";

test("production candidate fails closed and uses a bounded, dedicated loopback database", () => {
  const env = {
    RELAY_ENV: "production",
    RELAY_COMPANION_PRODUCTION_OPT_IN: "1",
    RELAY_COMPANION_DATABASE_URL:
      "mysql://relay_candidate:fixture@127.0.0.1/relay_companion_candidate",
  };
  assert.throws(() =>
    productionCompanionOptions({
      ...env,
      RELAY_COMPANION_PRODUCTION_OPT_IN: "0",
    }),
  );
  for (const bad of [
    "mysql://root:fixture@127.0.0.1/relay_companion_candidate",
    "mysql://relay_candidate:fixture@127.0.0.1/panel",
    "mysql://relay_candidate:fixture@db.example.test/relay_companion_candidate",
  ]) {
    assert.throws(() =>
      productionCompanionOptions({ ...env, RELAY_COMPANION_DATABASE_URL: bad }),
    );
  }
  assert.equal(productionCompanionOptions(env).connectionLimit, 4);
  assert.equal(productionCompanionOptions(env).queueLimit, 16);
});

test("candidate migrations cannot downgrade or initialize without opt-in", async () => {
  const { migrate } = await import("./migrate");
  const forbiddenPool = {
    getConnection: () =>
      assert.fail("guard must run before opening a connection"),
  } as never;
  await assert.rejects(
    migrate(forbiddenPool, "down", "companion-candidate"),
    /only supports up/,
  );
  await assert.rejects(
    migrate(forbiddenPool, "up", "companion-candidate"),
    /explicit opt-in/,
  );
});
