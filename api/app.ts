import { companionRouteAllowed } from "./companion-surface";
import { companionActions } from "./companion-actions";
import {
  companionIncidents,
  summarizeProbeNotifications,
} from "./companion-incidents";
import type { companionHealth } from "./companion-health";
import {
  CompanionError,
  companionInventory,
  type CompanionCredentials,
} from "./pterodactyl-companion";
import { createReadStream } from "node:fs";
import { PassThrough, type Readable } from "node:stream";
import {
  spoolFixtureZip,
  fixtureZipName,
  fixtureZipStreamArchiveLimit,
} from "./wings/fixture-zip";
import { compressFixtureText } from "./wings/fixture-gzip";
import {
  registerAppDatabase,
  type FixtureAppDatabaseDriver,
} from "./wings/app-database-api";
import { registerApplicationInventory } from "./application-compat";
import { registerClientSshKeys } from "./client-ssh-keys";
import { registerClientCompatibility } from "./client-compat";
import {
  createFixtureReceiver,
  type FixtureReceiver,
} from "./wings/transfer-receiver";
import { createProvisioner, ProvisionError } from "./wings/provision";
import { registerCatalog, type FixtureTransfer } from "./catalog/routes";
import { localBackupService } from "./wings/local-backups";
import { stagingSftpAuth } from "./wings/sftp-auth";
import { registerRemote, type FixtureBackupCallback } from "./wings/remote";
import {
  fixtureBinaryTransferLimit,
  UUID_V4,
  type WingsNode,
} from "./wings/client";
import { randomBytes, randomUUID } from "node:crypto";
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import type { Pool } from "mysql2/promise";
import { rows, transaction, type Executor } from "./db";
import { canAccount, type Actor } from "./policy";
import {
  checkPassword,
  cryptoContext,
  matchingStep,
  passwordHash,
  token,
} from "./security";

export type ResetMessage = {
  email: string;
  locale: "id" | "en";
  token: string;
};
export type Options = {
  companionOnly?: boolean;
  pool: Pool;
  origin: string;
  key: Buffer;
  pepper: Buffer;
  deliverReset: (message: ResetMessage) => Promise<void>;
  wingsTestNode?: WingsNode;
  pterodactylCompanion?: {
    origin: string;
    credentials: CompanionCredentials;
    health?: ReturnType<typeof companionHealth>;
    quickActions?: {
      dispatch?: typeof fetch;
      allowedServers?: ReadonlySet<string>;
    };
  };
  applicationDispatchRequest?: typeof fetch;
  fixtureFileRequest?: typeof fetch;
  verifyApplicationDeletion?: (id: string) => Promise<boolean>;
  enableDisposableProvisioning?: boolean;
  catalogNodeKey?: Buffer;
  allowedCatalogNodeOrigins?: readonly string[];
  fixtureTransfer?: FixtureTransfer;
  fixtureReceiver?: FixtureReceiver;
  fixtureBackupCallback?: FixtureBackupCallback;
  fixtureS3Urls?: Parameters<typeof registerRemote>[7];
  enableDisposableBackups?: boolean;
  fixtureAppDatabase?: FixtureAppDatabaseDriver;
  fixturePullSource?: string;
};
type User = {
  id: string;
  email: string;
  display_name: string;
  locale: "id" | "en";
  is_admin: 0 | 1;
  password_hash: string;
  totp_secret: Buffer | null;
  totp_step: number | null;
  auth_version: number;
};
type Session = User & { authenticated: 0 | 1 };
const secretPattern = "^[A-Za-z0-9_-]{43}$";
const sessionCookie = "__Host-relay_session";
const cookieSettings = {
  path: "/",
  secure: true,
  httpOnly: true,
  sameSite: "strict",
} as const;
const object = (
  properties: Record<string, object>,
  required = Object.keys(properties),
) => ({ type: "object", properties, required, additionalProperties: false });
const text = (minLength: number, maxLength: number, pattern?: string) => ({
  type: "string",
  minLength,
  maxLength,
  ...(pattern ? { pattern } : {}),
});
const email = text(3, 254, "^[^@\\s]+@[^@\\s]+$");
const password = text(1, 128);
const newPassword = text(12, 128);
const code = text(6, 43);
const secret = text(43, 43, secretPattern);
const uuid = text(36, 36, "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$");
const authLimit = { rateLimit: { max: 12, timeWindow: "1 minute" } };
const publicUser = (u: User) => ({
  id: u.id,
  email: u.email,
  displayName: u.display_name,
  locale: u.locale,
  admin: !!u.is_admin,
  twoFactor: !!u.totp_secret,
});
const audit = (db: Executor, event: string, user: string) =>
  db.execute(
    "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,?,?)",
    [user, event, user],
  );

