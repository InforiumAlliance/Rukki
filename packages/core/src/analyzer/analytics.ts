import type { DailyMetric, DataQuality } from "./types.js";

export function aggregateDaily(metrics: DailyMetric[]): {
  totalMessages: number;
  avgMessages: number;
  totalActiveUsers: number;
  days: number;
  dataQuality: DataQuality;
} {
  const days = metrics.length;
  const totalMessages = metrics.reduce((s, m) => s + m.messageCount, 0);
  const totalActiveUsers = metrics.reduce((s, m) => s + m.activeUsers, 0);
  const avgMessages = days ? totalMessages / days : 0;
  let dataQuality: DataQuality = "insufficient_data";
  if (days >= 30) dataQuality = "reliable";
  else if (days >= 7) dataQuality = "limited";
  return { totalMessages, avgMessages, totalActiveUsers, days, dataQuality };
}

export function comparePeriods(current: DailyMetric[], previous: DailyMetric[]): { changePercent: number; currentAvg: number; previousAvg: number } {
  const curAvg = current.length ? current.reduce((s, m) => s + m.messageCount, 0) / current.length : 0;
  const prevAvg = previous.length ? previous.reduce((s, m) => s + m.messageCount, 0) / previous.length : 0;
  const changePercent = prevAvg === 0 ? (curAvg > 0 ? 100 : 0) : ((curAvg - prevAvg) / prevAvg) * 100;
  return { changePercent, currentAvg: curAvg, previousAvg: prevAvg };
}

export function activityByHour(hourly: { hour: number; messageCount: number }[]): { hour: number; avg: number }[] {
  const byHour = new Map<number, number[]>();
  for (const h of hourly) {
    const arr = byHour.get(h.hour) ?? [];
    arr.push(h.messageCount);
    byHour.set(h.hour, arr);
  }
  return [...byHour.entries()].map(([hour, vals]) => ({ hour, avg: vals.reduce((a, b) => a + b, 0) / vals.length })).sort((a, b) => b.avg - a.avg);
}

export function activityByDay(daily: DailyMetric[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const d of daily) {
    const dow = new Date(d.bucket).getUTCDay();
    map.set(dow, (map.get(dow) ?? 0) + d.messageCount);
  }
  return map;
}
