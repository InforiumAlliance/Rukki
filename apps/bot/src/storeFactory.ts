import { existsSync } from "node:fs";
import { join } from "node:path";
import { InMemoryStores, type AppStores } from "@rukki/core";

export type StoreDriver = "memory" | "supabase" | "firestore";

export function hasGoogleCredentials(): boolean {
  const explicit = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (explicit && existsSync(explicit)) return true;
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  if (!home) return false;
  const gcloudAdc =
    process.platform === "win32"
      ? join(home, "AppData", "Roaming", "gcloud", "application_default_credentials.json")
      : join(home, ".config", "gcloud", "application_default_credentials.json");
  return existsSync(gcloudAdc);
}

export function resolveStoreDriver(): StoreDriver {
  const raw = (process.env.STORE_DRIVER ?? "").trim().toLowerCase();
  if (raw === "memory" || raw === "supabase" || raw === "firestore") return raw;
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY) return "supabase";
  return "firestore";
}

function fallbackToMemory(label: string, reason: string): InMemoryStores {
  if (process.env.STORES_REQUIRE_FIRESTORE === "true") {
    // Remote store was explicitly configured — silently falling back to
    // memory wipes all server data on the next restart. Refuse instead.
    throw new Error(
      `[${label}] configured store is unreachable (${reason}). ` +
        `Fix credentials/quota or unset STORES_REQUIRE_FIRESTORE to run in-memory.`,
    );
  }
  console.error(
    [
      "",
      `[${label}] ═══════════════════════════════════════════════════════════════`,
      `[${label}] ⚠️  REMOTE STORE UNREACHABLE — RUNNING ON IN-MEMORY STORES (${reason})`,
      `[${label}] Data written now is LOST on restart and NOT shared api/bot/admin.`,
      `[${label}] Fix credentials/quota, or set STORE_DRIVER=memory to acknowledge`,
      `[${label}] in-memory mode, or set STORES_REQUIRE_FIRESTORE=true to refuse.`,
      `[${label}] ═══════════════════════════════════════════════════════════════`,
      "",
    ].join("\n"),
  );
  return new InMemoryStores();
}

async function resolveSupabaseStores(label: string): Promise<AppStores> {
  try {
    const url = process.env.SUPABASE_URL!;
    const secretKey = process.env.SUPABASE_SECRET_KEY!;
    const { createSupabaseClient, probeSupabase, SupabaseStores } = await import("@rukki/supabase");
    const client = createSupabaseClient(url, secretKey);
    await probeSupabase(client);
    console.info(`[${label}] stores: Supabase (${new URL(url).hostname}) — bot & admin share live data.`);
    return new SupabaseStores(client);
  } catch (err) {
    const reason = err instanceof Error ? err.message.split("\n")[0] ?? "error" : "error";
    return fallbackToMemory(label, reason);
  }
}

async function resolveFirestoreStores(label: string): Promise<AppStores> {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  if (!projectId || !hasGoogleCredentials()) {
    console.warn(`[${label}] stores: in-memory (Firebase project or credentials missing).`);
    return new InMemoryStores();
  }
  try {
    const { initializeApp, getApps } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    const { FirestoreStores } = await import("@rukki/firestore");
    const name = `rukki-${label}`;
    const app = getApps().find((a) => a.name === name) ?? initializeApp({ projectId }, name);
    const db = getFirestore(app);
    await db.collection("discordGuilds").limit(1).get();
    console.info(`[${label}] stores: Firestore (${projectId}) — bot & admin share live data.`);
    return new FirestoreStores(db);
  } catch (err) {
    const reason = err instanceof Error ? err.message.split("\n")[0] ?? "error" : "error";
    return fallbackToMemory(label, reason);
  }
}

export async function resolveStores(label: string): Promise<AppStores> {
  const driver = resolveStoreDriver();
  if (driver === "memory") {
    console.warn(`[${label}] stores: in-memory (STORE_DRIVER=memory).`);
    return new InMemoryStores();
  }
  if (driver === "supabase") return resolveSupabaseStores(label);
  return resolveFirestoreStores(label);
}
