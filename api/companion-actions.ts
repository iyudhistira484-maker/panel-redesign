import type { Pool, ResultSetHeader } from "mysql2/promise";
import { rows } from "./db";
import {
  boundedJson,
  CompanionError,
  type CompanionCredentials,
} from "./pterodactyl-companion";

type State = "pending" | "verified" | "rejected";
export function companionActions(
  pool: Pool,
  origin: string,
  credentials: CompanionCredentials,
  dispatch: typeof fetch = fetch,
) {
  async function get(id: string, requestId: string, user: string) {
    const [record] = await rows<{ status: State }>(
      pool,
      "SELECT status FROM companion_quick_actions WHERE server_id=? AND request_id=? AND actor_id=?",
      [id, requestId, user],
    );
    return record?.status;
  }
  const finish = (id: string, requestId: string, status: State) =>
    pool.execute(
      "UPDATE companion_quick_actions SET status=? WHERE server_id=? AND request_id=? AND status='pending'",
      [status, id, requestId],
    );
  async function request(
    user: string,
    identifier: string,
    action: "power" | "resources",
  ) {
    const key = await credentials(user);
    if (!key || !/^ptlc_[A-Za-z0-9]{20,128}$/.test(key))
      throw new CompanionError(403, "pterodactyl_account_not_linked");
    return (action === "power" ? dispatch : fetch)(
      new URL(`/api/client/servers/${identifier}/${action}`, origin),
      {
        method: action === "power" ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(4000),
        headers: {
          authorization: `Bearer ${key}`,
          accept: "application/json",
          ...(action === "power" ? { "content-type": "application/json" } : {}),
        },
        body:
          action === "power" ? JSON.stringify({ signal: "start" }) : undefined,
      },
    );
  }
  async function check(
    id: string,
    requestId: string,
    user: string,
    identifier: string,
  ) {
    const previous = await get(id, requestId, user);
    if (!previous) throw new CompanionError(404, "operation_not_found");
    if (previous !== "pending") return previous;
    const [ready] = await rows<{ ready: number }>(
      pool,
      "SELECT dispatch_finished OR created_at<=CURRENT_TIMESTAMP(6)-INTERVAL 30 SECOND AS ready FROM companion_quick_actions WHERE server_id=? AND request_id=? AND actor_id=?",
      [id, requestId, user],
    );
    if (!ready?.ready) return "pending";
    try {
      const result = await request(user, identifier, "resources");
      if (result.ok) {
        const data = await boundedJson(result);
        if (data?.attributes?.current_state === "running") {
          await finish(id, requestId, "verified");
          return "verified" as const;
        }
      } else await result.body?.cancel();
    } catch {
      /* Do not infer failure or resend power on an unavailable observation. */
    }
    return "pending" as const;
  }
  return {
    check,
    async pending(id: string, user: string) {
      const [record] = await rows<{ requestId: string; status: State }>(
        pool,
        "SELECT request_id AS requestId, status FROM companion_quick_actions WHERE active_server=? AND actor_id=?",
        [id, user],
      );
      return record ?? null;
    },
    async start(
      id: string,
      requestId: string,
      user: string,
      identifier: string,
    ) {
      const [claimed] = await pool.execute<ResultSetHeader>(
        "INSERT IGNORE INTO companion_quick_actions (server_id,request_id,actor_id,status) VALUES (?,?,?,'pending')",
        [id, requestId, user],
      );
      if (claimed.affectedRows !== 1) {
        const previous = await get(id, requestId, user);
        if (!previous) throw new CompanionError(409, "operation_pending");
        return previous;
      }
      try {
        const result = await request(user, identifier, "power");
        await result.body?.cancel();
        if ([400, 401, 403, 404, 422].includes(result.status)) {
          await finish(id, requestId, "rejected");
          return "rejected" as const;
        }
        if (result.status === 204) {
          await pool.execute(
            "UPDATE companion_quick_actions SET dispatch_finished=TRUE WHERE server_id=? AND request_id=?",
            [id, requestId],
          );
          return check(id, requestId, user, identifier);
        }
      } catch {
        /* The request might have reached Pterodactyl. Never replay. */
      }
      await pool.execute(
        "UPDATE companion_quick_actions SET dispatch_finished=TRUE WHERE server_id=? AND request_id=?",
        [id, requestId],
      );
      return "pending" as const;
    },
  };
}
