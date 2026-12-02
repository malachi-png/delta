import { localDate, positiveTenth, validateDate } from './calculator.js';
import {
  calculateTotalCalories, getAllCalorieRecords, getAllWeightRecords,
  getCalorieRecordsByRange, getGoalDisplay, getWeightRecordsByRange,
} from './db.js';

export const ANALYSIS_PERIODS = Object.freeze([7, 14, 30, 90, 'all']);
export const DEFAULT_ANALYSIS_PERIOD = 30;
const DAY_MS = 86400000;
const FIRST_DAY = Date.parse('0001-01-01T00:00:00Z') / DAY_MS;
const MOVING_AVERAGE_LOOKBACK = 6;
const MIN_MOVING_AVERAGE_RECORDS = 4;

// UTCはローカル日付の文字列を、時刻のない連続した暦日に変換するために使う。
export function calendarDay(date) {
  validateDate(date);
  return Date.parse(date + 'T00:00:00Z') / DAY_MS;
}

export function calendarDate(day) {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

export function getAnalysisRange(period = DEFAULT_ANALYSIS_PERIOD, today = localDate(), firstDay = null) {
  if (!ANALYSIS_PERIODS.includes(period)) throw new RangeError('表示期間が無効です。');
  const endDay = calendarDay(today);
  const startDay = period === 'all' ? (firstDay ?? endDay) : Math.max(FIRST_DAY, endDay - period + 1);
  return { startDate: calendarDate(startDay), endDate: today, startDay, endDay };
}

function indexWeights(weights, startDay, endDay) {
  const indexed = new Map();
  for (const record of weights) {
    if (!positiveTenth(record?.weight)) continue;
    let day;
    try { day = calendarDay(record.date); } catch { continue; }
    // DBでは日付が主キー。重複する入力では、既存の分析と同様に後の有効値を採用する。
    if (day >= startDay && day <= endDay) indexed.set(day, record.weight);
  }
  return indexed;
}

function buildMovingAverages(weightsByDay, startDay, endDay) {
  const movingAverages = new Map();
  const recordedDays = [...weightsByDay.keys()].sort((left, right) => left - right);
  for (const recordedDay of recordedDays) {
    const lastAffectedDay = Math.min(endDay, recordedDay + MOVING_AVERAGE_LOOKBACK);
    for (let day = Math.max(startDay, recordedDay); day <= lastAffectedDay; day++) {
      if (movingAverages.has(day)) continue;
      let weightCount = 0;
      let mean = 0;
      for (let date = day - MOVING_AVERAGE_LOOKBACK; date <= day; date++) {
        const weight = weightsByDay.get(date);
        if (weight !== undefined) {
          weightCount++;
          mean += (weight - mean) / weightCount;
        }
      }
      movingAverages.set(day, {
        day, date: calendarDate(day), weightCount,
        averageWeight: weightCount >= MIN_MOVING_AVERAGE_RECORDS ? mean : null,
      });
    }
  }
  return movingAverages;
}

export function calculateWeightMovingAverages(weights, { startDate, endDate, today }) {
  const startDay = calendarDay(startDate);
  const endDay = Math.min(calendarDay(endDate), calendarDay(today));
  const weightsByDay = indexWeights(weights, startDay - MOVING_AVERAGE_LOOKBACK, endDay);
  return { startDay, endDay, movingAverages: buildMovingAverages(weightsByDay, startDay, endDay) };
}

export function getWeightMovingAverage({ startDay, endDay, movingAverages }, date) {
  const day = calendarDay(date);
  if (day < startDay || day > endDay) return null;
  return movingAverages.get(day) ?? { day, date, averageWeight: null, weightCount: 0 };
}

export function getLatestWeightMovingAverage({ movingAverages }) {
  let latest = null;
  for (const point of movingAverages.values()) {
    if (point.averageWeight !== null) latest = point;
  }
  return latest;
}

function collectAnalysisDays(weightsByDay, calories, { startDay, endDay }) {
  const records = new Map();
  function rowFor(date) {
    let day;
    try { day = calendarDay(date); } catch { return null; }
    if (day > endDay || day < startDay) return null;
    if (!records.has(day)) records.set(day, { day, date, weight: null, calories: null, finalized: null });
    return records.get(day);
  }

  for (const [day, weight] of weightsByDay) {
    if (day < startDay || day > endDay) continue;
    records.set(day, { day, date: calendarDate(day), weight, calories: null, finalized: null });
  }
  for (const record of calories) {
    if (!Array.isArray(record?.entries) || record.entries.some(entry =>
      !entry || !['addition', 'direct'].includes(entry.type))) continue;
    let total;
    try { total = calculateTotalCalories(record); } catch { continue; }
    if (total === null) continue;
    const row = rowFor(record.date);
    if (row) {
      row.calories = total;
      row.finalized = record.finalized === true;
    }
  }

  return [...records.values()].sort((left, right) => left.day - right.day);
}

export function normalizeAnalysisDays(weights, calories, { startDay, endDay }) {
  return collectAnalysisDays(indexWeights(weights, startDay, endDay), calories, { startDay, endDay });
}

export function buildAnalysisData({
  period = DEFAULT_ANALYSIS_PERIOD, today = localDate(), weights = [], calories = [], goalDisplay,
} = {}) {
  const range = getAnalysisRange(period, today);
  const startDay = period === 'all' ? FIRST_DAY : range.startDay;
  const weightsByDay = indexWeights(weights, startDay - MOVING_AVERAGE_LOOKBACK, range.endDay);
  const days = collectAnalysisDays(weightsByDay, calories, { ...range, startDay });
  const goal = goalDisplay?.state === 'active' ? goalDisplay.goal : null;
  const targets = {
    weight: positiveTenth(goal?.targetWeight) ? goal.targetWeight : null,
    calories: Number.isSafeInteger(goal?.targetCalories) && goal.targetCalories > 0 ? goal.targetCalories : null,
  };
  const displayRange = getAnalysisRange(period, today, days[0]?.day);
  const movingAverages = buildMovingAverages(weightsByDay, displayRange.startDay, displayRange.endDay);
  return { ...displayRange, days, targets, movingAverages, maintenanceRange: goal ? goalDisplay.maintenanceRange ?? null : null };
}

export function summarizeMaintenance(weights, today, range) {
  const series = calculateWeightMovingAverages(weights, { startDate: today, endDate: today, today });
  const average = getWeightMovingAverage(series, today);
  const value = average.averageWeight;
  // 体重は0.1kg単位。平均計算の浮動小数点誤差だけを吸収する。
  const tolerance = Math.abs(value) * Number.EPSILON * 4;
  const status = value === null ? 'insufficient' : !range ? 'unavailable'
    : value < range.lower - tolerance ? 'below' : value > range.upper + tolerance ? 'above' : 'within';
  return { ...average, status };
}

export function getAnalysisDay(analysis, date) {
  const day = calendarDay(date);
  if (day < analysis.startDay || day > analysis.endDay) return null;
  let low = 0;
  let high = analysis.days.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const row = analysis.days[middle];
    if (row.day === day) return row;
    if (row.day < day) low = middle + 1;
    else high = middle - 1;
  }
  return { day, date, weight: null, calories: null, finalized: null };
}

