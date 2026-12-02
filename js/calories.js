import {
  addCalories, calculateTotalCalories, deleteCalorieEntry, deleteCalorieRecord, getCalorieRecord,
  localDate, setCalorieFinalized, setCalorieTotal, updateCalorieEntry,
} from './db.js';

import { renderValue } from './ui.js';

const byId = (id) => document.getElementById(id);
const dateInput = byId('record-date');
const dialog = byId('calorie-dialog');
const fields = byId('calorie-fields');
const mode = byId('calorie-mode');
const input = byId('calorie-input');
const memo = byId('calorie-memo');
const history = byId('calorie-history');
const status = byId('calorie-status');
const error = byId('calorie-error');
const addForm = byId('calorie-add-form');
const addFields = addForm.querySelector('fieldset');
const addInput = byId('calorie-add-input');
const addMemo = byId('calorie-add-memo');
const addError = byId('calorie-add-error');
const deleteDay = byId('selected-calorie-delete');
const drafts = new Map();
let inputDay;
const clock = new Intl.DateTimeFormat('ja-JP', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const controls = {
  today: { edit: byId('today-calorie-edit'), finalize: byId('today-calorie-finalize'), label: '今日' },
  selected: { edit: byId('selected-calorie-edit'), finalize: byId('selected-calorie-finalize'), label: '選択日' },
};

let requestedDates;
let view;
let busy = false;
let draft;

export function getRenderedTodayCalories() {
  return view?.today === localDate() ? calculateTotalCalories(view.todayRecord) : null;
}

function message(element, text) {
  element.textContent = text;
  element.hidden = !text;
}

function totalText(record) {
  const total = calculateTotalCalories(record);
  return total === null ? '未記録' : `${total} kcal`;
}

function renderSummary(key, record, ready) {
  renderValue(byId(`${key}-calories`), ready ? totalText(record) : '—');
  byId(`${key}-calorie-state`).textContent = !record ? '' : record.finalized ? '確定済み' : '入力中';
  const { edit, finalize, label } = controls[key];
  edit.disabled = busy || !ready;
  finalize.disabled = busy || !ready || !record;
  finalize.textContent = record?.finalized ? `${label}の確定を解除` : `${label}のカロリーを確定`;
}

function render() {
  renderSummary('today', view?.todayRecord, Boolean(view));
  document.dispatchEvent(new Event('today-calories-rendered'));
  renderSummary('selected', view?.selectedRecord, Boolean(view?.selected));
  const selected = dateInput.validity.valid ? dateInput.value : '';
  if (inputDay !== selected) {
    inputDay = selected;
    const pending = drafts.get(selected);
    addInput.value = pending?.text ?? '';
    addMemo.value = pending?.memo ?? '';
    reportAddError(pending?.error ?? '');
  }
  addFields.disabled = busy || !view?.selected;
  deleteDay.hidden = !view?.selectedRecord;
  deleteDay.disabled = busy;
  const entries = view?.selectedRecord?.entries ?? [];
  byId('calorie-empty').hidden = !view?.selected || entries.length > 0;
  history.replaceChildren(...entries.map((entry) => {
    const item = document.createElement('li');
    const description = document.createElement('p');
    const time = document.createElement('time');
    time.dateTime = entry.createdAt;
    time.textContent = clock.format(new Date(entry.createdAt));
    description.append(time, `　${entry.calories} kcal（${entry.type === 'direct' ? '合計入力' : '加算'}）`);
    item.append(description);
    if (entry.memo) {
      const note = document.createElement('p');
      note.textContent = entry.memo;
      item.append(note);
    }
    const actions = document.createElement('div');
    actions.className = 'actions';
    for (const [action, label] of [['edit', '修正'], ['delete', '削除']]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.dataset.action = action;
      button.dataset.id = entry.id;
      button.disabled = busy;
      actions.append(button);
    }
    item.append(actions);
    return item;
  }));
}

export async function refreshCalorieView(force = false) {
  const today = localDate();
  dateInput.max = today;
  const selected = dateInput.value && dateInput.validity.valid ? dateInput.value : '';
  if (!force && requestedDates?.today === today && requestedDates.selected === selected) return;
  const request = { today, selected };
  requestedDates = request;
  if (view?.today !== today || view.selected !== selected) {
    view = undefined;
    render();
  }
  try {
    const todayRead = getCalorieRecord(today);
    const selectedRead = selected === today ? todayRead : selected ? getCalorieRecord(selected) : null;
    const [todayRecord, selectedRecord] = await Promise.all([todayRead, selectedRead]);
    if (request === requestedDates) {
      view = { ...request, todayRecord, selectedRecord };
      render();
    }
    return true;
  } catch {
    if (request === requestedDates) {
      requestedDates = undefined;
      view = undefined;
      render();
      message(status, 'カロリー記録を読み込めませんでした。ページを再読み込みしてください。');
    }
    return false;
  }
}

async function currentDay(key) {
  if (busy || dialog.open) return null;
  const today = localDate();
  if (view?.today !== today || view.selected !== dateInput.value) await refreshCalorieView(true);
  if (busy || dialog.open || view?.today !== localDate()) return null;
  if (key === 'today') return { date: view.today, expected: view.todayRecord };
  return view.selected && view.selected === dateInput.value
    ? { date: view.selected, expected: view.selectedRecord } : null;
}

function openForm(day, entry, initialMode = 'addition') {
  draft = { ...day, entry };
  byId('calorie-dialog-title').textContent = entry ? 'カロリー入力を修正' : 'カロリーを記録';
  const date = byId('calorie-dialog-date');
  date.dateTime = date.textContent = day.date;
  byId('calorie-dialog-total').textContent = totalText(day.expected);
  byId('calorie-mode-field').hidden = Boolean(entry);
  byId('calorie-mode-field').open = false;
  mode.value = entry?.type ?? initialMode;
  input.value = entry?.calories ?? '';
  memo.value = entry?.memo ?? '';
  message(error, '');
  input.removeAttribute('aria-invalid');
  dialog.showModal();
}

function confirmChanges(day, instruction = '') {
  const release = day.expected?.finalized ? '確定を解除します。' : '';
  if (!instruction && !release) return true;
  return window.confirm(`${day.date} のカロリー記録を変更しますか？\n${[instruction, release].filter(Boolean).join('\n')}`);
}

async function mutate(operation, success, { form = false, reportFailure, onSuccess } = {}) {
  busy = true;
  fields.disabled = form;
  render();
  try {
    await operation();
    onSuccess?.();
    const refreshed = await refreshCalorieView(true);
    if (form) dialog.close();
    message(status, refreshed ? success : `${success}表示を更新できないため、ページを再読み込みしてください。`);
  } catch (failure) {
    await refreshCalorieView(true);
    const text = `カロリー記録を変更できませんでした。${failure.message}`;
    if (reportFailure) reportFailure(text);
    else message(form ? error : status, text);
  } finally {
    busy = false;
    fields.disabled = false;
    render();
  }
}

for (const [key, { edit, finalize }] of Object.entries(controls)) {
  edit.addEventListener('click', async () => {
    const day = await currentDay(key);
    if (day && !dialog.open && !busy) openForm(day, null, key === 'selected' ? 'direct' : 'addition');
  });
  finalize.addEventListener('click', async () => {
    const day = await currentDay(key);
    if (!day?.expected || dialog.open || busy) return;
    const finalized = !day.expected.finalized;
    if (!finalized && !confirmChanges(day)) return;
    void mutate(() => setCalorieFinalized(day.date, finalized, day),
      finalized ? 'カロリー記録を確定しました。' : 'カロリー記録の確定を解除しました。');
  });
}

function reportAddError(text) {
  message(addError, text);
  if (text) addInput.setAttribute('aria-invalid', 'true');
  else addInput.removeAttribute('aria-invalid');
}

addForm.addEventListener('input', () => {
  drafts.set(inputDay, { text: addInput.value, memo: addMemo.value });
  reportAddError('');
});

addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const date = inputDay;
  const day = await currentDay('selected');
  if (!day || day.date !== date || busy || dialog.open) return;
  const text = addInput.value.trim();
  const calories = Number(text);
  const memo = addMemo.value;
  const pending = drafts.get(date) ?? { text: addInput.value, memo };
  drafts.set(date, pending);
  const reportFailure = (error) => {
    pending.error = error;
    if (inputDay === date) reportAddError(error);
    else message(status, `${date} の追加入力。 ${error}`);
  };
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(calories) || calories < 1) {
    reportFailure('1以上の整数を入力してください。');
    addInput.focus();
    return;
  }
  if (!confirmChanges(day)) return;
  pending.id ??= crypto.randomUUID();
  pending.error = '';
  reportAddError('');
  void mutate(() => addCalories(date, calories, { memo, entryId: pending.id,
    expected: day.expected, allowUnfinalize: true }), 'カロリーを保存しました。', {
    reportFailure,
    onSuccess() {
      drafts.delete(date);
      if (inputDay === date) {
        addInput.value = addMemo.value = '';
        reportAddError('');
      }
    },
  });
});

