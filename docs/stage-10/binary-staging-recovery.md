# Interrupted streamed binary upload (staging only)

Before Wings receives bytes, Relay records the exact server, target, size, digest and operation ID. The ID also identifies the private `relay-transfer-<id>.bin` scratch file. **Check upload** verifies a published target only if publication was dispatched, scratch is absent, and the size and SHA-256 match. A partial scratch file cannot be downloaded through Relay.

For **Upload needs review**, follow the exclusive maintenance and stopped-daemon precautions in [staged ZIP recovery](zip-staging-recovery.md). Do not use the elapsed grace period as proof, and never use this procedure on a shared or production node.

1. Read the exact `fixture_binary_publications` row by server ID and scratch name. Confirm the operation ID and intended target. Stop Wings and establish that no old daemon, other process or automatic restart can write to that volume.
2. If the target exists (even a symlink), leave everything intact and investigate. Otherwise remove only the operation's exact scratch file, refusing symlinks and unexpected path types. Verify both target and scratch are absent. The disposable CI helper `scripts/staging-binary-discard-ci.sh` performs these filesystem checks for the single dedicated fixture volume.
3. While the daemon remains stopped, an authorized database operator records the attestation with bound inputs and verifies exactly one affected row:

   ```sql
   UPDATE fixture_binary_publications
   SET cleanup_confirmed = TRUE
   WHERE server_id = ? AND scratch = ? AND name = ?
     AND cleanup_confirmed = FALSE;
   ```

4. Start Wings, keep the workload offline, and use **Check upload**. Both paths must still be absent. Relay clears only that operation and displays **Safe to retry upload**. A fresh upload must be triggered manually. Do not edit receipts or remove the pending row directly.
