/** Two browsers working against one fake cloud: the situation the sync rules exist for. */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PlanSyncService, PLAN_RECORD_ID } from '../PlanSyncService';
import { AuthService } from '../../auth/AuthService';
import { readTaxWorksheets, writeTaxWorksheet } from '../taxWorksheets/store';
import { TaxWorksheet } from '../../../types';

type Browser = Record<string, string>;
let browser: Browser;

interface Stored {
  revision: number;
  body: Record<string, unknown>;
}
const cloud: { plan: Stored | null; worksheets: Map<number, Stored> } = { plan: null, worksheets: new Map() };

const reply = (status: number, data: unknown) => ({ ok: status < 400, status, json: async () => data });
const planDoc = () => cloud.plan && { ...cloud.plan.body, revision: cloud.plan.revision };
const worksheetDoc = (year: number) => {
  const stored = cloud.worksheets.get(year);
  return stored ? { taxYear: year, worksheet: stored.body, revision: stored.revision } : null;
};

const fakeFetch = vi.fn(async (url: string, init: { method: string; body?: string }) => {
  const body = init.body ? JSON.parse(init.body) : null;
  if (url.endsWith('/api/plan')) {
    if (init.method === 'GET') return reply(200, { plan: planDoc() });
    if (body.baseRevision !== (cloud.plan?.revision ?? 0)) return reply(409, { plan: planDoc() });
    const { baseRevision, ...document } = body;
    cloud.plan = { revision: baseRevision + 1, body: document };
    return reply(200, { plan: planDoc() });
  }
  if (init.method === 'GET') {
    return reply(200, { worksheets: [...cloud.worksheets.keys()].map(worksheetDoc) });
  }
  const year = body.worksheet.taxYear;
  if (body.baseRevision !== (cloud.worksheets.get(year)?.revision ?? 0)) {
    return reply(409, { record: worksheetDoc(year) });
  }
  cloud.worksheets.set(year, { revision: body.baseRevision + 1, body: body.worksheet });
  return reply(200, { record: worksheetDoc(year) });
});

const worksheet = (wages: number, year = 2026): TaxWorksheet => ({
  taxYear: year,
  rows: { wages: [{ id: 'r1', name: 'Job', actual: wages, expected: null }] },
  safetyBuffer: null,
  selectedTargetId: 'target',
  customTargetAmount: null,
  customTargetBasis: 'magi' as TaxWorksheet['customTargetBasis'],
});

const planInputs = (cash: number, extra: object = {}) =>
  JSON.stringify({ isConfigured: true, portfolio: { yourCash: cash }, ...extra });

const wagesHere = () => readTaxWorksheets()[2026]?.rows.wages?.[0].actual;
const cashHere = () => JSON.parse(browser.retirement_planner_inputs).portfolio.yourCash;

