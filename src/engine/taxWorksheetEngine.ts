// Year-end tax worksheet: computes one tax year's return from amounts the user entered, and solves for
// the largest additional Roth conversion that stays within a chosen bracket, IRMAA tier or custom limit.
import {
  DEFAULT_WIFE_BIRTH_YEAR,
  DEFAULT_YOUR_BIRTH_YEAR,
  type AppStateInputs,
  type TaxWorksheet,
  type TaxWorksheetCategoryId,
  type TaxWorksheetTargetBasis,
} from '../types';
import {
  getFederalRules,
  getFederalRulesBaseYear,
  getIrmaaTiersForYear,
  type FederalIndexing,
  type IRMAATier,
} from './federalTaxRules';
import {
  calculateFederalDeduction,
  countAgedFilers,
  getEffectiveSaltCap,
  getSeniorDeductionTerms,
} from './federalDeduction';
import {
  calculateFedTaxWithLTCG,
  calculateTaxableSS,
  getSocialSecurityTaxabilityBases,
  parseBirthYearAndMonth,
} from './simulationEngine';
import { calculatePensionExclusion, calculateStateAndLocalTax, resolveActiveJurisdiction } from './stateTaxRegistry';
import {
  CAPITAL_LOSS_ORDINARY_OFFSET_LIMIT,
  STATUTORY_IRMAA_LOOKBACK_YEARS,
  STATUTORY_MEDICARE_ELIGIBILITY_AGE,
  STATUTORY_NIIT_RATE,
  STATUTORY_NIIT_THRESHOLD_MFJ,
  STATUTORY_NIIT_THRESHOLD_SINGLE,
  STATUTORY_SS_PROVISIONAL_INCOME_BENEFIT_SHARE,
} from './taxRates';

const MONTHS_PER_YEAR = 12;
/** The solver stops once the conversion amount is known to within this many dollars. */
const SOLVER_PRECISION_DOLLARS = 0.01;
/** First upper bound tried by the solver; doubled until it exceeds the target. */
const SOLVER_INITIAL_UPPER_BOUND = 100000;

export const DEFAULT_TARGET_ID = 'irmaa_1';
export const CUSTOM_TARGET_ID = 'custom';

export type TaxWorksheetTotals = Record<TaxWorksheetCategoryId, number>;

const CATEGORY_IDS: TaxWorksheetCategoryId[] = [
  'wages', 'pension', 'socialSecurity', 'iraWithdrawals', 'rothConversions',
  'taxableInterest', 'treasuryInterest', 'taxExemptInterest', 'ordinaryDividends', 'qualifiedDividends',
  'shortTermGains', 'shortTermLosses', 'shortTermLossCarryover',
  'longTermGains', 'longTermLosses', 'capitalLossCarryover', 'otherIncome',
  'hsaContributions', 'iraContributions', 'qcds',
  'propertyTaxes', 'mortgageInterest', 'charitableGifts',
  'federalWithholding', 'federalEstimated', 'stateWithholding', 'stateEstimated',
];

export function createTaxWorksheet(taxYear: number): TaxWorksheet {
  return {
    taxYear,
    rows: {},
    safetyBuffer: null,
    selectedTargetId: DEFAULT_TARGET_ID,
    customTargetAmount: null,
    customTargetBasis: 'magi',
  };
}

/** Actual plus expected amounts of every row, by category. */
export function sumTaxWorksheet(worksheet: TaxWorksheet): TaxWorksheetTotals {
  const totals = {} as TaxWorksheetTotals;
  for (const id of CATEGORY_IDS) {
    totals[id] = (worksheet.rows[id] ?? []).reduce((sum, row) => sum + (row.actual ?? 0) + (row.expected ?? 0), 0);
  }
  return totals;
}

/**
 * The worksheet reduced to what affects the results: one unnamed amount per category. Two worksheets
 * that differ only in source names or in how an amount is split reduce to the same value.
 */
