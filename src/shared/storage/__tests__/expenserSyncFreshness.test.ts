import { describe, it, expect } from 'vitest';
import { EXPENSER_SYNC_TTL_MS, isExpenserSyncStale } from '../expenserSyncFreshness';

describe('isExpenserSyncStale', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const ago = (ms: number) => new Date(now - ms).toISOString();

  it('uses a 30 minute window', () => {
    expect(EXPENSER_SYNC_TTL_MS).toBe(30 * 60 * 1000);
  });

  it('is fresh inside the window and stale once it has elapsed', () => {
    expect(isExpenserSyncStale(ago(0), now)).toBe(false);
    expect(isExpenserSyncStale(ago(EXPENSER_SYNC_TTL_MS - 1), now)).toBe(false);
    expect(isExpenserSyncStale(ago(EXPENSER_SYNC_TTL_MS), now)).toBe(true);
  });

  it('treats a missing, invalid or future timestamp as stale', () => {
    expect(isExpenserSyncStale(null, now)).toBe(true);
    expect(isExpenserSyncStale('not a date', now)).toBe(true);
    expect(isExpenserSyncStale(ago(-1000), now)).toBe(true);
  });
});
