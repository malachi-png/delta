import { BACKUP_STORES, calculateTotalCalories } from './db.js';
import { BACKUP_FORMAT_VERSION, MAX_BACKUP_BYTES, MAX_BACKUP_DEPTH } from './backup.js';
import { positiveTenth, validateDate } from './calculator.js';

export const MAX_RESTORE_BYTES = MAX_BACKUP_BYTES;
const MAX_DEPTH = MAX_BACKUP_DEPTH;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const present = value => value !== null && value !== undefined;
const id = value => typeof value === 'string' && value.trim().length > 0;
const date = value => { try { validateDate(value); return true; } catch { return false; } };
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const positive = value => Number.isFinite(value) && value > 0;
const calories = value => Number.isSafeInteger(value) && value > 0;
const optional = (value, check) => !present(value) || check(value);
const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string');

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function checkJsonValues(root) {
  const stack = [[root, 0]];
  while (stack.length) {
    const [value, depth] = stack.pop();
    requireValue(depth <= MAX_DEPTH, 'JSONの階層が深すぎます。');
    if (typeof value === 'number') {
      requireValue(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
        '安全に保持できない数値が含まれています。');
    }
    if (value && typeof value === 'object') {
      for (const child of Object.values(value)) stack.push([child, depth + 1]);
    }
  }
}

function decodeTypes(data, entries) {
  const error = '型情報のパス、型、または保存値が無効です。';
  requireValue(Array.isArray(entries), error);
  const seen = new Set();
  for (const entry of entries) {
    requireValue(object(entry) && Object.keys(entry).length === 2 && Array.isArray(entry.path), error);
    const { path, type } = entry;
    requireValue(path.length >= 3 && path.length <= MAX_DEPTH && BACKUP_STORES.includes(path[0]), error);
    const key = JSON.stringify(path);
    requireValue(!seen.has(key), error);
    seen.add(key);
    let owner;
    let value = data;
    for (const segment of path) {
      owner = value;
      const valid = Array.isArray(owner) ? Number.isSafeInteger(segment) && segment >= 0 &&
        !Object.is(segment, -0) && segment < owner.length : object(owner) && typeof segment === 'string';
      requireValue(valid && Object.hasOwn(owner, segment), error);
      value = owner[segment];
    }
    if (type === 'bigint' && typeof value === 'string' && /^(0|-?[1-9][0-9]*)$/u.test(value)) value = BigInt(value);
    else if (type === 'date' && instant(value)) value = new Date(value);
    else if (type === 'undefined' && value === null) value = undefined;
    else if (type === 'negative-zero' && Object.is(value, 0)) value = -0;
    else throw new Error(error);
    // 所有データプロパティを更新し、__proto__ などの setter を経由しない。
    Object.defineProperty(owner, path.at(-1), { value });
  }
}

function validProfile(record) {
  return object(record) && record.id === 'default' && ['birthDate', 'sex', 'height', 'activityLevel'].every(
    key => Object.hasOwn(record, key)) && optional(record.birthDate, date) &&
    [null, 'male', 'female'].includes(record.sex) && optional(record.height, positiveTenth) &&
    [null, 1, 2, 3, 4, 5].includes(record.activityLevel);
}

function validGoal(goal) {
  if (!id(goal.id) || !['draft', 'active', 'ended'].includes(goal.status) || !positiveTenth(goal.targetWeight) ||
      !date(goal.startDate) || !optional(goal.reviewRequired, value => typeof value === 'boolean')) return false;
  const maintenance = goal.mode === 'maintenance';
  if (maintenance) {
    if (goal.targetDate !== null || goal.durationMonths !== null || goal.status === 'draft' ||
        goal.targetWeight !== goal.baselineWeight || goal.maintenanceRangeRate !== 0.02 ||
        !instant(goal.eligibilityConfirmedAt) || !optional(goal.sourceGoalId, id)) return false;
  } else if (present(goal.mode) || !date(goal.targetDate) || goal.targetDate <= goal.startDate ||
      !Number.isInteger(goal.durationMonths) || goal.durationMonths < 1 || goal.durationMonths > 36) return false;
  if (goal.status === 'draft') return !present(goal.approvedExpenditure) && !present(goal.lastCorrectionReviewId);
  return positiveTenth(goal.baselineWeight) && date(goal.baselineWeightDate) &&
    goal.baselineWeightDate <= goal.startDate && validProfile(goal.profileSnapshot) &&
    positive(goal.estimatedBmr) && positive(goal.estimatedTdee) && calories(goal.targetCalories) &&
    Number.isSafeInteger(goal.calculationVersion) && goal.calculationVersion > 0 && instant(goal.calculatedAt) &&
    optional(goal.baselineWeightUpdatedAt, instant) && optional(goal.approvedExpenditure, calories) &&
    optional(goal.lastCorrectionReviewId, id) && optional(goal.correctionAppliedAt, instant) &&
    optional(goal.correctionCalculationVersion, value => Number.isSafeInteger(value) && value > 0);
}