export function toCalculationWorksheet(worksheet: TaxWorksheet): TaxWorksheet {
  const totals = sumTaxWorksheet(worksheet);
  const rows: TaxWorksheet['rows'] = {};
  for (const id of CATEGORY_IDS) {
    if (totals[id] !== 0) rows[id] = [{ id, name: '', actual: totals[id], expected: null }];
  }
  return { ...worksheet, rows };
}

/** The parts of the plan the worksheet reads. */
export type TaxWorksheetPlanInputs = Pick<AppStateInputs, 'isSingleFiler' | 'you' | 'wife' | 'jurisdiction'>;

/** Facts about the household and jurisdiction that come from the plan, not the worksheet. */
export interface TaxWorksheetContext {
  taxYear: number;
  /** Year of the published federal figures in use. Earlier than taxYear when none are published yet. */
  rulesYear: number;
  federal: FederalIndexing;
  /** Year whose Medicare premiums this year's income sets (tax year plus the IRMAA lookback). */
  irmaaYear: number;
  /** Year of the published IRMAA table in use. Earlier than irmaaYear when none is published yet. */
  irmaaTableYear: number;
  /** True when no IRMAA table is published for irmaaYear, so the thresholds are an earlier year's. */
  irmaaIsEstimate: boolean;
  /** IRMAA tiers in use for the filing status, with any of your own limits applied when estimating. */
  irmaaTiers: IRMAATier[];
  /** The same tiers exactly as published, before any of your own limits. */
  irmaaPublishedTiers: IRMAATier[];
  isSingle: boolean;
  /** Ages reached by the end of the tax year. */
  yourAge: number;
  wifeAge: number;
  stateCode: string;
  localTaxRate: number;
}

/** Your own limits, applied over the published tiers. Ignores a tier with no usable amount. */
function applyIrmaaLimitOverrides(tiers: IRMAATier[], overrides: Record<number, number> | undefined): IRMAATier[] {
  if (!overrides) return tiers;
  return tiers.map((tier) => {
    const limit = overrides[tier.tierNumber];
    return Number.isFinite(limit) && limit > 0 && Number.isFinite(tier.limit) ? { ...tier, limit } : tier;
  });
}

export function buildTaxWorksheetContext(
  inputs: TaxWorksheetPlanInputs,
  taxYear: number,
  irmaaLimitOverrides?: Record<number, number>
): TaxWorksheetContext {
  const { state, effectiveLocalRate } = resolveActiveJurisdiction(inputs.jurisdiction, taxYear);
  const isSingle = !!inputs.isSingleFiler;
  const irmaaYear = taxYear + STATUTORY_IRMAA_LOOKBACK_YEARS;
  const irmaa = getIrmaaTiersForYear(irmaaYear);
  const irmaaPublishedTiers = isSingle ? irmaa.tiers.single : irmaa.tiers.mfj;
  return {
    taxYear,
    rulesYear: getFederalRulesBaseYear(taxYear),
    // Published figures are used as they are, never inflated to an estimate
    federal: { rules: getFederalRules(taxYear), indexFactor: 1 },
    irmaaYear,
    irmaaTableYear: irmaa.tableYear,
    irmaaIsEstimate: irmaa.isEstimate,
    // Your own limits count only while the published table is for an earlier year
    irmaaTiers: irmaa.isEstimate
      ? applyIrmaaLimitOverrides(irmaaPublishedTiers, irmaaLimitOverrides)
      : irmaaPublishedTiers,
    irmaaPublishedTiers,
    isSingle,
    yourAge: taxYear - parseBirthYearAndMonth(inputs.you?.birthDate, DEFAULT_YOUR_BIRTH_YEAR).year,
    wifeAge: taxYear - parseBirthYearAndMonth(inputs.wife?.birthDate, DEFAULT_WIFE_BIRTH_YEAR).year,
    stateCode: state,
    localTaxRate: effectiveLocalRate,
  };
}

