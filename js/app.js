import {
  deleteWeightRecord, getAllWeightRecords, localDate, onCorrectionChange, saveWeightRecord,
} from './db.js';
import { refreshCalorieView } from './calories.js';
import { loadSettingsScreen } from './settings.js';
import { buildAnalysisData, calendarDate, calendarDay } from './analysis.js';
import { renderChart } from './charts.js';
import { renderValue } from './ui.js';
import { refreshAnalysisView, selectAnalysisTab } from './analysis-view.js';
import { refreshCorrectionView, startCorrectionReview } from './correction-view.js';
import { refreshForecastView } from './forecast-view.js';
import './backup-view.js';
import './restore-view.js';
import './backup-reminder-view.js';
export { syncThemeColor } from './ui.js';

const screens = document.querySelectorAll('[data-screen]');
const navButtons = document.querySelectorAll('[data-target]');
const recordDate = document.querySelector('#record-date');
const byId = (id) => document.getElementById(id);
const todayEdit = byId('today-weight-edit');
const selectedEdit = byId('selected-weight-edit');
const selectedDelete = byId('selected-weight-delete');
const history = byId('weight-history');
const status = byId('weight-status');
const dialog = byId('weight-dialog');
const input = byId('weight-input');
const errorMessage = byId('weight-error');
const formButtons = dialog.querySelectorAll('button');

let records = [];
let recordsReady = false;
let saving = false;
let deleting = false;
let editing = null;
let homeChartDay;
let recordsRequest = 0;

recordDate.value = recordDate.max = localDate();

function showScreen(screenId) {
  renderSummary();
  for (const screen of screens) {
    screen.hidden = screen.id !== screenId;
  }

  for (const button of navButtons) {
    if (button.dataset.target === screenId) {
      button.setAttribute('aria-current', 'page');
    } else {
      button.removeAttribute('aria-current');
    }
  }

  document.getElementById(`${screenId}-title`).focus({ preventScroll: true });
  window.scrollTo(0, 0);
  loadSettingsScreen(screenId);
  if (screenId === 'analysis') void refreshAnalysisView();
  if (['home', 'goals', 'analysis'].includes(screenId)) void refreshCorrectionView();
  if (['home', 'goals', 'analysis'].includes(screenId)) void refreshForecastView();
}

for (const button of navButtons) {
  button.addEventListener('click', () => showScreen(button.dataset.target));
}
byId('quick-record').addEventListener('click', () => {
  recordDate.value = localDate();
  showScreen('records');
});
for (const [id, offset] of [['record-previous', -1], ['record-next', 1]]) {
  byId(id).addEventListener('click', () => {
    const today = localDate();
    const base = recordDate.value && recordDate.validity.valid ? recordDate.value : today;
    const next = calendarDate(calendarDay(base) + offset);
    if (next < recordDate.min || next > today) return;
    recordDate.value = next;
    renderSummary();
  });
}
byId('home-goal-open').addEventListener('click', () => showScreen('goals'));
byId('backup-reminder-open').addEventListener('click', () => {
  showScreen('settings');
  byId('settings-backup').open = true;
  byId('export-title').focus();
});
byId('home-correction-open').addEventListener('click', () => {
  showScreen('goals');
  byId('goal-correction-title').focus();
});
byId('analysis-record-open').addEventListener('click', () => showScreen('records'));
byId('home-forecast-open').addEventListener('click', () => {
  selectAnalysisTab('weight');
  showScreen('analysis');
  byId('analysis-forecast-title').focus();
});

function weightText(record) {
  return record ? `${record.weight.toFixed(1)} kg` : '—';
}

function findRecord(date) {
  return records.find((record) => record.date === date) ?? null;
}

function renderSummary() {
  const today = localDate();
  const [latest, previous] = records;
  const todayRecord = findRecord(today);
  const selected = findRecord(recordDate.value);
  const change = previous ? Number((latest.weight - previous.weight).toFixed(1)) : null;

  if (recordsReady && homeChartDay !== today) {
    homeChartDay = today;
    const data = buildAnalysisData({ today, period: 14, weights: records });
    renderChart(byId('home-weight-chart'), data, 'weight', { compact: true, showTarget: false, showMovingAverage: false });
  }
  recordDate.max = today;
  renderValue(byId('current-weight'), latest ? weightText(latest) : recordsReady ? '未記録' : '—');
  byId('record-next').disabled = !recordDate.value || recordDate.value >= today;
  byId('record-previous').disabled = recordDate.value === recordDate.min;
  const lastDate = byId('last-weight-date');
  lastDate.dateTime = latest?.date ?? '';
  lastDate.textContent = latest?.date ?? '';
  byId('last-weight-row').hidden = !latest;
  byId('home-change-row').hidden = change === null;
  byId('weight-change').textContent = change === null ? '—' : `${change > 0 ? '+' : ''}${change.toFixed(1)} kg`;
  byId('today-weight-status').textContent = todayRecord ? '記録済み' : recordsReady ? '未記録' : '—';
  todayEdit.textContent = todayRecord ? '今日の体重を修正' : '体重を記録';
  todayEdit.disabled = !recordsReady || deleting;

  renderValue(byId('selected-weight'), weightText(selected));
  selectedEdit.textContent = selected ? '体重を修正' : '体重を記録';
  selectedEdit.disabled = !recordsReady || deleting || !recordDate.value || !recordDate.validity.valid;
  selectedDelete.hidden = !selected;
  selectedDelete.disabled = !recordsReady || deleting;
  void refreshCalorieView();
}

