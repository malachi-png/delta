import { CALCULATION_VERSION, calculateEnergyExpenditure, calculateGoalAtDeadline, isMaintenanceGoal, isOpenMaintenanceGoal, KCAL_PER_KG, localDate, positiveTenth } from './calculator.js';
import { calendarDate, calendarDay, normalizeAnalysisDays } from './analysis.js';

export const CORRECTION_PERIODS = Object.freeze([30, 60, 90]);
const ENDPOINT_RADIUS = 3;
const MIN_ENDPOINT_RECORDS = 5;
const MIN_WEIGHT_PERCENT = 70;
const MAX_WEIGHT_GAP = 3;
const MAX_POSITION_DIFFERENCE = 1;
const THEORY_WEIGHT = 0.7;
const OBSERVED_WEIGHT = 0.3;
const MAX_STEP = 100;
const MAX_THEORY_DISTANCE = 200;
const MIN_OBSERVED_FACTOR = 0.7;
const MAX_OBSERVED_FACTOR = 1.3;
const MAX_WEEKLY_WEIGHT_CHANGE = 0.01;
export const CORRECTION_VERSION = 1;

export function getCorrectionWeekKey(today = localDate()) {
  const day = calendarDay(today);
  const weekday = ((day + 4) % 7 + 7) % 7;
  return calendarDate(day - weekday);
}

export function correctionWeekDecision(weekKey, existing, latestWeekKey) {
  if (latestWeekKey && weekKey < latestWeekKey) return 'past-week';
  return existing ? 'existing' : 'create';
}

export function correctionReviewExpiry(review, today, fingerprint, version = CORRECTION_VERSION) {
  if (review.status !== 'pending') return null;
  if (review.reviewDate !== today) return today < review.reviewDate ? 'clock-rollback' : 'review-date-changed';
  if (review.calculationVersion !== version) return 'calculation-version-changed';
  return review.fingerprint === fingerprint ? null : 'inputs-changed';
}

export function correctionInputSnapshot({ profile, goalDisplay, latestWeight, weights, calories, today }, period) {
  const { goal, state } = goalDisplay;
  const weightFields = (row) => row ? [row.date, row.weight, row.createdAt, row.updatedAt] : null;
  const inRange = (row, range) => row.date >= range.startDate && row.date <= range.endDate;
  const byDate = (a, b) => a.date.localeCompare(b.date, 'en');
  return JSON.stringify([
    CORRECTION_VERSION, CALCULATION_VERSION, today, state, profile ? [
      profile.id, profile.birthDate, profile.sex, profile.height, profile.activityLevel, profile.updatedAt,
    ] : null,
    goal ? [goal.id, goal.status, goal.updatedAt, goal.targetDate, goal.targetWeight,
      goal.baselineWeight, goal.baselineWeightDate, goal.baselineWeightUpdatedAt,
      goal.estimatedTdee, goal.approvedExpenditure, goal.targetCalories, goal.reviewRequired, goal.calculationVersion] : null,
    weightFields(latestWeight),
    weights.filter(row => row.date >= period.startWeightRange.startDate &&
      row.date <= period.endWeightRange.endDate).sort(byDate).map(weightFields),
    calories.filter(row => inRange(row, period.calorieRange)).sort(byDate).map(row => [
      row.date, row.finalized, row.createdAt, row.updatedAt, Array.isArray(row.entries) ? row.entries.map(entry =>
        [entry?.id, entry?.type, entry?.calories, entry?.memo, entry?.createdAt, entry?.updatedAt]) : null,
    ]),
  ]);
}

function dateRange(startDay, endDay) {
  return { startDay, endDay, startDate: calendarDate(startDay), endDate: calendarDate(endDay) };
}

export function getCorrectionPeriod(days, today = localDate()) {
  if (!CORRECTION_PERIODS.includes(days)) throw new RangeError('補正の候補期間が無効です。');
  const yesterday = calendarDay(today) - 1;
  const endAnchorDay = yesterday - ENDPOINT_RADIUS;
  const startAnchorDay = endAnchorDay - days;
  return {
    targetDays: days, startAnchorDate: calendarDate(startAnchorDay), endAnchorDate: calendarDate(endAnchorDay),
    startWeightRange: dateRange(startAnchorDay - ENDPOINT_RADIUS, startAnchorDay + ENDPOINT_RADIUS),
    endWeightRange: dateRange(endAnchorDay - ENDPOINT_RADIUS, yesterday),
    calorieRange: dateRange(startAnchorDay, endAnchorDay - 1),
  };
}