describe('sync between two devices', () => {
  const desktop: Browser = {};
  const laptop: Browser = {};
  const switchTo = (device: Browser) => {
    browser = device;
  };

  beforeEach(() => {
    for (const device of [desktop, laptop]) for (const key in device) delete device[key];
    cloud.plan = null;
    cloud.worksheets.clear();
    switchTo(desktop);

    const storage = {
      getItem: (key: string) => browser[key] ?? null,
      setItem: (key: string, value: string) => {
        browser[key] = value;
      },
      removeItem: (key: string) => {
        delete browser[key];
      },
    };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('navigator', { onLine: true });
    vi.stubGlobal('window', {
      localStorage: storage,
      location: { hostname: 'app.myretirement.com' },
      dispatchEvent: vi.fn(),
    });
    vi.stubGlobal('fetch', fakeFetch);
    vi.spyOn(AuthService, 'isAuthenticated').mockReturnValue(true);
    vi.spyOn(AuthService, 'getIdToken').mockResolvedValue('token');
    vi.spyOn(AuthService, 'getSession').mockReturnValue(null);
  });

  /** Both devices hold the same synced plan and 2026 worksheet. */
  async function startInStep() {
    switchTo(desktop);
    browser.retirement_planner_inputs = planInputs(100);
    writeTaxWorksheet(worksheet(1000));
    await PlanSyncService.syncPlanNow();
    switchTo(laptop);
    await PlanSyncService.syncPlanNow();
  }

  it('carries edits back and forth', async () => {
    await startInStep();
    expect(wagesHere()).toBe(1000);

    writeTaxWorksheet(worksheet(2000));
    await PlanSyncService.syncPlanNow();
    switchTo(desktop);
    await PlanSyncService.syncPlanNow();

    expect(wagesHere()).toBe(2000);
    expect(PlanSyncService.getStatus().conflicts).toHaveLength(0);
  });

  it('keeps an edit that was never uploaded instead of overwriting it with the cloud copy', async () => {
    await startInStep();
    switchTo(desktop);
    writeTaxWorksheet(worksheet(3000));
    browser.retirement_planner_inputs = planInputs(300);

    await PlanSyncService.syncPlanNow();

    expect(wagesHere()).toBe(3000);
    expect(cashHere()).toBe(300);
    expect(cloud.worksheets.get(2026)?.revision).toBe(2);
    expect(cloud.plan?.revision).toBe(2);
  });

  it.each([
    ['local', 2000],
    ['cloud', 3000],
  ] as const)('asks when both changed, then keeps the %s version', async (choice, expected) => {
    await startInStep();
    switchTo(desktop);
    writeTaxWorksheet(worksheet(3000));
    await PlanSyncService.syncPlanNow();
    switchTo(laptop);
    writeTaxWorksheet(worksheet(2000));

    expect((await PlanSyncService.syncPlanNow()).action).toBe('conflict');
    expect(cloud.worksheets.get(2026)?.revision).toBe(2);
    expect(wagesHere()).toBe(2000);

    await PlanSyncService.resolveConflict('worksheet:2026', choice);

    expect(wagesHere()).toBe(expected);
    expect((cloud.worksheets.get(2026)?.body as unknown as TaxWorksheet).rows.wages?.[0].actual).toBe(expected);
    expect(browser.retirement_planner_conflict_backup).toContain(String(choice === 'local' ? 3000 : 2000));
    expect(PlanSyncService.getStatus().conflicts).toHaveLength(0);
  });

  it('asks on the first load after upgrading when this browser differs from the cloud', async () => {
    switchTo(laptop);
    browser.retirement_planner_inputs = planInputs(200);
    await PlanSyncService.syncPlanNow();
    switchTo(desktop);
    browser.retirement_planner_inputs = planInputs(100);

    await PlanSyncService.syncPlanNow();

    expect(cashHere()).toBe(100);
    expect(PlanSyncService.getStatus().conflicts.map((c) => c.id)).toEqual([PLAN_RECORD_ID]);
    await PlanSyncService.resolveConflict(PLAN_RECORD_ID, 'cloud');
    expect(cashHere()).toBe(200);
  });

  it('moves worksheets out of an older cloud plan into their own records', async () => {
    cloud.plan = {
      revision: 0,
      body: { inputs: JSON.parse(planInputs(100, { taxWorksheets: { 2026: worksheet(500) } })) },
    };
    switchTo(laptop);

    await PlanSyncService.syncPlanNow();

    expect(wagesHere()).toBe(500);
    expect(cloud.worksheets.get(2026)?.revision).toBe(1);
  });

  it('does not let a downloaded plan erase worksheets still held in the local plan', async () => {
    switchTo(laptop);
    browser.retirement_planner_inputs = planInputs(200);
    await PlanSyncService.syncPlanNow();
    switchTo(desktop);
    browser.retirement_planner_inputs = planInputs(100, { taxWorksheets: { 2026: worksheet(700) } });
    await PlanSyncService.syncPlanNow();

    await PlanSyncService.resolveConflict(PLAN_RECORD_ID, 'cloud');

    expect(wagesHere()).toBe(700);
    expect(cloud.worksheets.get(2026)).toBeDefined();
  });

  it('keeps worksheets when the plan is reset', async () => {
    await startInStep();
    browser.retirement_planner_inputs = JSON.stringify({ isConfigured: false });

    await PlanSyncService.syncPlanNow();

    expect(wagesHere()).toBe(1000);
  });

  it('uploads when the tab is hidden, so a later edit elsewhere is not reported as a conflict', async () => {
    await startInStep();
    switchTo(desktop);
    writeTaxWorksheet(worksheet(5000));
    vi.spyOn(AuthService, 'getSession').mockReturnValue({ idToken: 'token' } as ReturnType<typeof AuthService.getSession>);

    PlanSyncService.flushOnExit();
    await vi.waitFor(() => expect(PlanSyncService.getStatus().hasUnsaved).toBe(false));
    switchTo(laptop);
    await PlanSyncService.syncPlanNow();
    writeTaxWorksheet(worksheet(6000));
    await PlanSyncService.syncPlanNow();
    switchTo(desktop);
    await PlanSyncService.syncPlanNow();

    expect(wagesHere()).toBe(6000);
    expect(PlanSyncService.getStatus().conflicts).toHaveLength(0);
  });

  it('reports a failed save as unsaved and sends it on the next sync', async () => {
    await startInStep();
    writeTaxWorksheet(worksheet(4000));
    fakeFetch.mockRejectedValueOnce(new Error('network down'));

    await expect(PlanSyncService.syncPlanNow()).rejects.toThrow('network down');
    expect(PlanSyncService.getStatus()).toMatchObject({ hasUnsaved: true, error: 'network down' });

    await PlanSyncService.syncPlanNow();
    expect(PlanSyncService.getStatus()).toMatchObject({ hasUnsaved: false, error: null });
    expect(cloud.worksheets.get(2026)?.revision).toBe(2);
  });
});
