import { useEffect, useReducer } from 'react';
import type { Journey } from './api';

const DAY_MS = 86_400_000;

// Journey timestamps without an offset are UTC, including the end-of-day deadline.
export function journeyDate(iso: string): Date {
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
}

export function activeJourneyDay(journey: Journey | null, now = Date.now()): number | null {
  if (journey?.status !== 'active' || journey.is_expired || !journey.started_at) return null;
  const start = journeyDate(journey.started_at).getTime();
  // Count UTC midnights, even if the first day lasted only a few minutes.
  const day = Math.max(1, Math.floor(now / DAY_MS) - Math.floor(start / DAY_MS) + 1);
  return day <= journey.max_days ? day : null;
}

export function useActiveJourneyDay(journey: Journey | null): number | null {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const now = Date.now();
  const day = activeJourneyDay(journey, now);
  const nextMidnight = day == null ? null : now - (now % DAY_MS) + DAY_MS;
  // Home can stay mounted overnight without a new activity or a refetch.
  useEffect(() => {
    if (nextMidnight == null) return;
    const timer = setTimeout(refresh, nextMidnight - Date.now());
    return () => clearTimeout(timer);
  }, [nextMidnight]);
  return day;
}
