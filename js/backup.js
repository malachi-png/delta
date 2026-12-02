import { localDate, positiveTenth, validateDate } from './calculator.js';
import { BACKUP_STORES, calculateTotalCalories } from './db.js';

export const BACKUP_FORMAT_VERSION = 1;
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
export const MAX_BACKUP_DEPTH = 64;
const csvWeight = new Intl.NumberFormat('en-US', {
  useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 1,
});

export function escapeCsvField(value) {
  const raw = String(value);
  const safe = /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return /[",\r\n]/u.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function createRecordsCsv({ weightRecords, calorieRecords }, { today = localDate(), from = '', to = '' } = {}) {
  validateDate(today);
  for (const date of [from, to]) if (date) validateDate(date);
  if ((from && from > today) || (to && to > today) || (from && to && from > to)) {
    throw new RangeError('期間は開始日から今日までの日付で指定してください。');
  }
  const rows = new Map();
  const excluded = { invalid: 0, future: 0 };
  function addRecords(records, readValue, key) {
    for (const record of records) {
      const date = record?.date;
      try { validateDate(date); } catch { excluded.invalid++; continue; }
      if (date > today) { excluded.future++; continue; }
      if ((from && date < from) || (to && date > to)) continue;
      let value;
      try { value = readValue(record); } catch { value = null; }
      if (value === null) { excluded.invalid++; continue; }
      const row = rows.get(date) ?? { date, weight: '', calories: '', state: '未記録' };
      row[key] = value;
      if (key === 'calories') row.state = record.finalized === true ? '確定' : '入力中';
      rows.set(date, row);
    }
  }
  addRecords(weightRecords, ({ weight }) => positiveTenth(weight) ? csvWeight.format(weight) : null, 'weight');
  addRecords(calorieRecords, record => Array.isArray(record.entries) &&
    record.entries.every(entry => entry && ['direct', 'addition'].includes(entry.type))
    ? calculateTotalCalories(record) : null, 'calories');
  const lines = [['日付', '体重(kg)', '摂取カロリー(kcal)', 'カロリー記録状態']];
  for (const { date, weight, calories, state } of [...rows.values()].sort((a, b) => a.date.localeCompare(b.date))) {
    lines.push([date, weight, calories, state]);
  }
  return { text: '\uFEFF' + lines.map(line => line.map(escapeCsvField).join(',')).join('\r\n') + '\r\n',
    rowCount: rows.size, excluded };
}

export function createBackupJson({ dbVersion, data }, exportedAt = new Date()) {
  if (dbVersion !== 4 || !data || Object.keys(data).length !== BACKUP_STORES.length ||
      !BACKUP_STORES.every(name => Object.hasOwn(data, name) && Array.isArray(data[name]))) {
    throw new TypeError('バックアップ対象のストアを確認できません。');
  }
  const valueTypes = [];
  const ancestors = new Set();
  const invalid = () => new TypeError('バックアップで保持できない値が含まれています。');
  function encode(value, path) {
    if (path.length >= MAX_BACKUP_DEPTH) throw new RangeError('バックアップの階層が深すぎます。');
    const mark = (type, encoded) => {
      valueTypes.push({ path, type });
      return encoded;
    };
    if (value === undefined) return mark('undefined', null);
    if (typeof value === 'bigint') return mark('bigint', value.toString());
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) throw invalid();
      return Object.is(value, -0) ? mark('negative-zero', 0) : value;
    }
    if (value instanceof Date && Number.isFinite(value.getTime()) && !Reflect.ownKeys(value).length) {
      return mark('date', value.toISOString());
    }
    if (typeof value !== 'object' || ancestors.has(value)) throw invalid();
    ancestors.add(value);
    const keys = Reflect.ownKeys(value);
    let encoded;
    if (Array.isArray(value)) {
      if (keys.length !== value.length + 1) throw invalid();
      encoded = Array.from({ length: value.length }, (_, index) => {
        const property = Object.getOwnPropertyDescriptor(value, index);
        if (!property?.enumerable || !Object.hasOwn(property, 'value')) throw invalid();
        return encode(property.value, [...path, index]);
      });
    } else {
      if (Object.getPrototypeOf(value) !== Object.prototype) throw invalid();
      encoded = Object.fromEntries(keys.map(key => {
        const property = Object.getOwnPropertyDescriptor(value, key);
        if (typeof key !== 'string' || !property.enumerable || !Object.hasOwn(property, 'value')) throw invalid();
        return [key, encode(property.value, [...path, key])];
      }));
    }
    ancestors.delete(value);
    return encoded;
  }
  const records = encode(data, []);
  const recordCounts = Object.fromEntries(BACKUP_STORES.map(name => [name, data[name].length]));
  const json = JSON.stringify({
    app: 'DELTA', formatVersion: BACKUP_FORMAT_VERSION, dbVersion, exportedAt: exportedAt.toISOString(),
    recordCounts, valueTypes, data: records,
  }, null, 2) + '\n';
  if (new TextEncoder().encode(json).byteLength > MAX_BACKUP_BYTES) throw new RangeError('バックアップが64 MiBを超えています。');
  return json;
}

export function exportFileName(csv, date = new Date()) {
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, '0')).join('');
  return 'DELTA_' + (csv ? 'records_' : 'backup_') + localDate(date) + '_' + time + (csv ? '.csv' : '.json');
}

export function snapshotSignature(snapshot) {
  return createBackupJson(snapshot, new Date(0));
}
