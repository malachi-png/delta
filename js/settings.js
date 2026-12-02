import {
  addCalendarMonths, calculateAge, getDraftGoal, getEndedGoals, getProfile,
  activateGoal, getGoalDisplay, localDate, onGoalChange, previewGoal, previewMaintenance, saveDraftGoal, saveProfile,
} from './db.js';
import { renderValue } from './ui.js';
import { getRenderedTodayCalories } from './calories.js';
import { isMaintenanceGoal, isOpenMaintenanceGoal } from './calculator.js';
import { summarizeMaintenance } from './analysis.js';

const byId = (id) => document.getElementById(id);
const profileForm = byId('profile-form');
const goalForm = byId('goal-form');
const activityDescriptions = [
  '', '座り仕事中心・運動なし', '軽い運動・散歩', '定期的な運動',
  '頻繁な運動・身体を使う仕事', '激しい運動・重労働',
];
let latestWeight = null;

function renderProfile() {
  const { birthDate, activityLevel } = profileForm.elements;
  birthDate.max = localDate();
  let age = null;
  if (birthDate.value && birthDate.validity.valid) {
    try { age = calculateAge(birthDate.value); } catch { /* 入力検証は保存時にも行う。 */ }
  }
  byId('profile-age').textContent = age === null ? '—' : age + '歳';
  byId('profile-minor-notice').hidden = age === null || (age >= 19 && age < 79);
  byId('activity-description').textContent = activityDescriptions[Number(activityLevel.value)];
}

function renderGoal(draft) {
  const { targetWeight, durationMonths } = goalForm.elements;
  const saved = !draft && !targetWeight.value && !durationMonths.value ? goalDisplay?.goal : null;
  const weight = targetWeight.validity.valid && targetWeight.valueAsNumber > 0
    ? targetWeight.valueAsNumber : saved?.targetWeight ?? null;
  const start = draft?.startDate ?? saved?.startDate ??
    (weight !== null && durationMonths.validity.valid ? localDate() : null);
  const months = durationMonths.validity.valid ? durationMonths.valueAsNumber : NaN;
  const target = saved?.targetDate ?? (start && Number.isInteger(months)
    ? (months === draft?.durationMonths ? draft.targetDate : addCalendarMonths(start, months))
    : null);
  const difference = latestWeight && weight !== null
    ? Number((latestWeight.weight - weight).toFixed(1)) : null;
  byId('goal-start-date').textContent = start ?? '—';
  byId('goal-target-date').textContent = isOpenMaintenanceGoal(saved) ? '期限なし' : target ?? '—';
  byId('goal-weight-difference-row').hidden = isMaintenanceGoal(saved);
  byId('goal-weight-difference').textContent = difference === null
    ? '—' : (difference > 0 ? '+' : '') + difference.toFixed(1) + ' kg';
}

function bindForm(form, fields, read, save, render, success) {
  const fieldset = form.querySelector('fieldset');
  const status = form.querySelector('[role="status"]') ?? byId('profile-status');
  let snapshot = null;
  let ready = false;
  let busy = false;

  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function restore() {
    for (const name of fields) form.elements[name].value = snapshot?.[name] ?? '';
    render(snapshot);
  }

  form.addEventListener('input', () => render(snapshot));
  form.addEventListener('reset', (event) => {
    event.preventDefault();
    if (!ready || busy || fieldset.disabled) return;
    restore();
    message('');
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!ready || busy || fieldset.disabled) return;
    for (const name of fields) {
      const field = form.elements[name];
      if (!field.validity.valid) {
        message(field.labels[0].textContent.trim() + 'の入力を確認してください。');
        field.focus();
        return;
      }
    }
    const values = Object.fromEntries(fields.map((name) => {
      const field = form.elements[name];
      return [name, field.value === '' ? null : field.type === 'number' || name === 'activityLevel'
        ? Number(field.value) : field.value];
    }));
    busy = fieldset.disabled = true;
    try {
      snapshot = await save(values, snapshot);
      restore();
      message(success);
    } catch (error) {
      message('保存できませんでした。' + error.message);
    } finally {
      busy = fieldset.disabled = false;
    }
  });

  return {
    get busy() { return busy || !ready; },
    get dirty() {
      return fields.some((name) => form.elements[name].value !== String(snapshot?.[name] ?? ''));
    },
    resetSnapshot() {
      snapshot = null;
      restore();
      message('');
    },
    async load() {
      if (ready || busy) return;
      busy = true;
      try {
        snapshot = await read();
        restore();
        message('');
        ready = true;
        fieldset.disabled = false;
      } catch {
        message('読み込めませんでした。画面を開き直してください。');
      } finally {
        busy = false;
      }
    },
    render: () => render(snapshot),
  };
}

