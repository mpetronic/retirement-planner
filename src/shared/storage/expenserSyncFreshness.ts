/** How long a successful Expenser cloud sync stays fresh before an automatic sync runs again. */
export const EXPENSER_SYNC_TTL_MS = 30 * 60 * 1000;

const LAST_SYNC_KEY = 'expenser_last_synced_at';

/**
 * True when an automatic sync is due. A missing, unreadable or future timestamp (device clock
 * moved back) counts as stale so the app never gets stuck without syncing.
 */
export function isExpenserSyncStale(lastSyncedAt: string | null, now: number = Date.now()): boolean {
  const syncedAt = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN;
  if (Number.isNaN(syncedAt) || syncedAt > now) return true;
  return now - syncedAt >= EXPENSER_SYNC_TTL_MS;
}

export function readLastExpenserSync(): string | null {
  try {
    return window.localStorage.getItem(LAST_SYNC_KEY);
  } catch {
    return null;
  }
}

export function recordExpenserSync(now: number = Date.now()): void {
  try {
    window.localStorage.setItem(LAST_SYNC_KEY, new Date(now).toISOString());
  } catch {
    // Without storage the next check simply syncs again
  }
}

export function clearLastExpenserSync(): void {
  try {
    window.localStorage.removeItem(LAST_SYNC_KEY);
  } catch {
    // ignore storage failures
  }
}
