import { calendarDate, calendarDay } from './analysis.js';
import { localDate } from './calculator.js';
import { RESTORE_EVENT_KEY } from './db.js';

export const REMINDER_KEY = 'DELTA:backupReminder';
export const LAST_EXPORT_KEY = 'DELTA:lastBackupExport';
export const REMINDER_CHANGE = 'delta-backup-reminder-change';
const DAYS = 30;

function validDay(value, today) {
  if (typeof value !== 'string' || value > today) return null;
  try { calendarDay(value); return value; } catch { return null; }
}

function validInstant(value, now) {
  if (typeof value !== 'string') return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value &&
    parsed.getTime() <= now.getTime() ? value : null;
}

export function reminderStatus(state, { today, generation, hasRecords, now }) {
  const current = state.generation === generation;
  const confirmedAt = validInstant(state.confirmed?.at, now);
  const confirmedDay = confirmedAt ? validDay(state.confirmed?.day, today) : null;
  const effectiveConfirmation = current && confirmedDay && state.confirmed.generation === generation;
  const started = current ? validDay(state.started, today) : null;
  const base = hasRecords ? (effectiveConfirmation ? confirmedDay : started ?? today) : null;
  const due = base ? calendarDate(calendarDay(base) + DAYS) : null;
  const enabled = state.enabled !== false;
  const snoozed = current && state.snoozed === today;
  const next = due && today >= due ? (snoozed ? calendarDate(calendarDay(today) + 1) : today) : due;
  return { enabled, due, next, confirmedAt, effectiveConfirmation: Boolean(effectiveConfirmation),
    needsStart: hasRecords && (!current || !started), pending: current ? validInstant(state.pending, now) : null,
    visible: Boolean(enabled && due && today >= due && !snoozed) };
}

export function readReminder(storage, hasRecords, now = new Date()) {
  const raw = storage.getItem(REMINDER_KEY);
  let state;
  try { state = JSON.parse(raw); } catch { /* 不正な値は初期設定を使用する。 */ }
  if (!state || typeof state !== 'object' || Array.isArray(state)) state = {};
  const today = localDate(now);
  const generation = storage.getItem(RESTORE_EVENT_KEY);
  const context = { today, generation, hasRecords, now };
  const status = reminderStatus(state, context);
  if (status.pending !== storage.getItem(LAST_EXPORT_KEY)) status.pending = null;
  return { state, context, status };
}

export function updateReminder(storage, action, { hasRecords = false, now = new Date(), value } = {}) {
  const { state, status, context } = readReminder(storage, hasRecords, now);
  const { today, generation } = context;
  const sameGeneration = state.generation === generation;
  const next = { enabled: status.enabled, generation, started: sameGeneration ? validDay(state.started, today) : null,
    snoozed: sameGeneration ? validDay(state.snoozed, today) : null,
    confirmed: state.confirmed, pending: status.pending };
  if (hasRecords && !next.started) next.started = today;
  switch (action) {
    case 'initialize':
      if (!hasRecords || !status.needsStart) return status;
      break;
    case 'toggle':
      next.enabled = value === true;
      break;
    case 'later':
      next.snoozed = today;
      break;
    case 'clear-output':
      next.pending = null;
      break;
    case 'output':
      if (value !== storage.getItem(LAST_EXPORT_KEY) || !validInstant(value, now)) throw new Error('出力日時を確認できません。');
      next.pending = value;
      break;
    case 'confirm':
      if (!status.pending || value !== status.pending) throw new Error('最新のJSONバックアップを出力し直してください。');
      next.confirmed = { at: now.toISOString(), day: today, generation };
      next.pending = null;
      next.snoozed = null;
      break;
  }
  storage.setItem(REMINDER_KEY, JSON.stringify(next));
  return reminderStatus(next, context);
}