const profile = bindForm(profileForm, ['birthDate', 'sex', 'height', 'activityLevel'],
  getProfile, saveProfile, renderProfile, '身体情報を保存しました。');
const goal = bindForm(goalForm, ['targetWeight', 'durationMonths'],
  getDraftGoal, saveDraftGoal, renderGoal, '目標の下書きを保存しました。');

export function loadSettingsScreen(screen) {
  void refreshGoalDisplay();
  if (screen === 'settings') {
    profile.render();
    void profile.load();
  }
  if (screen === 'goals') {
    goal.render();
    void goal.load();
  }
}

function renderSettingsWeights({ latest, first }) {
  latestWeight = latest;
  byId('goal-current-weight').textContent = latest ? latest.weight.toFixed(1) + ' kg' : '—';
  byId('goal-weight-notice').hidden = Boolean(latest);
  byId('profile-start-date').textContent = first?.date ?? '—';
  byId('profile-start-weight').textContent = first ? first.weight.toFixed(1) + ' kg' : '—';
  goal.render();
}

const eligibilityFields = document.querySelectorAll('[name="goal-eligibility"]');
const previewButton = byId('goal-preview');
const activateButton = byId('goal-activate');
const copyButton = byId('goal-copy');
let goalDisplay;
let preview;
let calculationMessage = '';
let operationPending = false;
let displayRequest = 0;
let displayedDay = localDate();
let goalRevision = 0;

const goalStates = {
  unset: '未設定', draft: '下書き。目標画面で計算結果を確認してください。',
  review: '再確認が必要です。目標画面で現在の条件を確認してください。',
  held: '安全条件により保留中です。目標画面で条件を確認してください。',
  reached: '目標体重に到達しました。',
  expired: '達成予定日を過ぎました。目標画面で再設定してください。',
  unavailable: '目標を読み込めませんでした。',
};

const warnings = {
  'missing-input': '身体情報・活動量・体重記録・目標の下書きを確認してください。',
  'invalid-input': '日付または入力値が無効です。身体情報、体重記録、目標を確認してください。',
  'invalid-result': '有効な推定結果が得られません。入力内容を確認してください。',
  age: '自動計算の対象は19〜78歳です。',
  eligibility: '対象条件を確認できない場合は自動計算を利用できません。',
  'eligibility-unconfirmed': '自動計算の対象条件を確認してください。',
  gain: '増量目標は初期版の自動計算の対象外です。',
  'bmi-minimum': '現在または目標のBMIが年齢別下限未満です。目標を見直し、医師や管理栄養士に相談してください。',
  consult: '現在のBMIが25未満のため、減量計画を保留しました。減量の必要性を医師や管理栄養士に相談してください。',
  deficit: '1日あたりの予定削減量が500 kcalを超えています。目標体重または期間を見直してください。',
  'weekly-loss': '週間の予定減量が基準体重の1%を超えています。目標体重または期間を見直してください。',
  'intake-minimum': '推定した摂取量がDELTAの下限を下回ります。目標体重または期間を見直してください。',
  'below-bmr': '推定した摂取量が推定基礎代謝量を下回ります。目標体重または期間を見直してください。',
  rounding: '1 kcal単位に丸めた結果が安全条件を満たしません。目標体重または期間を見直してください。',
};
const calculationStates = {
  missing: '入力不足', invalid: '不正入力', excluded: '対象外',
  held: '安全条件による保留', confirmation: '確認待ち', ready: '有効化可能',
};
const kcal = (value) => value == null ? '—' : Math.round(value) + ' kcal';
const weightText = (value) => value == null ? '—' : value.toFixed(1) + ' kg';
const timestamp = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
const measure = (value) => value == null ? '—' : value.toFixed(1);
let visibleTarget = null;

