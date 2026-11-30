import type { Pool } from "mysql2/promise";
import { rows, transaction } from "./db";

/** In-app summary: show only the most recent non-healthy transition for each probe. */
export function summarizeProbeNotifications<
  T extends { protocol: string; status: string },
>(newestFirst: readonly T[]) {
  const seen = new Set<string>();
  return newestFirst.filter((item) => {
    if (item.status === "healthy" || seen.has(item.protocol)) return false;
    seen.add(item.protocol);
    return true;
  });
}

export function companionIncidents(pool: Pool) {
  return {
    async notes(id: string) {
      return rows<{ id: number; note: string; at: string }>(
        pool,
        "SELECT id,note,DATE_FORMAT(created_at,'%Y-%m-%dT%H:%i:%sZ') AS at FROM companion_incident_notes WHERE server_id=? ORDER BY id DESC LIMIT 50",
        [id],
      );
    },
    async muted(id: string, user: string) {
      const [value] = await rows<{ muted: number }>(
        pool,
        "SELECT muted FROM companion_notification_preferences WHERE server_id=? AND user_id=?",
        [id, user],
      );
      return !!value?.muted;
    },
    async add(id: string, user: string, note: string) {
      await transaction(pool, async (db) => {
        await db.execute(
          "INSERT INTO companion_incident_notes (server_id,author_id,note) VALUES (?,?,?)",
          [id, user, note],
        );
        await db.execute(
          "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,'companion.incident_note_added',?)",
          [user, id],
        );
      });
    },
    async mute(id: string, user: string, value: boolean) {
      await transaction(pool, async (db) => {
        await db.execute(
          "INSERT INTO companion_notification_preferences (server_id,user_id,muted) VALUES (?,?,?) ON DUPLICATE KEY UPDATE muted=VALUES(muted)",
          [id, user, value],
        );
        await db.execute(
          "INSERT INTO audit_log (actor_id,event,subject_id) VALUES (?,?,?)",
          [
            user,
            value
              ? "companion.notifications_muted"
              : "companion.notifications_unmuted",
            id,
          ],
        );
      });
    },
  };
}
