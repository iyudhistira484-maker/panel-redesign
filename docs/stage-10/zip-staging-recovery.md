# Interrupted streamed ZIP: operator recovery (staging only)

The owner should choose **Check ZIP extraction** and give the operator the server ID and operation ID shown under **Needs manual review**. Do not re-upload while the operation remains pending. The owner session cannot attest cleanup or remove private staging. This procedure is limited to an approved, disposable staged node. Do not stop shared, live, or production Wings for this procedure.

1. Read the pending `fixture_zip_operations` row by exact `server_id` and `operation_id`. Confirm `stream_cleanup='required'` and match the server to its dedicated Wings volume. Suspend dispatch to the node and establish exclusive maintenance control: no auto-restart, other daemon, or process that can still write to that directory. Stop Wings and confirm the old daemon has exited. If this cannot be established, stop here.
2. Under that server's real `/fixture-docs` directory, check the exact `extract-<operation_id>` path, including symlinks. **If anything exists there, do not delete or attest.** Bring the node back under the approved runbook and use **Check ZIP extraction**. Relay will recover receipts only if the published folder has exactly the expected members and hashes, and no pending sibling. If anything disagrees, retain both paths and investigate. Do not use a wildcard or move/delete published folders.
3. Only if the published path is absent, remove the exact `zip-pending-<operation_id>` directory, refusing symlinks, unexpected types or paths. Verify both paths are absent before continuing. The hosted fixture helper `scripts/staging-zip-discard-ci.sh` implements these filesystem checks for the known disposable CI volume; its environment and daemon checks intentionally prevent general use.
4. While the old writer remains stopped, an authorized DB operator records the attestation using bound values and verifies exactly one affected row. Do not alter the manifest or set `status` directly:

   ```sql
   UPDATE fixture_zip_operations
   SET stream_cleanup = 'confirmed', updated_at = updated_at
   WHERE server_id = ? AND operation_id = ?
     AND status = 'pending' AND stream_cleanup = 'required';
   ```

5. Restart Wings, keep the workload offline, and use **Check ZIP extraction** again. After the original grace period, Relay requires both paths still to be absent before moving to **Safe to retry**. Retrying is a separate manual upload. It creates a new operation ID and a fresh result folder. If the operation or paths changed, stop and investigate; never clear the block by editing `status`.

An absent path, a lost HTTP response, and a grace period by themselves do not prove that Wings has stopped. The attestation applies to newly started streamed ZIP operations. Pre-existing operations from before migration 051 cannot be classified by database evidence alone; drain them or review them under maintenance before adopting this procedure. Legacy compatibility behavior is unchanged.
