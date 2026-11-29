export const TIMEZONE = "Europe/Istanbul";
export const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function localParts(instant) {
  return Object.fromEntries(
    formatter.formatToParts(instant)
      .filter(({ type }) => type !== "literal")
      .map(({ type, value }) => [type, Number(value)]),
  );
}

function asUtc({ year, month, day, hour = 0, minute = 0 }) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute);
  return date.getTime();
}

export function localInstant(parts) {
  const { year, month, day, hour, minute } = parts;
  const wallTime = asUtc(parts);
  const date = new Date(wallTime);
  if (
    year < 1 || year > 9999 ||
    date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day || date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute
  ) {
    return null;
  }

  // Compare the requested wall time with the wall time at each UTC candidate.
  let candidate = wallTime;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const difference = wallTime - asUtc(localParts(candidate));
    if (difference === 0) return candidate;
    candidate += difference;
  }
  return null;
}

export function nextDate({ year, month, day }) {
  const date = new Date(asUtc({ year, month, day }) + DAY);
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

export function nextDailyAt(time, after) {
  const [hour, minute] = time.split(":").map(Number);
  const today = localParts(after);
  const sameDay = localInstant({ ...today, hour, minute });
  if (sameDay !== null && sameDay > after) return sameDay;

  const tomorrow = nextDate(today);
  const next = localInstant({ ...tomorrow, hour, minute });
  return next ?? localInstant({ ...nextDate(tomorrow), hour, minute });
}

export function dateSpec(instant) {
  const { year, month, day, hour, minute } = localParts(instant);
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}@${pad(hour)}:${pad(minute)}`;
}

export function parseClockStart(value) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  return localInstant({ year, month, day, hour, minute });
}
