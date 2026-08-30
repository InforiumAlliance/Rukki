import { deterministicJobId, type JobStore } from "@rukki/jobs";
import { computeNextRunAt } from "./schedule.js";
import type { ScheduleRepository } from "./repos.js";

export interface ScanOutcome {
  scanned: number;
  enqueued: number;
  alreadyQueued: number;
  skipped: number;
  skippedDetails: Array<{ guildId: string; reason: "missed_recovery_window" | "not_ready" }>;
}

export const RECOVERY_WINDOW_MS = 30 * 60_000;

export interface ScanDeps {
  schedules: ScheduleRepository;
  jobs: JobStore;
  isGloballyPaused?: () => boolean;
  canGuildRun?: (guildId: string) => Promise<boolean>;
}

export async function scanDueSchedules(
  depsOrSchedules: ScanDeps | ScheduleRepository,
  jobsArg?: JobStore,
  now: Date = new Date(),
): Promise<ScanOutcome> {
  const deps: ScanDeps =
    "schedules" in depsOrSchedules
      ? (depsOrSchedules as ScanDeps)
      : { schedules: depsOrSchedules as ScheduleRepository, jobs: jobsArg! };
  const all = await deps.schedules.list();
  const outcome: ScanOutcome = { scanned: 0, enqueued: 0, alreadyQueued: 0, skipped: 0, skippedDetails: [] };
  if (deps.isGloballyPaused?.()) return outcome;

  for (const schedule of all) {
    if (schedule.paused) continue;
    if (!schedule.nextRunAt) continue;
    const dueAt = new Date(schedule.nextRunAt).getTime();
    if (dueAt > now.getTime()) continue;

    outcome.scanned += 1;
    const missedByMs = now.getTime() - dueAt;

    let shouldDelete = false;
    let shouldKeepForRetry = false;
    if (missedByMs > RECOVERY_WINDOW_MS) {
      outcome.skipped += 1;
      outcome.skippedDetails.push({ guildId: schedule.guildId, reason: "missed_recovery_window" });
      // one-time schedule: auto-delete after missed window instead of rescheduling to next week
      shouldDelete = true;
    } else if (deps.canGuildRun && !(await deps.canGuildRun(schedule.guildId))) {
      outcome.skipped += 1;
      outcome.skippedDetails.push({ guildId: schedule.guildId, reason: "not_ready" });
      // keep nextRunAt for retry within recovery window instead of jumping to next week or deleting
      shouldKeepForRetry = true;
    } else {
      const perRun = Math.max(1, Math.min(50, (schedule as { count?: number }).count ?? 1));
      // Single job per window carrying perRun count so worker runs N unique
      // partnerships in one go (usedPartnerIds prevents duplicate partners).
      // Count is carried in partnershipId field (`count:N`).
      const jobId = deterministicJobId({
        jobType: "MATCH_CREATOR",
        guildId: schedule.guildId,
        targetId: "partnership",
        windowKey: schedule.nextRunAt,
      });
      const existing = await deps.jobs.getJob(jobId);
      if (existing) {
        outcome.alreadyQueued += 1;
      } else {
        await deps.jobs.saveJob({
          jobId,
          jobType: "MATCH_CREATOR",
          guildId: schedule.guildId,
          partnershipId: `count:${perRun}`,
          scheduledFor: schedule.nextRunAt,
          status: "queued",
          ownerNodeId: null,
          leaseId: null,
          fencingToken: null,
          attempt: 0,
          heartbeatAt: null,
          leaseExpiresAt: null,
          idempotencyKey: jobId,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
          completedAt: null,
          schemaVersion: 1,
        });
        outcome.enqueued += 1;
      }
      // auto-delete one-time schedule after job is queued (matches m6.test expectation)
      shouldDelete = true;
    }

    if (shouldDelete) {
      await deps.schedules.delete(schedule.guildId);
    } else if (shouldKeepForRetry) {
      // touch updatedAt but keep nextRunAt so it retries next minute
      await deps.schedules.save({
        ...schedule,
        updatedAt: now.toISOString(),
      });
    } else {
      // fallback (should not happen) — keep original behavior
      const advanced = computeNextRunAt(
        { days: schedule.days, localTime: schedule.localTime, timezone: schedule.timezone },
        now,
      );
      await deps.schedules.save({
        ...schedule,
        nextRunAt: advanced ?? schedule.nextRunAt,
        updatedAt: now.toISOString(),
      });
    }
  }
  return outcome;
}
