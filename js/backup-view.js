import { createBackupJson, createRecordsCsv, exportFileName } from './backup.js';
import { localDate, readExportSnapshot } from './db.js';
import { LAST_EXPORT_KEY, REMINDER_CHANGE, updateReminder } from './backup-reminder.js';

const byId = id => document.getElementById(id);
const csvButton = byId('export-csv');
const jsonButton = byId('export-json');
const from = byId('export-from');
const to = byId('export-to');
const status = byId('export-status');
let busy = false;

function refreshLastExport() {
  const output = byId('last-backup-export');
  try {
    const stored = localStorage.getItem(LAST_EXPORT_KEY);
    const date = stored ? new Date(stored) : null;
    output.textContent = date && Number.isFinite(date.getTime()) ? date.toLocaleString('ja-JP') : '未出力';
  } catch {
    output.textContent = '確認できません';
  }
}

function requestDownload(text, mime, filename) {
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  link.href = url;
  link.download = filename;
  link.hidden = true;
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

export function downloadJsonBackup(snapshot, now = new Date()) {
  const text = createBackupJson(snapshot, now);
  requestDownload(text, 'application/json;charset=utf-8', exportFileName(false, now));
  recordBackupExport(false);
}

function recordBackupExport(confirmable) {
  try {
    const now = new Date();
    const timestamp = now.toISOString();
    localStorage.setItem(LAST_EXPORT_KEY, timestamp);
    updateReminder(localStorage, confirmable ? 'output' : 'clear-output', { now, value: timestamp });
    refreshLastExport();
    return true;
  } catch {
    refreshLastExport();
    return false;
  } finally {
    window.dispatchEvent(new Event(REMINDER_CHANGE));
  }
}

async function exportFile(csv) {
  if (busy) return;
  const now = new Date();
  const today = localDate(now);
  from.max = to.max = today;
  if (csv && (!from.reportValidity() || !to.reportValidity())) return;
  const period = { today, from: from.value, to: to.value };
  busy = csvButton.disabled = jsonButton.disabled = true;
  if (!csv) {
    try { updateReminder(localStorage, 'clear-output'); } catch { /* ファイルの出力は続行する。 */ }
    window.dispatchEvent(new Event(REMINDER_CHANGE));
  }
  status.textContent = '記録を読み取っています。';
  let failure = '記録の読み取りに失敗しました。もう一度お試しください。';
  try {
    const snapshot = await readExportSnapshot({ csv });
    failure = csv ? 'CSVを作成できませんでした。出力期間を確認してください。'
      : 'バックアップに保持できない値があるため、JSONを作成できませんでした。';
    const records = csv ? createRecordsCsv(snapshot.data, period) : null;
    const text = csv ? records.text : createBackupJson(snapshot, now);
    failure = 'ダウンロードを開始できませんでした。ブラウザーの設定を確認してください。';
    requestDownload(text, csv ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8', exportFileName(csv, now));
    if (csv) {
      const { invalid, future } = records.excluded;
      status.textContent = 'CSVの出力を要求しました。' + (records.rowCount ? records.rowCount + '日分。' : '記録がないためヘッダーのみです。') +
        (invalid ? '無効な記録を' + invalid + '件除外しました。' : '') +
        (future ? '未来日の記録を' + future + '件除外しました。' : '');
    } else {
      status.textContent = recordBackupExport(true) ? 'JSONの出力を要求しました。保存先でファイルを確認してください。'
        : 'JSONの出力を要求しました。最終出力日時を記録できませんでした、または保存確認を準備できませんでした。';
    }
  } catch {
    status.textContent = failure;
  } finally {
    busy = csvButton.disabled = jsonButton.disabled = false;
  }
}

csvButton.addEventListener('click', () => void exportFile(true));
jsonButton.addEventListener('click', () => void exportFile(false));
window.addEventListener('storage', event => {
  if (event.key === LAST_EXPORT_KEY || event.key === null) refreshLastExport();
});
refreshLastExport();
