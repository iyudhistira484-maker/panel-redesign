import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const evidenceKeys = [
  "inventory",
  "restore",
  "cutover",
  "rollback",
  "monitoring",
  "access",
] as const;
const map = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const alias = (value: unknown) =>
  typeof value === "string" &&
  /^[a-z0-9][a-z0-9-]{1,62}$/.test(value) &&
  !/^(example|fixture|placeholder|unknown|todo)(-|$)/.test(value);
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const reference = (value: unknown) =>
  typeof value === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9_-]{2,127}$/.test(value) &&
  !/^(example|fixture|placeholder|unknown|todo)(-|$)/i.test(value);
const timestamp = (value: unknown) =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
  Number.isFinite(Date.parse(value))
    ? Date.parse(value)
    : Number.NaN;

export function productionPilotBlockers(input: unknown, now = Date.now()) {
  const plan = map(input),
    target = map(plan.target),
    bounds = map(plan.bounds),
    window = map(plan.window),
    approval = map(plan.approval),
    evidence = map(plan.evidence);
  const blockers: string[] = [];
  const start = timestamp(window.start),
    end = timestamp(window.end),
    approvedAt = timestamp(approval.at);
  const sameTarget = (row: Record<string, unknown>) =>
    row.workload === target.workload &&
    row.node === target.node &&
    row.revision === target.revision;
  if (
    plan.schema !== 1 ||
    !alias(target.workload) ||
    !alias(target.node) ||
    target.isolation !== "dedicated" ||
    typeof target.revision !== "string" ||
    !/^[a-f0-9]{40}$/.test(target.revision)
  )
    blockers.push(
      "Named workload, dedicated node and exact release revision required.",
    );
  if (
    !integer(bounds.downtimeMs) ||
    !integer(bounds.dataLossMs) ||
    !integer(bounds.recoveryMs)
  )
    blockers.push("Explicit downtime, data loss and recovery limits required.");
  if (!(start >= now && end > start))
    blockers.push(
      "A future maintenance window with UTC start/end is required.",
    );
  if (
    !alias(approval.owner) ||
    !alias(approval.rollbackOperator) ||
    approval.owner === approval.rollbackOperator ||
    !reference(approval.ref) ||
    !sameTarget(approval) ||
    approval.windowStart !== window.start ||
    approval.windowEnd !== window.end ||
    !(approvedAt <= now && approvedAt <= start)
  )
    blockers.push(
      "Recorded owner approval and a separate rollback operator for this exact target, revision and window required.",
    );
  for (const key of evidenceKeys) {
    const item = map(evidence[key]);
    const at = timestamp(item.at);
    if (
      item.status !== "pass" ||
      !reference(item.ref) ||
      !sameTarget(item) ||
      !(at <= approvedAt && at >= now - 30 * 86400000) ||
      !alias(item.reviewer) ||
      item.reviewer === approval.owner
    )
      blockers.push(`Missing recent independently reviewed evidence: ${key}.`);
  }
  const measured = map(plan.measured);
  for (const key of ["downtimeMs", "dataLossMs", "recoveryMs"] as const) {
    const value = measured[key],
      limit = bounds[key];
    if (!integer(value) || !integer(limit) || Number(value) > Number(limit))
      blockers.push(`Measured ${key} is missing or exceeds its agreed limit.`);
  }
  if (
    plan.singleWriter !== true ||
    plan.postCutoverWritePreserved !== true ||
    plan.unsupportedRequiredFeatures !== 0
  )
    blockers.push(
      "Single-writer control, verified rollback write preservation and zero unsupported required features are mandatory.",
    );
  return blockers;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const path = process.argv[2];
    const blockers = productionPilotBlockers(
      path ? JSON.parse(readFileSync(path, "utf8")) : null,
    );
    console.log(
      blockers.length
        ? `HOLD\n- ${blockers.join("\n- ")}`
        : "EVIDENCE COMPLETE — operator review still required; no deployment performed.",
    );
    process.exitCode = blockers.length ? 1 : 0;
  } catch {
    console.error("HOLD — evidence dossier missing or invalid JSON.");
    process.exitCode = 1;
  }
}
