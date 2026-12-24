import {
  RebalanceAccountTemplate,
  RebalanceSnapshot,
  RebalancingImportReport,
  RebalancingStorage,
} from '../../types/rebalancing';
import { AuthService } from '../../auth/AuthService';
import { getCloudConfig } from '../../auth/config';
import { IndexedDbRebalancingStorage } from './IndexedDbRebalancingStorage';
import { planRebalancingImport } from './importPlan';
import {
  applyPendingChanges,
  queueChange,
  readPendingChanges,
  removePendingChange,
  PendingChange,
} from './pendingChanges';

interface CloudState {
  accounts: RebalanceAccountTemplate[];
  snapshots: RebalanceSnapshot[];
}

/**
 * Local-first rebalancing storage. Writes go to IndexedDB, then are pushed to the API when the
 * user is online and authenticated. Reads refresh the local copy from the cloud when possible.
 */
export class CloudRebalancingStorage implements RebalancingStorage {
  private local: IndexedDbRebalancingStorage;
  private flushing: Promise<void> = Promise.resolve();

  constructor(local?: IndexedDbRebalancingStorage) {
    this.local = local || new IndexedDbRebalancingStorage();
  }

  private canUseCloud(): boolean {
    return typeof window !== 'undefined' && navigator.onLine && AuthService.isAuthenticated();
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response | null> {
    const idToken = await AuthService.getIdToken();
    if (!idToken) return null;
    const endpoint = getCloudConfig().apiEndpoint.replace(/\/$/, '');
    return fetch(`${endpoint}/api/rebalancing${path}`, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: idToken },
    });
  }

  private send(change: PendingChange): Promise<Response | null> {
    switch (change.type) {
      case 'saveAccount':
        return this.request('/accounts', { method: 'POST', body: JSON.stringify(change.account) });
      case 'deleteAccount':
        return this.request(`/accounts/${encodeURIComponent(change.accountId)}`, { method: 'DELETE' });
      case 'saveSnapshot':
        return this.request('/snapshots', { method: 'POST', body: JSON.stringify(change.snapshot) });
      case 'deleteSnapshot':
        return this.request(
          `/snapshots/${encodeURIComponent(change.snapshotId)}?accountId=${encodeURIComponent(change.accountId)}`,
          { method: 'DELETE' }
        );
    }
  }

  /** Sends queued changes, oldest first. A change stays queued until the cloud accepts it. */
  private flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (!this.canUseCloud()) return;
      for (const change of readPendingChanges()) {
        try {
          const res = await this.send(change);
          if (!res) return;
          if (res.ok) removePendingChange(change);
          else console.warn(`Rebalancing cloud sync failed (${res.status}) for ${change.type}; will retry`);
        } catch (err) {
          console.warn('Rebalancing cloud sync failed; will retry:', err);
          return;
        }
      }
    });
    return this.flushing;
  }

  private push(change: PendingChange): Promise<void> {
    queueChange(change);
    return this.flush();
  }

  private async refreshFromCloud(): Promise<void> {
    if (!this.canUseCloud()) return;
    await this.flush();
    try {
      const [accRes, snapRes] = await Promise.all([this.request('/accounts'), this.request('/snapshots')]);
      if (!accRes?.ok || !snapRes?.ok) return;
      const { accounts } = (await accRes.json()) as { accounts: RebalanceAccountTemplate[] };
      const { snapshots } = (await snapRes.json()) as { snapshots: RebalanceSnapshot[] };
      // Changes still waiting to be sent must survive the cloud copy replacing the local one
      const merged = applyPendingChanges({ accounts, snapshots }, readPendingChanges());
      await this.local.replaceAll(merged.accounts, merged.snapshots);
    } catch (err) {
      console.warn('Failed to refresh rebalancing data from cloud:', err);
    }
  }

  async getAccounts(): Promise<RebalanceAccountTemplate[]> {
    await this.refreshFromCloud();
    return this.local.getAccounts();
  }

  async saveAccount(account: RebalanceAccountTemplate): Promise<void> {
    await this.local.saveAccount(account);
    await this.push({ type: 'saveAccount', account });
  }

  async deleteAccount(accountId: string): Promise<void> {
    await this.local.deleteAccount(accountId);
    await this.push({ type: 'deleteAccount', accountId });
  }

  async getSnapshots(accountId?: string): Promise<RebalanceSnapshot[]> {
    await this.refreshFromCloud();
    return this.local.getSnapshots(accountId);
  }

  async saveSnapshot(snapshot: RebalanceSnapshot): Promise<void> {
    await this.local.saveSnapshot(snapshot);
    await this.push({ type: 'saveSnapshot', snapshot });
  }

  async deleteSnapshot(accountId: string, snapshotId: string): Promise<void> {
    await this.local.deleteSnapshot(accountId, snapshotId);
    await this.push({ type: 'deleteSnapshot', accountId, snapshotId });
  }

  async exportRebalancing(): Promise<CloudState> {
    await this.refreshFromCloud();
    return this.local.exportRebalancing();
  }

  async importRebalancing(
    accounts: RebalanceAccountTemplate[],
    snapshots: RebalanceSnapshot[]
  ): Promise<RebalancingImportReport> {
    await this.refreshFromCloud();
    const plan = planRebalancingImport(await this.local.getAccounts(), accounts, snapshots);
    for (const a of plan.accounts) await this.saveAccount(a);
    for (const s of plan.snapshots) await this.saveSnapshot(s);
    return {
      accountsImported: plan.accounts.length,
      snapshotsImported: plan.snapshots.length,
      skippedAccounts: plan.skippedAccounts,
    };
  }
}
