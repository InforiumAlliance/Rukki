import {
  claimNextDueJob,
  finalizeJob,
  recoverExpiredJobs,
  effectiveDelayMs,
  shouldGiveUp,
  type JobStore,
  type StoredJob,
} from "@rukki/jobs";

export interface WorkerLoopOptions {
  store: JobStore;
  nodeId: string;
  leaseTtlMs?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  botToken?: string | null;
}

export interface WorkerHandle {
  stop(): Promise<void>;
}

async function executeJob(job: StoredJob, opts: WorkerLoopOptions): Promise<void> {
  switch (job.jobType) {
    case "MATCH_CREATOR": {
      const guildId = job.guildId;
      if (!guildId) break;
      try {
        const { resolveStores } = await import("./storeFactory.js");
        const stores = await resolveStores("worker");
        const { runPartnershipsNow, discordAdPoster } = await import("@rukki/core");
        const poster = opts.botToken ? discordAdPoster(opts.botToken) : undefined;
        // Single job now carries count in partnershipId `count:N` so N unique
        // partnerships run in one go (usedPartnerIds prevents duplicate partners).
        // Fallback to schedule.count for old jobs where partnershipId is null.
        const clampCount = (n: unknown): number | null => {
          const v = typeof n === "number" ? n : Number.parseInt(String(n ?? ""), 10);
          if (!Number.isFinite(v)) return null;
          return Math.max(1, Math.min(50, Math.trunc(v)));
        };
        let runCount = 1;
        if (job.partnershipId && job.partnershipId.startsWith("count:")) {
          runCount = clampCount(job.partnershipId.slice(6)) ?? 1;
        } else {
          try {
            const sched = await stores.schedules.get(guildId);
            const c = (sched as { count?: number } | null)?.count;
            if (typeof c === "number") runCount = clampCount(c) ?? 1;
          } catch {
            // keep default 1
          }
        }
        const result = await runPartnershipsNow(stores as never, guildId, runCount, poster ? { poster } : undefined);
        // auto-delete one-time schedule after partnership(s) done (as requested)
        try {
          const sched = await stores.schedules.get(guildId);
          if (sched) {
            // only delete if this was the last job for the window — check no other queued jobs for same window remain
            const remainingJobs = await opts.store.listJobs();
            const pendingForGuild = remainingJobs.filter(
              (j) => j.guildId === guildId && j.jobType === "MATCH_CREATOR" && (j.status === "queued" || j.status === "retrying"),
            );
            // if this was the last pending job (or no jobs left), delete schedule
            if (pendingForGuild.length === 0) {
              await stores.schedules.delete(guildId);
              console.info(`[worker] auto-deleted schedule for ${guildId} after ${result.completed.length} partnership(s)`);
            }
          }
        } catch {
          // ignore — scanner already deleted (one-time) or store error
        }
      } catch (e) {
        console.error(`[worker] MATCH_CREATOR failed for ${job.guildId}: ${e instanceof Error ? e.message : String(e)}`);
        // don't rethrow for quota/no-candidates — those are expected stops inside runPartnershipsNow
        // only rethrow on unexpected store errors to trigger retry
        if (e instanceof Error && /quota_exhausted|no_candidates|guild_not_ready/.test(e.message)) break;
        // for other errors let outer catch handle retry
        throw e;
      }
      break;
    }
    case "DELIVERY":
    case "RETRY":
    case "COMPENSATION":
    case "SCHEDULE_SCANNER":
      break;
    case "AI_ANALYZER": {
      const aGuildId = job.guildId;
      if (!aGuildId) break;
      try {
        const { resolveStores } = await import("./storeFactory.js");
        const stores = await resolveStores("worker");
        const { analyzer } = await import("@rukki/core");
        const svc = new analyzer.AnalyzerService(stores as never);
        await svc.runAnalysis(aGuildId, { periodDays: 30, requestedBy: "system:worker" });
      } catch (e) {
        console.error(`[worker] AI_ANALYZER failed for ${aGuildId}: ${e instanceof Error ? e.message : String(e)}`);
        throw e;
      }
      break;
    }
    default:
      break;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function startWorkerLoop(opts: WorkerLoopOptions): WorkerHandle {
  const ttl = opts.leaseTtlMs ?? 30_000;
  const poll = opts.pollIntervalMs ?? 5_000;
  const maxAttempts = opts.maxAttempts ?? 5;
  let running = true;

  const tick = async (): Promise<void> => {
    while (running) {
      await recoverExpiredJobs(opts.store, new Date(), maxAttempts);

      const now = new Date();
      const claim = await claimNextDueJob(opts.store, opts.nodeId, ttl, now);
      if (!claim.ok || !claim.job || claim.fencingToken === null) return;
      const job = claim.job;
      const token = claim.fencingToken;

      try {
        const heartbeat = setInterval(() => {
          void import("@rukki/jobs").then(({ renewLease }) =>
            renewLease(opts.store, job.jobId, opts.nodeId, token, ttl),
          );
        }, Math.floor(ttl / 3));
        try {
          await executeJob(job, opts);
        } finally {
          clearInterval(heartbeat);
        }
        await finalizeJob(opts.store, job.jobId, opts.nodeId, token, "completed", new Date());
      } catch {
        if (shouldGiveUp(job.attempt, maxAttempts)) {
          await finalizeJob(opts.store, job.jobId, opts.nodeId, token, "failed", new Date());
        } else {
          const delay = effectiveDelayMs(job.attempt - 1, null);
          const retried = { ...job, scheduledFor: new Date(Date.now() + delay).toISOString() };
          await opts.store.saveJob(retried);
          await finalizeJob(opts.store, job.jobId, opts.nodeId, token, "retrying", new Date());
          void sleep(0);
        }
      }
    }
  };

  let loop: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (loop === null) {
      loop = tick().finally(() => {
        loop = null;
      });
    }
  }, poll);
  (timer as unknown as { unref?: () => void }).unref?.();

  return {
    async stop(): Promise<void> {
      running = false;
      clearInterval(timer);
      while (loop !== null) await sleep(50);
    },
  };
}
