import { snapshotSignature } from './backup.js';
import { downloadJsonBackup } from './backup-view.js';
import { BACKUP_STORES, onCorrectionChange, onRestoreComplete, readExportSnapshot, restoreBackupFile } from './db.js';
import { MAX_RESTORE_BYTES, parseRestoreBackup } from './restore.js';

const get = id => document.getElementById(id);
const input = get('restore-file');
const preview = get('restore-preview');
const output = get('restore-backup');
const saved = get('restore-saved');
const consent = get('restore-consent');
const submit = get('restore-submit');
const status = get('restore-status');
const names = ['体重', '摂取カロリー', 'プロフィール', '目標', '補正履歴'];
let selection;
let revision = 0;
let busy = false;

function render() {
  preview.hidden = !selection;
  input.disabled = busy;
  output.disabled = busy;
  saved.disabled = busy || !selection?.savedRequest;
  consent.disabled = busy;
  submit.disabled = busy || !selection || !consent.checked ||
    (selection.hasData && !(selection.savedRequest && saved.checked));
  get('restore-saved-row').hidden = output.hidden = !selection?.hasData;
}

function reset(message) {
  revision++;
  selection = undefined;
  saved.checked = consent.checked = false;
  status.textContent = message;
  render();
}

async function verifyCurrent() {
  const selected = selection;
  if (!selected || busy) return;
  try {
    const current = await readExportSnapshot();
    if (!busy && selected === selection && snapshotSignature(current) !== selected.signature) {
      input.value = '';
      reset('現在のデータが変更されました。ファイル選択とバックアップをやり直してください。');
    }
  } catch {
    if (!busy && selected === selection) {
      input.value = '';
      reset('現在のデータを確認できません。ファイルを選び直してください。');
    }
  }
}

input.addEventListener('change', async () => {
  reset('ファイルを検証しています。');
  const token = revision;
  const file = input.files[0];
  if (!file) { reset(''); return; }
  try {
    if (file.size === 0 || file.size > MAX_RESTORE_BYTES) throw new Error('空のファイル、または64 MiBを超えるファイルです。');
    const buffer = await file.arrayBuffer();
    const plan = parseRestoreBackup(buffer);
    const current = await readExportSnapshot();
    if (token !== revision) return;
    const signature = snapshotSignature(current);
    const hasData = BACKUP_STORES.some(name => current.data[name].length > 0);
    selection = { buffer, signature, hasData, savedRequest: false };
    get('restore-summary').textContent = file.name + ' ／ ' + new Date(plan.exportedAt).toLocaleString('ja-JP') +
      ' ／ 形式 ' + plan.formatVersion + ' ／ 記録期間 ' + (plan.firstDate ? plan.firstDate + ' ～ ' + plan.lastDate : '記録なし');
    const list = get('restore-counts');
    list.replaceChildren(...BACKUP_STORES.map((name, index) => {
      const item = document.createElement('li');
      item.textContent = names[index] + '　' + current.data[name].length + ' → ' + plan.recordCounts[name] + '件';
      return item;
    }));
    status.textContent = hasData ? '現在のデータをバックアップし、保存先でファイルを確認してください。'
      : '現在の全5ストアが空のため、復元前バックアップを省略できます。';
    render();
  } catch (error) {
    if (token === revision) reset('検証できませんでした。' + error.message);
  }
});

output.addEventListener('click', async () => {
  if (!selection?.hasData || busy) return;
  busy = true;
  selection.savedRequest = saved.checked = consent.checked = false;
  render();
  try {
    const snapshot = await readExportSnapshot();
    if (snapshotSignature(snapshot) !== selection.signature) {
      input.value = '';
      reset('現在のデータが変更されました。ファイルを選び直してください。');
      return;
    }
    downloadJsonBackup(snapshot);
    selection.savedRequest = true;
    status.textContent = 'バックアップの出力を要求しました。ファイルを保存できたことを確認してください。';
  } catch {
    status.textContent = '復元前バックアップを出力できませんでした。';
  } finally {
    busy = false;
    render();
    void verifyCurrent();
  }
});

for (const checkbox of [saved, consent]) checkbox.addEventListener('change', render);
get('restore-cancel').addEventListener('click', () => {
  if (busy) return;
  input.value = '';
  reset('復元をキャンセルしました。');
});

submit.addEventListener('click', async () => {
  render();
  if (submit.disabled) return;
  busy = true;
  render();
  try {
    const completedAt = await restoreBackupFile(selection.buffer, selection.signature);
    try { sessionStorage.setItem('DELTA:restoreNotice', completedAt); } catch { /* 画面は再読込する。 */ }
    location.reload();
  } catch (error) {
    input.value = '';
    reset('復元できませんでした。' + error.message);
  } finally {
    busy = false;
    render();
  }
});

onRestoreComplete(() => location.reload());
onCorrectionChange(() => void verifyCurrent());
window.addEventListener('focus', () => void verifyCurrent());
try {
  const completedAt = sessionStorage.getItem('DELTA:restoreNotice');
  if (completedAt) {
    sessionStorage.removeItem('DELTA:restoreNotice');
    get('restore-completion').textContent = 'データを復元しました。復元完了日時 ' + new Date(completedAt).toLocaleString('ja-JP');
    get('restore-completion').hidden = false;
  }
} catch { /* ストレージが利用できなくても復元操作は表示する。 */ }
render();
