import { AuthService } from '../auth/AuthService';
import { getCloudConfig } from '../auth/config';
import { AppStateInputs, SavedPlan, CustomRothScenario, TaxWorksheet, normalizeDetailedExpenses } from '../../types';
import { isLocalhostEnvironment } from '../utils/appMode';
import { fingerprint, withSentFingerprint } from './sync/syncState';
import {
  readMeta,
  writeMeta,
  syncRecord,
  RemoteRecord,
  RevisionConflictError,
  SyncConflict,
  SyncRecord,
  SyncResult,
} from './sync/syncRecord';
import {
  migrateLegacyTaxWorksheets,
  readTaxWorksheets,
  writeTaxWorksheet,
  TaxWorksheetsByYear,
} from './taxWorksheets/store';
import { fetchRemoteTaxWorksheets, saveRemoteTaxWorksheet } from './taxWorksheets/cloud';
import { describePlanDifferences } from './sync/describeDifferences';
import { refreshYearTotals, stripCalculatedTotals, YearExpenses } from '../../utils/actualsRecord';

export const PLAN_RECORD_ID = 'plan';
const WORKSHEET_RECORD_PREFIX = 'worksheet:';
const INPUTS_KEY = 'retirement_planner_inputs';
const SAVED_PLANS_KEY = 'retirement_planner_saved_plans';
const SCENARIOS_KEY = 'retirement_planner_custom_roth_scenarios';
const SYNCED_AT_KEY = 'retirement_planner_plan_synced_at';
const UPDATED_BY_KEY = 'retirement_planner_plan_updated_by';
const CONFLICT_BACKUP_KEY = 'retirement_planner_conflict_backup';
const PLANNER_USED_KEY = 'retirement_planner_planner_used';
const AUTO_SAVE_DELAY_MS = 2000;
/** Returning to a tab fires several events at once; they share one refresh. */
const REFRESH_MIN_INTERVAL_MS = 5000;
/** Totals need the year's expenses from the cloud, so ordinary saves do not recalculate them each time. */
const TOTALS_MIN_INTERVAL_MS = 60000;
/** Browsers refuse larger bodies on requests that outlive the page. */
const KEEPALIVE_MAX_CHARS = 60000;

export interface PlanSyncStatus {
  isSyncing: boolean;
  lastSyncedAt: string | null;
  lastUpdatedBy: string | null;
  error: string | null;
  hasUnsaved: boolean;
  conflicts: SyncConflict[];
}

export interface PlanContent {
  inputs: AppStateInputs;
  savedPlans: SavedPlan[];
  customScenarios: CustomRothScenario[];
}

export interface RemotePlanDocument {
  inputs: AppStateInputs;
  savedPlans?: SavedPlan[];
  customScenarios?: CustomRothScenario[];
  updatedBy: string;
  updatedAt: string;
  version?: number;
  revision?: number;
}

export interface PlanSyncOutcome {
  action: 'downloaded' | 'uploaded' | 'up-to-date' | 'conflict';
  updatedBy?: string;
}

type SyncListener = (status: PlanSyncStatus) => void;

/** The parts of a plan that are compared and saved. Worksheets have records of their own. */
export function toPlanContent(
  inputs: AppStateInputs | null,
  savedPlans: SavedPlan[] | undefined,
  customScenarios: CustomRothScenario[] | undefined
): PlanContent {
  return {
    inputs: {
      ...(inputs as AppStateInputs),
      taxWorksheets: undefined,
      isConfigured: Boolean(inputs?.isConfigured),
      detailedExpenses: normalizeDetailedExpenses(inputs?.detailedExpenses),
    },
    savedPlans: savedPlans ?? [],
    customScenarios: customScenarios ?? [],
  };
}

/** A plan as compared between copies: totals calculated from the expenses do not count. */
function comparablePlan(content: PlanContent, other?: PlanContent): PlanContent {
  return {
    ...content,
    inputs: {
      ...content.inputs,
      // Only fingerprinted, so the partial records need not be whole ones
      actualTracking: stripCalculatedTotals(
        content.inputs.actualTracking,
        other?.inputs.actualTracking
      ) as unknown as AppStateInputs['actualTracking'],
    },
  };
}

const planFingerprint = (content: PlanContent) => fingerprint(comparablePlan(content));