deleteDay.addEventListener('click', async () => {
  const day = await currentDay('selected');
  if (!day?.expected || busy || dialog.open || !confirmChanges(day, '1日分のカロリー記録をすべて削除します。')) return;
  void mutate(() => deleteCalorieRecord(day.date, { ...day, allowUnfinalize: true }), 'カロリー記録を削除しました。');
});

history.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  const day = await currentDay('selected');
  const entry = day?.expected?.entries.find((item) => item.id === button.dataset.id);
  if (!entry || dialog.open || busy) return;
  if (button.dataset.action === 'edit') {
    openForm(day, entry);
  } else if (confirmChanges(day, `${entry.calories} kcal の入力履歴を削除します。`)) {
    void mutate(() => deleteCalorieEntry(day.date, entry.id, { ...day, allowUnfinalize: true }),
      'カロリー入力を削除しました。');
  }
});

input.addEventListener('input', () => {
  message(error, '');
  input.removeAttribute('aria-invalid');
});
byId('calorie-cancel').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });

byId('calorie-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy || !dialog.open) return;
  const text = input.value.trim();
  const calories = Number(text);
  const type = draft.entry?.type ?? mode.value;
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(calories) || (type === 'addition' && calories === 0)) {
    message(error, type === 'addition' ? '1以上の整数を入力してください。' : '0以上の整数を入力してください。');
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  if (draft.date > localDate()) {
    message(error, '未来の日付には記録できません。');
    return;
  }
  const replacement = !draft.entry && type === 'direct' && draft.expected
    ? '上書きすると、この日の既存の個別入力履歴がすべて失われます。' : '';
  if (!confirmChanges(draft, replacement)) return;

  const { date, entry, expected } = draft;
  const options = { memo: memo.value, expected, allowUnfinalize: true };
  if (!entry && type === 'addition') {
    if (draft.submission?.calories !== calories || draft.submission?.memo !== memo.value) {
      draft.submission = { calories, memo: memo.value, id: crypto.randomUUID() };
    }
    options.entryId = draft.submission.id;
  }
  message(error, '');
  input.removeAttribute('aria-invalid');
  void mutate(() => {
    if (entry) return updateCalorieEntry(date, entry.id, calories, options);
    if (type === 'direct') return setCalorieTotal(date, calories, options);
    return addCalories(date, calories, options);
  }, 'カロリーを保存しました。', { form: true });
});

window.addEventListener('focus', () => { if (!busy) void refreshCalorieView(true); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && !busy) void refreshCalorieView(true);
});
window.setInterval(() => {
  if (!busy && requestedDates?.today !== localDate()) void refreshCalorieView();
}, 15000);