function renderCalorieDifference() {
  const intake = getRenderedTodayCalories();
  const delta = intake == null || visibleTarget == null ? null : intake - visibleTarget;
  const progress = byId('home-intake-progress');
  progress.hidden = delta === null || visibleTarget <= 0;
  if (!progress.hidden) {
    progress.max = visibleTarget;
    progress.value = Math.min(intake, visibleTarget);
    progress.setAttribute('aria-valuetext', `${intake} kcal ／ 目標 ${visibleTarget} kcal`);
  }
  byId('home-calorie-difference-row').hidden = delta === null;
  byId('home-calorie-comparison').textContent =
    delta < 0 ? '目標を下回る量 ' : delta > 0 ? '目標を上回る量 ' : '目標との差 ';
  byId('home-goal-difference').textContent = delta === null ? '—' : kcal(Math.abs(delta));
}

const historyList = byId('goal-history-list');
const historyDetails = historyList.closest('details');
let historyRequest = 0;

async function refreshGoalHistory() {
  const request = ++historyRequest;
  const status = byId('goal-history-status');
  try {
    const entries = await getEndedGoals();
    if (request !== historyRequest) return;
    status.textContent = entries.length ? '' : '過去の目標はありません。';
    historyList.replaceChildren(...entries.map((entry) => {
      const item = document.createElement('li');
      const mode = isMaintenanceGoal(entry) ? '維持' : '減量';
      item.textContent = `${entry.startDate} ／ ${mode} ${weightText(entry.targetWeight)} ／ ${entry.targetDate ?? '期限なし'}`;
      return item;
    }));
  } catch {
    if (request !== historyRequest) return;
    historyList.replaceChildren();
    status.textContent = '過去の目標を読み込めませんでした。';
  }
}

historyDetails.addEventListener('toggle', () => {
  if (historyDetails.open) void refreshGoalHistory();
});

const maintenanceCard = byId('goal-maintenance');
const maintenanceDetails = byId('goal-maintenance-transition');
const maintenanceEligibility = byId('maintenance-eligibility');
const maintenanceButton = byId('maintenance-activate');
const maintenanceProposal = byId('maintenance-proposal');
let maintenancePreview;
let maintenanceRequest = 0;
let maintenanceSaving = false;
let openedPreview;

function clearMaintenancePreview() {
  maintenanceRequest++;
  maintenancePreview = undefined;
  maintenanceEligibility.checked = false;
  maintenanceButton.disabled = true;
  maintenanceProposal.textContent = '';
}

function rangeText(range) {
  return range ? '参考範囲 ' + range.lower.toFixed(1) + '〜' + range.upper.toFixed(1) + ' kg'
    : 'BMIの安全条件を優先するため、参考範囲の表示を控えています。';
}

function renderMaintenance(display) {
  const maintenance = isMaintenanceGoal(display?.goal);
  const reached = display?.state === 'reached';
  maintenanceCard.hidden = !maintenance && !reached;
  maintenanceDetails.hidden = !reached;
  if (!reached && maintenanceDetails.open) {
    maintenanceDetails.open = false;
    clearMaintenancePreview();
  }
  if (reached) byId('goal-maintenance-summary').textContent = '目標に到達しました。希望する場合は維持モードへ移行できます。';
  if (!maintenance) return '';
  const summary = byId('goal-maintenance-summary');
  if (display.state !== 'active') {
    summary.textContent = goalStates[display.state] ?? '目標を確認してください。';
    return '';
  }
  const average = summarizeMaintenance(display.maintenanceWeights, display.today, display.maintenanceRange);
  const label = { within: '参考範囲内', above: '参考範囲より上', below: '参考範囲より下',
    insufficient: '記録不足で判定できません', unavailable: '参考範囲の表示を控えています' }[average.status];
  const period = average.date + 'までの7日間・' + average.weightCount + '日分';
  const averageText = average.averageWeight === null ? period : weightText(average.averageWeight) + '（' + period + '）';
  summary.textContent = '維持カロリー ' + kcal(display.goal.targetCalories) + '／日。基準 ' + weightText(display.goal.baselineWeight) + '。' +
    rangeText(display.maintenanceRange) + '。7日間平均 ' + averageText + '。' + label + '。';
  return '維持モード · ' + label;
}

