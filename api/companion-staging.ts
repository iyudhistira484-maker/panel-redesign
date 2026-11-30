import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createApp } from "./app";
import { companionHealth, type Target } from "./companion-health";
import { rows, stagingPool } from "./db";
import { keyFrom } from "./security";
import { stagingMail } from "./staging-mail";
import { UUID_V4 } from "./wings/client";

async function config(path: string) {
  if (!path.startsWith("/"))
    throw new Error("Use an absolute operator-owned configuration path");
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await fd.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      stat.size > 65536
    )
      throw new Error("Use a private operator-readable companion config");
    const parsed = JSON.parse(await fd.readFile("utf8")) as {
      upstream: string;
      accounts: Record<string, string>;
      targets: Target[];
    };
    if (
      !parsed ||
      typeof parsed.upstream !== "string" ||
      !parsed.accounts ||
      Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.targets) ||
      Object.entries(parsed.accounts).some(
        ([id, token]) =>
          !UUID_V4.test(id) ||
          typeof token !== "string" ||
          !/^ptlc_[A-Za-z0-9]{20,128}$/.test(token),
      )
    )
      throw new Error("Invalid companion config");
    return parsed;
  } finally {
    await fd.close();
  }
}
async function main() {
  if (process.env.RELAY_ENV !== "staging")
    throw new Error("Companion runtime is qualified only for staging");
  const file = process.env.RELAY_COMPANION_CONFIG ?? "";
  const initial = await config(file);
  const origin = process.env.RELAY_ORIGIN ?? "";
  const port = Number(process.env.RELAY_API_PORT ?? 3200);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("Invalid port");
  const pool = stagingPool(),
    mail = stagingMail(origin);
  const health = companionHealth(pool, initial.targets);
  const app = await createApp({
    pool,
    origin,
    key: keyFrom(process.env.RELAY_TOTP_KEY, "RELAY_TOTP_KEY"),
    pepper: keyFrom(process.env.RELAY_TOKEN_PEPPER, "RELAY_TOKEN_PEPPER"),
    deliverReset: mail.deliverReset,
    pterodactylCompanion: {
      origin: initial.upstream,
      health,
      quickActions: {},
      credentials: async (id) => {
        try {
          const current = await config(file);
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
    mail.close();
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
  console.log("Relay companion staging ready");
}
void main().catch(() => {
  console.error("Companion staging cannot start. Check configuration.");
  process.exit(1);
});
