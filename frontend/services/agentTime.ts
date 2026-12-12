/** Backend timestamps are UTC when no offset is present. */
export function instant(iso: string) {
  return Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(iso) ? iso : `${iso}Z`);
}

export function displayTime(value: string | number, timeZone?: string) {
  const date = new Date(typeof value === 'number' ? value : instant(value));
  const options: Intl.DateTimeFormatOptions = {
    timeZone, year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
  };
  try {
    return date.toLocaleString(undefined, options);
  } catch {
    return date.toISOString();
  }
}

export function validZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Interpret a wall clock reading on the fixed proposal date, never in the
 * phone's zone. A DST gap returns no instants; a repeated hour returns both. */
export function startOptions(date: string, clock: string, timeZone: string): string[] {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock) || !validZone(timeZone)) return [];
  const wall = `${date}T${clock}:00`;
  const target = Date.parse(`${wall}Z`);
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  });
  function localTime(ms: number) {
    const parts = Object.fromEntries(formatter.formatToParts(ms).map(p => [p.type, Number(p.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute);
  }
  const day = 86400000;
  const offsets = new Set([target - day, target, target + day].map(t => localTime(t) - t));
  return Array.from(offsets)
    .filter(offset => localTime(target - offset) === target)
    .map(offset => {
      const minutes = Math.abs(offset) / 60000;
      const hh = String(Math.floor(minutes / 60)).padStart(2, '0');
      const mm = String(minutes % 60).padStart(2, '0');
      return `${wall}${offset < 0 ? '-' : '+'}${hh}:${mm}`;
    });
}
