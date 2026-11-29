import assert from "node:assert/strict";
import test from "node:test";
import { productionPilotBlockers } from "./production-pilot-gate";

const now = Date.parse("2026-11-24T00:00:00Z");
function dossier() {
  const scope = {
    workload: "reports",
    node: "isolated-node",
    revision: "a".repeat(40),
  };
  const window = { start: "2026-11-25T00:00:00Z", end: "2026-11-25T01:00:00Z" };
  const item = {
    ...scope,
    status: "pass",
    reviewer: "reviewer-name",
    ref: "change-evidence-12",
    at: "2026-11-22T00:00:00Z",
  };
  return {
    schema: 1,
    target: { ...scope, isolation: "dedicated" },
    window,
    bounds: { downtimeMs: 5000, dataLossMs: 0, recoveryMs: 30000 },
    measured: { downtimeMs: 2500, dataLossMs: 0, recoveryMs: 24000 },
    approval: {
      ...scope,
      owner: "owner-name",
      rollbackOperator: "operator-name",
      ref: "approval-change-12",
      at: "2026-11-23T00:00:00Z",
      windowStart: window.start,
      windowEnd: window.end,
    },
    evidence: {
      inventory: { ...item },
      restore: { ...item },
      cutover: { ...item },
      rollback: { ...item },
      monitoring: { ...item },
      access: { ...item },
    },
    singleWriter: true,
    postCutoverWritePreserved: true,
    unsupportedRequiredFeatures: 0,
  };
}
test("pilot gate holds missing evidence, but accepts complete dossier for operator review only", () => {
  assert.ok(productionPilotBlockers(null, now).length > 0);
  assert.deepEqual(productionPilotBlockers(dossier(), now), []);
});
test("pilot gate rejects shared nodes, wrong scope, stale evidence and exceeded bounds", () => {
  const plan = dossier();
  plan.target.isolation = "shared";
  plan.approval.node = "other-node";
  plan.evidence.restore.at = "2026-09-01T00:00:00Z";
  plan.evidence.rollback.workload = "other-workload";
  plan.evidence.access.reviewer = plan.approval.owner;
  plan.measured.dataLossMs = 1;
  plan.singleWriter = false;
  const result = productionPilotBlockers(plan, now);
  for (const marker of [
    "dedicated",
    "approval",
    "restore",
    "rollback",
    "access",
    "dataLossMs",
    "Single-writer",
  ])
    assert.ok(
      result.some((message) => message.includes(marker)),
      marker,
    );
});