/** Capital results for the year. Losses and carryovers may be entered with either sign. */
export interface CapitalGainsInput {
  shortTermGains: number;
  shortTermLosses: number;
  shortTermLossCarryover: number;
  longTermGains: number;
  longTermLosses: number;
  longTermLossCarryover: number;
}

export interface CapitalGainsNetting {
  /** Short-term gains less short-term losses and carryover. Negative is a loss. */
  shortTermNet: number;
  longTermNet: number;
  /** Loss on one side used against the gain on the other. */
  crossOffset: number;
  /** Net short-term gain, taxed as ordinary income. */
  ordinaryGain: number;
  /** Net long-term gain, taxed at capital gains rates. */
  preferentialGain: number;
  /** Short-term and long-term loss left after all gains are offset. */
  shortTermLoss: number;
  longTermLoss: number;
  /** Net loss deducted against ordinary income this year. */
  lossDeduction: number;
}

/** Schedule D netting: each term against itself first, then a remaining loss against the other term. */
export function netCapitalGains(input: CapitalGainsInput): CapitalGainsNetting {
  const shortTermNet =
    input.shortTermGains - Math.abs(input.shortTermLosses) - Math.abs(input.shortTermLossCarryover);
  const longTermNet =
    input.longTermGains - Math.abs(input.longTermLosses) - Math.abs(input.longTermLossCarryover);

  const shortGain = Math.max(0, shortTermNet);
  const longGain = Math.max(0, longTermNet);
  const shortLossBefore = Math.max(0, -shortTermNet);
  const longLossBefore = Math.max(0, -longTermNet);
  const shortLossUsed = Math.min(shortLossBefore, longGain);
  const longLossUsed = Math.min(longLossBefore, shortGain);

  const shortTermLoss = shortLossBefore - shortLossUsed;
  const longTermLoss = longLossBefore - longLossUsed;
  return {
    shortTermNet,
    longTermNet,
    crossOffset: shortLossUsed + longLossUsed,
    ordinaryGain: shortGain - longLossUsed,
    preferentialGain: longGain - shortLossUsed,
    shortTermLoss,
    longTermLoss,
    lossDeduction: Math.min(shortTermLoss + longTermLoss, CAPITAL_LOSS_ORDINARY_OFFSET_LIMIT),
  };
}

/**
 * What carries to next year, by term. As on the IRS Capital Loss Carryover Worksheet, only the part of
 * the deduction that had income to offset counts as used, and it comes out of short-term loss first.
 */
export function carryCapitalLosses(netting: CapitalGainsNetting, incomeAfterDeductions: number) {
  const lossUsed = Math.min(
    netting.lossDeduction,
    Math.max(0, incomeAfterDeductions + netting.lossDeduction)
  );
  return {
    lossUsed,
    shortTermCarryforward: Math.max(0, netting.shortTermLoss - lossUsed),
    longTermCarryforward: netting.longTermLoss - Math.max(0, lossUsed - netting.shortTermLoss),
  };
}

