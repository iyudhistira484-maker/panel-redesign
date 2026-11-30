import { createConnection, isIPv4 } from "node:net";
import type { Pool } from "mysql2/promise";
import { rows } from "./db";
import { UUID_V4 } from "./wings/client";

export type Target =
  | { serverId: string; protocol: "http"; url: string }
  | { serverId: string; protocol: "tcp"; host: string; port: number };
type State = "healthy" | "unreachable" | "probe_error";
export function companionHealth(pool: Pool, targets: readonly Target[]) {
  const configured = targets.map((target) => ({ ...target }));
  const keys = new Set<string>();
  if (configured.length > 32)
    throw new Error("Too many companion probe targets");
  for (const target of configured) {
    const key = `${target.serverId}:${target.protocol}`;
    if (!UUID_V4.test(target.serverId) || keys.has(key))
      throw new Error("Invalid or duplicate companion probe target");
    keys.add(key);
    if (target.protocol === "http") {
      const url = new URL(target.url);
      if (
        !["https:", "http:"].includes(url.protocol) ||
        !isIPv4(url.hostname) ||
        url.username ||
        url.password ||
        url.hash
      )
        throw new Error(
          "Probe URL must be fixed to an operator-defined IPv4 address",
        );
    } else if (
      !isIPv4(target.host) ||
      !Number.isInteger(target.port) ||
      target.port < 1 ||
      target.port > 65535
    )
      throw new Error("Invalid companion TCP probe");
  }
  let active: Promise<void> | undefined;
  async function check(target: Target): Promise<State> {
    if (target.protocol === "http") {
      try {
        const response = await fetch(target.url, {
          redirect: "manual",
          signal: AbortSignal.timeout(1500),
        });
        await response.body?.cancel();
        return response.ok ? "healthy" : "unreachable";
      } catch (error) {
        return error instanceof TypeError || error instanceof DOMException
          ? "unreachable"
          : "probe_error";
      }
    }
    return new Promise((resolve) => {
      const socket = createConnection({ host: target.host, port: target.port });
      const done = (state: State) => {
        socket.destroy();
        resolve(state);
      };
      socket.setTimeout(1500, () => done("unreachable"));
      socket.once("connect", () => done("healthy"));
      socket.on("error", (error) =>
        done(
          [
            "ECONNREFUSED",
            "ECONNRESET",
            "ETIMEDOUT",
            "EHOSTUNREACH",
            "ENETUNREACH",
          ].includes((error as NodeJS.ErrnoException).code ?? "")
            ? "unreachable"
            : "probe_error",
        ),
      );
    });
  }
  async function collect() {
    for (const target of configured) {
      const status = await check(target);
      const [last] = await rows<{ status: State }>(
        pool,
        "SELECT status FROM companion_health_checks WHERE server_id=? AND protocol=? ORDER BY id DESC LIMIT 1",
        [target.serverId, target.protocol],
      );
      if (last?.status !== status)
        await pool.execute(
          "INSERT INTO companion_health_checks (server_id,protocol,status) VALUES (?,?,?)",
          [target.serverId, target.protocol, status],
        );
    }
  }
  return {
    wait: async () => {
      await active;
    },
    sample() {
      active ??= collect().finally(() => {
        active = undefined;
      });
      return active;
    },
    async history(id: string) {
      return await rows<{ protocol: string; status: State; checkedAt: string }>(
        pool,
        "SELECT protocol,status,DATE_FORMAT(checked_at,'%Y-%m-%dT%H:%i:%sZ') AS checkedAt FROM companion_health_checks WHERE server_id=? ORDER BY id DESC LIMIT 100",
        [id],
      );
    },
  };
}
