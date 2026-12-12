/**
 * Platform facade for Apple Health (iOS) and Health Connect (Android).
 * UI imports from here instead of appleHealth directly.
 */

import { Platform } from 'react-native';
import * as appleHealth from './appleHealth.ios';
import { ANDROID_HEALTH_CONNECT_ENABLED } from '../constants/androidPhase1';
import { JOURNAL_V17 } from '../constants/journal';
import type { JournalReaders } from './journalHealth';
import { ouraReader, type OuraReader } from './oura';

// Oura scores and HealthKit sleep duration are separate metrics.
export function journalReaders(account: number): JournalReaders & { ouraScores?: OuraReader } {
  return JOURNAL_V17 ? { ...appleHealth.appleJournalReaders, ouraScores: ouraReader(account) } : {};
}

export type {
  HealthActivityType,
  ImportableWorkout,
  ImportResult,
  ImportableWeight,
  ImportableVo2Max,
} from './healthTypes';

function androidImpl() {
  if (ANDROID_HEALTH_CONNECT_ENABLED) {
    return require('./healthConnect') as typeof import('./healthConnect');
  }
  return require('./appleHealth.android') as typeof import('./appleHealth.android');
}

const impl = Platform.OS === 'ios' ? appleHealth : androidImpl();

export const isApplePlatform = appleHealth.isApplePlatform;
export const isAndroidPlatform = (): boolean => Platform.OS === 'android';

export function isHealthPlatform(): boolean {
  if (Platform.OS === 'ios') return true;
  if (Platform.OS === 'android') return ANDROID_HEALTH_CONNECT_ENABLED;
  return false;
}

/** Human-readable name for the platform health system. */
export function healthPlatformName(): string {
  if (Platform.OS === 'ios') return 'Apple Health';
  if (Platform.OS === 'android') return 'Health Connect';
  return 'Health';
}

export function getAvailability(): boolean {
  return impl.getAvailability();
}

export async function requestAuth(): Promise<boolean> {
  return impl.requestAuth();
}

export function openHealthSettings(): void {
  if (
    Platform.OS === 'android' &&
    ANDROID_HEALTH_CONNECT_ENABLED &&
    'openHealthSettings' in impl
  ) {
    (impl as typeof import('./healthConnect')).openHealthSettings();
  }
}

export async function listImportableWorkouts(
  options?: Parameters<typeof appleHealth.listImportableWorkouts>[0],
) {
  return impl.listImportableWorkouts(options);
}

export async function importWorkout(
  w: import('./healthTypes').ImportableWorkout,
) {
  return impl.importWorkout(w);
}

export async function importMany(
  workouts: import('./healthTypes').ImportableWorkout[],
) {
  return impl.importMany(workouts);
}

export async function requestWeightAuth(): Promise<boolean> {
  return impl.requestWeightAuth();
}

export async function listImportableWeights(
  options?: Parameters<typeof appleHealth.listImportableWeights>[0],
) {
  return impl.listImportableWeights(options);
}

export async function importWeight(
  entry: import('./healthTypes').ImportableWeight,
) {
  return impl.importWeight(entry);
}

export async function importManyWeights(
  entries: import('./healthTypes').ImportableWeight[],
) {
  return impl.importManyWeights(entries);
}

export async function autoSyncWeightsFromHealth(
  options?: Parameters<typeof appleHealth.autoSyncWeightsFromHealth>[0],
) {
  return impl.autoSyncWeightsFromHealth(options);
}

export async function listImportableVo2Max(
  options?: Parameters<typeof appleHealth.listImportableVo2Max>[0],
) {
  const fn = impl.listImportableVo2Max as (
    opts?: Parameters<typeof appleHealth.listImportableVo2Max>[0],
  ) => ReturnType<typeof appleHealth.listImportableVo2Max>;
  return fn(options);
}

export async function importVo2Max(
  sample: import('./healthTypes').ImportableVo2Max,
) {
  return impl.importVo2Max(sample as any);
}

export async function importManyVo2Max(
  samples: import('./healthTypes').ImportableVo2Max[],
) {
  return impl.importManyVo2Max(samples as any);
}

export async function autoSyncVo2MaxFromHealth() {
  return impl.autoSyncVo2MaxFromHealth();
}

export function invalidateMaxHrCache(): void {
  impl.invalidateMaxHrCache();
}

export function activityLabel(t: import('./healthTypes').HealthActivityType): string {
  return impl.activityLabel(t);
}
