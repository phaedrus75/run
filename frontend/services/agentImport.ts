import type { AgentActivity, ImportableWorkout } from './healthTypes';

/** Use the same precision as the workout the importer will send. */
export function importDistanceKm(km: number): number {
  return Number(km.toFixed(3));
}

export function matchAgentActivity(
  workout: Pick<ImportableWorkout, 'kind' | 'startedAt' | 'distanceKm' | 'durationSeconds'>,
  activities: readonly AgentActivity[],
): ImportableWorkout['agentMatch'] {
  const start = workout.startedAt.getTime();
  const km = importDistanceKm(workout.distanceKm);
  const possible: AgentActivity[] = [];
  for (const activity of activities) {
    if (activity.kind !== workout.kind) continue;
    const delta = Math.abs(start - Date.parse(activity.started_at));
    if (!Number.isFinite(delta) || delta > 15 * 60_000) continue;
    const savedKm = activity.distance_km;
    if (delta === 0 && km === savedKm && workout.durationSeconds === activity.duration_seconds) {
      return { type: 'exact' };
    }
    // Allow for binary rounding at the inclusive 10% boundary.
    if (Math.abs(km - savedKm) <= savedKm * (0.1 + Number.EPSILON)) {
      possible.push(activity);
    }
  }
  return possible.length ? { type: 'possible', activities: possible } : undefined;
}
