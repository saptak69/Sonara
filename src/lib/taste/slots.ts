import { PART_STARTS } from "./constants.ts";

export type DayType = "weekday" | "weekend";
export type Part = "morning" | "afternoon" | "evening" | "night";
export type Slot = `${DayType}-${Part}`;

export const PARTS: Part[] = ["morning", "afternoon", "evening", "night"];
export const DAY_TYPES: DayType[] = ["weekday", "weekend"];
export const ALL_SLOTS: Slot[] = DAY_TYPES.flatMap((d) => PARTS.map((p) => `${d}-${p}` as Slot));

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "numeric", weekday: "short" });
    formatters.set(tz, f);
  }
  return f;
}

/** True when `tz` is a usable IANA zone name. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    formatterFor(tz);
    return true;
  } catch {
    return false;
  }
}

/** Local weekday (short name) and hour for an instant; a missing/invalid tz means UTC. Never throws. */
function localParts(at: number, tz?: string): { weekday: string; hour: number } {
  const zone = isValidTimeZone(tz) ? tz : "UTC";
  const date = new Date(Number.isFinite(at) ? at : 0);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatterFor(zone).formatToParts(date);
  } catch {
    parts = formatterFor("UTC").formatToParts(new Date(0));
  }
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  return { weekday, hour };
}

/**
 * The listening slot for an instant, read off the listener's own wall clock.
 * Morning 05-11, afternoon 11-17, evening 17-22, night 22-05 (so 04:59 is
 * night, 05:00 morning, 22:00 night). The day type is that of the local
 * calendar date of the reading: Saturday 01:00 is weekend-night, and
 * Friday 23:00 is weekday-night. DST is handled by Intl (wall-clock hour).
 */
export function slotFor(at: number, tz?: string): Slot {
  const { weekday, hour } = localParts(at, tz);
  const dayType: DayType = weekday === "Sat" || weekday === "Sun" ? "weekend" : "weekday";
  let part: Part;
  if (hour >= PART_STARTS.night || hour < PART_STARTS.morning) part = "night";
  else if (hour >= PART_STARTS.evening) part = "evening";
  else if (hour >= PART_STARTS.afternoon) part = "afternoon";
  else part = "morning";
  return `${dayType}-${part}` as Slot;
}

/**
 * Slots whose taste is a fair stand-in when this one has little data: the
 * previous and next part of day on the same day type, plus the same part of
 * day on the other day type.
 */
export function neighbours(slot: Slot): Slot[] {
  const [day, part] = slot.split("-") as [DayType, Part];
  const i = PARTS.indexOf(part);
  const other: DayType = day === "weekday" ? "weekend" : "weekday";
  return [
    `${day}-${PARTS[(i + PARTS.length - 1) % PARTS.length]}`,
    `${day}-${PARTS[(i + 1) % PARTS.length]}`,
    `${other}-${part}`,
  ] as Slot[];
}