export interface TaxReturnResult {
  /** Additional Roth conversion included in this result, beyond conversions already made. */
  conversion: number;
  grossSocialSecurity: number;
  taxableSocialSecurity: number;
  /** Other income plus half the Social Security benefit, which sets how much of the benefit is taxable. */
  provisionalIncome: number;
  /** Provisional income where benefits start to be taxable. */
  ssBaseAmount: number;
  /** Provisional income where up to 85% of benefits becomes taxable. */
  ssAdditionalAmount: number;
  agi: number;
  /** MAGI for IRMAA: AGI plus tax-exempt interest. */
  magi: number;
  /** IRA withdrawals less the QCD portion. */
  taxableIraWithdrawals: number;
  qcdExcluded: number;
  /** Most QCDs allowed per person in the year. */
  qcdLimitPerPerson: number;
  /** Filers age 65 or older at year end. */
  agedFilerCount: number;
  /** Standard deduction before age additions. */
  standardBase: number;
  standardAgedAddition: number;
  /** Senior deduction before its phase-out. Zero outside the years it applies. */
  seniorDeductionGross: number;
  /** MAGI where the senior deduction starts to phase out. */
  seniorPhaseoutThreshold: number;
  nonQualifiedDividends: number;
  qualifiedDividends: number;
  /** Net short-term and long-term gain after netting, zero when netting produced a loss. */
  netCapitalGain: number;
  /** Net capital loss deducted against ordinary income. */
  capitalLossDeduction: number;
  /** How short-term and long-term results were netted. */
  capitalNetting: CapitalGainsNetting;
  /** Part of the deduction that counts as used; less than the deduction when there was no income for it. */
  capitalLossUsed: number;
  shortTermLossCarryforward: number;
  longTermLossCarryforward: number;
  /** HSA and deductible IRA contributions subtracted from income. */
  adjustments: number;
  deduction: number;
  usesItemized: boolean;
  standardDeduction: number;
  itemizedDeduction: number;
  seniorDeduction: number;
  /** State income tax plus property tax, limited by the SALT cap. */
  saltDeduction: number;
  saltCap: number;
  /** The standard or itemized amount that applies, before the senior deduction. */
  baseDeduction: number;
  taxableIncome: number;
  /** Part of taxable income taxed at ordinary rates. */
  ordinaryTaxableIncome: number;
  /** Qualified dividends and long-term gains within taxable income. */
  preferentialTaxableIncome: number;
  capitalLossCarryforward: number;
  federalOrdinaryTax: number;
  capitalGainsTax: number;
  niitTax: number;
  /** Investment income the net investment income tax can apply to. */
  netInvestmentIncome: number;
  niitThreshold: number;
  federalTax: number;
  stateTax: number;
  localTax: number;
  totalIncomeTax: number;
  /** Surcharge tier this MAGI triggers two years later. 0 means no surcharge. */
  irmaaTier: number;
  /** Highest MAGI in this tier. Infinity for the top tier. */
  irmaaTierLimit: number;
  /** Monthly Part B plus Part D surcharge per person at that tier. */
  irmaaMonthlySurcharge: number;
  /** People who will be on Medicare when the surcharge applies. */
  irmaaPeopleOnMedicare: number;
  /** Annual IRMAA surcharge for everyone on Medicare two years later, at current surcharge amounts. */
  irmaaSurcharge: number;
  federalPayments: number;
  statePayments: number;
  /** Positive is still owed, negative is a refund. */
  federalBalanceDue: number;
  stateBalanceDue: number;
}

function findIrmaaTier(magi: number, tiers: IRMAATier[]): IRMAATier {
  return tiers.find((tier) => magi <= tier.limit) ?? tiers[tiers.length - 1];
}

function countOnMedicareAfterLookback(context: TaxWorksheetContext): number {
  const ages = context.isSingle ? [context.yourAge] : [context.yourAge, context.wifeAge];
  return ages.filter((age) => age + STATUTORY_IRMAA_LOOKBACK_YEARS >= STATUTORY_MEDICARE_ELIGIBILITY_AGE).length;
}

