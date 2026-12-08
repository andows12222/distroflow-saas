import { useAuthStore } from "../store/useStore";

export function formatCurrency(amount: number | string | null | undefined, currency?: string): string {
  const code = currency || useAuthStore.getState().organization?.currency || "USD";
  const numeric = Number(amount || 0);
  const safe = Number.isFinite(numeric) ? numeric : 0;
  return `${code} ${safe.toFixed(2)}`;
}

export function getOrgTimezone(timezone?: string): string {
  return timezone || useAuthStore.getState().organization?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function getOrgToday(timezone?: string): string {
  const tz = getOrgTimezone(timezone);
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().split("T")[0];
  }
}

export function getOrgDateOffset(dateStr: string, days: number, timezone?: string): string {
  const tz = getOrgTimezone(timezone);
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days, 12, 0, 0));
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(dt);
  } catch {
    return dt.toISOString().split("T")[0];
  }
}

export function getUtcBoundsForLocalDateRange(startDate: string, endDateInclusive: string, timezone?: string): { startIso: string; endIso: string } {
  const tz = getOrgTimezone(timezone);
  // Compute approximate offset for the target timezone
  const sample = new Date(`${startDate}T12:00:00Z`);
  const utcStr = sample.toLocaleString("en-US", { timeZone: "UTC" });
  const tzStr = sample.toLocaleString("en-US", { timeZone: tz });
  const offsetMs = new Date(tzStr).getTime() - new Date(utcStr).getTime();

  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDateInclusive.split("-").map(Number);

  const startMs = Date.UTC(sy, sm - 1, sd, 0, 0, 0) - offsetMs;
  const endMs = Date.UTC(ey, em - 1, ed + 1, 0, 0, 0) - offsetMs;

  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
  };
}