function renderRecords() {
  homeChartDay = undefined;
  renderSummary();
  byId('weight-empty').hidden = !recordsReady || records.length > 0;
  const items = records.map((record) => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const date = document.createElement('time');
    const weight = document.createElement('span');
    button.type = 'button';
    button.dataset.date = record.date;
    date.dateTime = date.textContent = record.date;
    weight.textContent = weightText(record);
    button.append(date, weight);
    item.className = 'actions';
    item.append(button);
    return item;
  });
  history.replaceChildren(...items);
}

function setMessage(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

async function refreshRecords() {
  const request = ++recordsRequest;
  try {
    const loaded = await getAllWeightRecords();
    if (request !== recordsRequest) return recordsReady;
    records = loaded.reverse();
    recordsReady = true;
    renderRecords();
    return true;
  } catch {
    if (request !== recordsRequest) return recordsReady;
    recordsReady = false;
    renderSummary();
    return false;
  }
}

function openWeightForm(date) {
  if (!recordsReady || deleting || dialog.open || !date || date > localDate()) return;
  const existing = findRecord(date);
  editing = { date, existing };
  byId('weight-dialog-title').textContent = existing ? '体重を修正' : '体重を記録';
  const dateLabel = byId('weight-dialog-date');
  dateLabel.dateTime = dateLabel.textContent = date;
  input.value = (existing ?? records[0])?.weight.toFixed(1) ?? '';
  input.removeAttribute('aria-invalid');
  setMessage(errorMessage, '');
  dialog.showModal();
}

function readWeight() {
  const text = input.value.trim().replace(',', '.');
  const value = Number(text);
  return /^\d+(?:\.\d)?$/.test(text) && Number.isFinite(value) && value > 0 ? value : null;
}

function stepWeight(direction) {
  const current = input.value.trim() ? readWeight() : 0;
  if (current === null) {
    showInputError('体重を0.1 kg単位の数値で入力してください。');
    return;
  }
  const next = current + direction * 0.1;
  if (next > 0) input.value = next.toFixed(1);
  clearInputError();
}

function clearInputError() {
  input.removeAttribute('aria-invalid');
  setMessage(errorMessage, '');
}

function showInputError(message) {
  input.setAttribute('aria-invalid', 'true');
  setMessage(errorMessage, message);
  input.focus();
}

todayEdit.addEventListener('click', () => openWeightForm(localDate()));
selectedEdit.addEventListener('click', () => openWeightForm(recordDate.value));
recordDate.addEventListener('input', renderSummary);
history.addEventListener('click', (event) => {
  const button = event.target.closest('button[data-date]');
  if (!button) return;
  recordDate.value = button.dataset.date;
  renderSummary();
  recordDate.focus();
});
input.addEventListener('input', clearInputError);
byId('weight-minus').addEventListener('click', () => stepWeight(-1));
byId('weight-plus').addEventListener('click', () => stepWeight(1));
byId('weight-cancel').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => {
  if (saving) event.preventDefault();
});

byId('weight-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (saving || !dialog.open) return;
  const weight = readWeight();
  if (weight === null) {
    showInputError('0より大きい体重を0.1 kg単位で入力してください。');
    return;
  }

  const { date, existing } = editing;
  if (existing && !window.confirm(`${date} の記録（${weightText(existing)}）を ${weight.toFixed(1)} kg に変更しますか？`)) return;

  saving = true;
  input.readOnly = true;
  for (const button of formButtons) button.disabled = true;
  setMessage(errorMessage, '');
  try {
    await saveWeightRecord(date, weight, existing);
    recordDate.value = date;
    const refreshed = await refreshRecords();
    dialog.close();
    setMessage(status, refreshed ? '体重を保存しました。' : '体重は保存されました。表示を更新できないため、ページを再読み込みしてください。');
  } catch (error) {
    setMessage(errorMessage, `体重を保存できませんでした。${error.message}`);
    await refreshRecords();
  } finally {
    saving = false;
    input.readOnly = false;
    for (const button of formButtons) button.disabled = false;
  }
});

selectedDelete.addEventListener('click', async () => {
  const record = findRecord(recordDate.value);
  if (!recordsReady || deleting || !record) return;
  if (!window.confirm(`${record.date} の記録（${weightText(record)}）を削除しますか？`)) return;
  deleting = true;
  renderSummary();
  try {
    await deleteWeightRecord(record.date, record);
    const refreshed = await refreshRecords();
    setMessage(status, refreshed ? '体重記録を削除しました。' : '記録は削除されました。表示を更新できないため、ページを再読み込みしてください。');
  } catch (error) {
    const refreshed = await refreshRecords();
    setMessage(status, refreshed
      ? `記録を削除できませんでした。${error.message}`
      : '記録を削除できませんでした。ページを再読み込みしてください。');
  } finally {
    deleting = false;
    renderSummary();
  }
});

onCorrectionChange(({ detail }) => {
  if (!detail?.remote) return;
  if (detail.store === 'weightRecords') void refreshRecords();
  if (detail.store === 'calorieRecords') void refreshCalorieView(true);
});

void startCorrectionReview();
void refreshForecastView();
if (!await refreshRecords()) {
  throw new Error('体重記録を読み込めませんでした。');
}