/** Also accepts the fingerprint of the whole plan, which was stored before totals were left out. */
const isSyncedPlan = (stored: string | null, content: PlanContent) =>
  stored === planFingerprint(content) || stored === fingerprint(content);

function readJson<T>(key: string): T | null {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as T) : null;
}

function readLocalPlan(): PlanContent {
  return toPlanContent(
    readJson<AppStateInputs>(INPUTS_KEY),
    readJson<SavedPlan[]>(SAVED_PLANS_KEY) ?? [],
    readJson<CustomRothScenario[]>(SCENARIOS_KEY) ?? []
  );
}

class PlanSyncServiceSingleton {
  private listeners: Set<SyncListener> = new Set();
  private autoSaveTimer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private pendingOperations = 0;
  private lastRefreshAt = 0;
  private lastSyncedAt: string | null = null;
  private lastUpdatedBy: string | null = null;
  private error: string | null = null;
  private conflicts = new Map<string, SyncConflict>();
  /** Worksheets still found only inside the cloud plan, which a plan save must not drop. */
  private unmigratedWorksheets: TaxWorksheetsByYear | undefined;
  private isDemoMode: boolean = false;
  /** Set by the Planner, which shows the totals calculated from the expenses. */
  private loadYearExpenses: ((year: number) => Promise<YearExpenses>) | null = null;
  private lastTotalsAt = 0;

  constructor() {
    if (typeof window !== 'undefined') {
      this.lastSyncedAt = window.localStorage.getItem(SYNCED_AT_KEY);
      this.lastUpdatedBy = window.localStorage.getItem(UPDATED_BY_KEY);
    }
  }

  public setDemoMode(active: boolean): void {
    this.isDemoMode = active;
    if (active) this.cancelAutoSave();
  }

  public isDemo(): boolean {
    return this.isDemoMode;
  }

  public getStatus(): PlanSyncStatus {
    return {
      isSyncing: this.pendingOperations > 0,
      lastSyncedAt: this.lastSyncedAt,
      lastUpdatedBy: this.lastUpdatedBy,
      error: this.error,
      hasUnsaved: this.hasUnsavedChanges(),
      conflicts: Array.from(this.conflicts.values()),
    };
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const status = this.getStatus();
    this.listeners.forEach(cb => {
      try {
        cb(status);
      } catch (err) {
        console.error('PlanSyncService listener error:', err);
      }
    });
  }

  private isCloudEnabled(): boolean {
    return !this.isDemoMode && !isLocalhostEnvironment() && AuthService.isAuthenticated();
  }

