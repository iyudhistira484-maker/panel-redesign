import { UUID_V4 } from "./wings/client";
import { productionCompanionPool } from "./companion-production";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "./app";
import { companionHealth } from "./companion-health";
import { rows, stagingPool } from "./db";
import { keyFrom } from "./security";
import { stagingMail } from "./staging-mail";
import { readCompanionConfig } from "./companion-config";

async function main() {
  const production = process.env.RELAY_ENV === "production";
  if (!production && process.env.RELAY_ENV !== "staging")
    throw new Error("Select a Companion runtime environment");
  if (production && process.env.RELAY_COMPANION_PRODUCTION_OPT_IN !== "1")
    throw new Error("Production Companion requires explicit opt-in");
  const file = process.env.RELAY_COMPANION_CONFIG ?? "";
  const initial = await readCompanionConfig(file);
  const origin = process.env.RELAY_ORIGIN ?? "";
  const port = Number(process.env.RELAY_API_PORT ?? 3200);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid port");
  const pool = production
    ? productionCompanionPool(process.env)
    : stagingPool();
  const mail = production ? undefined : stagingMail(origin);
  if (production) {
    const versions = await rows<{ version: number; state: string }>(
      pool,
      "SELECT version,state FROM relay_migrations ORDER BY version",
    );
    if (
      versions.length !== 57 ||
      versions.some(
        (row, index) => row.version !== index + 1 || row.state !== "ready",
      )
    )
      throw new Error(
        "Candidate schema must be provisioned before serving traffic",
      );
  }
  const startId = process.env.RELAY_COMPANION_START_SERVER ?? "";
  const startEnabled = process.env.RELAY_COMPANION_ENABLE_START === "1";
  if (production && startEnabled && !UUID_V4.test(startId))
    throw new Error("An approved start server UUID is required");
  const health = companionHealth(pool, initial.targets);
  const app = await createApp({
    companionOnly: true,
    pool,
    origin,
    key: keyFrom(process.env.RELAY_TOTP_KEY, "RELAY_TOTP_KEY"),
    pepper: keyFrom(process.env.RELAY_TOKEN_PEPPER, "RELAY_TOKEN_PEPPER"),
    deliverReset:
      mail?.deliverReset ??
      (async () => {
        throw new Error("Password reset is disabled in Companion");
      }),
    pterodactylCompanion: {
      origin: initial.upstream,
      health,
      quickActions: production
        ? startEnabled
          ? { allowedServers: new Set([startId]) }
          : undefined
        : {},
      credentials: async (id) => {
        try {
          const current = await readCompanionConfig(file);
          return current.upstream === initial.upstream
            ? current.accounts[id]
            : undefined;
        } catch {
          return undefined;
        }
      },
    },
  });
  app.get("/companion/", async (_req, reply) =>
    reply
      .type("text/html; charset=utf-8")
      .send(await readFile("dist-companion/index.html")),
  );
  app.get<{ Params: { asset: string } }>(
    "/companion/assets/:asset",
    async (req, reply) => {
      const asset = req.params.asset;
      if (!/^[A-Za-z0-9_-]+\.(js|css)$/.test(asset))
        return reply.code(404).send();
      try {
        return reply
          .type(asset.endsWith(".css") ? "text/css" : "text/javascript")
          .send(await readFile(join("dist-companion/assets", asset)));
      } catch {
        return reply.code(404).send();
      }
    },
  );
  let maintenance: Promise<void> | undefined;
  async function sweep() {
    const connection = await pool.getConnection();
    let locked = false;
    try {
      const [result] = await rows<{ acquired: number }>(
        connection,
        "SELECT GET_LOCK(CONCAT(DATABASE(), ':companion-health'),0) AS acquired",
      );
      locked = result?.acquired === 1;
      if (!locked) return;
      const started = performance.now();
      await health.sample();
      await connection.execute(
        "DELETE FROM companion_health_checks WHERE checked_at < CURRENT_TIMESTAMP - INTERVAL 90 DAY ORDER BY checked_at,id LIMIT 256",
      );
      console.log(
        JSON.stringify({
          event: "companion_health_cycle",
          targets: initial.targets.length,
          elapsedMs: Math.round(performance.now() - started),
        }),
      );
    } finally {
      try {
        if (locked)
          await connection.execute(
            "SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':companion-health'))",
          );
        connection.release();
      } catch {
        connection.destroy();
        console.error(
          JSON.stringify({ event: "companion_health_lock_release_failed" }),
        );
      }
    }
  }
  const sample = () => {
    maintenance ??= sweep()
      .catch(() =>
        console.error(
          JSON.stringify({ event: "companion_health_cycle_failed" }),
        ),
      )
      .finally(() => {
        maintenance = undefined;
      });
  };
  const timer = setInterval(sample, 60000);
  app.addHook("onClose", async () => {
    clearInterval(timer);
    mail?.close();
    await maintenance;
    await pool.end();
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(
      signal,
      () =>
        void app.close().catch(() => {
          process.exitCode = 1;
        }),
    );
  await app.listen({ host: "127.0.0.1", port });
  sample();
  console.log(
    JSON.stringify({
      event: "companion_ready",
      mode: production ? "production-candidate" : "staging",
    }),
  );
}
void main().catch(() => {
  console.error("Companion cannot start. Check configuration.");
  process.exit(1);
});
