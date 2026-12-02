import { isMaintenanceGoal, localDate, positiveTenth } from './calculator.js';
import {
  calculateWeightMovingAverages, calendarDate, calendarDay, getWeightMovingAverage, normalizeAnalysisDays,
} from './analysis.js';

const HISTORY_DAYS = 30;
const ENDPOINT_DAYS = 7;
const MIN_COVERAGE_PERCENT = 70;
const MAX_GAP_DAYS = 3;
const MIN_ENDPOINT_COUNT = 5;
const MAX_WEEKLY_RATE = 0.01;
export const FORECAST_HORIZON_DAYS = 90;
const FIRST_DAY = Date.parse('0001-01-01T00:00:00Z') / 86400000;

export function getForecastRange(today = localDate()) {
  const todayDay = calendarDay(today);
  const endDay = todayDay - 1;
  const startDay = Math.max(FIRST_DAY, todayDay - HISTORY_DAYS);
  return { todayDay, startDay, endDay, startDate: calendarDate(startDay), endDate: calendarDate(endDay) };
}

export function calculateWeightForecast({ today = localDate(), weights = [], goalDisplay } = {}) {
  const range = getForecastRange(today);
  const { startDay, endDay, todayDay, endDate } = range;
  const goal = goalDisplay?.goal;
  const result = {
    range, targetDate: goal?.targetDate ?? null, targetWeight: goal?.targetWeight ?? null,
    recordCount: 0, recordRate: 0, longestGap: null, startCount: 0, endCount: 0,
    dailyTrend: null, weeklyTrend: null, referenceWeight: null, referenceDay: null,
    arrivalDate: null, daysFromToday: null, deadlineComparison: null, projection: [],
  };
  const finish = (state, reasons = []) => ({ ...result, state, reasons });
  if (goalDisplay?.state === 'reached') return finish('reached');
  if (!goal) return finish('unavailable', ['no-goal']);
  if (isMaintenanceGoal(goal)) return finish('unavailable', ['no-loss-goal']);
  if (goalDisplay.state !== 'active' || goal.status !== 'active' || goal.reviewRequired) {
    return finish('held', [goalDisplay.state === 'active' ? 'review' : goalDisplay.state]);
  }
  if (![goal.targetWeight, goal.baselineWeight].every(positiveTenth)) return finish('held', ['invalid']);
  if (goal.targetWeight >= goal.baselineWeight) return finish('unavailable', ['no-loss-goal']);
  let deadline;
  try {
    deadline = calendarDay(goal.targetDate);
  } catch {
    return finish('held', ['invalid']);
  }
  if (deadline < todayDay) return finish('held', ['expired']);

  const rows = normalizeAnalysisDays(weights, [], range);
  const toTenths = value => Math.round(value * 10);
  if (!Number.isSafeInteger(toTenths(goal.targetWeight)) ||
      rows.some(({ weight }) => !Number.isSafeInteger(toTenths(weight)))) return finish('held', ['invalid']);
  let previous = startDay - 1;
  let endOffsets = 0;
  let endWeightSum = 0n;
  let longestGap = 0;
  for (const { day, weight } of rows) {
    longestGap = Math.max(longestGap, day - previous - 1);
    previous = day;
    if (day < startDay + ENDPOINT_DAYS) result.startCount++;
    if (day > endDay - ENDPOINT_DAYS) {
      endOffsets += day - endDay;
      endWeightSum += BigInt(toTenths(weight));
      result.endCount++;
    }
  }
  result.longestGap = Math.max(longestGap, endDay - previous);
  result.recordCount = rows.length;
  result.recordRate = rows.length / HISTORY_DAYS;
  const reasons = [];
  if (rows.length * 100 < HISTORY_DAYS * MIN_COVERAGE_PERCENT) reasons.push('coverage');
  if (result.longestGap > MAX_GAP_DAYS) reasons.push('gap');
  if (result.startCount < MIN_ENDPOINT_COUNT || result.endCount < MIN_ENDPOINT_COUNT) reasons.push('endpoints');
  if (reasons.length) return finish('held', reasons);

  // 実測の暦日を説明変数にする。基準平均との差は丸めない。
  // 記録は0.1kg単位。整数に直し、到達日の切り上げまで分数を保つ。
  const count = BigInt(rows.length);
  let sumX = 0n;
  let sumY = 0n;
  let sumXX = 0n;
  let sumXY = 0n;
  for (const { day, weight } of rows) {
    const x = BigInt(day - startDay);
    const y = BigInt(toTenths(weight));
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }
  const covariance = count * sumXY - sumX * sumY;
  const variance = count * sumXX - sumX * sumX;
  const dailyTrend = Number(covariance) / (10 * Number(variance));
  const weeklyTrend = dailyTrend * 7;
  if (!variance || !Number.isFinite(weeklyTrend)) return finish('held', ['invalid']);
  const series = calculateWeightMovingAverages(weights, { startDate: endDate, endDate, today });
  const referenceWeight = getWeightMovingAverage(series, endDate).averageWeight;
  const referenceOffset = endOffsets / result.endCount;
  const referenceDay = endDay + referenceOffset;
  Object.assign(result, { dailyTrend, weeklyTrend, referenceWeight, referenceDay });
  if (dailyTrend >= 0) return finish('held', ['no-decline']);
  const endCount = BigInt(result.endCount);
  if (-covariance * 7n * endCount * BigInt(1 / MAX_WEEKLY_RATE) > endWeightSum * variance) {
    return finish('held', ['rapid-change']);
  }

  // 小数の暦日を先に加算し、最後に到達日だけを切り上げる。
  const referenceToToday = todayDay - endDay - referenceOffset;
  const changeNeeded = endWeightSum - BigInt(toTenths(goal.targetWeight)) * endCount;
  const denominator = endCount * -covariance;
  const numerator = changeNeeded * variance - BigInt(result.endCount - endOffsets) * -covariance;
  if (numerator <= 0n) return finish('held', ['inconsistent-arrival']);
  if (numerator > BigInt(FORECAST_HORIZON_DAYS) * denominator) return finish('beyond', ['horizon']);
  const daysFromToday = Number((numerator + denominator - 1n) / denominator);
  const arrivalDay = todayDay + daysFromToday;
  const todayWeight = Math.max(goal.targetWeight, referenceWeight + dailyTrend * referenceToToday);
  Object.assign(result, {
    arrivalDate: calendarDate(arrivalDay), daysFromToday,
    deadlineComparison: arrivalDay < deadline ? 'earlier' : arrivalDay > deadline ? 'later' : 'same',
    projection: [{ day: todayDay, value: todayWeight }, { day: arrivalDay, value: goal.targetWeight }],
  });
  return finish('ready');
}