  private isOnline(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  private getApiEndpoint(): string {
    return getCloudConfig().apiEndpoint.replace(/\/$/, '');
  }

  private async getAuthHeaders(): Promise<HeadersInit | null> {
    const idToken = await AuthService.getIdToken();
    if (!idToken) return null;
    return {
      'Content-Type': 'application/json',
      Authorization: idToken,
    };
  }

  /**
   * Fetch the latest shared household plan from AWS DynamoDB.
   */
  public async fetchRemotePlan(): Promise<RemotePlanDocument | null> {
    if (!this.isCloudEnabled() || !this.isOnline()) return null;

    const headers = await this.getAuthHeaders();
    if (!headers) return null;

    const response = await fetch(`${this.getApiEndpoint()}/api/plan`, { method: 'GET', headers });

    if (!response.ok) {
      if (response.status === 404) return null;
      throw new Error(`Failed to fetch cloud plan (status ${response.status})`);
    }

    const data = await response.json();
    return this.toRemoteDocument(data.plan);
  }

  private toRemoteDocument(plan: Partial<RemotePlanDocument> | null | undefined): RemotePlanDocument | null {
    if (!plan || !plan.inputs) return null;
    return {
      inputs: plan.inputs,
      savedPlans: plan.savedPlans || [],
      customScenarios: plan.customScenarios || [],
      updatedBy: plan.updatedBy || 'Household User',
      updatedAt: plan.updatedAt || new Date().toISOString(),
      version: plan.version || 1,
      revision: plan.revision || 0,
    };
  }

  private toRemoteRecord(doc: RemotePlanDocument | null): RemoteRecord<PlanContent> | null {
    if (!doc) return null;
    return {
      content: toPlanContent({ ...doc.inputs, isConfigured: true }, doc.savedPlans, doc.customScenarios),
      revision: doc.revision || 0,
      updatedBy: doc.updatedBy,
      updatedAt: doc.updatedAt,
      hasData: this.hasMeaningfulPlanData(doc.inputs),
    };
  }

  /**
   * Save a plan to AWS DynamoDB, based on the given cloud revision.
   * Throws RevisionConflictError if the cloud plan has changed since that revision.
   */
  public async saveRemotePlan(
    inputs: AppStateInputs,
    savedPlans: SavedPlan[] = [],
    customScenarios: CustomRothScenario[] = [],
    baseRevision = 0
  ): Promise<boolean> {
    if (!this.isCloudEnabled() || !this.isOnline()) return false;

    const headers = await this.getAuthHeaders();
    if (!headers) return false;

    await this.putPlan(headers, { inputs, savedPlans, customScenarios }, baseRevision);
    return true;
  }

  private planRequestBody(content: PlanContent, baseRevision: number): string {
    const inputs = this.unmigratedWorksheets
      ? { ...content.inputs, taxWorksheets: this.unmigratedWorksheets }
      : content.inputs;
    return JSON.stringify({ ...content, inputs, version: 1, baseRevision });
  }

  private async putPlan(
    headers: HeadersInit,
    content: PlanContent,
    baseRevision: number,
    keepalive = false
  ): Promise<number> {
    const response = await fetch(`${this.getApiEndpoint()}/api/plan`, {
      method: 'PUT',
      headers,
      keepalive,
      body: this.planRequestBody(content, baseRevision),
    });

    if (response.status === 409) {
      const data = await response.json();
      throw new RevisionConflictError(this.toRemoteRecord(this.toRemoteDocument(data.plan)));
    }
    if (!response.ok) {
      throw new Error(`Failed to save plan to cloud (status ${response.status})`);
    }

    const data = await response.json();
    this.recordSyncedBy(new Date().toISOString(), AuthService.getSession()?.email || 'Household User');
    return data.plan?.revision ?? baseRevision + 1;
  }

  private recordSyncedBy(at: string, by: string): void {
    this.lastSyncedAt = at;
    this.lastUpdatedBy = by;
    window.localStorage.setItem(SYNCED_AT_KEY, at);
    window.localStorage.setItem(UPDATED_BY_KEY, by);
  }

  /**
   * Determine if a plan contains real user data rather than being unconfigured / default zeros.
   */
  public hasMeaningfulPlanData(inputs?: AppStateInputs | null): boolean {
    if (!inputs) return false;
    if (!inputs.isConfigured) return false;

    const p = inputs.portfolio;
    const totalAssets =
      (p?.yourPreTaxIRA || 0) +
      (p?.yourRothIRA || 0) +
      (p?.yourTaxableBrokerage || 0) +
      (p?.yourCash || 0) +
      (p?.wifePreTaxIRA || 0) +
      (p?.wifeRothIRA || 0) +
      (p?.wifeTaxableBrokerage || 0) +
      (p?.wifeCash || 0);

    const totalIncome =
      (inputs.you?.activeSalary || 0) +
      (inputs.you?.estimatedPIA || 0) +
      (inputs.wife?.activeSalary || 0) +
      (inputs.wife?.estimatedPIA || 0);

    const hasCatalogExpenses = (inputs.detailedExpenses?.catalog?.items?.length || 0) > 0;
    const hasCustomLiving =
      typeof inputs.annualLivingExpenses === 'number' &&
      inputs.annualLivingExpenses > 0 &&
      inputs.annualLivingExpenses !== 100000;

    return totalAssets > 0 || totalIncome > 0 || hasCatalogExpenses || hasCustomLiving;
  }

  private applyRemotePlan(content: PlanContent, remote: RemoteRecord<PlanContent>): void {
    this.cancelAutoSave();

    const inputs = { ...content.inputs, isConfigured: true };
    window.localStorage.setItem(INPUTS_KEY, JSON.stringify(inputs));
    window.localStorage.setItem(SAVED_PLANS_KEY, JSON.stringify(content.savedPlans));
    window.localStorage.setItem(SCENARIOS_KEY, JSON.stringify(content.customScenarios));
    this.recordSyncedBy(remote.updatedAt || new Date().toISOString(), remote.updatedBy || 'Household User');

    // Dispatch event to re-render App state instantly
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new CustomEvent('retirement_planner_inputs_updated', { detail: inputs }));
    window.dispatchEvent(new CustomEvent('retirement_planner_plan_synced', { detail: remote }));
  }

