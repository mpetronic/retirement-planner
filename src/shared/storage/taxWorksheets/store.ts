/**
 * Year-end tax worksheets kept in the browser, one entry per tax year and separate from the plan, so
 * that resetting, loading or importing a plan never removes them. There is no delete operation.
 */
import { TaxWorksheet } from '../../../types';

export type TaxWorksheetsByYear = Record<number, TaxWorksheet>;

export const TAX_WORKSHEETS_KEY = 'retirement_planner_tax_worksheets';
export const TAX_WORKSHEETS_EVENT = 'retirement_planner_tax_worksheets_updated';
const LEGACY_BACKUP_KEY = 'retirement_planner_tax_worksheets_legacy_backup';
const PLAN_KEY = 'retirement_planner_inputs';

function readJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch (err) {
    console.warn(`Could not read ${key}:`, err);
    return null;
  }
}

export function readTaxWorksheets(): TaxWorksheetsByYear {
  return readJson<TaxWorksheetsByYear>(TAX_WORKSHEETS_KEY) ?? {};
}

export function writeTaxWorksheet(worksheet: TaxWorksheet): void {
  window.localStorage.setItem(
    TAX_WORKSHEETS_KEY,
    JSON.stringify({ ...readTaxWorksheets(), [worksheet.taxYear]: worksheet })
  );
  if (typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent(TAX_WORKSHEETS_EVENT));
  }
}

/** Adds the years that are not held yet. Years already held are left as they are. */
export function addMissingTaxWorksheets(incoming: TaxWorksheetsByYear | undefined): void {
  if (!incoming) return;
  const held = readTaxWorksheets();
  for (const worksheet of Object.values(incoming)) {
    if (!held[worksheet.taxYear]) writeTaxWorksheet(worksheet);
  }
}

/** Moves worksheets saved inside the plan by earlier versions into their own store. Safe to repeat. */
export function migrateLegacyTaxWorksheets(): void {
  const legacy = readJson<{ taxWorksheets?: TaxWorksheetsByYear }>(PLAN_KEY)?.taxWorksheets;
  if (!legacy || Object.keys(legacy).length === 0) return;
  if (!window.localStorage.getItem(LEGACY_BACKUP_KEY)) {
    window.localStorage.setItem(LEGACY_BACKUP_KEY, JSON.stringify(legacy));
  }
  addMissingTaxWorksheets(legacy);
}