function summarizeEndpoint(weightsByDay, range) {
  const records = [];
  const anchorDay = range.startDay + ENDPOINT_RADIUS;
  let meanWeight = 0;
  let offsetSum = 0;
  for (let day = range.startDay; day <= range.endDay; day++) {
    const row = weightsByDay.get(day);
    if (!row) continue;
    const offset = day - anchorDay;
    records.push({ date: row.date, offset });
    offsetSum += offset;
    meanWeight += (row.weight - meanWeight) / records.length;
  }
  const count = records.length;
  return { count, meanWeight: count ? meanWeight : null, records, offsetSum,
    meanOffset: count ? offsetSum / count : null };
}

function assessPeriod(period, weightsByDay, caloriesByDay) {
  const { targetDays, startWeightRange, endWeightRange, calorieRange } = period;
  const startWeight = summarizeEndpoint(weightsByDay, startWeightRange);
  const endWeight = summarizeEndpoint(weightsByDay, endWeightRange);
  let weightCount = 0;
  let finalizedCount = 0;
  let pairedDays = 0;
  let currentGap = 0;
  let longestWeightGap = 0;
  let totalCalories = 0n;
  const zeroCalorieDates = [];
  let firstWeightDate = null;
  let lastWeightDate = null;
  let firstFinalizedDate = null;
  let lastFinalizedDate = null;
  for (let day = calorieRange.startDay; day <= calorieRange.endDay; day++) {
    const weight = weightsByDay.get(day);
    const calorie = caloriesByDay.get(day);
    if (weight) {
      weightCount++;
      firstWeightDate ??= weight.date;
      lastWeightDate = weight.date;
      currentGap = 0;
    } else {
      currentGap++;
      longestWeightGap = Math.max(longestWeightGap, currentGap);
    }
    if (calorie?.finalized === true) {
      finalizedCount++;
      totalCalories += BigInt(calorie.calories);
      firstFinalizedDate ??= calorie.date;
      lastFinalizedDate = calorie.date;
      if (calorie.calories === 0) zeroCalorieDates.push(calorie.date);
      if (weight) pairedDays++;
    }
  }

  const reasons = [];
  if (weightCount * 100 < targetDays * MIN_WEIGHT_PERCENT) reasons.push('weight-coverage');
  if (finalizedCount !== targetDays) reasons.push('calorie-coverage');
  if (longestWeightGap > MAX_WEIGHT_GAP) reasons.push('weight-gap');
  if (startWeight.count < MIN_ENDPOINT_RECORDS) reasons.push('start-weight-count');
  if (endWeight.count < MIN_ENDPOINT_RECORDS) reasons.push('end-weight-count');
  const offsetDivisor = startWeight.count * endWeight.count;
  const offsetDifference = Math.abs(startWeight.offsetSum * endWeight.count - endWeight.offsetSum * startWeight.count);
  if (offsetDivisor && offsetDifference > offsetDivisor * MAX_POSITION_DIFFERENCE) reasons.push('endpoint-position');
  if (zeroCalorieDates.length) reasons.push('zero-calorie-review');
  return {
    ...period, state: reasons.length ? 'held' : 'eligible', reasons, startWeight, endWeight,
    weightCount, weightRate: weightCount / targetDays, finalizedCount, finalizedRate: finalizedCount / targetDays,
    pairedDays, longestWeightGap, zeroCalorieDates,
    firstWeightDate, lastWeightDate, firstFinalizedDate, lastFinalizedDate,
    meanCalories: finalizedCount ? Number(totalCalories) / finalizedCount : null,
    totalCalories: finalizedCount ? totalCalories : null,
  };
}

