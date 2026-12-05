/**
 * Paste-a-Ticket profitability calculator.
 *
 * A technician brings a work order they already have access to (from any platform),
 * and we compute what it actually pays after platform fees, driving, expenses and taxes.
 * Runs entirely in the browser — the pasted ticket never has to leave the device.
 */
import { ECONOMICS } from './constants.js';

const round2 = (n) => Math.round(n * 100) / 100;
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export const CALCULATOR_DEFAULTS = {
  payType: 'fixed', // 'fixed' | 'hourly' | 'blended'
  amount: 0,
  blended: { baseAmount: 0, baseHours: 0, hourlyAfter: 0 },
  estHours: 2,
  maxHours: null,
  travelMilesOneWay: 15,
  travelMinutesOneWay: 25,
  roundTrip: true,
  mileageRate: ECONOMICS.irsMileageRate,
  platformFeePct: 0,
  platformFeeFixed: 0,
  expenses: { parking: 0, tolls: 0, parts: 0, tools: 0, other: 0 },
  taxRatePct: ECONOMICS.defaultTaxSetAside * 100,
  targetHourly: ECONOMICS.defaultTargetHourly,
};

/** Gross pay for the expected hours. */
export function grossPay(input) {
  const hours = Math.max(0, num(input.estHours));
  switch (input.payType) {
    case 'hourly': {
      const billable = input.maxHours ? Math.min(hours, num(input.maxHours, hours)) : hours;
      return Math.max(0, num(input.amount)) * billable;
    }
    case 'blended': {
      const b = input.blended || {};
      const extra = Math.max(0, hours - num(b.baseHours));
      const cappedExtra = input.maxHours ? Math.min(extra, Math.max(0, num(input.maxHours) - num(b.baseHours))) : extra;
      return Math.max(0, num(b.baseAmount)) + cappedExtra * Math.max(0, num(b.hourlyAfter));
    }
    case 'fixed':
    default:
      return Math.max(0, num(input.amount));
  }
}

/**
 * @returns {{
 *   gross:number, platformFee:number, vehicleCost:number, otherExpenses:number,
 *   netBeforeTax:number, taxSetAside:number, netAfterTax:number,
 *   hours:{onsite:number, travel:number, total:number}, miles:number,
 *   effectiveHourly:number|null, effectiveHourlyBeforeTax:number|null,
 *   verdict:'take'|'negotiate'|'pass', verdictReason:string,
 *   counterOffer:{gross:number, hourly:number|null}, breakEvenGross:number, warnings:string[]
 * }}
 */
export function calculateProfit(rawInput = {}) {
  const input = {
    ...CALCULATOR_DEFAULTS,
    ...rawInput,
    blended: { ...CALCULATOR_DEFAULTS.blended, ...(rawInput.blended || {}) },
    expenses: { ...CALCULATOR_DEFAULTS.expenses, ...(rawInput.expenses || {}) },
  };
  const warnings = [];

  const feePct = clamp(num(input.platformFeePct), 0, 100) / 100;
  const feeFixed = Math.max(0, num(input.platformFeeFixed));
  const taxRate = clamp(num(input.taxRatePct), 0, 80) / 100;
  const legs = input.roundTrip ? 2 : 1;
  const miles = Math.max(0, num(input.travelMilesOneWay)) * legs;
  const travelHours = (Math.max(0, num(input.travelMinutesOneWay)) * legs) / 60;
  const onsiteHours = Math.max(0, num(input.estHours));
  const totalHours = onsiteHours + travelHours;

  const gross = grossPay(input);
  const platformFee = gross * feePct + (gross > 0 ? feeFixed : 0);
  const vehicleCost = miles * Math.max(0, num(input.mileageRate, ECONOMICS.irsMileageRate));
  const otherExpenses = Object.values(input.expenses).reduce((sum, v) => sum + Math.max(0, num(v)), 0);
  const fixedCosts = vehicleCost + otherExpenses + (gross > 0 ? feeFixed : 0);

  const netBeforeTax = gross - platformFee - vehicleCost - otherExpenses;
  const taxSetAside = Math.max(0, netBeforeTax) * taxRate;
  const netAfterTax = netBeforeTax - taxSetAside;

  const effectiveHourly = totalHours > 0 ? netAfterTax / totalHours : null;
  const effectiveHourlyBeforeTax = totalHours > 0 ? netBeforeTax / totalHours : null;

  const target = Math.max(0, num(input.targetHourly, ECONOMICS.defaultTargetHourly));
  // Gross needed so that net-after-tax == target × total hours.
  const neededNetBeforeTax = taxRate < 1 ? (target * totalHours) / (1 - taxRate) : Infinity;
  const counterGross = feePct < 1 ? (neededNetBeforeTax + fixedCosts) / (1 - feePct) : Infinity;
  const breakEvenGross = feePct < 1 ? fixedCosts / (1 - feePct) : Infinity;
  const roundUp5 = (n) => (Number.isFinite(n) ? Math.ceil(n / 5) * 5 : n);

  let verdict;
  let verdictReason;
  if (gross <= 0) {
    verdict = 'pass';
    verdictReason = 'Enter the pay to evaluate this ticket.';
  } else if (netAfterTax <= 0) {
    verdict = 'pass';
    verdictReason = 'This ticket loses money after fees, driving and expenses.';
  } else if (effectiveHourly != null && effectiveHourly >= target) {
    verdict = 'take';
    verdictReason = `Clears your $${target}/hr target after fees, driving and taxes.`;
  } else if (effectiveHourly != null && effectiveHourly >= target * 0.75) {
    verdict = 'negotiate';
    verdictReason = `Close — ask for about $${roundUp5(counterGross)} to hit $${target}/hr.`;
  } else {
    verdict = 'pass';
    verdictReason = `Well under your $${target}/hr target once travel time is counted.`;
  }

  if (onsiteHours === 0) warnings.push('Add an estimated onsite time — effective hourly is meaningless without it.');
  if (input.payType === 'fixed' && onsiteHours > 4) warnings.push('Fixed-price ticket with a long estimate: confirm scope so overruns are not unpaid.');
  if (miles > 150) warnings.push('Long drive — check whether the ticket pays travel or mileage separately.');
  if (feePct === 0) warnings.push('Platform fee is 0% — double-check the platform\'s provider fee.');

  const counterHourly = input.payType === 'hourly' && onsiteHours > 0 && Number.isFinite(counterGross)
    ? Math.ceil((counterGross / Math.min(onsiteHours, num(input.maxHours, onsiteHours) || onsiteHours)) * 100) / 100
    : null;

  return {
    gross: round2(gross),
    platformFee: round2(platformFee),
    vehicleCost: round2(vehicleCost),
    otherExpenses: round2(otherExpenses),
    netBeforeTax: round2(netBeforeTax),
    taxSetAside: round2(taxSetAside),
    netAfterTax: round2(netAfterTax),
    hours: { onsite: round2(onsiteHours), travel: round2(travelHours), total: round2(totalHours) },
    miles: round2(miles),
    effectiveHourly: effectiveHourly == null ? null : round2(effectiveHourly),
    effectiveHourlyBeforeTax: effectiveHourlyBeforeTax == null ? null : round2(effectiveHourlyBeforeTax),
    verdict,
    verdictReason,
    counterOffer: { gross: roundUp5(counterGross), hourly: counterHourly },
    breakEvenGross: round2(breakEvenGross),
    warnings,
  };
}