  private planRecord(headers: HeadersInit): SyncRecord<PlanContent> {
    return {
      id: PLAN_RECORD_ID,
      readLocal: (remote) => {
        const content = readLocalPlan();
        const meta = readMeta(PLAN_RECORD_ID);
        const hasUnsavedEdits = meta.revision !== null && !isSyncedPlan(meta.fingerprint, content);
        return {
          content,
          hasData:
            this.hasMeaningfulPlanData(content.inputs) ||
            (Boolean(content.inputs.isConfigured) && (!remote || hasUnsavedEdits)),
        };
      },
      writeLocal: (content, remote) => this.applyRemotePlan(content, remote),
      push: (content, baseRevision) => this.putPlan(headers, content, baseRevision),
      compare: comparablePlan,
    };
  }

  /** Recalculate the totals of every recorded year, and of this year, from the logged expenses. */
  private async refreshCalculatedTotals(): Promise<void> {
    const load = this.loadYearExpenses;
    const stored = readJson<AppStateInputs>(INPUTS_KEY);
    if (!load || !stored?.isConfigured) return;
    this.lastTotalsAt = Date.now();

    const years = new Set([...Object.keys(stored.actualTracking ?? {}).map(Number), new Date().getFullYear()]);
    const loaded: [number, YearExpenses][] = [];
    for (const year of years) {
      loaded.push([year, await load(year)]);
    }

    // Read again: the plan may have been edited while the expenses were loading
    const inputs = readJson<AppStateInputs>(INPUTS_KEY);
    if (!inputs || this.isDemoMode) return;
    const before = inputs.actualTracking ?? {};
    const actualTracking = loaded.reduce(
      // Unconfirmed expenses may be a partial local copy, which would lower good totals
      (tracking, [year, result]) => (result.confirmed ? refreshYearTotals(tracking, year, result) : tracking),
      before
    );
    if (actualTracking === before) return;
    const next = { ...inputs, actualTracking };
    window.localStorage.setItem(INPUTS_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('retirement_planner_inputs_updated', { detail: next }));
  }

  private worksheetRecord(headers: HeadersInit, taxYear: number): SyncRecord<TaxWorksheet | null> {
    return {
      id: `${WORKSHEET_RECORD_PREFIX}${taxYear}`,
      readLocal: () => {
        const content = readTaxWorksheets()[taxYear] ?? null;
        return { content, hasData: content !== null };
      },
      writeLocal: (content) => {
        if (content) writeTaxWorksheet(content);
      },
      push: (content, baseRevision) =>
        saveRemoteTaxWorksheet(this.getApiEndpoint(), headers, content as TaxWorksheet, baseRevision),
    };
  }

  private noteResult<T>(id: string, result: SyncResult<T>): void {
    if (result.conflict) {
      this.conflicts.set(id, result.conflict as SyncConflict);
    } else {
      this.conflicts.delete(id);
    }
  }