export function computeTaxReturn(
  context: TaxWorksheetContext,
  totals: TaxWorksheetTotals,
  conversion: number = 0
): TaxReturnResult {
  const { taxYear, federal, isSingle, yourAge, wifeAge, stateCode, localTaxRate } = context;
  const filerCount = isSingle ? 1 : 2;

  const gains = netCapitalGains({
    shortTermGains: totals.shortTermGains,
    shortTermLosses: totals.shortTermLosses,
    shortTermLossCarryover: totals.shortTermLossCarryover,
    longTermGains: totals.longTermGains,
    longTermLosses: totals.longTermLosses,
    longTermLossCarryover: totals.capitalLossCarryover,
  });
  const qualifiedDividends = Math.min(totals.qualifiedDividends, totals.ordinaryDividends);
  const nonQualifiedDividends = totals.ordinaryDividends - qualifiedDividends;
  const qcd = Math.min(totals.qcds, totals.iraWithdrawals, federal.rules.qcdAnnualLimit * filerCount);
  const taxableIraWithdrawals = totals.iraWithdrawals - qcd;

  const ordinaryIncome =
    totals.wages +
    totals.pension +
    taxableIraWithdrawals +
    totals.rothConversions +
    conversion +
    totals.taxableInterest +
    totals.treasuryInterest +
    nonQualifiedDividends +
    gains.ordinaryGain +
    totals.otherIncome -
    gains.lossDeduction -
    totals.hsaContributions -
    totals.iraContributions;
  const preferentialIncome = qualifiedDividends + gains.preferentialGain;

  const otherIncomeForSocialSecurity = ordinaryIncome + preferentialIncome + totals.taxExemptInterest;
  const taxableSocialSecurity = calculateTaxableSS(totals.socialSecurity, otherIncomeForSocialSecurity, isSingle);
  const provisionalIncome =
    otherIncomeForSocialSecurity + totals.socialSecurity * STATUTORY_SS_PROVISIONAL_INCOME_BENEFIT_SHARE;
  const { baseAmount: ssBaseAmount, additionalAmount: ssAdditionalAmount } = getSocialSecurityTaxabilityBases(isSingle);
  const agi = ordinaryIncome + preferentialIncome + taxableSocialSecurity;
  const magi = agi + totals.taxExemptInterest;

  const agedFilerCount = countAgedFilers(isSingle, isSingle, yourAge, wifeAge, false);
  // The worksheet does not record who received what, so per-person state exclusions split evenly
  const exclusionPeople = (isSingle ? [yourAge] : [yourAge, wifeAge]).map((age) => ({
    age,
    isAlive: true,
    socialSecurityBenefit: totals.socialSecurity / filerCount,
    eligibleDistributions: (taxableIraWithdrawals + totals.pension) / filerCount,
  }));

  const netCapitalGain = gains.ordinaryGain + gains.preferentialGain;
  // US Treasury interest is exempt from state income tax
  const stateAGI = agi - totals.treasuryInterest;
  const state = calculateStateAndLocalTax(
    stateCode,
    {
      fedAGI: stateAGI,
      taxableSS: taxableSocialSecurity,
      isSingle,
      cpiFactor: 1,
      taxYear,
      agedFilerCount,
      pensionExclusion: calculatePensionExclusion(stateCode, exclusionPeople, 1),
      ordinaryIncome: Math.max(0, stateAGI - preferentialIncome),
      capitalGains: netCapitalGain,
      retirementDistributions: taxableIraWithdrawals + totals.pension + totals.rothConversions + conversion,
      yourAge,
      wifeAge,
    },
    localTaxRate
  );

  const { totalDeduction, usesItemized, standardDeduction, itemizedDeduction, seniorDeduction } = calculateFederalDeduction({
    year: taxYear,
    isSingle,
    federal,
    agedFilerCount,
    fedAGI: agi,
    stateIncomeTax: state.totalTax,
    propertyTax: totals.propertyTaxes,
    nonQcdTithe: totals.charitableGifts,
    mortgageInterest: totals.mortgageInterest,
  });

  const saltCap = getEffectiveSaltCap(taxYear, agi);
  const saltDeduction = Math.min(saltCap, state.totalTax + totals.propertyTaxes);
  const baseDeduction = totalDeduction - seniorDeduction;

  const taxableIncome = Math.max(0, agi - totalDeduction);
  const carried = carryCapitalLosses(gains, agi - totalDeduction);
  const preferentialTaxableIncome = Math.min(preferentialIncome, taxableIncome);
  const ordinaryTaxableIncome = taxableIncome - preferentialTaxableIncome;
  const { ordinaryTax, ltcgTax } = calculateFedTaxWithLTCG(
    ordinaryTaxableIncome,
    preferentialTaxableIncome,
    isSingle,
    federal
  );

  const netInvestmentIncome = Math.max(
    0,
    totals.taxableInterest + totals.treasuryInterest + totals.ordinaryDividends + netCapitalGain - gains.lossDeduction
  );
  const niitThreshold = isSingle ? STATUTORY_NIIT_THRESHOLD_SINGLE : STATUTORY_NIIT_THRESHOLD_MFJ;
  const niitTax = Math.min(netInvestmentIncome, Math.max(0, agi - niitThreshold)) * STATUTORY_NIIT_RATE;
  const federalTax = ordinaryTax + ltcgTax + niitTax;

  const tier = findIrmaaTier(magi, context.irmaaTiers);
  const irmaaMonthlySurcharge = tier.partBSurcharge + tier.partDSurcharge;
  const irmaaPeopleOnMedicare = countOnMedicareAfterLookback(context);
  const status = isSingle ? 'single' : 'mfj';
  const standardBase = federal.rules.standardDeduction[status] * federal.indexFactor;
  const standardAgedAddition =
    agedFilerCount * federal.rules.additionalStandardDeductionAged[status] * federal.indexFactor;
  const seniorTerms = getSeniorDeductionTerms(taxYear, isSingle, agedFilerCount);
  const irmaaSurcharge = irmaaMonthlySurcharge * MONTHS_PER_YEAR * irmaaPeopleOnMedicare;

  const federalPayments = totals.federalWithholding + totals.federalEstimated;
  const statePayments = totals.stateWithholding + totals.stateEstimated;

  return {
    conversion,
    grossSocialSecurity: totals.socialSecurity,
    taxableSocialSecurity,
    provisionalIncome,
    ssBaseAmount,
    ssAdditionalAmount,
    agi,
    magi,
    taxableIraWithdrawals,
    qcdLimitPerPerson: federal.rules.qcdAnnualLimit,
    agedFilerCount,
    standardBase,
    standardAgedAddition,
    seniorDeductionGross: seniorTerms.gross,
    seniorPhaseoutThreshold: seniorTerms.phaseoutThreshold,
    qcdExcluded: qcd,
    nonQualifiedDividends,
    qualifiedDividends,
    netCapitalGain,
    capitalLossDeduction: gains.lossDeduction,
    adjustments: totals.hsaContributions + totals.iraContributions,
    deduction: totalDeduction,
    usesItemized,
    standardDeduction,
    itemizedDeduction,
    seniorDeduction,
    saltDeduction,
    saltCap,
    baseDeduction,
    taxableIncome,
    ordinaryTaxableIncome,
    preferentialTaxableIncome,
    capitalLossCarryforward: carried.shortTermCarryforward + carried.longTermCarryforward,
    capitalNetting: gains,
    capitalLossUsed: carried.lossUsed,
    shortTermLossCarryforward: carried.shortTermCarryforward,
    longTermLossCarryforward: carried.longTermCarryforward,
    federalOrdinaryTax: ordinaryTax,
    capitalGainsTax: ltcgTax,
    niitTax,
    netInvestmentIncome,
    niitThreshold,
    federalTax,
    stateTax: state.stateTax,
    localTax: state.localTax,
    totalIncomeTax: federalTax + state.totalTax,
    irmaaTier: tier.tierNumber,
    irmaaTierLimit: tier.limit,
    irmaaMonthlySurcharge,
    irmaaPeopleOnMedicare,
    irmaaSurcharge,
    federalPayments,
    statePayments,
    federalBalanceDue: federalTax - federalPayments,
    stateBalanceDue: state.totalTax - statePayments,
  };
}