function summarizeDays(days) {
  let firstWeight = null;
  let latestWeight = null;
  let weightCount = 0;
  let calorieCount = 0;
  let finalizedCount = 0;
  let finalizedTotal = 0n;
  let meanWeight = 0;
  for (const { weight, calories, finalized } of days) {
    if (weight !== null) {
      firstWeight ??= weight;
      latestWeight = weight;
      weightCount++;
      meanWeight += (weight - meanWeight) / weightCount;
    }
    if (calories !== null) {
      calorieCount++;
      if (finalized) {
        finalizedCount++;
        finalizedTotal += BigInt(calories);
      }
    }
  }
  return {
    latestWeight, weightCount, weightChange: weightCount > 1 ? latestWeight - firstWeight : null,
    calorieCount, finalizedCount, finalizedTotal, meanWeight: weightCount ? meanWeight : null,
  };
}

export function summarizeAnalysis({ days }) {
  const { finalizedTotal, meanWeight, ...summary } = summarizeDays(days);
  const divisor = BigInt(summary.finalizedCount);
  // 日計は安全な整数でも期間合計は超え得るため、整数のまま加算してから四捨五入する。
  const meanCalories = divisor ? Number((finalizedTotal + divisor / 2n) / divisor) : null;
  return { ...summary, meanCalories };
}

