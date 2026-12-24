/** The figures of a year's actuals record that come from the logged expenses. */
import type { ActualTrackingState, CalculatedActualsField, YearActualsRecord } from '../types';
import type { ActualExpense } from '../shared/types/expenses';
import { excludeReimbursable } from '../shared/utils/reimbursableExpense';
import { stableStringify } from '../shared/storage/sync/syncState';
import { summarizeLoggedSpending } from './budgetTracker';

/** Filled for every year with logged expenses. The healthcare fields are filled only when logged. */
const ALWAYS_CALCULATED: CalculatedActualsField[] = ['loggedTotalSpending', 'totalLivingExpenses', 'categoryExpenses'];

export interface YearExpenses {
  expenses: ActualExpense[];
  /** True when the cloud answered, so that an empty list means there are no expenses. */
  confirmed: boolean;
}

export function createBlankYearRecord(year: number): YearActualsRecord {
  return {
    year,
    equityReturnRate: null,
    fixedIncomeReturnRate: null,
    cpiInflationRate: null,
    healthcareInflationRate: null,
    totalLivingExpenses: null,
    categoryExpenses: {},
    healthcareOOP: null,
    irmaaSurcharges: null,
    preMedicareHealthcareCost: null,
    medicareBasePremiums: null,
    earnedSalaryYou: null,
    earnedSalaryWife: null,
    charitableTithe: null,
    magi: null,
    totalIncomeTax: null,
    endYourPreTaxIRA: null,
    endYourRothIRA: null,
    endYourTaxableBrokerage: null,
    endYourTaxableBasis: null,
    endYourCash: null,
    endWifePreTaxIRA: null,
    endWifeRothIRA: null,
    endWifeTaxableBrokerage: null,
    endWifeTaxableBasis: null,
    endWifeCash: null,
  };
}

/** Fold the full year of logged expenses (never a month-filtered list) into the year's record. */
export function buildRecordFromLogged(record: YearActualsRecord, expenses: ActualExpense[]): YearActualsRecord {
  const s = summarizeLoggedSpending(expenses);
  const healthcare: [CalculatedActualsField, number][] = [
    ['healthcareOOP', s.healthcareOOP],
    ['preMedicareHealthcareCost', s.premiums],
    ['irmaaSurcharges', s.irmaa],
  ];
  const logged = healthcare.filter(([, amount]) => amount > 0);
  return {
    ...record,
    loggedTotalSpending: Math.round(s.total),
    totalLivingExpenses: Math.round(s.living),
    categoryExpenses: s.livingByCategory,
    ...Object.fromEntries(logged.map(([field, amount]) => [field, Math.round(amount)])),
    calculatedFields: [...ALWAYS_CALCULATED, ...logged.map(([field]) => field)],
  };
}

/**
 * A record saved before the fields were listed counts only those always calculated. Its healthcare
 * figures may have been typed by hand.
 */
function calculatedFieldsOf(record: YearActualsRecord): CalculatedActualsField[] {
  if (record.calculatedFields) return record.calculatedFields;
  return record.loggedTotalSpending == null ? [] : ALWAYS_CALCULATED;
}

/** Remove the calculated figures of a year that no longer has any expenses. */
function clearCalculatedFields(record: YearActualsRecord): YearActualsRecord {
  const calculated = calculatedFieldsOf(record);
  if (calculated.length === 0) return record;
  const cleared = Object.fromEntries(
    calculated.map((field) => [field, field === 'categoryExpenses' ? {} : null])
  ) as Partial<YearActualsRecord>;
  return { ...record, ...cleared, calculatedFields: undefined };
}

/** The tracking state brought up to date for one year. The same object is returned if nothing changed. */
export function refreshYearTotals(
  tracking: ActualTrackingState,
  year: number,
  { expenses, confirmed }: YearExpenses
): ActualTrackingState {
  const current = tracking[year];
  const spending = excludeReimbursable(expenses);
  let next: YearActualsRecord;
  if (spending.length > 0) {
    next = buildRecordFromLogged(current ?? createBlankYearRecord(year), spending);
  } else if (confirmed && current) {
    next = clearCalculatedFields(current);
  } else {
    return tracking;
  }
  return stableStringify(next) === stableStringify(current) ? tracking : { ...tracking, [year]: next };
}

const isEmpty = (value: unknown) =>
  value === null || value === undefined || (typeof value === 'object' && Object.keys(value).length === 0);

/**
 * The tracking state as entered by hand, for comparing two copies of a plan. Calculated figures and
 * empty fields are left out, as are years that hold nothing else.
 *
 * A field that the other copy lists as calculated is left out too. A copy saved before the fields were
 * listed would otherwise seem to hold healthcare figures that the newer copy does not.
 */
export function stripCalculatedTotals(
  tracking: ActualTrackingState | undefined,
  other?: ActualTrackingState
): Record<string, Record<string, unknown>> {
  const stripped: Record<string, Record<string, unknown>> = {};
  for (const [year, record] of Object.entries(tracking ?? {})) {
    const otherRecord = other?.[Number(year)];
    const calculated: string[] = [
      ...calculatedFieldsOf(record),
      ...(otherRecord ? calculatedFieldsOf(otherRecord) : []),
    ];
    const typed = Object.entries(record).filter(
      ([field, value]) => field !== 'calculatedFields' && !calculated.includes(field) && !isEmpty(value)
    );
    if (calculated.length > 0 && typed.every(([field]) => field === 'year')) continue;
    stripped[year] = Object.fromEntries(typed);
  }
  return stripped;
}
