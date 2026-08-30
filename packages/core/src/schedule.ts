import { scheduleSchema } from "@rukki/shared";
import type { ScheduleDoc } from "@rukki/firestore";
import type { ScheduleRepository } from "./repos.js";
import type { DomainEventCollector } from "./events.js";

export interface ScheduleInput {
  days: number[];
  localTime: string;
  timezone: string;
  quietHours: { startLocal: string; endLocal: string };
  paused?: boolean;
  count?: number;
}

function tzOffsetMs(instant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(instant).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts["year"]),
    Number(parts["month"]) - 1,
    Number(parts["day"]),
    Number(parts["hour"] === "24" ? "0" : parts["hour"]),
    Number(parts["minute"]),
    Number(parts["second"]),
  );
  return asUtc - instant.getTime();
}

function localPartsInZone(instant: Date, timeZone: string) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  });
  const parts = Object.fromEntries(dtf.formatToParts(instant).map((p) => [p.type, p.value]));
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    year: Number(parts["year"]),
    month: Number(parts["month"]),
    day: Number(parts["day"]),
    weekday: Math.max(0, weekdays.indexOf(parts["weekday"] ?? "Sun")),
  };
}

export function zonedLocalToUtc(
  year: number,
  month: number,
  day: number,
  hhmm: string,
  timeZone: string,
): Date {
  const [hh, mm] = hhmm.split(":").map(Number);
  let utc = Date.UTC(year, month - 1, day, hh ?? 0, mm ?? 0);
  for (let i = 0; i < 2; i++) {
    const offset = tzOffsetMs(new Date(utc), timeZone);
    utc = Date.UTC(year, month - 1, day, hh ?? 0, mm ?? 0) - offset;
  }
  return new Date(utc);
}

export function isInQuietHours(localTime: string, quiet: { startLocal: string; endLocal: string }): boolean {
  const toMin = (t: string): number => {
    const [h, m] = t.split(":").map(Number);
    return (h ?? 0) * 60 + (m ?? 0);
  };
  const t = toMin(localTime);
  const start = toMin(quiet.startLocal);
  const end = toMin(quiet.endLocal);
  if (start === end) return false;
  return start < end ? t >= start && t < end : t >= start || t < end;
}

export function formatNextRunAt(iso: string | null, timeZone: string): string {
  if (!iso) return "not scheduled";
  try {
    const d = new Date(iso);
    const local = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(d);
    const utc = d.toISOString().replace(".000Z", "Z");
    const diffMs = d.getTime() - Date.now();
    let rel = "";
    if (diffMs > 0 && diffMs < 7 * 86_400_000) {
      const mins = Math.round(diffMs / 60_000);
      if (mins < 60) rel = ` • in ${mins}m`;
      else if (mins < 1440) rel = ` • in ${Math.floor(mins / 60)}h ${mins % 60}m`;
      else rel = ` • in ${Math.floor(mins / 1440)}d`;
    } else if (diffMs <= 0) {
      rel = " • due";
    }
    return `${local} (${utc}${rel})`;
  } catch {
    return iso;
  }
}

export function computeNextRunAt(
  input: { days: number[]; localTime: string; timezone: string },
  after: Date = new Date(),
): string | null {
  const base = localPartsInZone(after, input.timezone);

  for (let offset = 0; offset < 14; offset++) {
    const baseUtc = new Date(Date.UTC(base.year, base.month - 1, base.day));
    baseUtc.setUTCDate(baseUtc.getUTCDate() + offset);
    const y = baseUtc.getUTCFullYear();
    const m = baseUtc.getUTCMonth() + 1;
    const day = baseUtc.getUTCDate();

    const candidate = zonedLocalToUtc(y, m, day, input.localTime, input.timezone);
    const wd = localPartsInZone(candidate, input.timezone).weekday;
    if (!input.days.includes(wd)) continue;

    if (candidate.getTime() > after.getTime()) return candidate.toISOString();
  }
  return null;
}

export class ScheduleService {
  constructor(
    private readonly schedules: ScheduleRepository,
    private readonly events: DomainEventCollector,
  ) {}

  async get(guildId: string): Promise<ScheduleDoc | null> {
    return this.schedules.get(guildId);
  }

  async update(guildId: string, actorId: string, input: ScheduleInput): Promise<ScheduleDoc> {
    if (isInQuietHours(input.localTime, input.quietHours)) {
      throw new Error("Scheduled time falls inside quiet hours - choose a different time");
    }
    if (input.count !== undefined && (!Number.isInteger(input.count) || input.count < 1 || input.count > 50)) {
      throw new Error("Partnerships count must be between 1 and 50");
    }
    const existing = await this.schedules.get(guildId);
    const candidate = {
      guildId,
      days: [...new Set(input.days)].sort(),
      localTime: input.localTime,
      timezone: input.timezone,
      quietHours: input.quietHours,
      paused: input.paused ?? existing?.paused ?? false,
      nextRunAt: null,
      count: input.count ?? existing?.count ?? 1,
      schemaVersion: 1 as const,
    };
    const parsed = scheduleSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new Error(`Invalid schedule: ${issue?.path.join(".")}: ${issue?.message}`);
    }

    const doc: ScheduleDoc = {
      ...candidate,
      nextRunAt: candidate.paused ? null : computeNextRunAt(candidate),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await this.schedules.save(doc);
    this.events.emit({ eventType: "SCHEDULE_UPDATED", guildId, source: "api", payload: {}, actorId });
    return doc;
  }

  async setPaused(guildId: string, actorId: string, paused: boolean): Promise<ScheduleDoc> {
    const existing = await this.schedules.get(guildId);
    if (!existing) throw new Error("Schedule not configured yet");
    const doc: ScheduleDoc = {
      ...existing,
      paused,
      nextRunAt: paused ? null : computeNextRunAt(existing),
      updatedAt: new Date().toISOString(),
    };
    await this.schedules.save(doc);
    this.events.emit({ eventType: "SCHEDULE_UPDATED", guildId, source: "api", payload: { paused }, actorId });
    return doc;
  }

  async delete(guildId: string, actorId: string): Promise<void> {
    const existing = await this.schedules.get(guildId);
    if (!existing) throw new Error("Schedule not configured yet");
    await this.schedules.delete(guildId);
    this.events.emit({ eventType: "SCHEDULE_UPDATED", guildId, source: "api", payload: { deleted: true }, actorId });
  }
}