export type ConversionLimitBasis = TaxWorksheetTargetBasis | 'ordinaryTaxableIncome';

export interface ConversionTarget {
  id: string;
  kind: 'bracket' | 'irmaa' | 'custom';
  label: string;
  /** Highest value of the measured amount that still meets the target. */
  limit: number;
  basis: ConversionLimitBasis;
}

/** Top of each federal bracket, staying below each IRMAA tier, and the custom limit when one is set. */
export function getConversionTargets(context: TaxWorksheetContext, worksheet: TaxWorksheet): ConversionTarget[] {
  const status = context.isSingle ? 'single' : 'mfj';
  const { rules } = context.federal;

  const brackets: ConversionTarget[] = rules.brackets[status]
    .filter((b) => Number.isFinite(b.limit))
    .map((b) => {
      const percent = Math.round(b.rate * 100);
      return {
        id: `bracket_${percent}`,
        kind: 'bracket',
        label: `Top of ${percent}% bracket`,
        limit: b.limit,
        basis: 'ordinaryTaxableIncome',
      };
    });

  const irmaa: ConversionTarget[] = context.irmaaTiers
    .filter((t) => Number.isFinite(t.limit))
    .map((t) => ({
      id: `irmaa_${t.tierNumber + 1}`,
      kind: 'irmaa',
      label: `Stay below IRMAA Tier ${t.tierNumber + 1}`,
      limit: t.limit,
      basis: 'magi',
    }));

  const custom: ConversionTarget[] = worksheet.customTargetAmount
    ? [{
        id: CUSTOM_TARGET_ID,
        kind: 'custom',
        label: 'Custom limit',
        limit: worksheet.customTargetAmount,
        basis: worksheet.customTargetBasis,
      }]
    : [];

  return [...brackets, ...irmaa, ...custom];
}

