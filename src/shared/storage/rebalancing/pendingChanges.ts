/** Rebalancing saves and deletes that have not reached the cloud yet. */
import { RebalanceAccountTemplate, RebalanceSnapshot } from '../../types/rebalancing';

const PENDING_KEY = 'retirement_planner_rebalancing_pending';

export type PendingChange =
  | { type: 'saveAccount'; account: RebalanceAccountTemplate }
  | { type: 'deleteAccount'; accountId: string }
  | { type: 'saveSnapshot'; snapshot: RebalanceSnapshot }
  | { type: 'deleteSnapshot'; accountId: string; snapshotId: string };

interface CloudState {
  accounts: RebalanceAccountTemplate[];
  snapshots: RebalanceSnapshot[];
}

function targetOf(change: PendingChange): string {
  switch (change.type) {
    case 'saveAccount':
      return `account:${change.account.accountId}`;
    case 'deleteAccount':
      return `account:${change.accountId}`;
    case 'saveSnapshot':
      return `snapshot:${change.snapshot.snapshotId}`;
    case 'deleteSnapshot':
      return `snapshot:${change.snapshotId}`;
  }
}

export function readPendingChanges(): PendingChange[] {
  try {
    return JSON.parse(window.localStorage.getItem(PENDING_KEY) || '[]');
  } catch {
    return [];
  }
}

function writePendingChanges(changes: PendingChange[]): void {
  window.localStorage.setItem(PENDING_KEY, JSON.stringify(changes));
}

/** Only the latest change to each account or snapshot is kept. */
export function queueChange(change: PendingChange): void {
  const earlier = readPendingChanges().filter((c) => {
    if (targetOf(c) === targetOf(change)) return false;
    // Deleting an account also removes its snapshots
    return !(change.type === 'deleteAccount' && c.type === 'saveSnapshot' && c.snapshot.accountId === change.accountId);
  });
  writePendingChanges([...earlier, change]);
}

/** Removes a change once sent, unless a newer one for the same item replaced it meanwhile. */
export function removePendingChange(sent: PendingChange): void {
  const serialized = JSON.stringify(sent);
  writePendingChanges(readPendingChanges().filter((c) => JSON.stringify(c) !== serialized));
}

/** The cloud's data with the unsent local changes laid over it. */
export function applyPendingChanges(cloud: CloudState, changes: PendingChange[]): CloudState {
  const accounts = new Map(cloud.accounts.map((a) => [a.accountId, a]));
  const snapshots = new Map(cloud.snapshots.map((s) => [s.snapshotId, s]));
  for (const change of changes) {
    if (change.type === 'saveAccount') accounts.set(change.account.accountId, change.account);
    if (change.type === 'saveSnapshot') snapshots.set(change.snapshot.snapshotId, change.snapshot);
    if (change.type === 'deleteSnapshot') snapshots.delete(change.snapshotId);
    if (change.type === 'deleteAccount') {
      accounts.delete(change.accountId);
      for (const s of snapshots.values()) {
        if (s.accountId === change.accountId) snapshots.delete(s.snapshotId);
      }
    }
  }
  return { accounts: Array.from(accounts.values()), snapshots: Array.from(snapshots.values()) };
}
