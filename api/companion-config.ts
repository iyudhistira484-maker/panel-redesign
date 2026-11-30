import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { Target } from "./companion-health";
import { UUID_V4 } from "./wings/client";

export async function readCompanionConfig(path: string) {
  if (!path.startsWith("/"))
    throw new Error("Use an absolute operator-owned configuration path");
  const fd = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await fd.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      stat.size > 65536
    )
      throw new Error("Use a private operator-readable companion config");
    const buffer = Buffer.alloc(65537);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await fd.read(
        buffer,
        length,
        buffer.length - length,
        null,
      );
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > 65536) throw new Error("Companion config exceeds size limit");
    const parsed = JSON.parse(buffer.toString("utf8", 0, length)) as {
      upstream: string;
      accounts: Record<string, string>;
      targets: Target[];
    };
    if (
      !parsed ||
      typeof parsed.upstream !== "string" ||
      !parsed.accounts ||
      typeof parsed.accounts !== "object" ||
      Array.isArray(parsed.accounts) ||
      !Array.isArray(parsed.targets) ||
      Object.entries(parsed.accounts).some(
        ([id, token]) =>
          !UUID_V4.test(id) ||
          typeof token !== "string" ||
          !/^ptlc_[A-Za-z0-9]{20,128}$/.test(token),
      )
    )
      throw new Error("Invalid companion config");
    const keys = Object.values(parsed.accounts);
    if (new Set(keys).size !== keys.length)
      throw new Error("Companion accounts must use distinct Client API keys");
    return parsed;
  } finally {
    await fd.close();
  }
}