export interface ConversionOption {
  target: ConversionTarget;
  /** Largest additional conversion, in whole dollars, that stays within the limit less the buffer. */
  room: number;
  /** True when income already exceeds the limit with no further conversion. */
  isOverLimit: boolean;
  /** The return with the conversion included. */
  result: TaxReturnResult;
  extraIncomeTax: number;
  extraIrmaaSurcharge: number;
}

export function solveConversionOption(
  context: TaxWorksheetContext,
  totals: TaxWorksheetTotals,
  target: ConversionTarget,
  safetyBuffer: number
): ConversionOption {
  const baseline = computeTaxReturn(context, totals);
  const ceiling = target.limit - Math.max(0, safetyBuffer);
  const fits = (conversion: number) => computeTaxReturn(context, totals, conversion)[target.basis] <= ceiling;

  let room = 0;
  if (fits(0)) {
    let low = 0;
    let high = SOLVER_INITIAL_UPPER_BOUND;
    while (fits(high)) {
      low = high;
      high *= 2;
    }
    while (high - low > SOLVER_PRECISION_DOLLARS) {
      const mid = (low + high) / 2;
      if (fits(mid)) low = mid;
      else high = mid;
    }
    // The tolerance keeps an exact whole-dollar answer from rounding down to the dollar below
    room = Math.floor(low + SOLVER_PRECISION_DOLLARS);
  }

  const result = computeTaxReturn(context, totals, room);
  return {
    target,
    room,
    isOverLimit: baseline[target.basis] > target.limit,
    result,
    extraIncomeTax: result.totalIncomeTax - baseline.totalIncomeTax,
    extraIrmaaSurcharge: result.irmaaSurcharge - baseline.irmaaSurcharge,
  };
}

export interface TaxWorksheetEvaluation {
  context: TaxWorksheetContext;
  totals: TaxWorksheetTotals;
  /** The return with no further conversion. */
  baseline: TaxReturnResult;
  options: ConversionOption[];
  selected: ConversionOption;
}

export function evaluateTaxWorksheet(inputs: TaxWorksheetPlanInputs, worksheet: TaxWorksheet): TaxWorksheetEvaluation {
  const context = buildTaxWorksheetContext(inputs, worksheet.taxYear, worksheet.irmaaLimitOverrides);
  const totals = sumTaxWorksheet(worksheet);
  const buffer = worksheet.safetyBuffer ?? 0;
  const options = getConversionTargets(context, worksheet).map((target) =>
    solveConversionOption(context, totals, target, buffer)
  );
  const selected =
    options.find((o) => o.target.id === worksheet.selectedTargetId) ??
    options.find((o) => o.target.id === DEFAULT_TARGET_ID) ??
    options[0];

  return { context, totals, baseline: computeTaxReturn(context, totals), options, selected };
}