maintenanceDetails.addEventListener('toggle', () => {
  if (!maintenanceDetails.open) clearMaintenancePreview();
});
maintenanceEligibility.addEventListener('change', async () => {
  const request = ++maintenanceRequest;
  maintenancePreview = undefined;
  maintenanceButton.disabled = true;
  maintenanceProposal.textContent = '';
  byId('maintenance-message').textContent = '';
  if (!maintenanceEligibility.checked || maintenanceSaving) return;
  try {
    const proposal = await previewMaintenance(true);
    if (request !== maintenanceRequest) return;
    const result = proposal.result;
    if (result.state !== 'ready') {
      maintenanceProposal.textContent = result.reasons.map(code => warnings[code] ?? '現在の条件では移行できません。').join(' ');
      return;
    }
    maintenancePreview = proposal;
    maintenanceProposal.textContent = '基準 ' + weightText(result.baselineWeight) + '（' + proposal.source.weight.date +
      '）。' + rangeText(result.maintenanceRange) + '。維持カロリー ' + kcal(result.targetCalories) + '／日。';
    maintenanceButton.disabled = false;
  } catch {
    if (request === maintenanceRequest) maintenanceProposal.textContent = '維持目標を確認できませんでした。';
  }
});
maintenanceButton.addEventListener('click', async () => {
  if (maintenanceSaving || !maintenanceEligibility.checked || !maintenancePreview) return;
  maintenanceSaving = true;
  maintenanceButton.disabled = maintenanceEligibility.disabled = true;
  try {
    await activateGoal(maintenancePreview, { approved: true, eligibility: true });
    byId('maintenance-message').textContent = '維持目標を有効化しました。';
  } catch {
    byId('maintenance-message').textContent = '移行できませんでした。最新の記録で内容を確認し直してください。';
  } finally {
    clearMaintenancePreview();
    maintenanceSaving = false;
    maintenanceEligibility.disabled = false;
    void refreshGoalDisplay();
  }
});

