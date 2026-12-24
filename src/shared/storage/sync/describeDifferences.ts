/** Plain-language summaries of how two versions of a synced record differ, for the conflict dialog. */
import { CATEGORY_GROUPS } from '../../../constants/taxWorksheetCategories';
import { ActualTrackingState, TaxWorksheet, TaxWorksheetCategoryId } from '../../../types';
import { stripCalculatedTotals } from '../../../utils/actualsRecord';
import { stableStringify } from './syncState';

export interface Difference {
  key: string;
  label: string;
  local?: string;
  remote?: string;
}

const PLAN_FIELD_LABELS: Record<string, string> = {
  you: 'Your profile',
  wife: "Spouse's profile",
  portfolio: 'Portfolio',
  jurisdiction: 'Tax residency',
  growthAssumptions: 'Growth assumptions',
  detailedExpenses: 'Detailed expenses',
  monteCarloSettings: 'Monte Carlo settings',
  charitySettings: 'Charity settings',
  actualTracking: 'Actuals tracking',
  savedPlans: 'Saved plans',
  customScenarios: 'Custom scenarios',
};

type Fields = Record<string, unknown>;

function changedKeys(local: Fields, remote: Fields): string[] {
  return Array.from(new Set([...Object.keys(local), ...Object.keys(remote)]))
    .filter((key) => stableStringify(local[key]) !== stableStringify(remote[key]))
    .sort();
}

/** "annualRothConversion" becomes "Annual roth conversion". */
function humanize(key: string): string {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const ACRONYMS = /\b(ira|oop|magi|irmaa|cpi)\b/gi;

function showValue(value: unknown): string {
  if (value === undefined) return 'not set';
  if (typeof value === 'number') return value.toLocaleString('en-US', { maximumFractionDigits: 4 });
  return String(value);
}

/** One line for each figure typed by hand that differs, with both values. */
function describeActualsDifferences(local: unknown, remote: unknown): Difference[] {
  // Category amounts are listed one by one
  const flattenRecord = (record: Fields = {}): Fields => {
    const { categoryExpenses, ...fields } = record;
    return { ...fields, ...(categoryExpenses as Fields | undefined) };
  };
  const mine = stripCalculatedTotals(local as ActualTrackingState, remote as ActualTrackingState);
  const theirs = stripCalculatedTotals(remote as ActualTrackingState, local as ActualTrackingState);

  return changedKeys(mine, theirs).flatMap((year) => {
    const a = flattenRecord(mine[year]);
    const b = flattenRecord(theirs[year]);
    return changedKeys(a, b)
      .filter((field) => field !== 'year')
      .map((field) => ({
        key: `actualTracking.${year}.${field}`,
        label: `${PLAN_FIELD_LABELS.actualTracking}, ${year}: ${humanize(field).replace(ACRONYMS, (w) => w.toUpperCase())}`,
        local: showValue(a[field]),
        remote: showValue(b[field]),
      }));
  });
}

export function describePlanDifferences(
  local: { inputs: object; savedPlans: unknown; customScenarios: unknown },
  remote: { inputs: object; savedPlans: unknown; customScenarios: unknown }
): Difference[] {
  const flatten = (plan: typeof local): Fields => ({
    ...(plan.inputs as Fields),
    savedPlans: plan.savedPlans,
    customScenarios: plan.customScenarios,
  });
  const mine = flatten(local);
  const theirs = flatten(remote);
  return changedKeys(mine, theirs).flatMap((key) => {
    if (key === 'actualTracking') return describeActualsDifferences(mine[key], theirs[key]);
    return [{ key, label: PLAN_FIELD_LABELS[key] ?? humanize(key) }];
  });
}

function summarizeRows(worksheet: TaxWorksheet, id: TaxWorksheetCategoryId): string {
  const rows = worksheet.rows[id] ?? [];
  if (rows.length === 0) return 'no rows';
  const total = rows.reduce((sum, row) => sum + (row.actual ?? 0) + (row.expected ?? 0), 0);
  return `$${total.toLocaleString('en-US')} in ${rows.length} ${rows.length === 1 ? 'row' : 'rows'}`;
}

export function describeWorksheetDifferences(local: TaxWorksheet, remote: TaxWorksheet): Difference[] {
  const categories = CATEGORY_GROUPS.flatMap((group) => group.categories);
  const rowDifferences = categories
    .filter(({ id }) => stableStringify(local.rows[id] ?? []) !== stableStringify(remote.rows[id] ?? []))
    .map(({ id, label }) => ({
      key: id,
      label,
      local: summarizeRows(local, id),
      remote: summarizeRows(remote, id),
    }));
  const settingDifferences = changedKeys(local as unknown as Fields, remote as unknown as Fields)
    .filter((key) => key !== 'rows')
    .map((key) => ({ key, label: humanize(key) }));
  return [...rowDifferences, ...settingDifferences];
}