function validReview(review) {
  const { id: reviewId, weekKey, reviewDate, status, goalId, calculationVersion, fingerprint, period } = review;
  return id(reviewId) && date(weekKey) && new Date(weekKey + 'T00:00:00Z').getUTCDay() === 0 &&
    date(reviewDate) && Date.parse(reviewDate) >= Date.parse(weekKey) &&
    Date.parse(reviewDate) - Date.parse(weekKey) < 7 * 86400000 &&
    ['pending', 'blocked', 'applied', 'dismissed', 'expired'].includes(status) &&
    (status === 'blocked' ? optional(goalId, id) : id(goalId)) &&
    Number.isSafeInteger(calculationVersion) && calculationVersion > 0 && strings(review.reasons) && strings(review.limits) &&
    (status === 'blocked' ? fingerprint === null : typeof fingerprint === 'string' && /^[a-f0-9]{64}$/u.test(fingerprint)) &&
    (!present(period) ? status === 'blocked' : object(period) && [30, 60, 90].includes(period.targetDays) &&
      object(period.calorieRange) && date(period.calorieRange.startDate) && date(period.calorieRange.endDate) &&
      Date.parse(period.calorieRange.endDate) - Date.parse(period.calorieRange.startDate) === (period.targetDays - 1) * 86400000 &&
      ['weightCount', 'finalizedCount'].every(key => Number.isSafeInteger(period[key]) &&
        period[key] >= 0 && period[key] <= period.targetDays) &&
      ['weightRate', 'finalizedRate'].every(key => Number.isFinite(period[key]) && period[key] >= 0 && period[key] <= 1) &&
      typeof period.totalCalories === 'bigint' && period.totalCalories > 0n) &&
    (status === 'blocked' || (calories(review.proposedExpenditure) && calories(review.proposedIntake))) &&
    (status !== 'applied' || (calories(review.appliedExpenditure) && calories(review.appliedIntake) &&
      review.appliedExpenditure === review.proposedExpenditure && review.appliedIntake === review.proposedIntake &&
      instant(review.approvedAt)));
}

function checkRecords(data) {
  const error = store => store + ' に無効なレコードまたは重複があります。';
  function check(store, key, validate) {
    const keys = new Set();
    for (const record of data[store]) {
      requireValue(object(record) && instant(record.createdAt) && instant(record.updatedAt) &&
        !keys.has(record[key]) && validate(record), error(store));
      keys.add(record[key]);
    }
  }
  check('weightRecords', 'date', record => date(record.date) && positiveTenth(record.weight));
  check('calorieRecords', 'date', record => {
    if (!date(record.date) || typeof record.finalized !== 'boolean' || !Array.isArray(record.entries) || !record.entries.length) return false;
    const ids = new Set();
    for (const entry of record.entries) {
      if (!object(entry) || !id(entry.id) || ids.has(entry.id) || !['direct', 'addition'].includes(entry.type) ||
          typeof entry.memo !== 'string' || !instant(entry.createdAt) || !instant(entry.updatedAt)) return false;
      ids.add(entry.id);
    }
    if (record.entries.some((entry, index) => entry.type === 'direct' && index !== 0)) return false;
    try { return calculateTotalCalories(record) !== null; } catch { return false; }
  });
  check('profile', 'id', validProfile);
  check('goals', 'id', validGoal);
  requireValue(['draft', 'active'].every(status => data.goals.filter(goal => goal.status === status).length <= 1), error('goals'));
  check('correctionReviews', 'id', validReview);
  requireValue(new Set(data.correctionReviews.map(review => review.weekKey)).size === data.correctionReviews.length,
    error('correctionReviews'));
  const goals = new Map(data.goals.map(goal => [goal.id, goal]));
  const reviews = new Map(data.correctionReviews.map(review => [review.id, review]));
  for (const review of data.correctionReviews) {
    if (present(review.goalId)) requireValue(goals.has(review.goalId), '補正履歴の目標参照が無効です。');
  }
  for (const goal of data.goals) {
    if (present(goal.sourceGoalId)) {
      const source = goals.get(goal.sourceGoalId);
      requireValue(source?.status === 'ended' && source.mode !== 'maintenance' &&
        source.baselineWeight > source.targetWeight && source.startDate <= goal.startDate, '維持目標の移行元が無効です。');
    }
    if (present(goal.lastCorrectionReviewId) || present(goal.approvedExpenditure)) {
      const review = reviews.get(goal.lastCorrectionReviewId);
      requireValue(review?.goalId === goal.id && review.status === 'applied' &&
        review.appliedExpenditure === goal.approvedExpenditure && review.appliedIntake === goal.targetCalories &&
        review.approvedAt === goal.correctionAppliedAt && review.calculationVersion === goal.correctionCalculationVersion,
      '承認済み補正値と適用履歴が一致しません。');
    }
  }
}

export function parseRestoreBackup(buffer) {
  requireValue(buffer.byteLength > 0 && buffer.byteLength <= MAX_RESTORE_BYTES, '空のファイル、または64 MiBを超えるファイルです。');
  let decoded;
  try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(buffer); } catch { throw new Error('UTF-8のファイルを選択してください。'); }
  let file;
  try { file = JSON.parse(decoded); } catch { throw new Error('有効なJSONファイルを選択してください。'); }
  requireValue(object(file) && file.app === 'DELTA', 'DELTAのJSONバックアップを選択してください。');
  requireValue(file.formatVersion === BACKUP_FORMAT_VERSION && file.dbVersion === 4, '対応していないバックアップ形式です。');
  requireValue(instant(file.exportedAt), 'バックアップ作成日時が無効です。');
  const { data, recordCounts } = file;
  for (const group of [data, recordCounts]) {
    requireValue(object(group) && Object.keys(group).length === BACKUP_STORES.length &&
      BACKUP_STORES.every(name => Object.hasOwn(group, name)), 'バックアップのストア構成が無効です。');
  }
  requireValue(BACKUP_STORES.every(name => Array.isArray(data[name]) &&
    Number.isSafeInteger(recordCounts[name]) && recordCounts[name] === data[name].length), 'バックアップの件数が一致しません。');
  checkJsonValues(file);
  decodeTypes(data, file.valueTypes);
  checkRecords(data);
  const dates = [...data.weightRecords, ...data.calorieRecords].map(record => record.date).sort();
  return { data, recordCounts, formatVersion: file.formatVersion, exportedAt: file.exportedAt,
    firstDate: dates[0] ?? null, lastDate: dates.at(-1) ?? null };
}