  /** Runs one sync operation after any already in progress, so an upload cannot race a download. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    this.pendingOperations++;
    this.notify();
    const run = this.queue.then(operation);
    this.queue = run
      .then(
        () => {
          this.error = null;
        },
        (err: unknown) => {
          this.error = err instanceof Error ? err.message : 'Plan synchronization failed';
        }
      )
      .then(() => {
        this.pendingOperations--;
        this.notify();
      });
    return this.queue.then(() => run);
  }

  private async runSync(): Promise<PlanSyncOutcome> {
    // Before anything is downloaded, so a cloud plan cannot replace worksheets still held in it
    migrateLegacyTaxWorksheets();

    if (!this.isCloudEnabled()) return { action: 'up-to-date' };
    if (!this.isOnline()) throw new Error('Offline');
    const headers = await this.getAuthHeaders();
    if (!headers) throw new Error('Sign-in has expired');

    const remotePlan = await this.fetchRemotePlan();
    const remoteWorksheets = await fetchRemoteTaxWorksheets(this.getApiEndpoint(), headers);
    const legacy = remotePlan?.inputs.taxWorksheets ?? {};

    const years = new Set<number>([
      ...Object.keys(readTaxWorksheets()).map(Number),
      ...Object.keys(legacy).map(Number),
      ...remoteWorksheets.keys(),
    ]);
    const results: SyncResult<unknown>[] = [];
    const unmigrated: TaxWorksheetsByYear = {};
    for (const year of years) {
      let remote: RemoteRecord<TaxWorksheet | null> | null = remoteWorksheets.get(year) ?? null;
      if (!remote && legacy[year]) {
        remote = { content: legacy[year], revision: 0, hasData: true, legacy: true, updatedBy: remotePlan?.updatedBy };
      }
      const record = this.worksheetRecord(headers, year);
      const result = await syncRecord(record, remote);
      this.noteResult(record.id, result);
      results.push(result);
      if (result.conflict?.remote.legacy) unmigrated[year] = legacy[year];
    }
    this.unmigratedWorksheets = Object.keys(unmigrated).length > 0 ? unmigrated : undefined;

    const planResult = await syncRecord(this.planRecord(headers), this.toRemoteRecord(remotePlan));
    this.noteResult(PLAN_RECORD_ID, planResult);
    results.push(planResult);

    const downloaded = results.find(r => r.action === 'downloaded');
    // Not while a choice is pending, so the plan being chosen from stays as it was shown
    const totalsDue = planResult.action === 'downloaded' || Date.now() - this.lastTotalsAt >= TOTALS_MIN_INTERVAL_MS;
    if (!planResult.conflict && totalsDue) {
      await this.refreshCalculatedTotals().catch((err) => console.warn('Failed to recalculate actuals totals:', err));
    }
    if (results.some(r => r.action === 'conflict')) return { action: 'conflict' };
    if (downloaded) return { action: 'downloaded', updatedBy: downloaded.updatedBy };
    if (results.some(r => r.action === 'uploaded')) return { action: 'uploaded' };
    return { action: 'up-to-date' };
  }

  /** Bring the plan and every tax worksheet up to date with the cloud, in both directions. */
  public syncPlanNow(): Promise<PlanSyncOutcome> {
    return this.enqueue(() => this.runSync());
  }

  /** Settle a conflict by keeping this browser's version or the cloud's. The other is backed up. */
  public resolveConflict(id: string, choice: 'local' | 'cloud'): Promise<PlanSyncOutcome> {
    const conflict = this.conflicts.get(id);
    if (!conflict) return this.syncPlanNow();

    return this.enqueue(async () => {
      const replaced = choice === 'local' ? conflict.remote.content : conflict.local;
      window.localStorage.setItem(
        CONFLICT_BACKUP_KEY,
        JSON.stringify({ id, savedAt: new Date().toISOString(), content: replaced })
      );
      if (choice === 'cloud') {
        if (id === PLAN_RECORD_ID) {
          this.applyRemotePlan(conflict.remote.content as PlanContent, conflict.remote as RemoteRecord<PlanContent>);
        } else {
          writeTaxWorksheet(conflict.remote.content as TaxWorksheet);
        }
      }
      // Treat the cloud copy as seen: keeping this browser's version then becomes an ordinary upload
      const seen =
        id === PLAN_RECORD_ID
          ? planFingerprint(conflict.remote.content as PlanContent)
          : fingerprint(conflict.remote.content);
      writeMeta(id, { revision: conflict.remote.revision, fingerprint: seen });
      this.conflicts.delete(id);
      return this.runSync();
    });
  }

  /**
   * The Expenser app has no conflict dialog. Its only plan edit, a new expense name, is also saved as
   * a custom category, so it takes the cloud plan. In a browser that also runs the Planner, it does
   * so only when nothing but the expense list differs; anything else is left for the Planner to ask.
   */
  public async settlePlanConflictForExpenser(): Promise<void> {
    const conflict = this.conflicts.get(PLAN_RECORD_ID);
    if (!conflict) return;
    const onlyExpensesDiffer = describePlanDifferences(
      conflict.local as PlanContent,
      conflict.remote.content as PlanContent
    ).every((d) => d.key === 'detailedExpenses');
    if (onlyExpensesDiffer || !window.localStorage.getItem(PLANNER_USED_KEY)) {
      await this.resolveConflict(PLAN_RECORD_ID, 'cloud');
    }
  }

