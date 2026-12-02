export const CALCULATION_VERSION = 1;
export const KCAL_PER_KG = 7200;
export const ACTIVITY_FACTORS = Object.freeze([null, 1.200, 1.375, 1.550, 1.725, 1.900]);

export function validateDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000')) {
    throw new RangeError('日付はYYYY-MM-DD形式で指定してください。');
  }
  const parsed = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new RangeError('有効な日付を指定してください。');
  }
}

export function localDate(now = new Date()) {
  const year = String(now.getFullYear()).padStart(4, '0');
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

export function calculateAge(birthDate, today = localDate()) {
  validateDate(birthDate);
  validateDate(today);
  if (birthDate > today) throw new RangeError('未来の生年月日は指定できません。');
  const years = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  // 2月29日生まれは平年の3月1日に表示上の満年齢が増える。
  return years - Number(today.slice(5) < birthDate.slice(5));
}

export function addCalendarMonths(date, months) {
  validateDate(date);
  if (!Number.isInteger(months) || months < 1 || months > 36) {
    throw new RangeError('目標達成期間は1〜36か月の整数で指定してください。');
  }
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(0);
  target.setUTCFullYear(year, month - 1 + months, 1);
  const end = new Date(target);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  target.setUTCDate(Math.min(day, end.getUTCDate()));
  const result = target.toISOString().split('T')[0];
  validateDate(result);
  return result;
}

export function bmiMinimum(age) {
  return age < 50 ? 18.5 : age < 65 ? 20 : 21.5;
}

export function calculateBmi(weight, height) {
  return weight / (height / 100) ** 2;
}

export function bmiBelow(weight, height, threshold) {
  // 入力は0.1単位。境界値はBMIの除算による浮動小数点誤差を避けて比較する。
  return Math.round(weight * 10) * 1000000 < Math.round(threshold * 10) * Math.round(height * 10) ** 2;
}

export function positiveTenth(value) {
  return Number.isFinite(value) && value > 0 && Number(value.toFixed(1)) === value;
}

function intakeWarnings(calories, bmr, sex) {
  const reasons = [];
  if (calories < (sex === 'male' ? 1500 : 1200)) reasons.push('intake-minimum');
  if (calories < bmr) reasons.push('below-bmr');
  return reasons;
}

export function isSafeSavedIntake(profile, weight, today, intake, expenditure, losingWeight) {
  const energy = calculateEnergyExpenditure(profile, weight, today);
  return Boolean(energy && Number.isSafeInteger(intake) && intake > 0 &&
    intakeWarnings(intake, energy.bmr, profile.sex).length === 0 &&
    Number.isFinite(expenditure) && expenditure >= energy.bmr && expenditure - intake <= 500 &&
    (!losingWeight || (expenditure - intake) * 7 / KCAL_PER_KG <= weight.weight / 100));
}

export function calculateEnergyExpenditure(profile, weight, today) {
  const { sex, height, activityLevel, birthDate } = profile ?? {};
  const baselineWeight = weight?.weight;
  if (![height, baselineWeight].every(positiveTenth) || !['male', 'female'].includes(sex) ||
      !Number.isInteger(activityLevel) || activityLevel < 1 || activityLevel > 5) return null;
  let age;
  try {
    age = calculateAge(birthDate, today);
    validateDate(weight.date);
    if (weight.date > today) return null;
  } catch {
    return null;
  }
  const bmr = 10 * baselineWeight + 6.25 * height - 5 * age + (sex === 'male' ? 5 : -161);
  const tdee = bmr * ACTIVITY_FACTORS[activityLevel];
  return [bmr, tdee].every(value => Number.isFinite(value) && value > 0) ? { age, bmr, tdee } : null;
}

export function calculateGoal({ profile, weight, draft, today, eligibility }) {
  return evaluateGoalAtDeadline({ profile, weight, targetWeight: draft?.targetWeight, today, eligibility }, draft);
}

export function calculateGoalAtDeadline(inputs) {
  return evaluateGoalAtDeadline(inputs);
}

export function isMaintenanceGoal(goal) {
  return Boolean(goal && (goal.mode === 'maintenance' ||
    (positiveTenth(goal.baselineWeight) && goal.baselineWeight === goal.targetWeight)));
}

export function isOpenMaintenanceGoal(goal) {
  return goal?.mode === 'maintenance' && goal.targetDate === null;
}

export const MAINTENANCE_RANGE_RATE = 0.02;

export function maintenanceWeightRange(weight, rate = MAINTENANCE_RANGE_RATE) {
  if (!positiveTenth(weight) || rate !== MAINTENANCE_RANGE_RATE) return null;
  const tenths = Math.round(weight * 10);
  return { lower: tenths * 98 / 1000, upper: tenths * 102 / 1000 };
}

export function displayableMaintenanceRange(range, height, age) {
  if (!range || !positiveTenth(height) || !Number.isInteger(age) || age < 19 || age >= 79) return null;
  const minimum = bmiMinimum(age) * (height / 100) ** 2;
  return range.lower >= minimum && !bmiBelow(Number(range.lower.toFixed(1)), height, bmiMinimum(age)) ? range : null;
}

function evaluateGoalAtDeadline({
  profile, weight, targetWeight = null, today, eligibility, targetDate,
  expenditure, intakeOverride, maintenance = false,
}, draft) {
  const baselineWeight = weight?.weight ?? null;
  const openMaintenance = draft ? targetWeight != null && targetWeight === baselineWeight
    : maintenance && targetDate === null;
  const result = {
    estimatedBmr: null, estimatedTdee: null, baselineWeight, targetWeight,
    currentBmi: null, targetBmi: null, planDays: null, dailyDeficit: null,
    targetCalories: null, calculationVersion: CALCULATION_VERSION, startDate: today, targetDate: null,
  };
  const finish = (state, ...reasons) => ({ ...result, state, reasons });
  if ([profile?.birthDate, profile?.height, profile?.sex, profile?.activityLevel,
    baselineWeight, weight?.date, targetWeight, openMaintenance ? true : draft ? draft.durationMonths : targetDate]
    .some(value => value == null || value === '')) {
    return finish('missing', 'missing-input');
  }
  const { sex, height, activityLevel } = profile;
  if (![height, baselineWeight, targetWeight].every(positiveTenth) ||
      !['male', 'female'].includes(sex) || !Number.isInteger(activityLevel) ||
      activityLevel < 1 || activityLevel > 5) return finish('invalid', 'invalid-input');

  let age;
  try {
    age = calculateAge(profile.birthDate, today);
    validateDate(weight.date);
    if (weight.date > today) throw new RangeError();
    if (draft) {
      validateDate(draft.startDate);
      validateDate(draft.targetDate);
      if (draft.targetDate <= draft.startDate) throw new RangeError();
      const deadline = addCalendarMonths(today, draft.durationMonths);
      if (!openMaintenance) result.targetDate = deadline;
    } else if (!openMaintenance) {
      validateDate(targetDate);
      result.targetDate = targetDate;
    }
  } catch {
    return finish('invalid', 'invalid-input');
  }
  const days = openMaintenance ? null : (Date.parse(result.targetDate) - Date.parse(today)) / 86400000;
  if (!openMaintenance && (!Number.isInteger(days) || days <= 0)) return finish('invalid', 'invalid-input');
  result.planDays = days;
  if (age < 19 || age >= 79) return finish('excluded', 'age');
  if (eligibility === false) return finish('excluded', 'eligibility');
  if (eligibility !== true) return finish('confirmation', 'eligibility-unconfirmed');
  if (!maintenance && targetWeight > baselineWeight) return finish('excluded', 'gain');

  const energy = calculateEnergyExpenditure(profile, weight, today);
  if (!energy) return finish('invalid', 'invalid-result');
  const { bmr, tdee } = energy;
  const effectiveTdee = expenditure ?? tdee;
  const currentBmi = calculateBmi(baselineWeight, height);
  const targetBmi = calculateBmi(targetWeight, height);
  const lossTenths = maintenance ? 0 : Math.round(baselineWeight * 10) - Math.round(targetWeight * 10);
  const loss = lossTenths / 10;
  const deficit = openMaintenance ? 0 : loss * KCAL_PER_KG / days;
  const intake = intakeOverride ?? effectiveTdee - deficit;
  if (![effectiveTdee, currentBmi, targetBmi].every(value => Number.isFinite(value) && value > 0) ||
      effectiveTdee < bmr ||
      !Number.isFinite(intake)) return finish('invalid', 'invalid-result');

  Object.assign(result, { estimatedBmr: bmr, estimatedTdee: tdee, currentBmi, targetBmi, dailyDeficit: deficit });
  const reasons = [];
  if (bmiBelow(baselineWeight, height, bmiMinimum(age)) ||
      bmiBelow(targetWeight, height, bmiMinimum(age))) reasons.push('bmi-minimum');
  else if (bmiBelow(baselineWeight, height, 25) && loss > 0) reasons.push('consult');
  if (lossTenths * KCAL_PER_KG > 500 * days * 10) reasons.push('deficit');
  if (lossTenths * 700 > Math.round(baselineWeight * 10) * days) reasons.push('weekly-loss');
  if (intakeOverride !== undefined) {
    const actualDeficit = effectiveTdee - intake;
    if (actualDeficit > 500 && !reasons.includes('deficit')) reasons.push('deficit');
    if (!maintenance && loss > 0 && actualDeficit * 7 / KCAL_PER_KG > baselineWeight / 100 &&
        !reasons.includes('weekly-loss')) reasons.push('weekly-loss');
  }
  reasons.push(...intakeWarnings(intake, bmr, sex));
  if (reasons.length) return finish('held', ...reasons);
  if (intake <= 0) return finish('invalid', 'invalid-result');

  const rounded = Math.round(intake);
  const roundedDeficit = effectiveTdee - rounded;
  if (intakeWarnings(rounded, bmr, sex).length || roundedDeficit > 500 ||
      (loss > 0 && roundedDeficit * 7 / KCAL_PER_KG > baselineWeight / 100)) {
    return finish('held', 'rounding');
  }
  result.targetCalories = rounded;
  return finish('ready');
}