export function evaluateCorrectionPeriods({ today = localDate(), weights = [], calories = [] } = {}) {
  const periods = CORRECTION_PERIODS.map(days => getCorrectionPeriod(days, today));
  const startDay = periods.at(-1).startWeightRange.startDay;
  const endDay = periods[0].endWeightRange.endDay;
  const rows = normalizeAnalysisDays(weights, calories, { startDay, endDay });
  const weightsByDay = new Map(rows.filter(row => row.weight !== null).map(row => [row.day, row]));
  const caloriesByDay = new Map(rows.filter(row => row.calories !== null).map(row => [row.day, row]));
  const candidates = periods.map(period => assessPeriod(period, weightsByDay, caloriesByDay));
  const selected = candidates.find(candidate => candidate.state === 'eligible') ?? null;
  return {
    state: selected ? 'eligible' : 'held', candidates, selected,
    reasons: selected ? [] : [...new Set(candidates.flatMap(candidate => candidate.reasons))],
  };
}

export function calculateCorrection({
  today = localDate(), weights = [], calories = [], profile, latestWeight, goalDisplay,
  eligibility, approvedExpenditure,
} = {}) {
  // 事前に作成した判定結果は受け取らず、元の記録から毎回判定する。
  const quality = evaluateCorrectionPeriods({ today, weights, calories });
  const { selected } = quality;
  const goal = goalDisplay?.goal;
  const result = {
    quality, goalId: goal?.id ?? null, period: selected, elapsedDays: null,
    startMeanWeight: selected?.startWeight.meanWeight ?? null, endMeanWeight: selected?.endWeight.meanWeight ?? null,
    weightChange: null, meanCalories: selected?.meanCalories ?? null, bmr: null,
    activationTheory: goal?.estimatedTdee ?? null, latestTheory: null,
    currentExpenditure: approvedExpenditure ?? goal?.estimatedTdee ?? null, observedExpenditure: null,
    blendedExpenditure: null, limitedExpenditure: null, allowedRange: null, limits: [],
    expenditureChange: null, proposedExpenditure: null, currentIntake: goal?.targetCalories ?? null, proposedIntake: null,
    targetDate: goal?.targetDate ?? null, remainingDays: null, intakeDecreaseHeld: false,
    requiresPlanReview: false, currentIntakeSafety: null, calculationVersion: CORRECTION_VERSION,
  };
  const hold = (...reasons) => ({ ...result, state: 'held', reasons });
  if (!goal || !goal.id || goal.status !== 'active' || goalDisplay.state !== 'active' || goal.reviewRequired) {
    return hold('goal-inactive');
  }
  if (['birthDate', 'sex', 'height', 'activityLevel'].some(key => profile?.[key] !== goal.profileSnapshot?.[key])) {
    result.requiresPlanReview = true;
    return hold('profile-changed');
  }
  if (!selected) return hold('data-quality', ...quality.reasons);

  try {
    result.elapsedDays = calendarDay(selected.endAnchorDate) - calendarDay(selected.startAnchorDate);
    if (!isOpenMaintenanceGoal(goal)) result.remainingDays = calendarDay(goal.targetDate) - calendarDay(today);
  } catch {
    return hold('invalid-date');
  }
  const { elapsedDays, remainingDays, startMeanWeight, endMeanWeight, meanCalories, currentExpenditure, currentIntake } = result;
  if (!isOpenMaintenanceGoal(goal) && remainingDays <= 0) {
    result.requiresPlanReview = true;
    return hold('deadline');
  }
  if (elapsedDays <= 0 || elapsedDays !== selected.targetDays ||
      selected.calorieRange.startDay !== calendarDay(selected.startAnchorDate) ||
      selected.calorieRange.endDay + 1 !== calendarDay(selected.endAnchorDate) ||
      selected.finalizedCount !== elapsedDays ||
      ![startMeanWeight, endMeanWeight, meanCalories, currentExpenditure, currentIntake, result.activationTheory]
        .every(value => Number.isFinite(value) && value > 0) ||
      ![goal.targetWeight, goal.baselineWeight].every(positiveTenth) || !Number.isSafeInteger(currentIntake)) {
    return hold('invalid-input');
  }
  const maintenance = isMaintenanceGoal(goal);
  if (!maintenance && latestWeight?.weight <= goal.targetWeight) return hold('goal-reached');
  const energy = calculateEnergyExpenditure(profile, latestWeight, today);
  if (!energy) return hold('invalid-energy');
  const { age, bmr, tdee } = energy;
  Object.assign(result, { bmr, latestTheory: tdee });
  if (age < 19 || age >= 79) return hold('age');
  if (eligibility !== true) return hold(eligibility === false ? 'eligibility' : 'eligibility-unconfirmed');

  const weightChange = endMeanWeight - startMeanWeight;
  const observedExpenditure = meanCalories - weightChange * KCAL_PER_KG / elapsedDays;
  Object.assign(result, { weightChange, observedExpenditure });
  const reasons = [];
  if (!Number.isFinite(observedExpenditure) || observedExpenditure <= 0) reasons.push('observed-invalid');
  else {
    if (observedExpenditure < bmr) reasons.push('observed-below-bmr');
    if (observedExpenditure < tdee * MIN_OBSERVED_FACTOR || observedExpenditure > tdee * MAX_OBSERVED_FACTOR) {
      reasons.push('observed-theory-range');
    }
  }
  if (Math.abs(weightChange) * 7 / elapsedDays > startMeanWeight * MAX_WEEKLY_WEIGHT_CHANGE) {
    reasons.push('observed-weekly-change');
  }
  if (reasons.length) return hold(...reasons);

  const blendedExpenditure = tdee * THEORY_WEIGHT + observedExpenditure * OBSERVED_WEIGHT;
  const lower = Math.max(currentExpenditure - MAX_STEP, tdee - MAX_THEORY_DISTANCE);
  const upper = Math.min(currentExpenditure + MAX_STEP, tdee + MAX_THEORY_DISTANCE);
  Object.assign(result, { blendedExpenditure, allowedRange: { lower, upper } });
  if (!Number.isFinite(blendedExpenditure)) return hold('invalid-blend');
  if (lower > upper) {
    result.requiresPlanReview = true;
    return hold('limits-disjoint');
  }
  if (Math.ceil(lower) > Math.floor(upper)) {
    result.requiresPlanReview = true;
    return hold('limits-no-integer');
  }
  const limited = Math.min(upper, Math.max(lower, blendedExpenditure));
  if (blendedExpenditure < currentExpenditure - MAX_STEP || blendedExpenditure > currentExpenditure + MAX_STEP) {
    result.limits.push('approved-step');
  }
  if (blendedExpenditure < tdee - MAX_THEORY_DISTANCE || blendedExpenditure > tdee + MAX_THEORY_DISTANCE) {
    result.limits.push('theory-distance');
  }
  const rounded = Math.min(Math.floor(upper), Math.max(Math.ceil(lower), Math.round(limited)));
  if (rounded !== Math.round(limited)) result.limits.push('integer-boundary');
  Object.assign(result, { limitedExpenditure: rounded, expenditureChange: rounded - currentExpenditure });
  if (limited < bmr || rounded < bmr) {
    result.requiresPlanReview = true;
    return hold('corrected-below-bmr');
  }

  const inputs = { profile, weight: latestWeight, targetWeight: goal.targetWeight, today, eligibility,
    targetDate: goal.targetDate, maintenance };
  const continuousSafety = calculateGoalAtDeadline({ ...inputs, expenditure: limited });
  const safety = calculateGoalAtDeadline({ ...inputs, expenditure: rounded });
  if (continuousSafety.state !== 'ready' || safety.state !== 'ready') {
    result.requiresPlanReview = true;
    return hold('goal-safety', ...new Set([...continuousSafety.reasons, ...safety.reasons]));
  }
  if (safety.targetCalories <= currentIntake) {
    result.currentIntakeSafety = calculateGoalAtDeadline({ ...inputs, expenditure: rounded, intakeOverride: currentIntake });
    if (safety.targetCalories < currentIntake) {
      result.intakeDecreaseHeld = true;
      result.requiresPlanReview = !maintenance || result.currentIntakeSafety.state !== 'ready';
      return hold('intake-decrease', ...result.currentIntakeSafety.reasons);
    }
    if (result.currentIntakeSafety.state !== 'ready') {
      result.requiresPlanReview = true;
      return hold('current-intake-safety', ...result.currentIntakeSafety.reasons);
    }
  }
  const existingSafety = calculateGoalAtDeadline({ ...inputs, expenditure: currentExpenditure, intakeOverride: currentIntake });
  if (existingSafety.state !== 'ready') {
    result.currentIntakeSafety = existingSafety;
    result.requiresPlanReview = true;
    return hold('current-intake-safety', ...existingSafety.reasons);
  }
  return { ...result, state: 'eligible', reasons: [], proposedExpenditure: rounded, proposedIntake: safety.targetCalories };
}