function renderGoalCalculation() {
  const saved = goalDisplay?.goal;
  const active = goalDisplay?.state === 'active';
  const example = preview?.result;
  const record = example ?? saved;
  const draft = preview?.source.draft;
  const start = record?.startDate;
  const end = record?.targetDate;
  const changed = example?.state === 'ready' && start !== draft?.startDate;
  const baselineDate = example ? preview.source.weight?.date : saved?.baselineWeightDate;
  const months = example ? draft?.durationMonths : saved?.durationMonths;
  const calculatedAt = example ? preview.calculatedAt : saved?.calculatedAt;
  const calories = example ? example.targetCalories : active ? saved.targetCalories : null;
  const maintenance = isMaintenanceGoal(saved);
  if (example && example !== openedPreview) byId('goal-result-details').open = true;
  openedPreview = example;
  const open = record?.targetDate === null && (example?.state === 'ready' || isOpenMaintenanceGoal(saved));
  const state = example ? calculationStates[example.state] : active ? (maintenance ? '維持モード' : '有効な目標') : goalStates[goalDisplay?.state];
  const reason = example?.reasons.map((code) => warnings[code]).join(' ');
  byId('goal-result-baseline').textContent = record?.baselineWeight == null
    ? '—' : weightText(record.baselineWeight) + '（' + baselineDate + '）';
  byId('goal-result-target').textContent = record?.targetWeight == null
    ? '—' : weightText(record.targetWeight) + (open ? '・期限なし' : '・' + months + 'か月');
  byId('goal-result-dates').textContent = open ? start + ' 〜（期限なし）' : start && end ? start + ' 〜 ' + end : '—';
  byId('goal-result-bmr').textContent = kcal(record?.estimatedBmr);
  byId('goal-result-tdee').textContent = kcal(record?.approvedExpenditure ?? record?.estimatedTdee);
  byId('goal-adjustment').textContent = record?.approvedExpenditure == null || record.estimatedTdee == null
    ? '—' : kcal(record.approvedExpenditure - record.estimatedTdee);
  byId('goal-result-bmi').textContent =
    measure(example ? example.currentBmi : goalDisplay?.currentBmi) + ' ／ ' +
    measure(example ? example.targetBmi : goalDisplay?.targetBmi);
  byId('goal-result-calories').textContent = calories == null
    ? (example || saved ? '提案なし' : '未計算') : kcal(calories);
  byId('goal-result-time').textContent = calculatedAt ? timestamp.format(new Date(calculatedAt)) : '—';
  byId('goal-calculation-status').textContent = [state, reason, changed
    ? (open ? '維持目標として有効化します。終了期限はありません。'
      : '下書きの日付から変更されます。有効化前に新しい開始日と予定日を確認してください。')
    : '', calculationMessage].filter(Boolean).join(' ');
  activateButton.hidden = example?.state !== 'ready';
  activateButton.disabled = operationPending;
  previewButton.disabled = operationPending;
  copyButton.hidden = !saved || isOpenMaintenanceGoal(saved) || Boolean(goalDisplay?.draft);
  copyButton.disabled = operationPending;

  visibleTarget = active ? saved.targetCalories : null;
  byId('home-calorie-target-row').hidden = visibleTarget == null;
  byId('home-goal-calories').textContent = visibleTarget == null
    ? (goalDisplay?.state === 'unset' || goalDisplay?.state === 'draft' ? '未設定' : '—') : kcal(visibleTarget);
  const maintenanceStatus = renderMaintenance(goalDisplay);
  const homeStatus = byId('home-goal-status');
  const goalStatus = byId('goal-primary-status');
  const savedState = goalDisplay?.state;
  const message = goalStates[savedState] ?? '';
  homeStatus.textContent = active ? maintenanceStatus : message;
  homeStatus.hidden = !message || savedState === 'unset' || savedState === 'draft';
  goalStatus.textContent = active ? (maintenance ? '維持モード' : '有効な減量目標') : message;
  for (const node of [homeStatus, goalStatus, byId('goal-calculation-status')]) {
    node.dataset.warning = String(savedState === 'held' || savedState === 'unavailable' ||
      (node.id === 'goal-calculation-status' && ['held', 'excluded', 'invalid'].includes(example?.state)));
  }
  const target = maintenance ? saved?.baselineWeight : saved?.targetWeight;
  byId('goal-primary-label').textContent = maintenance ? '維持基準体重' : '目標体重';
  renderValue(byId('goal-primary-weight'), weightText(active ? target : null));
  renderValue(byId('goal-primary-calories'), kcal(visibleTarget));
  byId('goal-primary-deadline').textContent = isOpenMaintenanceGoal(saved) ? '期限なし' : saved?.targetDate ?? '—';
  const remaining = target != null && latestWeight ? Number((latestWeight.weight - target).toFixed(1)) : null;
  const homeWeightGoal = byId('home-weight-goal');
  homeWeightGoal.hidden = false;
  if (active && maintenance) {
    const range = goalDisplay.maintenanceRange;
    homeWeightGoal.textContent = ['維持基準 ' + weightText(target),
      range ? range.lower.toFixed(1) + '〜' + weightText(range.upper) : '参考範囲は非表示',
      maintenanceStatus.replace('維持モード · ', '')].join(' · ');
  } else if (active) {
    homeWeightGoal.textContent = '目標 ' + weightText(target) +
      (remaining === null ? '' : remaining > 0 ? 'まであと ' + weightText(remaining)
        : remaining < 0 ? 'を ' + weightText(-remaining) + ' 下回っています' : 'に到達');
  } else {
    homeWeightGoal.textContent = savedState === 'draft' ? '目標は下書き中' : '目標未設定';
    homeWeightGoal.hidden = !['unset', 'draft'].includes(savedState);
  }
  byId('goal-primary-difference-row').hidden = maintenance;
  byId('goal-primary-difference').textContent =
    remaining == null ? '—' : (remaining > 0 ? '+' : '') + weightText(remaining);
  const started = saved?.baselineWeight - target;
  const progress = byId('goal-weight-progress');
  progress.hidden = maintenance || !['active', 'reached'].includes(savedState) || remaining == null || !(started > 0);
  if (!progress.hidden) {
    const percent = Math.max(0, Math.min(100, Math.round((started - remaining) / started * 100)));
    progress.max = 100;
    progress.value = percent;
    progress.setAttribute('aria-valuetext', `${percent}%`);
  }
  renderCalorieDifference();
}

