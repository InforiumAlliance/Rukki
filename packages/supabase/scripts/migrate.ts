/**
 * One-shot data migration: Firebase Firestore → Supabase Postgres.
 *
 * Copies every document from each Firestore collection into the matching
 * JSONB table (id = Firestore doc ID, data = full doc). Idempotent — safe
 * to re-run; existing Supabase rows are updated via upsert.
 *
 * Usage:
 *   npm run migrate:firestore -w @rukki/supabase
 * Requires in .env:
 *   FIREBASE_PROJECT_ID, GOOGLE_APPLICATION_CREDENTIALS,
 *   SUPABASE_URL, SUPABASE_SECRET_KEY
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cert, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function loadDotEnv(): void {
  const envPath = resolve(__dirname, "../../../.env");
  try {
    for (const line of readFileSync(envPath, "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && m[1] && !line.trim().startsWith("#")) {
        if (!process.env[m[1]]) process.env[m[1]] = m[2] ?? "";
      }
    }
  } catch {
    console.error("No .env found at repo root.");
    process.exit(1);
  }
}

loadDotEnv();

const COLLECTIONS = [
  "users",
  "discordGuilds",
  "guildMembers",
  "botInstallations",
  "guildConfigurations",
  "adVersions",
  "matchingRules",
  "schedules",
  "usageLedger",
  "jobQueue",
  "jobLeases",
  "subscriptions",
  "entitlementSnapshots",
  "billingEvents",
  "adminAuditLogs",
  "featureFlags",
  "partnerships",
  "deliveryAttempts",
  "planDetails",
  "partnershipTransactions",
  "guildManagers",
] as const;

const CHUNK = 200;

function requireEnv(key: string): string {
  const v = process.env[key];
  if (!v) {
    console.error(`Missing ${key} in .env`);
    process.exit(1);
  }
  return v;
}

function initFirestore(): Firestore {
  const projectId = requireEnv("FIREBASE_PROJECT_ID");
  const saPath = requireEnv("GOOGLE_APPLICATION_CREDENTIALS");
  const app =
    getApps().find((a) => a.name === "migrator") ??
    initializeApp({ credential: cert(saPath), projectId }, "migrator");
  return getFirestore(app);
}

function initSupabase(): SupabaseClient {
  const url = requireEnv("SUPABASE_URL");
  const key = requireEnv("SUPABASE_SECRET_KEY");
  return createClient(url, key, { auth: { persistSession: false } });
}

async function upsertChunked(
  client: SupabaseClient,
  table: string,
  rows: Array<{ id: string; data: unknown }>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK);
    const { error } = await client.from(table).upsert(slice, { onConflict: "id" });
    if (error) throw new Error(`[${table}] upsert failed (${error.code}): ${error.message}`);
  }
}

async function migrateCollection(
  db: Firestore,
  client: SupabaseClient,
  col: string,
): Promise<number> {
  const snap = await db.collection(col).get();
  let skipped = 0;
  const rows = snap.docs
    .map((d) => {
      // Strip undefined values (PostgREST/JSONB rejects them) and drop
      // docs with no readable data.
      const raw = d.data();
      const clean = d.exists && raw ? JSON.parse(JSON.stringify(raw)) : null;
      if (!clean) skipped += 1;
      return { id: d.id, data: clean };
    })
    .filter((r): r is { id: string; data: Record<string, unknown> } => r.data !== null);
  await upsertChunked(client, col, rows);
  if (skipped > 0) console.warn(`    (${col}: skipped ${skipped} unreadable doc(s))`);
  return rows.length;
}

async function main(): Promise<void> {
  const db = initFirestore();
  const sb = initSupabase();
  const only = process.argv[2];

  const cols = only ? [only] : COLLECTIONS;
  let total = 0;
  const results: Array<{ col: string; count: number }> = [];

  for (const col of cols) {
    try {
      const count = await migrateCollection(db, sb, col);
      total += count;
      results.push({ col, count });
      console.log(`  ${col.padEnd(26)} ${String(count).padStart(6)} docs`);
    } catch (err) {
      const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
      console.error(`  ${col.padEnd(26)} FAILED — ${msg}`);
      results.push({ col, count: -1 });
    }
  }

  console.log("─".repeat(40));
  console.log(`Migrated ${total} documents across ${cols.length} collection(s).`);
  if (results.some((r) => r.count === -1)) {
    console.error("Some collections failed — re-run the same command to retry (idempotent).");
    process.exit(1);
  }
}

void main();
