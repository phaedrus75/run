import * as SecureStore from 'expo-secure-store';
import type { OuraScope } from './ouraAnalysis';

export type OuraGrant = {
  access: string;
  refresh: string;
  expires: number;
  clientId: string;
  scopes?: OuraScope[]; // Older connections have only the daily scope.
};

const key = (account: number) => `zenrun.oura.v1.${account}`;
const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

// Invalidate any pending browser return or single-use refresh before deletion.
// Serialize Keychain writes so an earlier write cannot restore a deleted grant.
let queue = Promise.resolve();
const revisions = new Map<number, number>();
export const revision = (account: number) => revisions.get(account) ?? 0;

function enqueue(operation: () => Promise<void>) {
  const task = queue.then(operation);
  queue = task.catch(() => {});
  return task;
}

export async function loadGrant(account: number): Promise<OuraGrant | null> {
  await queue;
  const raw = await SecureStore.getItemAsync(key(account), options);
  return raw ? JSON.parse(raw) : null;
}

export function saveGrant(account: number, version: number, grant: OuraGrant, replacing = false) {
  return enqueue(async () => {
    if (revision(account) !== version) throw new Error('Oura connection changed.');
    await SecureStore.setItemAsync(key(account), JSON.stringify(grant), options);
    // A fresh authorization supersedes pending reads of the previous ring.
    if (replacing && revision(account) === version) revisions.set(account, version + 1);
  });
}

export function clearOura(account: number) {
  revisions.set(account, revision(account) + 1);
  return enqueue(() => SecureStore.deleteItemAsync(key(account), options));
}
