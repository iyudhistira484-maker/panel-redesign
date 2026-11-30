import { UUID_V4 } from "./wings/client";

export type CompanionCredentials = (
  userId: string,
) => Promise<string | undefined>;
export class CompanionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
const bad = () => new CompanionError(502, "pterodactyl_inventory_unavailable");
export async function boundedJson(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw bad();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 256 * 1024) throw bad();
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export function companionInventory(
  upstream: string,
  credentials: CompanionCredentials,
) {
  const origin = new URL(upstream);
  if (
    origin.origin !== upstream ||
    (origin.protocol !== "https:" &&
      !(
        origin.protocol === "http:" &&
        origin.hostname === "127.0.0.1" &&
        process.env.RELAY_DISPOSABLE_WINGS_CI === "1" &&
        process.env.RUNNER_ENVIRONMENT === "github-hosted"
      ))
  )
    throw new Error("Invalid Pterodactyl companion origin");
  return async (userId: string) => {
    const key = await credentials(userId);
    if (!key || !/^ptlc_[A-Za-z0-9]{20,128}$/.test(key))
      throw new CompanionError(403, "pterodactyl_account_not_linked");
    const items: {
      id: string;
      identifier: string;
      name: string;
      description: string;
      state: string;
      panelUrl: string;
      owner: boolean;
    }[] = [];
    const seen = new Set<string>();
    const signal = AbortSignal.timeout(5000);
    try {
      let pages = 1;
      for (let page = 1; page <= pages; page++) {
        const url = new URL("/api/client", origin);
        url.searchParams.set("page", String(page));
        const response = await fetch(url, {
          headers: {
            authorization: `Bearer ${key}`,
            accept: "application/json",
          },
          redirect: "error",
          signal,
        });
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 401 || response.status === 403)
            throw new CompanionError(403, "pterodactyl_access_denied");
          throw bad();
        }
        const body = await boundedJson(response);
        const pagination = body?.meta?.pagination;
        if (
          !Array.isArray(body?.data) ||
          body.data.length > 100 ||
          pagination?.current_page !== page ||
          !Number.isSafeInteger(pagination?.total_pages) ||
          pagination.total_pages < 0 ||
          pagination.total_pages > 10 ||
          (page > 1 && pagination.total_pages !== pages)
        )
          throw bad();
        pages = Math.max(1, pagination.total_pages);
        for (const row of body.data) {
          const a = row?.attributes;
          if (
            row.object !== "server" ||
            typeof a?.uuid !== "string" ||
            !UUID_V4.test(a.uuid) ||
            seen.has(a.uuid) ||
            typeof a.identifier !== "string" ||
            !/^[a-f0-9]{8}$/.test(a.identifier) ||
            typeof a.name !== "string" ||
            a.name.length > 120 ||
            typeof a.description !== "string" ||
            a.description.length > 2048
          )
            throw bad();
          seen.add(a.uuid);
          items.push({
            id: a.uuid,
            identifier: a.identifier,
            name: a.name,
            description: a.description,
            owner: a.server_owner === true,
            panelUrl: new URL(`/server/${a.identifier}`, origin).href,
            state: a.is_suspended
              ? "suspended"
              : a.is_installing
                ? "installing"
                : "unknown",
          });
        }
      }
      return items;
    } catch (error) {
      if (error instanceof CompanionError) throw error;
      throw bad();
    }
  };
}