async function refreshGoalDisplay() {
  const request = ++displayRequest;
  try {
    const display = await getGoalDisplay();
    if (request !== displayRequest) return;
    goalDisplay = display;
  } catch {
    if (request !== displayRequest) return;
    goalDisplay = { state: 'unavailable' };
  }
  renderSettingsWeights(goalDisplay);
  if (historyDetails.open && !byId('goals').hidden) void refreshGoalHistory();
  renderGoalCalculation();
}

function selectedEligibility() {
  const selected = [...eligibilityFields].find((field) => field.checked);
  return selected ? selected.value === 'yes' : null;
}

function invalidatePreview() {
  goalRevision++;
  preview = undefined;
  calculationMessage = '';
  renderGoalCalculation();
}

for (const field of eligibilityFields) field.addEventListener('change', invalidatePreview);
for (const event of ['input', 'reset']) goalForm.addEventListener(event, invalidatePreview);
previewButton.addEventListener('click', async () => {
  if (operationPending) return;
  invalidatePreview();
  if (goal.busy || goal.dirty) {
    calculationMessage = '入力した目標を先に下書き保存してください。';
    renderGoalCalculation();
    return;
  }
  operationPending = true;
  renderGoalCalculation();
  const eligibility = selectedEligibility();
  const currentRequest = goalRevision;
  try {
    const result = await previewGoal(eligibility);
    if (currentRequest === goalRevision && !goal.dirty && eligibility === selectedEligibility()) {
      preview = result;
    }
  } catch {
    calculationMessage = '計算に必要な記録を読み込めませんでした。';
  } finally {
    operationPending = false;
    renderGoalCalculation();
  }
});

activateButton.addEventListener('click', async () => {
  if (operationPending || !preview || goal.busy || goal.dirty || selectedEligibility() !== true) return;
  const { result } = preview;
  if (!window.confirm('開始日 ' + result.startDate + (result.targetDate === null ? '、期限なし' : '、達成予定日 ' + result.targetDate) +
      '、1日の目標 ' + kcal(result.targetCalories) + ' で有効化しますか？')) return;
  operationPending = true;
  const confirmed = preview;
  const fieldset = goalForm.querySelector('fieldset');
  fieldset.disabled = true;
  renderGoalCalculation();
  try {
    await activateGoal(confirmed, { eligibility: selectedEligibility(), approved: true });
    goal.resetSnapshot();
    for (const field of eligibilityFields) field.checked = false;
    calculationMessage = '目標を有効化しました。';
  } catch (error) {
    calculationMessage = '有効化できませんでした。' + error.message;
  } finally {
    preview = undefined;
    operationPending = false;
    fieldset.disabled = false;
    void refreshGoalDisplay();
  }
});

copyButton.addEventListener('click', () => {
  const saved = goalDisplay?.goal;
  if (!saved || goal.busy || goal.dirty || operationPending) return;
  goalForm.elements.targetWeight.value = saved.targetWeight;
  goalForm.elements.durationMonths.value = saved.durationMonths;
  goalForm.dispatchEvent(new Event('input'));
  goalForm.elements.targetWeight.focus();
});

onGoalChange(() => {
  clearMaintenancePreview();
  goalDisplay = undefined;
  invalidatePreview();
  void refreshGoalDisplay();
});
document.addEventListener('today-calories-rendered', renderCalorieDifference);
function refreshAfterDateChange() {
  const day = localDate();
  if (day !== displayedDay) {
    clearMaintenancePreview();
    displayedDay = day;
    invalidatePreview();
    void refreshGoalDisplay();
    return true;
  }
  return false;
}
window.addEventListener('focus', () => {
  if (!refreshAfterDateChange()) void refreshGoalDisplay();
});
window.setInterval(refreshAfterDateChange, 15000);
void refreshGoalDisplay();