export function getReportRange(kind, today = localDate(), selectedDate = today) {
  const todayDay = calendarDay(today);
  const selectedDay = calendarDay(selectedDate);
  let startDay;
  let endDay;
  if (kind === 'week') {
    const weekday = new Date(selectedDay * DAY_MS).getUTCDay();
    startDay = selectedDay - (weekday + 6) % 7;
    endDay = startDay + 6;
  } else if (kind === 'month') {
    const first = new Date(selectedDay * DAY_MS);
    first.setUTCDate(1);
    startDay = first.getTime() / DAY_MS;
    first.setUTCMonth(first.getUTCMonth() + 1);
    endDay = first.getTime() / DAY_MS - 1;
  } else {
    throw new RangeError('レポートの種類が無効です。');
  }
  if (startDay > todayDay) return null;
  const calculationEndDay = Math.min(endDay, todayDay);
  return {
    startDay, endDay, calculationEndDay, startDate: calendarDate(startDay),
    endDate: calendarDate(endDay), calculationEndDate: calendarDate(calculationEndDay),
    targetDays: calculationEndDay - startDay + 1, isCurrent: todayDay <= endDay,
  };
}

export function moveReportPeriod(kind, range, direction, today = localDate()) {
  if (direction !== -1 && direction !== 1) throw new RangeError('移動方向が無効です。');
  if (direction === 1 && range.isCurrent) return null;
  const adjacentDay = direction === -1 ? range.startDay - 1 : range.endDay + 1;
  return adjacentDay < FIRST_DAY ? null : getReportRange(kind, today, calendarDate(adjacentDay));
}

export function summarizeReport(range, { weights = [], calories = [] } = {}) {
  const endDay = range.calculationEndDay;
  const days = normalizeAnalysisDays(weights, calories,
    { startDay: range.startDay, endDay });
  const { weightCount, meanWeight, weightChange, finalizedCount, finalizedTotal, calorieCount } = summarizeDays(days);
  const { targetDays } = range;
  return {
    targetDays, weightCount, meanWeight, weightChange,
    weightRate: weightCount / targetDays, finalizedCount, finalizedRate: finalizedCount / targetDays,
    totalCalories: finalizedCount ? finalizedTotal : null,
    meanCalories: finalizedCount ? Number(finalizedTotal) / finalizedCount : null,
    pendingDays: calorieCount - finalizedCount, missingCalorieDays: targetDays - calorieCount,
  };
}

export async function loadReport(range) {
  const [weights, calories] = await Promise.all([
    getWeightRecordsByRange(range.startDate, range.calculationEndDate),
    getCalorieRecordsByRange(range.startDate, range.calculationEndDate),
  ]);
  return summarizeReport(range, { weights, calories });
}

export async function loadAnalysis(period = DEFAULT_ANALYSIS_PERIOD) {
  const today = localDate();
  const { startDay, startDate, endDate } = getAnalysisRange(period, today);
  const weightStart = calendarDate(Math.max(FIRST_DAY, startDay - MOVING_AVERAGE_LOOKBACK));
  const [weights, calories, goalDisplay] = await Promise.all([
    period === 'all' ? getAllWeightRecords() : getWeightRecordsByRange(weightStart, endDate),
    period === 'all' ? getAllCalorieRecords() : getCalorieRecordsByRange(startDate, endDate),
    getGoalDisplay(),
  ]);
  return buildAnalysisData({ period, today, weights, calories, goalDisplay });
}
