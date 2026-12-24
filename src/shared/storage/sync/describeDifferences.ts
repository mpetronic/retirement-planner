/** Plain-language summaries of how two versions of a synced record differ, for the conflict dialog. */
import { CATEGORY_GROUPS } from '../../../constants/taxWorksheetCategories';
import { TaxWorksheet, TaxWorksheetCategoryId } from '../../../types';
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

export function describePlanDifferences(
  local: { inputs: object; savedPlans: unknown; customScenarios: unknown },
  remote: { inputs: object; savedPlans: unknown; customScenarios: unknown }
): Difference[] {
  const flatten = (plan: typeof local): Fields => ({
    ...(plan.inputs as Fields),
    savedPlans: plan.savedPlans,
    customScenarios: plan.customScenarios,
  });
  return changedKeys(flatten(local), flatten(remote)).map((key) => ({
    key,
    label: PLAN_FIELD_LABELS[key] ?? humanize(key),
  }));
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
