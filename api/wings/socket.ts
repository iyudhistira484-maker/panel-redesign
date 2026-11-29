import {
  consoleSnapshotLimit,
  isConsoleMarker,
} from "../../src/console-markers";
import { stripVTControlCharacters } from "node:util";
import { createHmac, randomUUID } from "node:crypto";
import WebSocket from "ws";
import { UUID_V4, validateNode, type WingsNode } from "./client";

export type FixtureConsole = { lines: string[]; truncated: boolean };
export type SocketStats = {
  memoryBytes: number;
  memoryLimitBytes: number;
  cpuAbsolute: number;
  diskBytes: number;
  uptimeMs: number;
  rxBytes: number;
  txBytes: number;
};
export class SocketError extends Error {
  constructor(
    readonly reason:
      | "timeout"
      | "transport"
      | "rejected"
      | "payload"
      | "capacity",
  ) {
    super(`Wings websocket: ${reason}`);
  }
}
const encoded = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
export function signReadCapability(
  node: WingsNode,
  issuer: string,
  server: string,
  user: string,
  now = Date.now(),
) {
  validateNode(node);
  if (!UUID_V4.test(server) || !UUID_V4.test(user))
    throw new Error("Invalid websocket subject");
  const t = Math.floor(now / 1000);
  const signed = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ iss: issuer, aud: [node.origin], jti: randomUUID(), iat: t, nbf: t - 1, exp: t + 30, scope: "websocket", server_uuid: server, user_uuid: user, permissions: ["websocket.connect"] })}`;
  return `${signed}.${createHmac("sha256", node.token).update(signed).digest("base64url")}`;
}
function decodeStats(input: string): SocketStats {
  const data = JSON.parse(input) as Record<string, unknown>;
  if (
    !data ||
    typeof data !== "object" ||
    !data.network ||
    typeof data.network !== "object"
  )
    throw new SocketError("payload");
  const network = data.network as Record<string, unknown>;
  const num = (value: unknown, integer = true) => {
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < 0 ||
      (integer && !Number.isSafeInteger(value))
    )
      throw new SocketError("payload");
    return value;
  };
  return {
    memoryBytes: num(data.memory_bytes),
    memoryLimitBytes: num(data.memory_limit_bytes),
    cpuAbsolute: num(data.cpu_absolute, false),
    diskBytes: num(data.disk_bytes),
    uptimeMs: num(data.uptime),
    rxBytes: num(network.rx_bytes),
    txBytes: num(network.tx_bytes),
  };
}
function frameText(args: unknown): string {
  if (!Array.isArray(args) || typeof args[0] !== "string")
    throw new SocketError("payload");
  return args[0];
}
export class WingsSocket {
  readonly #node: WingsNode;
  readonly #origin: string;
  #active = 0;
  constructor(raw: WingsNode, origin: string) {
    this.#node = validateNode(raw);
    if (new URL(origin).origin !== origin)
      throw new Error("Invalid socket origin");
    this.#origin = origin;
  }
  connectRead(server: string, user: string) {
    const token = signReadCapability(this.#node, this.#origin, server, user);
    const url = new URL(`/api/servers/${server}/ws`, this.#node.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url, {
      origin: this.#origin,
      handshakeTimeout: 3500,
      maxPayload: 32768,
      followRedirects: false,
      perMessageDeflate: false,
    });
    socket.on("open", () =>
      socket.send(JSON.stringify({ event: "auth", args: [token] }), (error) => {
        if (error) socket.terminate();
      }),
    );
    return socket;
  }
  followConsole(
    server: string,
    user: string,
    deliver: (kind: "ready" | "line", line?: string) => boolean,
    closed: () => void,
  ) {
    if (this.#active >= 4) throw new SocketError("capacity");
    const connection = this.connectRead(server, user);
    this.#active++;
    let done = false,
      authenticated = false,
      frames = 0;
    const authDeadline = setTimeout(() => stop(), 5000);
    // A fresh browser request rechecks ownership and session before granting another lease.
    const deadline = setTimeout(() => stop(), 20000);
    const stop = () => {
      if (done) return;
      done = true;
      clearTimeout(authDeadline);
      clearTimeout(deadline);
      this.#active--;
      connection.terminate();
      closed();
    };
    connection.on("close", stop);
    connection.on("error", stop);
    connection.on("message", (raw, binary) => {
      if (done) return;
      if (binary || ++frames > 1024) {
        stop();
        return;
      }
      try {
        const frame = JSON.parse(raw.toString());
        if (
          !frame ||
          typeof frame.event !== "string" ||
          ["jwt error", "token expired", "daemon error", "throttled"].includes(
            frame.event,
          )
        ) {
          stop();
          return;
        }
        if (frame.event === "auth success" && !authenticated) {
          authenticated = true;
          clearTimeout(authDeadline);
          if (!deliver("ready")) stop();
        } else if (authenticated && frame.event === "console output") {
          const line = stripVTControlCharacters(frameText(frame.args)).trim();
          if (isConsoleMarker(line) && !deliver("line", line)) stop();
        }
      } catch {
        stop();
      }
    });
    return stop;
  }
  stats(server: string, user: string): Promise<SocketStats> {
    return this.#request(server, user, {
      event: "send stats",
      accept: (event, args) =>
        event === "stats" ? decodeStats(frameText(args)) : undefined,
    });
  }
  console(server: string, user: string): Promise<FixtureConsole> {
    const lines: string[] = [];
    let truncated = false;
    return this.#request<FixtureConsole>(server, user, {
      event: "send logs",
      idleMs: 350,
      snapshot: () => ({ lines, truncated }),
      accept: (event, args) => {
        if (event !== "console output") return undefined;
        const safe = stripVTControlCharacters(frameText(args)).trim();
        // It is not safe to claim general secret masking. This fixture may publish only its known marker.
        if (!isConsoleMarker(safe)) return undefined;
        if (lines.length === consoleSnapshotLimit) {
          truncated = true;
          return { lines, truncated };
        }
        lines.push(safe);
        return undefined;
      },
    });
  }
  async #request<T>(
    server: string,
    user: string,
    request: {
      event: "send logs" | "send stats";
      accept: (event: string, args: unknown) => T | undefined;
      idleMs?: number;
      snapshot?: () => T;
    },
  ): Promise<T> {
    if (this.#active >= 4) throw new SocketError("capacity");
    const capability = signReadCapability(
      this.#node,
      this.#origin,
      server,
      user,
    );
    this.#active++;
    try {
      return await new Promise<T>((resolve, reject) => {
        const url = new URL(`/api/servers/${server}/ws`, this.#node.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const socket = new WebSocket(url, {
          origin: this.#origin,
          handshakeTimeout: 3500,
          maxPayload: 32768,
          followRedirects: false,
          perMessageDeflate: false,
        });
        let authenticated = false,
          done = false,
          frames = 0;
        let idle: ReturnType<typeof setTimeout> | undefined;
        const timer = setTimeout(
          () => finish(new SocketError("timeout")),
          5000,
        );
        function resetIdle() {
          if (!request.snapshot || !request.idleMs) return;
          clearTimeout(idle);
          const snapshot = request.snapshot;
          idle = setTimeout(() => finish(snapshot()), request.idleMs);
        }
        function finish(result: T | SocketError) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearTimeout(idle);
          socket.terminate();
          if (result instanceof SocketError) reject(result);
          else resolve(result);
        }
        socket.on("error", () => finish(new SocketError("transport")));
        socket.on("close", () => finish(new SocketError("transport")));
        socket.on("open", () =>
          socket.send(
            JSON.stringify({ event: "auth", args: [capability] }),
            (err) => {
              if (err) finish(new SocketError("transport"));
            },
          ),
        );
        socket.on("message", (raw, binary) => {
          if (done) return;
          if (binary || ++frames > 128) {
            finish(new SocketError("payload"));
            return;
          }
          try {
            const frame = JSON.parse(raw.toString()) as {
              event?: unknown;
              args?: unknown;
            };
            if (!frame || typeof frame.event !== "string")
              throw new SocketError("payload");
            if (
              frame.event === "jwt error" ||
              frame.event === "token expired" ||
              frame.event === "daemon error" ||
              frame.event === "throttled"
            ) {
              finish(new SocketError("rejected"));
              return;
            }
            if (frame.event === "auth success" && !authenticated) {
              authenticated = true;
              socket.send(
                JSON.stringify({ event: request.event, args: [] }),
                (err) => {
                  if (err) finish(new SocketError("transport"));
                },
              );
              resetIdle();
              return;
            }
            if (authenticated) {
              const output = request.accept(frame.event, frame.args);
              if (output !== undefined) {
                finish(output);
                return;
              }
              if (frame.event === "console output") resetIdle();
            }
          } catch {
            finish(new SocketError("payload"));
          }
        });
      });
    } finally {
      this.#active--;
    }
  }
}