  private hasUnsavedChanges(): boolean {
    if (typeof window === 'undefined' || !this.isCloudEnabled()) return false;
    try {
      const plan = readLocalPlan();
      if (plan.inputs.isConfigured && !isSyncedPlan(readMeta(PLAN_RECORD_ID).fingerprint, plan)) return true;
      return Object.values(readTaxWorksheets()).some(
        (w) => readMeta(`${WORKSHEET_RECORD_PREFIX}${w.taxYear}`).fingerprint !== fingerprint(w)
      );
    } catch {
      return false;
    }
  }

  private cancelAutoSave(): void {
    if (this.autoSaveTimer) {
      clearTimeout(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
  }

  /** Call after any local change. The change is uploaded shortly after the last one. */
  public scheduleAutoSave(): void {
    if (!this.isCloudEnabled()) return;
    this.notify();
    // A hidden page may not live long enough for the timer
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.flushOnExit();
    }
    this.cancelAutoSave();
    this.autoSaveTimer = setTimeout(() => {
      this.autoSaveTimer = null;
      if (!this.hasUnsavedChanges()) return;
      this.syncPlanNow().catch(err => {
        console.warn('Background plan auto-save failed:', err);
      });
    }, AUTO_SAVE_DELAY_MS);
  }

  /**
   * Upload unsaved changes with requests that survive the page closing. Replies may never be seen;
   * anything not confirmed stays unsaved and is settled on the next sync.
   */
  public flushOnExit(): void {
    if (!this.isCloudEnabled() || !this.isOnline()) return;
    const token = AuthService.getSession()?.idToken;
    if (!token) return;
    const headers = { 'Content-Type': 'application/json', Authorization: token };

    const send = (id: string, sent: string, push: (baseRevision: number) => Promise<number>) => {
      const meta = readMeta(id);
      const base = meta.revision;
      // A record never synced from this browser is left to a full sync, which compares first
      if (base === null || this.conflicts.has(id)) return;
      if (meta.fingerprint === sent || meta.sentFingerprints?.includes(sent)) return;
      writeMeta(id, withSentFingerprint(meta, sent));
      push(base)
        .then((revision) => {
          // The page may only have been hidden; if so, record that the upload arrived
          if (readMeta(id).revision === base) writeMeta(id, { revision, fingerprint: sent });
          this.notify();
        })
        .catch(() => undefined);
    };

    for (const worksheet of Object.values(readTaxWorksheets())) {
      send(`${WORKSHEET_RECORD_PREFIX}${worksheet.taxYear}`, fingerprint(worksheet), (base) =>
        saveRemoteTaxWorksheet(this.getApiEndpoint(), headers, worksheet, base, true)
      );
    }

    const plan = readLocalPlan();
    if (!plan.inputs.isConfigured || this.planRequestBody(plan, 0).length > KEEPALIVE_MAX_CHARS) return;
    if (isSyncedPlan(readMeta(PLAN_RECORD_ID).fingerprint, plan)) return;
    send(PLAN_RECORD_ID, planFingerprint(plan), (base) => this.putPlan(headers, plan, base, true));
  }

  /** Re-check the cloud when the page is shown or comes back online, and save when it is hidden. */
  public startAutoRefresh(loadYearExpenses?: (year: number) => Promise<YearExpenses>): () => void {
    this.loadYearExpenses = loadYearExpenses ?? null;
    window.localStorage.setItem(PLANNER_USED_KEY, 'true');
    // At startup, before a reset, plan load or import can replace a plan that still holds worksheets
    migrateLegacyTaxWorksheets();
    const refresh = () => {
      if (document.visibilityState !== 'visible' || !this.isCloudEnabled()) return;
      if (Date.now() - this.lastRefreshAt < REFRESH_MIN_INTERVAL_MS) return;
      this.lastRefreshAt = Date.now();
      this.syncPlanNow().catch(err => console.warn('Plan refresh failed:', err));
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') this.flushOnExit();
      else refresh();
    };
    const handleExit = () => this.flushOnExit();

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pagehide', handleExit);
    return () => {
      this.loadYearExpenses = null;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pagehide', handleExit);
    };
  }
}

export const PlanSyncService = new PlanSyncServiceSingleton();