export async function createApp({
  pool,
  origin,
  key,
  pepper,
  deliverReset,
  pterodactylCompanion,
  companionOnly,
  wingsTestNode,
  applicationDispatchRequest,
  fixtureFileRequest,
  verifyApplicationDeletion,
  enableDisposableProvisioning,
  catalogNodeKey,
  allowedCatalogNodeOrigins,
  fixtureTransfer,
  fixtureReceiver,
  fixtureBackupCallback,
  fixtureS3Urls,
  enableDisposableBackups,
  fixtureAppDatabase,
  fixturePullSource,
}: Options) {
  if (
    fixtureAppDatabase &&
    (process.env.RELAY_ENV !== "staging" ||
      process.env.GITHUB_ACTIONS !== "true" ||
      process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      process.env.GITHUB_WORKFLOW !== "Foundation")
  )
    throw new Error("Disposable application database fixture required");
  if ((fixtureTransfer || fixtureReceiver) && !enableDisposableProvisioning)
    throw new Error(
      "Fixture transfer requires explicit disposable provisioning",
    );
  if (new URL(origin).origin !== origin || !origin.startsWith("https://"))
    throw new Error("Set an exact HTTPS panel origin");
  if (
    enableDisposableProvisioning &&
    (!wingsTestNode ||
      !catalogNodeKey ||
      !allowedCatalogNodeOrigins?.includes(wingsTestNode.origin))
  )
    throw new Error(
      "Provisioning requires explicit disposable node, key and exact allowlist",
    );
  const provisioner =
    enableDisposableProvisioning && wingsTestNode && catalogNodeKey
      ? createProvisioner(
          pool,
          wingsTestNode,
          catalogNodeKey,
          pepper,
          origin,
          applicationDispatchRequest,
          verifyApplicationDeletion,
          fixturePullSource,
          fixtureFileRequest,
        )
      : undefined;
  const receiver =
    fixtureReceiver && provisioner && wingsTestNode && catalogNodeKey
      ? createFixtureReceiver(
          pool,
          wingsTestNode,
          catalogNodeKey,
          pepper,
          fixtureReceiver,
          provisioner.provider,
        )
      : undefined;
  const crypt = cryptoContext(key, pepper);
  const dummyHash = await passwordHash(token());
  const app = Fastify({
    logger: false,
    bodyLimit: 8192,
    requestTimeout: 15000,
    ajv: {
      customOptions: {
        removeAdditional: false,
        coerceTypes: false,
        useDefaults: false,
      },
    },
  });
  await app.register(websocket, {
    options: { maxPayload: 1024, perMessageDeflate: false },
  });
  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    skipOnError: false,
  });
  const sftpAuth =
    provisioner &&
    wingsTestNode &&
    catalogNodeKey &&
    process.env.RELAY_DISPOSABLE_WINGS_CI === "1" &&
    process.env.RUNNER_ENVIRONMENT === "github-hosted" &&
    process.env.RELAY_BOOTSTRAP_SCENARIO === "legacy-panel"
      ? stagingSftpAuth(pool, wingsTestNode, catalogNodeKey, pepper)
      : undefined;
  const localBackups =
    enableDisposableBackups && sftpAuth && wingsTestNode && catalogNodeKey
      ? localBackupService(
          pool,
          wingsTestNode,
          catalogNodeKey,
          pepper,
          origin,
          Boolean(fixtureS3Urls),
        )
      : undefined;
  if (enableDisposableBackups && !localBackups)
    throw new Error("Local backup API requires the disposable staging fixture");
  const backupCallback: FixtureBackupCallback | undefined = localBackups
    ? async (id, phase, event) =>
        (await localBackups.callback(id, phase, event)) ||
        Boolean(await fixtureBackupCallback?.(id, phase, event))
    : fixtureBackupCallback;
  if (
    (fixtureBackupCallback || fixtureS3Urls) &&
    (!provisioner ||
      process.env.RELAY_DISPOSABLE_WINGS_CI !== "1" ||
      process.env.RUNNER_ENVIRONMENT !== "github-hosted" ||
      process.env.RELAY_BOOTSTRAP_SCENARIO !== "legacy-panel")
  )
    throw new Error(
      "Backup callback fixture requires disposable legacy staging",
    );
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (
      companionOnly &&
      !companionRouteAllowed(req.method, req.routeOptions.url)
    )
      return reply.code(404).send({ error: "not_found" });
    if (
      !(
        wingsTestNode &&
        (req.routeOptions.url === "/api/remote/servers/reset" ||
          (provisioner &&
            req.routeOptions.url === "/api/remote/servers/:uuid/install") ||
          (receiver &&
            req.routeOptions.url ===
              "/api/remote/servers/:uuid/transfer/:result")) &&
        req.method === "POST"
      ) &&
      !(
        backupCallback &&
        req.method === "POST" &&
        [
          "/api/remote/backups/:backup",
          "/api/remote/backups/:backup/restore",
        ].includes(req.routeOptions.url ?? "") &&
        req.headers.origin === undefined &&
        req.headers.cookie === undefined
      ) &&
      !(
        sftpAuth &&
        req.method === "POST" &&
        ["/api/remote/sftp/auth", "/api/remote/sftp/session"].includes(
          req.routeOptions.url ?? "",
        ) &&
        req.headers.origin === undefined &&
        req.headers.cookie === undefined
      ) &&
      !(
        req.method === "POST" &&
        req.routeOptions.url === "/api/client/file-uploads/:id" &&
        req.headers.cookie === undefined &&
        (req.headers.origin === undefined || req.headers.origin === origin)
      ) &&
      !(
        ((req.method === "POST" &&
          (req.routeOptions.url === "/api/application/servers" ||
            req.routeOptions.url === "/api/application/servers/:id/reconcile" ||
            req.routeOptions.url ===
              "/api/application/servers/:id/reconcile-deletion")) ||
          (req.method === "DELETE" &&
            req.routeOptions.url === "/api/application/servers/:id")) &&
        req.headers.origin === undefined &&
        req.headers.cookie === undefined &&
        /^Bearer rlya_[A-Za-z0-9_-]{43}$/.test(req.headers.authorization ?? "")
      ) &&
      // Legacy SDK requests carry an explicit bearer, never a browser session.
      !(
        ((req.method === "POST" &&
          (req.routeOptions.url === "/api/client/servers/:identifier/power" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/command" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/write" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/delete" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/chmod" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/compress" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/decompress" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/pull" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/copy" ||
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/create-folder")) ||
          (req.method === "PUT" &&
            req.routeOptions.url ===
              "/api/client/servers/:identifier/files/rename")) &&
        req.headers.origin === undefined &&
        req.headers.cookie === undefined &&
        /^Bearer rly_[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$/.test(
          req.headers.authorization ?? "",
        )
      ) &&
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      (req.headers.origin !== origin || req.headers["x-relay-request"] !== "1")
    ) {
      return reply.code(403).send({ error: "origin_rejected" });
    }
  });
  app.setErrorHandler((error, _req, reply) => {
    const e = error as { validation?: unknown; statusCode?: number };
    const status = e.validation
      ? 400
      : e.statusCode && e.statusCode >= 400 && e.statusCode < 500
        ? e.statusCode
        : 500;
    return reply.code(status).send({
      error:
        status === 500
          ? "internal_error"
          : status === 429
            ? "rate_limited"
            : "invalid_request",
    });
  });
  const sessionKey = (raw: string) => crypt.digest("session", raw);
  async function session(
    raw: string | undefined,
    db: Executor = pool,
    lock = false,
  ) {
    if (!raw || !new RegExp(secretPattern).test(raw)) return undefined;
    return (
      await rows<Session>(
        db,
        `SELECT u.*,s.authenticated FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=? AND s.expires_at>UTC_TIMESTAMP(3)${lock ? " FOR UPDATE" : ""}`,
        [sessionKey(raw)],
      )
    )[0];
  }
  async function issue(db: Executor, user: string, complete: boolean) {
    const value = token();
    await db.execute(
      "INSERT INTO sessions (digest,user_id,authenticated,expires_at) VALUES (?,?,?,TIMESTAMPADD(SECOND,?,UTC_TIMESTAMP(3)))",
      [sessionKey(value), user, complete, complete ? 43200 : 300],
    );
    return value;
  }
  async function throttle(kind: string, subject: string, max: number) {
    return transaction(pool, async (db) => {
      const digest = crypt.digest("throttle", `${kind}:${subject}`);
      await db.execute(
        "INSERT INTO auth_throttles (digest,attempts,expires_at) VALUES (?,0,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE digest=digest",
        [digest],
      );
      const record = (
        await rows<{ attempts: number; expired: 0 | 1 }>(
          db,
          "SELECT attempts, expires_at<=UTC_TIMESTAMP(3) AS expired FROM auth_throttles WHERE digest=? FOR UPDATE",
          [digest],
        )
      )[0];
      if (!record.expired && record.attempts >= max) return false;
      await db.execute(
        "UPDATE auth_throttles SET attempts=?, expires_at=IF(?,TIMESTAMPADD(MINUTE,15,UTC_TIMESTAMP(3)),expires_at) WHERE digest=?",
        [
          record.expired ? 1 : record.attempts + 1,
          Boolean(record.expired),
          digest,
        ],
      );
      return true;
    });
  }
  async function actor(
    raw: string | undefined,
    bearer: string | undefined,
  ): Promise<Actor | null> {
    if (bearer !== undefined) {
      const match = /^Bearer (rly_[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22})$/.exec(
        bearer,
      );
      if (!match) return null;
      const record = (
        await rows<{ id: string; keyId: string }>(
          pool,
          "SELECT user_id AS id,id AS keyId FROM api_keys WHERE digest=? AND expires_at>UTC_TIMESTAMP(3)",
          [crypt.digest("api-key", match[1])],
        )
      )[0];
      return record
        ? {
            id: record.id,
            admin: false,
            channel: "api-key",
            keyId: record.keyId,
          }
        : null;
    }
    const u = await session(raw);
    return u?.authenticated
      ? { id: u.id, admin: !!u.is_admin, channel: "session" }
      : null;
  }
  localBackups?.register(app, async (req) => {
    const principal = await actor(
      req.cookies[sessionCookie],
      req.headers.authorization,
    );
    return principal?.channel === "session" ? principal.id : null;
  });
  if (fixtureAppDatabase)
    registerAppDatabase(app, pool, fixtureAppDatabase, async (req) => {
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      return principal?.channel === "session" ? principal.id : null;
    });
  registerClientSshKeys(app, pool, async (req) => {
    if (req.headers.authorization !== undefined) return null;
    const principal = await actor(req.cookies[sessionCookie], undefined);
    return principal?.channel === "session" ? principal.id : null;
  });
  registerClientCompatibility(
    app,
    pool,
    origin,
    async (authorization) => {
      const principal = await actor(undefined, authorization);
      return principal?.channel === "api-key" ? principal : null;
    },
    provisioner?.compatResources,
    provisioner
      ? (id, action, principal) =>
          provisioner.power(id, action, principal, "compat")
      : undefined,
    provisioner?.compatCommand,
    provisioner?.compatStream,
    provisioner?.compatFiles,
  );
  registerApplicationInventory(
    app,
    pool,
    origin,
    (key) => crypt.digest("application-key", key),
    provisioner?.applicationCreate,
  );
  app.post<{
    Body: {
      label: string;
      readServers?: boolean;
      readNodes?: boolean;
      readAllocations?: boolean;
      createServers?: boolean;
      reconcileServers?: boolean;
      deleteServers?: boolean;
    };
  }>(
    "/api/v1/account/application-keys",
    {
      config: authLimit,
      schema: {
        body: object(
          {
            label: text(1, 80),
            readServers: { type: "boolean" },
            readNodes: { type: "boolean" },
            readAllocations: { type: "boolean" },
            createServers: { type: "boolean" },
            reconcileServers: { type: "boolean" },
            deleteServers: { type: "boolean" },
          },
          ["label"],
        ),
      },
    },
    async (req, reply) => {
      const result = await transaction(pool, async (db) => {
        const account = await session(req.cookies[sessionCookie], db, true);
        if (!account?.authenticated) return { status: 401 } as const;
        if (!account.is_admin) return { status: 403 } as const;
        const current = await rows(
          db,
          "SELECT id FROM application_keys WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3) LIMIT 10",
          [account.id],
        );
        if (current.length >= 10) return { status: 409 } as const;
        const id = randomUUID(),
          token = `rlya_${randomBytes(32).toString("base64url")}`;
        await db.execute(
          "INSERT INTO application_keys (id,user_id,digest,label,read_servers,read_nodes,read_allocations,create_servers,reconcile_servers,delete_servers,expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,TIMESTAMPADD(DAY,30,UTC_TIMESTAMP(3)))",
          [
            id,
            account.id,
            crypt.digest("application-key", token),
            req.body.label,
            req.body.readServers === true,
            req.body.readNodes === true,
            req.body.readAllocations === true,
            req.body.createServers === true,
            req.body.reconcileServers === true,
            req.body.deleteServers === true,
          ],
        );
        await audit(db, "identity.application_key_created", account.id);
        return { status: 201, id, token } as const;
      });
      return result.status === 201
        ? reply.code(201).send({ id: result.id, token: result.token })
        : reply
            .code(result.status)
            .send({ error: "application_key_creation_denied" });
    },
  );
  app.delete<{ Params: { id: string } }>(
    "/api/v1/account/application-keys/:id",
    { schema: { params: object({ id: uuid }) } },
    async (req, reply) => {
      const status = await transaction(pool, async (db) => {
        const account = await session(req.cookies[sessionCookie], db, true);
        if (!account?.authenticated) return 401;
        const [key] = await rows(
          db,
          "SELECT id FROM application_keys WHERE id=? AND user_id=? FOR UPDATE",
          [req.params.id, account.id],
        );
        if (!key) return 404;
        await db.execute(
          "DELETE FROM application_keys WHERE id=? AND user_id=?",
          [req.params.id, account.id],
        );
        await audit(db, "identity.application_key_revoked", account.id);
        return 204;
      });
      return status === 204
        ? reply.code(204).send()
        : reply.code(status).send({ error: "application_key_not_found" });
    },
  );
  const generic = { error: "invalid_credentials" };
  app.get("/health/live", async () => ({ status: "ok" }));
  app.get("/health/ready", async (_req, reply) => {
    try {
      await pool.execute("SELECT id FROM users LIMIT 0");
      return { status: "ok" };
    } catch {
      return reply.code(503).send({ error: "not_ready" });
    }
  });
  app.post<{ Body: { email: string; password: string } }>(
    "/api/v1/auth/login",
    { config: authLimit, schema: { body: object({ email, password }) } },
    async (req, reply) => {
      const address = req.body.email.toLowerCase();
      if (!(await throttle("login", address, 12)))
        return reply.code(429).send({ error: "rate_limited" });
      const u = (
        await rows<User>(pool, "SELECT * FROM users WHERE email=?", [address])
      )[0];
      const result = await checkPassword(
        req.body.password,
        u?.password_hash ?? dummyHash,
      );
      if (!u || !result.valid) return reply.code(401).send(generic);
      const upgraded = result.upgrade
        ? await passwordHash(req.body.password)
        : null;
      const issued = await transaction(pool, async (db) => {
        const locked = (
          await rows<User>(db, "SELECT * FROM users WHERE id=? FOR UPDATE", [
            u.id,
          ])
        )[0];
        if (
          !locked ||
          locked.auth_version !== u.auth_version ||
          locked.password_hash !== u.password_hash
        )
          return null;
        if (upgraded)
          await db.execute("UPDATE users SET password_hash=? WHERE id=?", [
            upgraded,
            u.id,
          ]);
        const old = req.cookies[sessionCookie];
        if (old)
          await db.execute("DELETE FROM sessions WHERE digest=?", [
            sessionKey(old),
          ]);
        const complete = !locked.totp_secret;
        const raw = await issue(db, u.id, complete);
        await audit(
          db,
          complete ? "identity.login" : "identity.challenge",
          u.id,
        );
        return { raw, complete };
      });
      if (!issued) return reply.code(401).send(generic);
      return reply
        .setCookie(sessionCookie, issued.raw, {
          ...cookieSettings,
          maxAge: issued.complete ? 43200 : 300,
        })
        .send({ twoFactorRequired: !issued.complete });
    },
  );
  app.post<{ Body: { code: string } }>(
    "/api/v1/auth/challenge",
    { config: authLimit, schema: { body: object({ code }) } },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const pending = await session(raw);
      if (!raw || !pending || pending.authenticated)
        return reply.code(401).send(generic);
      if (!(await throttle("challenge", pending.id, 10)))
        return reply.code(429).send({ error: "rate_limited" });
      const complete = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (!u || u.authenticated || !u.totp_secret) return null;
        const step = matchingStep(
          crypt.open(u.totp_secret, u.id),
          req.body.code,
          Date.now(),
          u.totp_step ?? -1,
        );
        if (step !== null)
          await db.execute("UPDATE users SET totp_step=? WHERE id=?", [
            step,
            u.id,
          ]);
        else {
          const digest = crypt.digest(`recovery:${u.id}`, req.body.code);
          if (
            !(
              await rows<{ user_id: string }>(
                db,
                "SELECT user_id FROM recovery_codes WHERE digest=? AND user_id=? FOR UPDATE",
                [digest, u.id],
              )
            ).length
          )
            return null;
          await db.execute(
            "DELETE FROM recovery_codes WHERE digest=? AND user_id=?",
            [digest, u.id],
          );
        }
        await db.execute("DELETE FROM sessions WHERE digest=?", [
          sessionKey(raw),
        ]);
        const next = await issue(db, u.id, true);
        await audit(db, "identity.login", u.id);
        return next;
      });
      if (!complete) return reply.code(401).send(generic);
      return reply
        .setCookie(sessionCookie, complete, {
          ...cookieSettings,
          maxAge: 43200,
        })
        .send({ twoFactorRequired: false });
    },
  );
  app.post("/api/v1/auth/logout", async (req, reply) => {
    const raw = req.cookies[sessionCookie];
    if (raw)
      await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        await db.execute("DELETE FROM sessions WHERE digest=?", [
          sessionKey(raw),
        ]);
        if (u) await audit(db, "identity.logout", u.id);
      });
    return reply.clearCookie(sessionCookie, cookieSettings).code(204).send();
  });
  if (pterodactylCompanion) {
    const inventory = companionInventory(
      pterodactylCompanion.origin,
      pterodactylCompanion.credentials,
    );
    if (pterodactylCompanion.health)
      app.get<{ Params: { id: string } }>(
        "/api/v1/companion/servers/:id/health",
        { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
        async (req, reply) => {
          const principal = await actor(
            req.cookies[sessionCookie],
            req.headers.authorization,
          );
          if (principal?.channel !== "session")
            return reply.code(401).send({ error: "unauthenticated" });
          try {
            if (
              !UUID_V4.test(req.params.id) ||
              !(await inventory(principal.id)).some(
                (item) => item.id === req.params.id,
              )
            )
              return reply.code(404).send({ error: "server_not_found" });
            return {
              items: await pterodactylCompanion.health?.history(req.params.id),
            };
          } catch (error) {
            if (error instanceof CompanionError)
              return reply.code(error.status).send({ error: error.code });
            throw error;
          }
        },
      );
    if (pterodactylCompanion.health) {
      const incidents = companionIncidents(pool);
      const health = pterodactylCompanion.health;
      for (const [method, action] of [
        ["GET", "incidents"],
        ["GET", "incident-export"],
        ["POST", "incident-note"],
        ["POST", "incident-mute"],
      ] as const) {
        app.route<{ Params: { id: string }; Body: unknown }>({
          method,
          url: `/api/v1/companion/servers/:id/${action}`,
          bodyLimit: 2048,
          config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
          handler: async (req, reply) => {
            const principal = await actor(
              req.cookies[sessionCookie],
              req.headers.authorization,
            );
            if (principal?.channel !== "session")
              return reply.code(401).send({ error: "unauthenticated" });
            try {
              const id = req.params.id;
              const server = UUID_V4.test(id)
                ? (await inventory(principal.id)).find((item) => item.id === id)
                : undefined;
              if (!server)
                return reply.code(404).send({ error: "server_not_found" });
              const input = req.body as Record<string, unknown> | undefined;
              if (action === "incident-note") {
                if (!server.owner)
                  return reply
                    .code(403)
                    .send({ error: "incident_note_owner_required" });
                if (
                  !input ||
                  Object.keys(input).length !== 1 ||
                  typeof input.note !== "string" ||
                  !input.note.trim() ||
                  input.note.length > 500
                )
                  return reply.code(400).send({ error: "invalid_note" });
                await incidents.add(id, principal.id, input.note.trim());
                return reply.code(201).send({ status: "saved" });
              }
              if (action === "incident-mute") {
                if (
                  !input ||
                  Object.keys(input).length !== 1 ||
                  typeof input.muted !== "boolean"
                )
                  return reply
                    .code(400)
                    .send({ error: "invalid_notification_preference" });
                await incidents.mute(id, principal.id, input.muted);
                return { muted: input.muted };
              }
              const notes = await incidents.notes(id);
              if (action === "incident-export")
                return reply
                  .header(
                    "content-disposition",
                    'attachment; filename="relay-incident.json"',
                  )
                  .header("x-content-type-options", "nosniff")
                  .send({
                    serverId: id,
                    notes,
                    activity: await health.history(id),
                  });
              const muted = await incidents.muted(id, principal.id);
              return {
                notes,
                muted,
                notifications: muted
                  ? []
                  : summarizeProbeNotifications(await health.history(id)),
              };
            } catch (error) {
              if (error instanceof CompanionError)
                return reply.code(error.status).send({ error: error.code });
              throw error;
            }
          },
        });
      }
    }
    const canQuickStart = (id: string) =>
      Boolean(
        pterodactylCompanion.quickActions &&
          (pterodactylCompanion.quickActions.allowedServers?.has(id) ?? true),
      );
    if (pterodactylCompanion.quickActions) {
      const actions = companionActions(
        pool,
        pterodactylCompanion.origin,
        pterodactylCompanion.credentials,
        pterodactylCompanion.quickActions.dispatch,
      );
      for (const [method, path] of [
        ["POST", "quick-start"],
        ["GET", "quick-start"],
        ["GET", "quick-start/:requestId"],
      ] as const) {
        app.route<{
          Params: { id: string; requestId?: string };
          Body: { requestId?: unknown; confirm?: unknown };
        }>({
          method,
          url: `/api/v1/companion/servers/:id/${path}`,
          bodyLimit: 512,
          config: { rateLimit: { max: 12, timeWindow: "1 minute" } },
          handler: async (req, reply) => {
            const principal = await actor(
              req.cookies[sessionCookie],
              req.headers.authorization,
            );
            if (principal?.channel !== "session")
              return reply.code(401).send({ error: "unauthenticated" });
            const { id } = req.params;
            const recovery = method === "GET" && path === "quick-start";
            const requestId = recovery
              ? ""
              : method === "GET"
                ? req.params.requestId
                : req.body?.requestId;
            if (
              typeof requestId !== "string" ||
              (!recovery && !UUID_V4.test(requestId)) ||
              (method === "POST" &&
                (req.body?.confirm !== true ||
                  Object.keys(req.body).length !== 2))
            )
              return reply.code(400).send({ error: "invalid_confirmation" });
            try {
              const server = UUID_V4.test(id)
                ? (await inventory(principal.id)).find((item) => item.id === id)
                : undefined;
              if (!server)
                return reply.code(404).send({ error: "server_not_found" });
              if (!server.owner || !canQuickStart(id))
                return reply
                  .code(403)
                  .send({ error: "quick_start_not_allowed" });
              if (recovery)
                return { operation: await actions.pending(id, principal.id) };
              const status = await (method === "GET"
                ? actions.check(id, requestId, principal.id, server.identifier)
                : actions.start(
                    id,
                    requestId,
                    principal.id,
                    server.identifier,
                  ));
              return reply
                .code(method === "POST" && status === "pending" ? 202 : 200)
                .send({ status, requestId });
            } catch (error) {
              if (error instanceof CompanionError)
                return reply.code(error.status).send({ error: error.code });
              throw error;
            }
          },
        });
      }
    }
    for (const url of [
      "/api/v1/companion/servers",
      "/api/v1/companion/servers/:id",
    ])
      app.get<{ Params: { id?: string } }>(
        url,
        { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
        async (req, reply) => {
          const principal = await actor(
            req.cookies[sessionCookie],
            req.headers.authorization,
          );
          if (principal?.channel !== "session")
            return reply.code(401).send({ error: "unauthenticated" });
          const id = req.params.id;
          if (id !== undefined && !UUID_V4.test(id))
            return reply.code(404).send({ error: "server_not_found" });
          try {
            const items = await inventory(principal.id);
            if (id === undefined) return { items };
            return (() => {
              const item = items.find((item) => item.id === id);
              return item
                ? {
                    ...item,
                    canQuickStart: item.owner && canQuickStart(id),
                  }
                : reply.code(404).send({ error: "server_not_found" });
            })();
          } catch (error) {
            if (error instanceof CompanionError)
              return reply.code(error.status).send({ error: error.code });
            throw error;
          }
        },
      );
  }
  app.get("/api/v1/account", async (req, reply) => {
    const principal = await actor(
      req.cookies[sessionCookie],
      req.headers.authorization,
    );
    if (!principal) return reply.code(401).send(generic);
    const u = (
      await rows<User>(pool, "SELECT * FROM users WHERE id=?", [principal.id])
    )[0];
    if (!u || !canAccount(principal, u.id))
      return reply.code(403).send({ error: "forbidden" });
    return publicUser(u);
  });
  app.patch<{ Body: { displayName?: string; locale?: "id" | "en" } }>(
    "/api/v1/account",
    {
      schema: {
        body: {
          ...object(
            {
              displayName: text(1, 120),
              locale: { type: "string", enum: ["id", "en"] },
            },
            [],
          ),
          minProperties: 1,
        },
      },
    },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const changed = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (!u?.authenticated) return false;
        await db.execute(
          "UPDATE users SET display_name=COALESCE(?,display_name),locale=COALESCE(?,locale) WHERE id=?",
          [req.body.displayName ?? null, req.body.locale ?? null, u.id],
        );
        await audit(db, "identity.profile_changed", u.id);
        return true;
      });
      return changed ? reply.code(204).send() : reply.code(401).send(generic);
    },
  );
  app.post<{ Body: { email: string } }>(
    "/api/v1/auth/forgot-password",
    { config: authLimit, schema: { body: object({ email }) } },
    async (req, reply) => {
      const address = req.body.email.toLowerCase();
      if (!(await throttle("reset", address, 4))) return reply.code(202).send();
      const account = (
        await rows<User>(pool, "SELECT * FROM users WHERE email=?", [address])
      )[0];
      if (account) {
        const raw = token();
        const digest = crypt.digest("reset", raw);
        await pool.execute(
          "INSERT INTO password_resets (digest,user_id,expires_at) VALUES (?,?,TIMESTAMPADD(MINUTE,30,UTC_TIMESTAMP(3)))",
          [digest, account.id],
        );
        // Staging transport only. Do not log token or return delivery status to callers.
        void deliverReset({
          email: account.email,
          locale: account.locale,
          token: raw,
        })
          .catch(async () => {
            await pool.execute("DELETE FROM password_resets WHERE digest=?", [
              digest,
            ]);
          })
          .catch(() => {});
      }
      return reply.code(202).send();
    },
  );
  app.post<{ Body: { token: string; password: string } }>(
    "/api/v1/auth/reset-password",
    {
      config: authLimit,
      schema: { body: object({ token: secret, password: newPassword }) },
    },
    async (req, reply) => {
      const digest = crypt.digest("reset", req.body.token);
      const candidate = (
        await rows<{ user_id: string }>(
          pool,
          "SELECT user_id FROM password_resets WHERE digest=? AND expires_at>UTC_TIMESTAMP(3)",
          [digest],
        )
      )[0];
      if (!candidate) return reply.code(400).send({ error: "invalid_reset" });
      const hash = await passwordHash(req.body.password);
      const updated = await transaction(pool, async (db) => {
        await db.execute("SELECT id FROM users WHERE id=? FOR UPDATE", [
          candidate.user_id,
        ]);
        const active = (
          await rows<{ user_id: string }>(
            db,
            "SELECT user_id FROM password_resets WHERE digest=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE",
            [digest],
          )
        )[0];
        if (!active) return false;
        await db.execute(
          "UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?",
          [hash, active.user_id],
        );
        for (const sql of [
          "DELETE FROM sessions WHERE user_id=?",
          "DELETE FROM password_resets WHERE user_id=?",
          "DELETE FROM totp_enrollments WHERE user_id=?",
          "DELETE FROM api_keys WHERE user_id=?",
        ])
          await db.execute(sql, [active.user_id]);
        await audit(db, "identity.password_reset", active.user_id);
        return true;
      });
      return updated
        ? reply.clearCookie(sessionCookie, cookieSettings).code(204).send()
        : reply.code(400).send({ error: "invalid_reset" });
    },
  );
  app.post<{ Body: { password: string; seed: string } }>(
    "/api/v1/account/totp/begin",
    {
      config: authLimit,
      schema: {
        body: object({ password, seed: text(27, 27, "^[A-Za-z0-9_-]{27}$") }),
      },
    },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const current = await session(raw);
      if (
        !current?.authenticated ||
        current.totp_secret ||
        !(await checkPassword(req.body.password, current.password_hash)).valid
      )
        return reply.code(401).send(generic);
      const seed = Buffer.from(req.body.seed, "base64url");
      if (seed.length !== 20 || seed.toString("base64url") !== req.body.seed)
        return reply.code(400).send({ error: "invalid_seed" });
      const saved = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (
          !u?.authenticated ||
          u.totp_secret ||
          u.password_hash !== current.password_hash
        )
          return false;
        await db.execute(
          "INSERT INTO totp_enrollments (user_id,secret,expires_at) VALUES (?,?,TIMESTAMPADD(MINUTE,10,UTC_TIMESTAMP(3))) ON DUPLICATE KEY UPDATE secret=?,expires_at=TIMESTAMPADD(MINUTE,10,UTC_TIMESTAMP(3))",
          [u.id, crypt.seal(seed, u.id), crypt.seal(seed, u.id)],
        );
        return true;
      });
      if (!saved) return reply.code(401).send(generic);
      return reply.code(204).send();
    },
  );
  app.post<{ Body: { code: string; recoveryCodes: string[] } }>(
    "/api/v1/account/totp/confirm",
    {
      config: authLimit,
      schema: {
        body: object({
          code: text(6, 6, "^\\d{6}$"),
          recoveryCodes: {
            type: "array",
            minItems: 10,
            maxItems: 10,
            uniqueItems: true,
            items: text(16, 16, "^[A-Za-z0-9_-]{16}$"),
          },
        }),
      },
    },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const confirmed = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (!u?.authenticated || u.totp_secret) return null;
        const pending = (
          await rows<{ secret: Buffer }>(
            db,
            "SELECT secret FROM totp_enrollments WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3) FOR UPDATE",
            [u.id],
          )
        )[0];
        if (!pending) return null;
        const step = matchingStep(
          crypt.open(pending.secret, u.id),
          req.body.code,
          Date.now(),
        );
        if (step === null) return null;
        const codes = req.body.recoveryCodes;
        await db.execute(
          "UPDATE users SET totp_secret=?,totp_step=?,auth_version=auth_version+1 WHERE id=?",
          [pending.secret, step, u.id],
        );
        await db.execute("DELETE FROM recovery_codes WHERE user_id=?", [u.id]);
        for (const c of codes)
          await db.execute(
            "INSERT INTO recovery_codes (digest,user_id) VALUES (?,?)",
            [crypt.digest(`recovery:${u.id}`, c), u.id],
          );
        await db.execute("DELETE FROM totp_enrollments WHERE user_id=?", [
          u.id,
        ]);
        await db.execute("DELETE FROM sessions WHERE user_id=?", [u.id]);
        await db.execute("DELETE FROM api_keys WHERE user_id=?", [u.id]);
        const next = await issue(db, u.id, true);
        await audit(db, "identity.totp_enabled", u.id);
        return next;
      });
      if (!confirmed)
        return reply.code(400).send({ error: "invalid_confirmation" });
      return reply
        .setCookie(sessionCookie, confirmed, {
          ...cookieSettings,
          maxAge: 43200,
        })
        .code(204)
        .send();
    },
  );
  app.post<{ Body: { password: string; code: string } }>(
    "/api/v1/account/totp/disable",
    {
      config: authLimit,
      schema: { body: object({ password, code: text(6, 6, "^\\d{6}$") }) },
    },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const current = await session(raw);
      if (
        !current?.authenticated ||
        !current.totp_secret ||
        !(await checkPassword(req.body.password, current.password_hash)).valid
      )
        return reply.code(401).send(generic);
      const next = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (
          !u?.authenticated ||
          !u.totp_secret ||
          u.password_hash !== current.password_hash
        )
          return null;
        if (
          matchingStep(
            crypt.open(u.totp_secret, u.id),
            req.body.code,
            Date.now(),
            u.totp_step ?? -1,
          ) === null
        )
          return null;
        await db.execute(
          "UPDATE users SET totp_secret=NULL,totp_step=NULL,auth_version=auth_version+1 WHERE id=?",
          [u.id],
        );
        await db.execute("DELETE FROM recovery_codes WHERE user_id=?", [u.id]);
        await db.execute("DELETE FROM sessions WHERE user_id=?", [u.id]);
        await audit(db, "identity.totp_disabled", u.id);
        return issue(db, u.id, true);
      });
      if (!next) return reply.code(401).send(generic);
      return reply
        .setCookie(sessionCookie, next, { ...cookieSettings, maxAge: 43200 })
        .code(204)
        .send();
    },
  );
  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    "/api/v1/account/password",
    {
      config: authLimit,
      schema: { body: object({ currentPassword: password, newPassword }) },
    },
    async (req, reply) => {
      const raw = req.cookies[sessionCookie];
      const current = await session(raw);
      if (
        !current?.authenticated ||
        !(await checkPassword(req.body.currentPassword, current.password_hash))
          .valid
      )
        return reply.code(401).send(generic);
      const hash = await passwordHash(req.body.newPassword);
      const next = await transaction(pool, async (db) => {
        const u = await session(raw, db, true);
        if (!u?.authenticated || u.password_hash !== current.password_hash)
          return null;
        await db.execute(
          "UPDATE users SET password_hash=?,auth_version=auth_version+1 WHERE id=?",
          [hash, u.id],
        );
        for (const sql of [
          "DELETE FROM sessions WHERE user_id=?",
          "DELETE FROM password_resets WHERE user_id=?",
          "DELETE FROM totp_enrollments WHERE user_id=?",
          "DELETE FROM api_keys WHERE user_id=?",
        ])
          await db.execute(sql, [u.id]);
        await audit(db, "identity.password_changed", u.id);
        return issue(db, u.id, true);
      });
      if (!next) return reply.code(401).send(generic);
      return reply
        .setCookie(sessionCookie, next, { ...cookieSettings, maxAge: 43200 })
        .code(204)
        .send();
    },
  );
  app.get("/api/v1/account/keys", async (req, reply) => {
    const u = await session(req.cookies[sessionCookie]);
    if (!u?.authenticated) return reply.code(401).send(generic);
    return rows<{ id: string; label: string; expires_at: string }>(
      pool,
      "SELECT id,label,expires_at FROM api_keys WHERE user_id=? ORDER BY expires_at DESC LIMIT 50",
      [u.id],
    );
  });
  app.post<{
    Body: {
      label: string;
      key: string;
      clientPower?: boolean;
      clientConsole?: boolean;
      clientStream?: boolean;
      clientListFiles?: boolean;
      clientDownload?: boolean;
      clientEditFile?: boolean;
      clientUploadFile?: boolean;
      clientDeleteFile?: boolean;
      clientChmodFile?: boolean;
      clientRenameFile?: boolean;
      clientCompressFile?: boolean;
      clientDecompressFile?: boolean;
      clientPullFile?: boolean;
      clientCopyFile?: boolean;
      clientCreateFolder?: boolean;
    };
  }>(
    "/api/v1/account/keys",
    {
      config: authLimit,
      schema: {
        body: object(
          {
            label: text(1, 80),
            key: text(47, 47, "^rly_[A-Za-z0-9_-]{43}$"),
            clientPower: { type: "boolean" },
            clientConsole: { type: "boolean" },
            clientStream: { type: "boolean" },
            clientListFiles: { type: "boolean" },
            clientDownload: { type: "boolean" },
            clientEditFile: { type: "boolean" },
            clientUploadFile: { type: "boolean" },
            clientDeleteFile: { type: "boolean" },
            clientChmodFile: { type: "boolean" },
            clientRenameFile: { type: "boolean" },
            clientCompressFile: { type: "boolean" },
            clientDecompressFile: { type: "boolean" },
            clientPullFile: { type: "boolean" },
            clientCopyFile: { type: "boolean" },
            clientCreateFolder: { type: "boolean" },
          },
          ["label", "key"],
        ),
      },
    },
    async (req, reply) => {
      const result = await transaction(pool, async (db) => {
        const u = await session(req.cookies[sessionCookie], db, true);
        if (!u?.authenticated) return null;
        const existing = await rows<{ id: string }>(
          db,
          "SELECT id FROM api_keys WHERE user_id=? AND expires_at>UTC_TIMESTAMP(3) LIMIT 10",
          [u.id],
        );
        if (existing.length >= 10) return false;
        const id = randomUUID();
        const suffix = randomBytes(16).toString("base64url");
        const digest = crypt.digest("api-key", `${req.body.key}.${suffix}`);
        try {
          await db.execute(
            "INSERT INTO api_keys (id,user_id,digest,label,expires_at,client_power,client_console,client_stream,client_list_files,client_download,client_edit_file,client_upload_file,client_delete_file,client_chmod_file,client_rename_file,client_compress_file,client_decompress_file,client_pull_file,client_copy_file,client_create_folder) VALUES (?,?,?,?,TIMESTAMPADD(DAY,90,UTC_TIMESTAMP(3)),?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
              id,
              u.id,
              digest,
              req.body.label,
              req.body.clientPower === true,
              req.body.clientConsole === true,
              req.body.clientStream === true,
              req.body.clientListFiles === true,
              req.body.clientDownload === true,
              req.body.clientEditFile === true,
              req.body.clientUploadFile === true,
              req.body.clientDeleteFile === true,
              req.body.clientChmodFile === true,
              req.body.clientRenameFile === true,
              req.body.clientCompressFile === true,
              req.body.clientDecompressFile === true,
              req.body.clientPullFile === true,
              req.body.clientCopyFile === true,
              req.body.clientCreateFolder === true,
            ],
          );
        } catch (e) {
          if ((e as { code?: string }).code === "ER_DUP_ENTRY") return false;
          throw e;
        }
        await audit(db, "identity.api_key_created", u.id);
        return { id, suffix };
      });
      if (result === null) return reply.code(401).send(generic);
      if (result === false)
        return reply.code(409).send({ error: "key_conflict_or_limit" });
      return reply.code(201).send(result);
    },
  );
  app.delete<{ Params: { id: string } }>(
    "/api/v1/account/keys/:id",
    { schema: { params: object({ id: uuid }) } },
    async (req, reply) => {
      const result = await transaction(pool, async (db) => {
        const u = await session(req.cookies[sessionCookie], db, true);
        if (!u?.authenticated) return "unauthenticated";
        const record = (
          await rows<{ user_id: string }>(
            db,
            "SELECT user_id FROM api_keys WHERE id=? AND user_id=? FOR UPDATE",
            [req.params.id, u.id],
          )
        )[0];
        if (
          !record ||
          !canAccount(
            { id: u.id, admin: !!u.is_admin, channel: "session" },
            record.user_id,
            true,
          )
        )
          return "not_found";
        await db.execute("DELETE FROM api_keys WHERE id=? AND user_id=?", [
          req.params.id,
          u.id,
        ]);
        await audit(db, "identity.api_key_revoked", u.id);
        return "ok";
      });
      if (result === "unauthenticated") return reply.code(401).send(generic);
      if (result === "not_found")
        return reply.code(404).send({ error: "not_found" });
      return reply.code(204).send();
    },
  );
  app.get("/api/v1/account/activity", async (req, reply) => {
    const u = await session(req.cookies[sessionCookie]);
    if (!u?.authenticated) return reply.code(401).send(generic);
    return rows(
      pool,
      "SELECT CAST(id AS CHAR) AS id,event,created_at FROM audit_log WHERE actor_id=? ORDER BY id DESC LIMIT 100",
      [u.id],
    );
  });
  app.get<{ Querystring: { after?: string } }>(
    "/api/v1/servers",
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      if (!principal || principal.channel !== "session")
        return reply.code(401).send({ error: "unauthenticated" });
      const after = req.query.after;
      if (
        after !== undefined &&
        (typeof after !== "string" || !UUID_V4.test(after))
      )
        return reply.code(400).send({ error: "invalid_cursor" });
      const result = await rows<{ id: string; name: string; isOwner: number }>(
        pool,
        `SELECT s.id,s.name,s.owner_id=? AS isOwner FROM servers s
      WHERE s.id>? AND (s.owner_id=? OR EXISTS (
        SELECT 1 FROM server_grants g WHERE g.server_id=s.id AND g.user_id=? AND JSON_LENGTH(g.permissions)>0
      )) ORDER BY s.id LIMIT 51`,
        [principal.id, after ?? "", principal.id, principal.id],
      );
      const items = result.slice(0, 50);
      return {
        items: items.map((item) => ({
          ...item,
          isOwner: !!item.isOwner,
          ...(fixtureAppDatabase && item.isOwner ? { appDatabases: true } : {}),
          ...(localBackups && item.isOwner
            ? { localBackups: true, s3Backups: localBackups.s3Enabled }
            : {}),
        })),
        next: result.length > 50 ? items[49].id : null,
      };
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/v1/servers/:id/subusers",
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      if (!principal || principal.channel !== "session")
        return reply.code(401).send({ error: "unauthenticated" });
      if (!UUID_V4.test(req.params.id))
        return reply.code(404).send({ error: "not_found" });
      const result = await rows<{
        id: string | null;
        email: string | null;
        permissions: string[] | string | null;
      }>(
        pool,
        `SELECT u.id,u.email,g.permissions FROM servers s
      LEFT JOIN server_grants g ON g.server_id=s.id AND JSON_LENGTH(g.permissions)>0
      LEFT JOIN users u ON u.id=g.user_id
      WHERE s.id=? AND s.owner_id=? ORDER BY u.email,u.id LIMIT 101`,
        [req.params.id, principal.id],
      );
      if (!result.length) return reply.code(404).send({ error: "not_found" });
      return {
        items: result
          .slice(0, 100)
          .filter((row) => row.id !== null)
          .map((row) => ({
            ...row,
            permissions:
              typeof row.permissions === "string"
                ? JSON.parse(row.permissions)
                : row.permissions,
          })),
        truncated: result.length > 100,
      };
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      email: string;
      action: "invite" | "set-sftp" | "remove";
      mode?: "none" | "read" | "write";
    };
  }>(
    "/api/v1/servers/:id/subusers",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: {
        body: object(
          {
            email,
            action: { type: "string", enum: ["invite", "set-sftp", "remove"] },
            mode: { type: "string", enum: ["none", "read", "write"] },
          },
          ["email", "action"],
        ),
      },
    },
    async (req, reply) => {
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      if (!principal || principal.channel !== "session")
        return reply.code(401).send({ error: "unauthenticated" });
      const id = req.params.id;
      if (!UUID_V4.test(id))
        return reply.code(404).send({ error: "not_found" });
      const { action, mode } = req.body;
      if ((action === "set-sftp") !== (mode !== undefined))
        return reply.code(400).send({ error: "invalid_request" });
      const status = await transaction(pool, async (db) => {
        const [server] = await rows<{ owner_id: string }>(
          db,
          "SELECT owner_id FROM servers WHERE id=? FOR UPDATE",
          [id],
        );
        if (server?.owner_id !== principal.id) return 404;
        const [user] = await rows<{ id: string }>(
          db,
          "SELECT id FROM users WHERE email=?",
          [req.body.email.toLowerCase()],
        );
        if (!user || user.id === principal.id) return 422;
        const [grant] = await rows<{ permissions: string[] | string }>(
          db,
          "SELECT permissions FROM server_grants WHERE server_id=? AND user_id=? FOR UPDATE",
          [id, user.id],
        );
        if (action === "invite") {
          if (grant) return 409;
          await db.execute(
            "INSERT INTO server_grants (server_id,user_id,permissions) VALUES (?,?,JSON_ARRAY('activity.read'))",
            [id, user.id],
          );
        } else {
          if (!grant) return 404;
          if (action === "remove")
            await db.execute(
              "DELETE FROM server_grants WHERE server_id=? AND user_id=?",
              [id, user.id],
            );
          else {
            const current =
              typeof grant.permissions === "string"
                ? (JSON.parse(grant.permissions) as string[])
                : grant.permissions;
            const writes = ["file.create", "file.update", "file.delete"];
            const next = new Set(
              current.filter(
                (permission) =>
                  permission !== "file.sftp" && !writes.includes(permission),
              ),
            );
            if (mode !== "none")
              for (const permission of [
                "file.sftp",
                "file.read",
                "file.read-content",
              ])
                next.add(permission);
            if (mode === "write")
              for (const permission of writes) next.add(permission);
            if (next.size)
              await db.execute(
                "UPDATE server_grants SET permissions=? WHERE server_id=? AND user_id=?",
                [JSON.stringify([...next]), id, user.id],
              );
            else
              await db.execute(
                "DELETE FROM server_grants WHERE server_id=? AND user_id=?",
                [id, user.id],
              );
          }
        }
        await db.execute(
          "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,?,?)",
          [
            principal.id,
            `catalog.subuser.${action}${mode ? `.${mode}` : ""}`,
            id,
          ],
        );
        return 204;
      });
      if (status === 204) return reply.code(204).send();
      return reply.code(status).send({
        error:
          status === 404
            ? "not_found"
            : status === 409
              ? "grant_conflict"
              : "invalid_account",
      });
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      email: string;
      action: "grant" | "revoke";
      permission?:
        | "control.start"
        | "control.stop"
        | "control.restart"
        | "control.console"
        | "websocket.connect"
        | "file.read"
        | "file.read-content";
    };
  }>(
    "/api/v1/servers/:id/activity-access",
    {
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      schema: {
        body: object(
          {
            email,
            permission: {
              type: "string",
              enum: [
                "control.start",
                "control.stop",
                "control.restart",
                "control.console",
                "websocket.connect",
                "file.read",
                "file.read-content",
              ],
            },
            action: { type: "string", enum: ["grant", "revoke"] },
          },
          ["email", "action"],
        ),
      },
    },
    async (req, reply) => {
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      if (!principal || principal.channel !== "session")
        return reply.code(401).send({ error: "unauthenticated" });
      if (!UUID_V4.test(req.params.id))
        return reply.code(404).send({ error: "not_found" });
      const status = await transaction(pool, async (db) => {
        const [server] = await rows<{ owner_id: string }>(
          db,
          "SELECT owner_id FROM servers WHERE id=? FOR UPDATE",
          [req.params.id],
        );
        if (server?.owner_id !== principal.id) return 404;
        const [target] = await rows<{ id: string }>(
          db,
          "SELECT id FROM users WHERE email=?",
          [req.body.email.toLowerCase()],
        );
        if (!target || target.id === principal.id) return 422;
        const permission = req.body.permission;
        if (permission) {
          const [grant] = await rows<{ permissions: string[] | string }>(
            db,
            "SELECT permissions FROM server_grants WHERE server_id=? AND user_id=? FOR UPDATE",
            [req.params.id, target.id],
          );
          if (!grant) return 409;
          const current: string[] =
            typeof grant.permissions === "string"
              ? JSON.parse(grant.permissions)
              : grant.permissions;
          const adding = req.body.action === "grant";
          if (current.includes(permission) === adding) return 409;
          const updated = adding
            ? [...current, permission]
            : current.filter((value) => value !== permission);
          if (updated.length)
            await db.execute(
              "UPDATE server_grants SET permissions=? WHERE server_id=? AND user_id=?",
              [JSON.stringify(updated), req.params.id, target.id],
            );
          else
            await db.execute(
              "DELETE FROM server_grants WHERE server_id=? AND user_id=?",
              [req.params.id, target.id],
            );
          await db.execute(
            "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,?,?)",
            [
              principal.id,
              `catalog.${permission}.${req.body.action}`,
              req.params.id,
            ],
          );
          return 204;
        }
        const [existing] = await rows<{ exact: number }>(
          db,
          "SELECT (JSON_LENGTH(permissions)=1 AND JSON_CONTAINS(permissions,JSON_QUOTE('activity.read'))) AS exact FROM server_grants WHERE server_id=? AND user_id=? FOR UPDATE",
          [req.params.id, target.id],
        );
        if (req.body.action === "grant") {
          if (existing) return 409;
          await db.execute(
            "INSERT INTO server_grants (server_id,user_id,permissions) VALUES (?,?,JSON_ARRAY('activity.read'))",
            [req.params.id, target.id],
          );
        } else {
          if (!existing?.exact) return 409;
          await db.execute(
            "DELETE FROM server_grants WHERE server_id=? AND user_id=?",
            [req.params.id, target.id],
          );
        }
        await db.execute(
          "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,?,?)",
          [
            principal.id,
            req.body.action === "grant"
              ? "catalog.activity_access_granted"
              : "catalog.activity_access_revoked",
            req.params.id,
          ],
        );
        return 204;
      });
      if (status === 204) return reply.code(204).send();
      return reply.code(status).send({
        error:
          status === 404
            ? "not_found"
            : status === 409
              ? "grant_conflict"
              : "invalid_account",
      });
    },
  );
  app.get<{ Params: { id: string } }>(
    "/api/v1/servers/:id/activity",
    async (req, reply) => {
      reply.header("cache-control", "no-store");
      const principal = await actor(
        req.cookies[sessionCookie],
        req.headers.authorization,
      );
      if (!principal || principal.channel !== "session")
        return reply.code(401).send({ error: "unauthenticated" });
      if (!UUID_V4.test(req.params.id))
        return reply.code(404).send({ error: "not_found" });
      const result = await rows<{
        id: string | null;
        event: string | null;
        created_at: Date | null;
        actor_name: string | null;
      }>(
        pool,
        `SELECT CAST(a.id AS CHAR) AS id, a.event, a.created_at, performer.display_name AS actor_name
      FROM servers s JOIN users u ON u.id=?
      LEFT JOIN server_grants g ON g.server_id=s.id AND g.user_id=u.id
      LEFT JOIN audit_log a ON a.subject_id=s.id AND (a.event LIKE 'catalog.%' OR a.event IN ('wings.power_start_requested','wings.power_stop_requested','wings.power_start_uncertain','wings.power_stop_uncertain'))
      LEFT JOIN users performer ON performer.id=a.actor_id
      WHERE s.id=? AND (s.owner_id=u.id OR u.is_admin=1 OR JSON_CONTAINS(g.permissions,JSON_QUOTE('activity.read'))=1)
      ORDER BY a.id DESC LIMIT 100`,
        [principal.id, req.params.id],
      );
      if (!result.length) return reply.code(404).send({ error: "not_found" });
      return result.filter((entry) => entry.id !== null);
    },
  );
  if (provisioner)
    app.get<{ Params: { id: string } }>(
      "/api/v1/servers/:id/runtime",
      { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.runtime(req.params.id, principal, "user");
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.get<{
      Params: { id: string };
      Querystring: { directory?: string; preview?: string; download?: string };
    }>(
      "/api/v1/servers/:id/files",
      { config: { rateLimit: { max: 25, timeWindow: "1 minute" } } },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          const path = req.query.directory ?? "/";
          if (typeof path !== "string")
            return reply.code(400).send({ error: "invalid_directory" });
          const preview = req.query.preview;
          if (preview !== undefined && typeof preview !== "string")
            return reply.code(400).send({ error: "invalid_text_file" });
          const download = req.query.download;
          if (download !== undefined && (download !== "1" || !preview))
            return reply.code(400).send({ error: "invalid_download" });
          const result = await provisioner.files(
            req.params.id,
            principal,
            path,
            preview,
            download === "1",
          );
          if (Buffer.isBuffer(result))
            return reply
              .header(
                "content-disposition",
                `attachment; filename="${preview}"`,
              )
              .header("x-content-type-options", "nosniff")
              .type("application/octet-stream")
              .send(result);
          return result;
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner) {
    app.get<{ Params: { id: string }; Querystring: { names: string } }>(
      "/api/v1/servers/:id/files/zip-fixture",
      {
        config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
        schema: {
          querystring: object({ names: text(1, 271, "^[A-Za-z0-9_.,-]+$") }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        const names = req.query.names.split(",");
        if (
          names.length > 4 ||
          new Set(names.map((name) => name.toLowerCase())).size !==
            names.length ||
          !names.every(fixtureZipName)
        )
          return reply.code(400).send({ error: "invalid_fixture_zip_names" });
        const sources: (() => Promise<void>)[] = [];
        try {
          const entries = [];
          for (const name of names) {
            if (name.endsWith(".bin")) {
              const source = await provisioner.downloadBinaryStream(
                req.params.id,
                principal,
                "/fixture-docs",
                name,
                true,
              );
              sources.push(source.dispose);
              entries.push({ name, path: source.path });
            } else {
              const bytes = await provisioner.files(
                req.params.id,
                principal,
                "/fixture-docs",
                name,
                true,
              );
              if (!Buffer.isBuffer(bytes))
                return reply
                  .code(422)
                  .send({ error: "invalid_fixture_zip_source" });
              entries.push({ name, bytes });
            }
          }
          const output = await spoolFixtureZip(entries).catch(() => null);
          if (!output)
            return reply
              .code(422)
              .send({ error: "invalid_fixture_zip_source" });
          const stream = createReadStream(output.path);
          stream.once("close", () => {
            void output.dispose().catch(() => {});
          });
          reply.raw.once("close", () => stream.destroy());
          if (reply.raw.destroyed) stream.destroy();
          return reply
            .type("application/zip")
            .header("content-length", output.size)
            .header("x-content-type-options", "nosniff")
            .header(
              "content-disposition",
              'attachment; filename="fixture-docs.zip"',
            )
            .send(stream);
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        } finally {
          await Promise.allSettled(sources.map((dispose) => dispose()));
        }
      },
    );
    app.post<{ Params: { id: string } }>(
      "/api/v1/servers/:id/files/reconcile-zip-fixture",
      { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.reconcileZipFixture(
            req.params.id,
            principal,
          );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
    app.post<{ Params: { id: string }; Body: { content: string } }>(
      "/api/v1/servers/:id/files/unzip-fixture",
      {
        bodyLimit: 95000,
        config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
        schema: {
          body: object({ content: text(1, 93336, "^[A-Za-z0-9+/]*={0,2}$") }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          const result = await provisioner.extractZipFixture(
            req.params.id,
            principal,
            req.body.content,
          );
          return reply
            .code(result.status === "succeeded" ? 201 : 202)
            .send(result);
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  }
  if (provisioner) {
    app.get<{ Params: { id: string }; Querystring: { name: string } }>(
      "/api/v1/servers/:id/files/gzip-fixture",
      {
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: { querystring: object({ name: text(1, 80) }) },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          const source = await provisioner.files(
            req.params.id,
            principal,
            "/fixture-docs",
            req.query.name,
            true,
          );
          if (!Buffer.isBuffer(source))
            return reply
              .code(502)
              .send({ error: "file_compression_unverified" });
          return reply
            .type("application/gzip")
            .header(
              "content-disposition",
              `attachment; filename="${req.query.name}.gz"`,
            )
            .send(compressFixtureText(source));
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
    app.post<{ Params: { id: string }; Body: { content: string } }>(
      "/api/v1/servers/:id/files/gunzip-fixture",
      {
        bodyLimit: 24000,
        config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
        schema: {
          body: object({ content: text(1, 22016, "^[A-Za-z0-9+/]*={0,2}$") }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return reply
            .code(201)
            .send(
              await provisioner.extractFixture(
                req.params.id,
                principal,
                req.body.content,
              ),
            );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  }
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: { name: string; mode: "600" | "644" };
    }>(
      "/api/v1/servers/:id/files/chmod-fixture",
      {
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: {
          body: object({
            name: text(1, 80),
            mode: { type: "string", enum: ["600", "644"] },
          }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.chmodFixture(
            req.params.id,
            principal,
            req.body.name,
            req.body.mode,
          );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.post<{ Params: { id: string }; Body: { name: string } }>(
      "/api/v1/servers/:id/files/create-folder-fixture",
      {
        config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
        schema: { body: object({ name: text(1, 97) }) },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return reply
            .code(201)
            .send(
              await provisioner.createFolder(
                req.params.id,
                principal,
                req.body.name,
              ),
            );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: {
        source: string;
        target: string;
        destination?: string;
        sourceFolder?: string;
      };
    }>(
      "/api/v1/servers/:id/files/rename-fixture",
      {
        config: { rateLimit: { max: 13, timeWindow: "1 minute" } },
        schema: {
          body: object(
            {
              source: text(1, 80),
              target: text(1, 80),
              destination: text(1, 97),
              sourceFolder: text(1, 97),
            },
            ["source", "target"],
          ),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return reply
            .code(200)
            .send(
              await provisioner.renameFixture(
                req.params.id,
                principal,
                req.body.source,
                req.body.target,
                req.body.destination === "parent"
                  ? undefined
                  : req.body.destination,
                req.body.destination === "parent"
                  ? (req.body.sourceFolder ?? "moved")
                  : undefined,
              ),
            );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    for (const method of ["GET", "POST"] as const)
      app.route<{ Params: { id: string } }>({
        method,
        url: "/api/v1/servers/:id/files/batch-status-fixture",
        config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
        handler: async (req, reply) => {
          reply.header("cache-control", "no-store");
          const principal = await actor(
            req.cookies[sessionCookie],
            req.headers.authorization,
          );
          if (!principal || principal.channel !== "session")
            return reply.code(401).send({ error: "unauthenticated" });
          if (!UUID_V4.test(req.params.id))
            return reply.code(404).send({ error: "server_not_found" });
          try {
            return {
              batch: await (method === "GET"
                ? provisioner.batchStatus(req.params.id, principal)
                : provisioner.reconcileBatch(req.params.id, principal)),
            };
          } catch (error) {
            if (error instanceof ProvisionError)
              return reply.code(error.status).send({ error: error.code });
            throw error;
          }
        },
      });
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: {
        operation: "copy" | "move";
        items: { source: string; target: string }[];
        destination?: string;
      };
    }>(
      "/api/v1/servers/:id/files/batch-fixture",
      {
        bodyLimit: 2048,
        config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
        schema: {
          body: object(
            {
              operation: { type: "string", enum: ["copy", "move"] },
              items: {
                type: "array",
                minItems: 1,
                maxItems: 4,
                items: object({ source: text(1, 80), target: text(1, 80) }),
              },
              destination: text(1, 97),
            },
            ["operation", "items"],
          ),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.batchFiles(
            req.params.id,
            principal,
            req.body.operation,
            req.body.items,
            req.body.destination,
          );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: { source: string; target: string };
    }>(
      "/api/v1/servers/:id/files/copy-fixture",
      {
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: { body: object({ source: text(1, 80), target: text(1, 80) }) },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          if (
            req.body.source.endsWith(".bin") ||
            req.body.target.endsWith(".bin")
          )
            return reply
              .code(201)
              .send(
                await provisioner.copyBinaryFixture(
                  req.params.id,
                  principal,
                  req.body.source,
                  req.body.target,
                ),
              );
          const source = await provisioner.files(
            req.params.id,
            principal,
            "/fixture-docs",
            req.body.source,
            true,
          );
          if (!Buffer.isBuffer(source))
            return reply.code(502).send({ error: "file_copy_unverified" });
          await provisioner.compatFiles.upload(
            req.params.id,
            principal,
            req.body.target,
            source,
            Date.now() + 30_000,
          );
          return reply
            .code(201)
            .send({ name: req.body.target, size: source.length });
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.register(async (routes) => {
      routes.addContentTypeParser(
        "application/octet-stream",
        (_req, payload, done) => done(null, payload),
      );
      routes.post<{ Params: { id: string }; Body: Readable }>(
        "/api/v1/servers/:id/files/unzip-stream-fixture",
        { config: { rateLimit: { max: 8, timeWindow: "1 minute" } } },
        async (req, reply) => {
          const principal = await actor(
            req.cookies[sessionCookie],
            req.headers.authorization,
          );
          if (!principal || principal.channel !== "session")
            return reply.code(401).send({ error: "unauthenticated" });
          if (!UUID_V4.test(req.params.id))
            return reply.code(404).send({ error: "server_not_found" });
          const length = Number(req.headers["content-length"]);
          if (length > fixtureZipStreamArchiveLimit)
            return reply.code(413).send({ error: "file_too_large" });
          if (
            req.headers["content-type"] !== "application/octet-stream" ||
            !Number.isSafeInteger(length) ||
            length < 1
          )
            return reply.code(400).send({ error: "invalid_fixture_zip" });
          try {
            const result = await provisioner.extractZipStream(
              req.params.id,
              principal,
              req.body,
              length,
            );
            return reply
              .code(result.status === "succeeded" ? 201 : 202)
              .send(result);
          } catch (error) {
            if (error instanceof ProvisionError)
              return reply.code(error.status).send({ error: error.code });
            throw error;
          }
        },
      );
      routes.post<{ Params: { id: string } }>(
        "/api/v1/servers/:id/files/check-binary-fixture",
        { config: { rateLimit: { max: 6, timeWindow: "1 minute" } } },
        async (req, reply) => {
          const principal = await actor(
            req.cookies[sessionCookie],
            req.headers.authorization,
          );
          if (!principal || principal.channel !== "session")
            return reply.code(401).send({ error: "unauthenticated" });
          if (!UUID_V4.test(req.params.id))
            return reply.code(404).send({ error: "server_not_found" });
          try {
            return await provisioner.reconcileBinaryPublication(
              req.params.id,
              principal,
            );
          } catch (error) {
            if (error instanceof ProvisionError)
              return reply.code(error.status).send({ error: error.code });
            throw error;
          }
        },
      );
      const url = "/api/v1/servers/:id/files/binary-stream-fixture";
      for (const method of ["GET", "POST"] as const)
        routes.route<{
          Params: { id: string };
          Querystring: { name?: string; directory?: string };
          Body: Readable;
        }>({
          method,
          url,
          config: { rateLimit: { max: 12, timeWindow: "1 minute" } },
          handler: async (req, reply) => {
            const principal = await actor(
              req.cookies[sessionCookie],
              req.headers.authorization,
            );
            if (!principal || principal.channel !== "session")
              return reply.code(401).send({ error: "unauthenticated" });
            if (!UUID_V4.test(req.params.id))
              return reply.code(404).send({ error: "server_not_found" });
            const { name, directory = "/fixture-docs" } = req.query;
            if (typeof name !== "string" || typeof directory !== "string")
              return reply.code(400).send({ error: "invalid_file" });
            try {
              if (method === "POST") {
                const length = Number(req.headers["content-length"]);
                if (length > fixtureBinaryTransferLimit)
                  return reply.code(413).send({ error: "file_too_large" });
                if (
                  req.headers["content-type"] !== "application/octet-stream" ||
                  !Number.isSafeInteger(length) ||
                  length < 1
                )
                  return reply.code(400).send({ error: "invalid_upload" });
                const result = await provisioner.uploadBinaryStream(
                  req.params.id,
                  principal,
                  name,
                  req.body,
                  length,
                );
                return reply
                  .code(result.status === "pending" ? 202 : 201)
                  .send(result);
              }
              const spool = await provisioner.downloadBinaryStream(
                req.params.id,
                principal,
                directory,
                name,
              );
              const stream = createReadStream(spool.path);
              const deadline = setTimeout(() => stream.destroy(), 30_000);
              stream.once("close", () => {
                clearTimeout(deadline);
                void spool.dispose().catch(() => {});
              });
              reply.raw.once("close", () => stream.destroy());
              if (reply.raw.destroyed) stream.destroy();
              return reply
                .header("content-disposition", `attachment; filename="${name}"`)
                .header("content-length", spool.size)
                .header("x-content-type-options", "nosniff")
                .type("application/octet-stream")
                .send(stream);
            } catch (error) {
              if (error instanceof ProvisionError)
                return reply.code(error.status).send({ error: error.code });
              throw error;
            }
          },
        });
    });
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: { name: string; content: string };
    }>(
      "/api/v1/servers/:id/files/upload-fixture",
      {
        bodyLimit: 24000,
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: {
          body: object({
            name: text(1, 80),
            content: text(0, 21848, "^[A-Za-z0-9+/]*={0,2}$"),
          }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        const bytes = Buffer.from(req.body.content, "base64");
        if (bytes.toString("base64") !== req.body.content)
          return reply.code(400).send({ error: "invalid_upload" });
        try {
          await provisioner.compatFiles.upload(
            req.params.id,
            principal,
            req.body.name,
            bytes,
            Date.now() + 30_000,
          );
          return reply.code(201).send({ name: req.body.name });
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: { version: string; text: string };
    }>(
      "/api/v1/servers/:id/files/edit-fixture",
      {
        bodyLimit: 100_000,
        config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
        schema: {
          body: object({
            version: text(64, 64, "^[a-f0-9]{64}$"),
            text: text(0, 16384),
          }),
        },
      },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.editFixtureText(
            req.params.id,
            principal,
            req.body.version,
            req.body.text,
          );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.get<{ Params: { id: string } }>(
      "/api/v1/servers/:id/stats",
      { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.stats(req.params.id, principal, "user");
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.get<{ Params: { id: string } }>(
      "/api/v1/servers/:id/console/live",
      { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
      async (req, reply) => {
        if (req.headers["sec-fetch-site"] === "cross-site")
          return reply.code(403).send({ error: "origin_denied" });
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        const stream = new PassThrough({ highWaterMark: 4096 });
        try {
          const stop = await provisioner.followConsole(
            req.params.id,
            principal,
            (kind, line) =>
              stream.write(
                `event: ${kind}\ndata: ${JSON.stringify(line ?? null)}\n\n`,
              ),
            () => stream.end(),
          );
          let timer: ReturnType<typeof setTimeout>;
          const cleanup = () => {
            clearTimeout(timer);
            stop();
          };
          const recheck = async () => {
            try {
              const current = await actor(
                req.cookies[sessionCookie],
                req.headers.authorization,
              );
              if (
                current?.channel !== "session" ||
                current.id !== principal.id
              ) {
                stop();
                return;
              }
              await provisioner.verifyConsoleAccess(req.params.id, current);
              if (!stream.writableEnded && !stream.destroyed) {
                if (!stream.write(": keepalive\n\n")) {
                  stop();
                  return;
                }
                timer = setTimeout(() => void recheck(), 2000);
              }
            } catch {
              stop();
            }
          };
          timer = setTimeout(() => void recheck(), 2000);
          reply.raw.once("close", cleanup);
          stream.once("close", cleanup);
          if (reply.raw.destroyed) {
            stop();
            return reply;
          }
          stream.write("retry: 4000\n\n");
          return reply
            .type("text/event-stream")
            .header("x-accel-buffering", "no")
            .header("cache-control", "no-store, no-transform")
            .send(stream);
        } catch (error) {
          stream.destroy();
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.get<{ Params: { id: string } }>(
      "/api/v1/servers/:id/console",
      { config: { rateLimit: { max: 15, timeWindow: "1 minute" } } },
      async (req, reply) => {
        reply.header("cache-control", "no-store");
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return await provisioner.console(req.params.id, principal, "user");
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (provisioner)
    app.post<{
      Params: { id: string };
      Body: { action: "start" | "stop" | "restart"; confirm: true };
    }>(
      "/api/v1/servers/:id/power",
      {
        config: { rateLimit: { max: 15, timeWindow: "1 minute" } },
        schema: {
          body: object({
            action: { type: "string", enum: ["start", "stop", "restart"] },
            confirm: { type: "boolean", const: true },
          }),
        },
      },
      async (req, reply) => {
        const principal = await actor(
          req.cookies[sessionCookie],
          req.headers.authorization,
        );
        if (!principal || principal.channel !== "session")
          return reply.code(401).send({ error: "unauthenticated" });
        if (!UUID_V4.test(req.params.id))
          return reply.code(404).send({ error: "server_not_found" });
        try {
          return reply
            .code(202)
            .send(
              await provisioner.power(
                req.params.id,
                req.body.action,
                principal,
                "user",
              ),
            );
        } catch (error) {
          if (error instanceof ProvisionError)
            return reply.code(error.status).send({ error: error.code });
          throw error;
        }
      },
    );
  if (wingsTestNode)
    await app.register(
      async (instance) =>
        registerRemote(
          instance,
          wingsTestNode,
          undefined,
          receiver?.provider ?? provisioner?.provider,
          receiver?.onTransfer,
          sftpAuth,
          backupCallback,
          fixtureS3Urls &&
            (async (id, size) =>
              (await localBackups?.urls(id, size)) ??
              (await fixtureS3Urls(id, size))),
        ),
      { prefix: "/api/remote" },
    );
  if (catalogNodeKey?.equals(key))
    throw new Error("Use a distinct node encryption key");
  await app.register(
    (instance) =>
      registerCatalog(instance, {
        pool,
        pepper,
        provisioner,
        nodeKey: catalogNodeKey,
        allowedNodeOrigins: allowedCatalogNodeOrigins,
        fixtureTransfer,
        authenticate: (req) =>
          actor(req.cookies[sessionCookie], req.headers.authorization),
      }),
    { prefix: "/api/v1/admin" },
  );
  return app;
}
