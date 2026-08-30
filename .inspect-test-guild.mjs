import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(new URL("./.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1)];
    }),
);

const client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
  auth: { persistSession: false },
});

// 1) All guilds so we can spot test rows (non-snowflake ids)
const { data: guilds } = await client.from("discordGuilds").select("id, data");
console.log("== discordGuilds ==");
for (const g of guilds ?? []) {
  console.log(`${g.id}  name="${g.data?.name}" status=${g.data?.status} created=${g.data?.createdAt}`);
}

const isTest = (id) => !/^\d{15,21}$/.test(id);
const testIds = (guilds ?? []).map((g) => g.id).filter(isTest);
console.log("\ntest-like guild ids:", JSON.stringify(testIds));

if (testIds.length === 0) {
  console.log("nothing to clean");
  process.exit(0);
}

// 2) Find every dependent row across tables
const checks = [
  ["botInstallations", "id", "in"],
  ["guildConfigurations", "id", "in"],
  ["matchingRules", "id", "in"],
  ["schedules", "id", "in"],
  ["subscriptions", "id", "in"],
];
for (const [table] of checks) {
  const { data } = await client.from(table).select("id").in("id", testIds);
  console.log(`${table}: ${(data ?? []).length} row(s) -> ${(data ?? []).map((r) => r.id).join(", ") || "-"}`);
}

const fkChecks = [
  ["adVersions", "guildId"],
  ["usageLedger", "guildId"],
  ["entitlementSnapshots", "guildId"],
  ["guildManagers", "guildId"],
  ["guildMembers", "guildId"],
];
for (const [table, field] of fkChecks) {
  const { data } = await client.from(table).select("id").in(`data->>${field}`, testIds);
  console.log(`${table} (${field}): ${(data ?? []).length} -> ${(data ?? []).map((r) => r.id).join(", ") || "-"}`);
}

for (const field of ["guildAId", "guildBId"]) {
  const { data } = await client.from("partnerships").select("id").in(`data->>${field}`, testIds);
  console.log(`partnerships (${field}): ${(data ?? []).length} -> ${(data ?? []).map((r) => r.id).join(", ") || "-"}`);
}
