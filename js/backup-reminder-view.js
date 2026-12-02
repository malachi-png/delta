import { localDate } from './calculator.js';
import { hasDailyRecords, onCorrectionChange, RESTORE_EVENT_KEY } from './db.js';
import { LAST_EXPORT_KEY, REMINDER_CHANGE, REMINDER_KEY, readReminder, updateReminder } from './backup-reminder.js';

const get = id => document.getElementById(id);
const notice = get('backup-reminder');
const enabled = get('backup-reminder-enabled');
const confirm = get('backup-confirm');
const feedback = get('backup-reminder-status');
const keys = [REMINDER_KEY, LAST_EXPORT_KEY, RESTORE_EVENT_KEY];
let shown;
let hasRecords = false;
let requestedDay;
let request = 0;

function render(status, generation) {
  shown = status;
  enabled.checked = status.enabled;
  enabled.disabled = false;
  notice.hidden = !status.visible;
  confirm.disabled = !status.pending;
  get('last-backup-confirmed').textContent = status.confirmedAt
    ? new Date(status.confirmedAt).toLocaleString('ja-JP') + (status.effectiveConfirmation ? '' : '（通知の基準外）')
    : '未確認';
  get('next-backup-reminder').textContent = status.enabled ? status.next ?? '記録開始後に設定' : '無効';
  const restored = new Date(generation || NaN);
  get('last-restore-completed').textContent = Number.isFinite(restored.getTime())
    ? restored.toLocaleString('ja-JP') : '未実施';
}

function refreshStorage() {
  try {
    const { status, context } = readReminder(localStorage, hasRecords);
    const current = status.needsStart ? updateReminder(localStorage, 'initialize', { hasRecords }) : status;
    render(current, context.generation);
  } catch {
    notice.hidden = true;
    enabled.disabled = confirm.disabled = true;
    feedback.textContent = 'バックアップ通知の設定を読み込みまたは保存できません。';
  }
}

async function refresh() {
  const token = ++request;
  requestedDay = localDate();
  try {
    const found = await hasDailyRecords();
    if (token !== request) return;
    hasRecords = found;
    refreshStorage();
  } catch {
    if (token !== request) return;
    notice.hidden = true;
    feedback.textContent = 'バックアップ通知に必要な記録を確認できません。';
  }
}

function change(action, value, success = '') {
  try {
    updateReminder(localStorage, action, { hasRecords, value });
    feedback.textContent = success;
  } catch (error) {
    feedback.textContent = action === 'confirm' && error.message.includes('出力し直して')
      ? error.message : '設定を保存できませんでした。';
  }
  refreshStorage();
}

enabled.addEventListener('change', () => change('toggle', enabled.checked));
confirm.addEventListener('click', () => change('confirm', shown?.pending, 'ファイルの保存を利用者が確認した日時を記録しました。'));
get('backup-reminder-later').addEventListener('click', () => change('later'));
window.addEventListener(REMINDER_CHANGE, refreshStorage);
window.addEventListener('storage', event => {
  if (event.key === null || keys.includes(event.key)) refreshStorage();
});
window.addEventListener('focus', () => void refresh());
onCorrectionChange(() => void refresh());
window.setInterval(() => { if (localDate() !== requestedDay) void refresh(); }, 15000);
void refresh();
