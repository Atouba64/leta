/**
 * Economic constants used by the profitability calculator.
 * Every value cites its source; update yearly (see docs/research/sources-commercial.md).
 */
export const ECONOMICS = {
  /** IRS standard business mileage rate (USD per mile). Used as a proxy for true vehicle cost. */
  irsMileageRate: 0.725,
  irsMileageRateYear: 2026,
  irsMileageSource: 'https://www.irs.gov/newsroom/irs-sets-2026-business-standard-mileage-rate-at-725-cents-per-mile-up-25-cents',
  /** Social Security wage base (SE tax applies to net earnings up to this amount). */
  ssWageBase: 184500,
  /** Self-employment tax (Social Security 12.4% + Medicare 2.9%). */
  seTaxRate: 0.153,
  /** Default share of net profit to set aside for taxes (SE tax + estimated income tax). */
  defaultTaxSetAside: 0.25,
  /** Default target effective hourly rate (after expenses and tax set-aside). */
  defaultTargetHourly: 35,
};
