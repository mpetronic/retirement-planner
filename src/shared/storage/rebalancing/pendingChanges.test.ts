import { describe, it, expect, beforeEach, vi } from 'vitest';
import { applyPendingChanges, queueChange, readPendingChanges, removePendingChange } from './pendingChanges';
import { RebalanceAccountTemplate, RebalanceSnapshot } from '../../types/rebalancing';

const account = (id: string, label = id) => ({ accountId: id, label }) as unknown as RebalanceAccountTemplate;
const snapshot = (id: string, accountId: string) => ({ snapshotId: id, accountId }) as unknown as RebalanceSnapshot;

describe('pending rebalancing changes', () => {
  beforeEach(() => {
    const data: Record<string, string> = {};
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => data[key] ?? null,
        setItem: (key: string, value: string) => {
          data[key] = value;
        },
      },
    });
  });

  it('keeps only the latest change to an item', () => {
    queueChange({ type: 'saveAccount', account: account('a', 'old') });
    queueChange({ type: 'saveAccount', account: account('a', 'new') });

    expect(readPendingChanges()).toEqual([{ type: 'saveAccount', account: account('a', 'new') }]);
  });

  it('drops unsent snapshots of a deleted account', () => {
    queueChange({ type: 'saveSnapshot', snapshot: snapshot('s1', 'a') });
    queueChange({ type: 'deleteAccount', accountId: 'a' });

    expect(readPendingChanges().map((c) => c.type)).toEqual(['deleteAccount']);
  });

  it('does not remove a newer change when an older one finishes sending', () => {
    const older = { type: 'saveAccount', account: account('a', 'old') } as const;
    queueChange(older);
    queueChange({ type: 'saveAccount', account: account('a', 'new') });
    removePendingChange(older);

    expect(readPendingChanges()).toHaveLength(1);
  });

  it('lays unsent changes over the cloud copy', () => {
    const merged = applyPendingChanges(
      { accounts: [account('a'), account('b')], snapshots: [snapshot('s1', 'a'), snapshot('s2', 'b')] },
      [
        { type: 'saveAccount', account: account('c') },
        { type: 'deleteAccount', accountId: 'a' },
        { type: 'saveSnapshot', snapshot: snapshot('s3', 'c') },
        { type: 'deleteSnapshot', accountId: 'b', snapshotId: 's2' },
      ]
    );

    expect(merged.accounts.map((a) => a.accountId)).toEqual(['b', 'c']);
    expect(merged.snapshots.map((s) => s.snapshotId)).toEqual(['s3']);
  });
});
