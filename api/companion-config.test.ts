import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readCompanionConfig } from "./companion-config";

test("operator config rejects shared credentials, public files, symlinks and oversized input", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-companion-config-"));
  try {
    const path = join(dir, "config.json");
    const id = randomUUID();
    const key = `ptlc_${"x".repeat(32)}`;
    const config = {
      upstream: "https://panel.example.test",
      targets: [],
      accounts: { [id]: key },
    };
    await writeFile(path, JSON.stringify(config), { mode: 0o600 });
    assert.deepEqual(await readCompanionConfig(path), config);
    const link = join(dir, "link.json");
    await symlink(path, link);
    await assert.rejects(readCompanionConfig(link));
    await chmod(path, 0o644);
    await assert.rejects(readCompanionConfig(path), /private/);
    await chmod(path, 0o600);
    await writeFile(
      path,
      JSON.stringify({
        ...config,
        accounts: { ...config.accounts, [randomUUID()]: key },
      }),
    );
    await assert.rejects(readCompanionConfig(path), /distinct/);
    await writeFile(path, Buffer.alloc(65537));
    await assert.rejects(readCompanionConfig(path));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
