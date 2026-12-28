import type { QuietHours } from '../users/user.schema';

/** What the clock on the wall shows in a time zone, in minutes since midnight. */
function minutesIn(zone: string, now: Date): number {
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(now)
    .split(':')
    .map(Number);
  return hour * 60 + minute;
}

export function isZone(zone: string): boolean {
  try {
    minutesIn(zone, new Date());
    return true;
  } catch {
    return false;
  }
}

/** Is it that time of the day now? The hours can go past midnight. */
export function isQuiet(
  { from, to, zone }: QuietHours,
  now = new Date(),
): boolean {
  // An update may have taken away a zone that was known when it was stored.
  if (!isZone(zone)) return false;
  const minutes = minutesIn(zone, now);
  return from < to
    ? minutes >= from && minutes < to
    : minutes >= from || minutes < to;
}
