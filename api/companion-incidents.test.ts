import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeProbeNotifications } from "./companion-incidents";

test("flapping retains only the newest failure notification for each probe", () => {
  const history = [
    { protocol: "http", status: "healthy", id: 6 },
    { protocol: "http", status: "unreachable", id: 5 },
    { protocol: "tcp", status: "probe_error", id: 4 },
    { protocol: "http", status: "healthy", id: 3 },
    { protocol: "http", status: "unreachable", id: 2 },
    { protocol: "tcp", status: "unreachable", id: 1 },
  ];
  assert.deepEqual(
    summarizeProbeNotifications(history).map(({ id }) => id),
    [5, 4],
  );
  assert.equal(history.length, 6);
  assert.deepEqual(summarizeProbeNotifications(history.slice(0, 1)), []);
});
