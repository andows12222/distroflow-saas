import { useAuthStore } from "../store/useStore";

export function getBusinessDate(date = new Date(), timezone?: string): string {
  const tz =
    timezone ||
    useAuthStore.getState().organization?.timezone ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);

    const values = Object.fromEntries(
      parts
        .filter((part) => part.type === "year" || part.type === "month" || part.type === "day")
        .map((part) => [part.type, part.value])
    );

    return `${values.year}-${values.month}-${values.day}`;
  } catch {
    return date.toISOString().split("T")[0];
  }
}

export function getColomboBusinessDate(date = new Date()): string {
  return getBusinessDate(date);
}

export function getOrgCurrency(): string {
  return useAuthStore.getState().organization?.currency || "USD";
}

export function getOrgUnitLabel(): string {
  return useAuthStore.getState().organization?.unit_label || "unit";
}
