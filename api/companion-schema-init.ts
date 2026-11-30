import { productionCompanionPool } from "./companion-production";
import { migrate } from "./migrate";

async function main() {
  if (process.env.RELAY_COMPANION_SCHEMA_INIT !== "1")
    throw new Error("Explicit initialization required");
  const pool = productionCompanionPool(process.env);
  try {
    await migrate(pool, "up", "companion-candidate");
    console.log(JSON.stringify({ event: "companion_schema_initialized" }));
  } finally {
    await pool.end();
  }
}
void main().catch(() => {
  console.error(
    "Companion schema initialization failed. Inspect configuration and schema before retrying.",
  );
  process.exitCode = 1;
});
