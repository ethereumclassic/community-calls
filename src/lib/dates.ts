/**
 * Date formatting utilities for ETC Community Calls
 */

/**
 * Format: "Jan 15, 2024"
 */
export function formatShortDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/**
 * Format: "Monday, January 15, 2024"
 */
export function formatFullDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * Format: "2024-01-15" (ISO date)
 */
export function formatISODate(date: Date): string {
  return date.toISOString().split("T")[0];
}

/**
 * Format: RFC 822 for RSS feeds
 */
export function formatRfc822(date: Date): string {
  return date.toUTCString();
}

/**
 * Format: "20240115T150000Z" for ICS files
 */
export function formatICSDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hours}${minutes}${seconds}Z`;
}

/**
 * Parse "1500 UTC" format to hours/minutes
 */
export function parseUTCTime(
  timeStr: string,
): { hours: number; minutes: number } | null {
  const match = timeStr.match(/^(\d{2})(\d{2})\s*UTC$/i);
  if (!match) return null;
  return {
    hours: parseInt(match[1], 10),
    minutes: parseInt(match[2], 10),
  };
}

/**
 * Combine a date and time string into a full Date object
 */
export function combineDateAndTime(date: Date, timeStr: string): Date {
  const combined = new Date(date);
  const parsed = parseUTCTime(timeStr);
  if (parsed) {
    combined.setUTCHours(parsed.hours, parsed.minutes, 0, 0);
  }
  return combined;
}

/**
 * Format time string with proper colons
 * Converts "1500 UTC" to "15:00 UTC"
 */
export function formatTime(timeStr: string): string {
  const parsed = parseUTCTime(timeStr);
  if (!parsed) return timeStr;
  const hours = parsed.hours.toString().padStart(2, "0");
  const minutes = parsed.minutes.toString().padStart(2, "0");
  return `${hours}:${minutes} UTC`;
}

/**
 * Get timezone date note if the calendar date differs in US or Asia
 * Returns a parenthetical note like "(Jan 14 in Americas)" or "(Jan 16 in Asia)"
 */
export function getTimezoneDateNote(date: Date, timeStr: string): string {
  const parsed = parseUTCTime(timeStr);
  if (!parsed) return "";

  const utcHour = parsed.hours;

  // Early UTC times (before 08:00): Americas would be on previous day
  if (utcHour < 8) {
    const prevDay = new Date(date);
    prevDay.setUTCDate(prevDay.getUTCDate() - 1);
    const formatted = prevDay.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    return ` (${formatted} in Americas)`;
  }

  // Late UTC times (15:00 or later): Asia would be on next day
  if (utcHour >= 15) {
    const nextDay = new Date(date);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    const formatted = nextDay.toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    return ` (${formatted} in Asia)`;
  }

  return "";
}

// Timezones listed on the second line of the share post, after UTC.
const SHARE_TIMEZONES = [
  { flag: "\u{1F1E8}\u{1F1F3}", tz: "Asia/Shanghai", label: "CST" },
  { flag: "\u{1F1FA}\u{1F1F8}", tz: "America/New_York", label: "ET" },
];

/**
 * Share-post timezones, condensed for the character-limited X post: the date
 * and time in UTC, then the other zones' 24-hour times. In the minimal form a
 * zone that falls on a different calendar day gets its weekday appended.
 *
 *   🌏 Fri 11 Sep · 07:00 UTC        (full: one line per zone)
 *   🇨🇳 Fri 11 Sep · 15:00 CST
 *   🇺🇸 Fri 11 Sep · 03:00 ET
 *
 *   Fri 11 Sep · 07:00 UTC · 15:00 CST · 03:00 ET   (minimal)
 */
export function formatTimezoneLinesCompact(
  date: Date,
  timeStr: string,
  { minimal = false }: { minimal?: boolean } = {},
): string {
  const combined = combineDateAndTime(date, timeStr);
  const partsIn = (tz: string) => {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(combined);
    const get = (type: string) => fmt.find((p) => p.type === type)?.value ?? "";
    return {
      day: `${get("weekday")} ${get("day")} ${get("month")}`,
      weekday: get("weekday"),
      time: `${get("hour")}:${get("minute")}`,
    };
  };

  const utc = partsIn("UTC");

  // Minimal: one line, no emoji (for Discord servers that flag them).
  if (minimal) {
    const others = SHARE_TIMEZONES.map(({ tz, label }) => {
      const local = partsIn(tz);
      const dayNote = local.day === utc.day ? "" : ` (${local.weekday})`;
      return `${local.time} ${label}${dayNote}`;
    });
    return [`${utc.day}`, `${utc.time} UTC`, ...others].join(" \u00B7 ");
  }

  // Full: one line per zone, each with its own date.
  const lines = SHARE_TIMEZONES.map(({ flag, tz, label }) => {
    const local = partsIn(tz);
    return `${flag} ${local.day} \u00B7 ${local.time} ${label}`;
  });
  return [`\u{1F30F} ${utc.day} \u00B7 ${utc.time} UTC`, ...lines].join("\n");
}
