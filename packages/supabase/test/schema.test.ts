import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createSupabaseClient,
  probeSupabase,
  SupabaseJobStore,
  SupabaseStores,
  SUPABASE_TABLES,
} from "../src/index.js";

const repoRoot = join(__dirname, "..", "..", "..");

function loadDotEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const raw = readFileSync(join(repoRoot, ".env"), "utf8");
    for (const line of raw.split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && m[1] && !line.trim().startsWith("#")) out[m[1]] = m[2] ?? "";
    }
  } catch {
    // no .env — CI or fresh clone
  }
  return out;
}

const env = loadDotEnv();
const url = process.env.SUPABASE_URL ?? env["SUPABASE_URL"] ?? "";
const secretKey = process.env.SUPABASE_SECRET_KEY ?? env["SUPABASE_SECRET_KEY"] ?? "";
// These tests write rows into the REAL database, so they only run when both
// credentials exist AND RUN_LIVE_SUPABASE_TESTS=1 is set explicitly.
// A plain `npm test` must never touch production data.
const liveConfigured =
  Boolean(url && secretKey) && process.env.RUN_LIVE_SUPABASE_TESTS === "1";

describe("supabase schema", () => {
  it("schema.sql creates every table the stores use", () => {
    const sql = readFileSync(join(__dirname, "..", "schema.sql"), "utf8");
    for (const table of SUPABASE_TABLES) {
      expect(sql, `missing table ${table}`).toContain(`create table if not exists "${table}"`);
    }
  });

  it("exposes exactly the tables referenced by FirestoreStores collections", () => {
    expect(SUPABASE_TABLES).toContain("jobQueue");
    expect(SUPABASE_TABLES).toContain("jobLeases");
    expect(SUPABASE_TABLES).toContain("discordGuilds");
    expect(SUPABASE_TABLES).toHaveLength(26);
  });
});

describe.skipIf(!liveConfigured)("live Supabase round-trip", () => {
  const client = createSupabaseClient(url, secretKey);

  it("connects (probe)", async () => {
    await expect(probeSupabase(client)).resolves.toBeUndefined();
  });

  it("saves and reads documents through AppStores semantics", async () => {
    const stores = new SupabaseStores(client);
    const guildId = `test-guild-${Date.now()}`;

    try {
      const guild = await stores.guilds.upsert({
        guildId,
        name: "Vitest Guild",
        icon: null,
      });
      expect(guild.guildId).toBe(guildId);

      const fetched = await stores.guilds.get(guildId);
      expect(fetched?.name).toBe("Vitest Guild");

      const listed = await stores.guilds.list();
      expect(listed.some((g) => g.guildId === guildId)).toBe(true);
    } finally {
      // always remove the row, even on failure — no residue in production
      const del = await client.from("discordGuilds").delete().eq("id", guildId);
      if (del.error) throw new Error(`cleanup failed: ${del.error.message}`);
    }
  });

  it("supports the worker job-claim flow through JobStore semantics", async () => {
    const jobs = new SupabaseJobStore(client);
    const jobId = `test-job-${Date.now()}`;

    try {
      await jobs.saveJob({
        jobId,
        jobType: "DELIVERY",
        status: "queued",
        scheduledFor: new Date().toISOString(),
        payload: {},
        attempt: 0,
        maxAttempts: 5,
        ownerNodeId: null,
        leaseId: null,
        fencingToken: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        completedAt: null,
      } as never);

      const listed = await jobs.listJobs();
      expect(listed.some((j) => j.jobId === jobId)).toBe(true);

      const got = await jobs.getJob(jobId);
      expect(got?.status).toBe("queued");

      await jobs.saveLease({
        jobId,
        nodeId: "vitest-node",
        fencingToken: 1,
        attempt: 1,
        leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
        heartbeatAt: new Date().toISOString(),
      });
      const lease = await jobs.getLease(jobId);
      expect(lease?.nodeId).toBe("vitest-node");
    } finally {
      // always remove both rows, even on failure — no residue in production
      const a = await client.from("jobQueue").delete().eq("id", jobId);
      const b = await client.from("jobLeases").delete().eq("id", jobId);
      if (a.error || b.error) throw new Error(`cleanup failed: ${a.error?.message ?? ""} ${b.error?.message ?? ""}`);
    }
  });
});
