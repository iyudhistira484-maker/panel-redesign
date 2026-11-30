import { createPool } from "mysql2/promise";

export function productionCompanionOptions(env: NodeJS.ProcessEnv) {
  if (
    env.RELAY_ENV !== "production" ||
    env.RELAY_COMPANION_PRODUCTION_OPT_IN !== "1"
  )
    throw new Error("Production Companion requires explicit opt-in");
  const address = new URL(env.RELAY_COMPANION_DATABASE_URL ?? "");
  const user = decodeURIComponent(address.username);
  const password = decodeURIComponent(address.password);
  if (
    address.protocol !== "mysql:" ||
    address.hostname !== "127.0.0.1" ||
    !/^\/relay_companion_[a-z0-9]{1,24}$/.test(address.pathname) ||
    !/^relay_[a-z0-9_]{1,24}$/.test(user) ||
    !password ||
    address.search ||
    address.hash
  )
    throw new Error(
      "Use a dedicated local Relay Companion database and service account",
    );
  return {
    host: address.hostname,
    port: Number(address.port || 3306),
    database: address.pathname.slice(1),
    user,
    password,
    connectionLimit: 4,
    queueLimit: 16,
    connectTimeout: 3000,
    timezone: "Z",
    dateStrings: true,
    multipleStatements: false,
  };
}
export const productionCompanionPool = (env: NodeJS.ProcessEnv) =>
  createPool(productionCompanionOptions(env));
