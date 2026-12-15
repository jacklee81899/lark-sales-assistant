/**
 * Weekend gate: the bot only works from Saturday 00:00 to Monday 10:00 in the team's time zone.
 * Public holidays are NOT covered (decided 2026-12-03).
 */
export function isBotOnDuty(now: Date, timezone: string): boolean {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === 'weekday')?.value; // Sat, Sun, Mon...
  const hour = Number(parts.find((p) => p.type === 'hour')?.value);

  if (weekday === 'Sat' || weekday === 'Sun') return true;
  if (weekday === 'Mon' && hour < 10) return true;
  return false;
}
