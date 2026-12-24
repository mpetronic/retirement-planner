import { describe, it, expect } from 'vitest';
import type { ActualExpense } from '../shared/types/expenses';
import { describePlanDifferences } from '../shared/storage/sync/describeDifferences';
import { createBlankYearRecord, refreshYearTotals, stripCalculatedTotals } from './actualsRecord';

const expense = (amount: number, categoryName = 'Groceries'): ActualExpense =>
  ({ expenseId: `e${amount}`, date: '2026-12-01', amount, category: 'Living', name: categoryName, categoryName }) as ActualExpense;

const logged = (...expenses: ActualExpense[]) => refreshYearTotals({}, 2026, { expenses, confirmed: true });

describe('refreshYearTotals', () => {
  it('fills the totals and lists the fields it filled', () => {
    const record = logged(expense(100), expense(40, 'Prescription copay'))[2026];
    expect(record.loggedTotalSpending).toBe(140);
    expect(record.healthcareOOP).toBe(40);
    expect(record.calculatedFields).toContain('healthcareOOP');
    expect(record.calculatedFields).not.toContain('irmaaSurcharges');
  });

  it('returns the same object when nothing changed', () => {
    const tracking = logged(expense(100));
    expect(refreshYearTotals(tracking, 2026, { expenses: [expense(100)], confirmed: true })).toBe(tracking);
  });

  it('clears the totals only when the cloud confirms there are no expenses', () => {
    const tracking = logged(expense(100));
    expect(refreshYearTotals(tracking, 2026, { expenses: [], confirmed: false })).toBe(tracking);
    const cleared = refreshYearTotals(tracking, 2026, { expenses: [], confirmed: true })[2026];
    expect(cleared.loggedTotalSpending).toBeNull();
    expect(cleared.totalLivingExpenses).toBeNull();
    expect(cleared.calculatedFields).toBeUndefined();
  });

  it('keeps figures typed by hand for a year with no expenses', () => {
    const tracking = { 2025: { ...createBlankYearRecord(2025), totalLivingExpenses: 90000 } };
    expect(refreshYearTotals(tracking, 2025, { expenses: [], confirmed: true })).toBe(tracking);
  });
});

describe('stripCalculatedTotals', () => {
  it('ignores calculated totals, including a year that holds nothing else', () => {
    expect(stripCalculatedTotals(logged(expense(100)))).toEqual(stripCalculatedTotals(logged(expense(343))));
    expect(stripCalculatedTotals(logged(expense(100)))).toEqual({});
  });

  it('keeps a healthcare figure on a record saved before fields were listed', () => {
    const old = { 2026: { year: 2026, loggedTotalSpending: 100, totalLivingExpenses: 100, healthcareOOP: 500 } };
    expect(stripCalculatedTotals(old)).toEqual({ 2026: { year: 2026, healthcareOOP: 500 } });
  });
});

describe('Actuals differences shown in the conflict dialog', () => {
  const plan = (actualTracking: object) => ({ inputs: { actualTracking }, savedPlans: [], customScenarios: [] });

  it('lists nothing when only calculated totals differ', () => {
    expect(describePlanDifferences(plan(logged(expense(100))), plan(logged(expense(343))))).toEqual([]);
  });

  it('lists nothing for a healthcare figure that only the newer copy marks as calculated', () => {
    const newer = logged(expense(40, 'Prescription copay'));
    const older = { 2026: { ...newer[2026], calculatedFields: undefined } };
    expect(describePlanDifferences(plan(newer), plan(older))).toEqual([]);
    expect(describePlanDifferences(plan(older), plan(newer))).toEqual([]);
  });

  it('shows the year and both values of a typed figure', () => {
    const tracking = logged(expense(100));
    const typed = { 2026: { ...tracking[2026], magi: 120000 } };
    expect(describePlanDifferences(plan(typed), plan(tracking))).toEqual([
      { key: 'actualTracking.2026.magi', label: 'Actuals tracking, 2026: MAGI', local: '120,000', remote: 'not set' },
    ]);
  });
});
