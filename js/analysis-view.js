import { displayNumber } from './number-format.js';
import {
  DEFAULT_ANALYSIS_PERIOD, getLatestWeightMovingAverage, getReportRange, loadAnalysis, loadReport,
  moveReportPeriod, summarizeAnalysis,
} from './analysis.js';
import { renderValue } from './ui.js';
import { renderChart, renderDayPicker } from './charts.js';
import { localDate, onCorrectionChange, onGoalChange } from './db.js';

const byId = (id) => document.getElementById(id);
const screen = byId('analysis');
const periodButtons = byId('analysis-period').querySelectorAll('button');
const targets = byId('analysis-targets');
const movingAverage = byId('analysis-moving-average');
const results = byId('analysis-results');
const status = byId('analysis-status');
const retry = byId('analysis-retry');
const picker = byId('analysis-day-picker');
const weightFormat = displayNumber({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
const changeFormat = displayNumber({
  signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1,
});
const integerFormat = displayNumber();
const rateFormat = displayNumber({
  style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1,
});

let requestId = 0;
let currentData = null;
let requestedDay;
let selectedDay;
let selectDate;
let chartSelections = [];
let period = DEFAULT_ANALYSIS_PERIOD;

const tabs = [...screen.querySelectorAll('[role="tab"]')];
const chartControls = byId('analysis-chart-controls');
let activeTab = 'weight';

export function selectAnalysisTab(tab) {
  activeTab = tab;
  for (const button of tabs) {
    const selected = button.id === 'tab-' + tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    byId(button.getAttribute('aria-controls')).hidden = !selected;
  }
  results.hidden = tab === 'reports' || !currentData;
  if (tab === 'reports') results.classList.remove('chart-refreshing');
  chartControls.hidden = tab === 'reports';
  byId('analysis-forecast-region').hidden = tab !== 'weight';

}

for (const [index, button] of tabs.entries()) {
  button.addEventListener('click', () => selectAnalysisTab(button.id.slice(4)));
  button.addEventListener('keydown', (event) => {
    const target = { ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    tabs[target].click();
    tabs[target].focus();
  });
}

function renderGraphs(data) {
  const options = { showTarget: targets.checked, selectedDay, onSelect(date) {
    picker.closest('details').open = true;
    selectDate(date);
  } };
  chartSelections = [
    renderChart(byId('analysis-weight-chart'), data, 'weight', { ...options, showMovingAverage: movingAverage.checked }),
    renderChart(byId('analysis-calorie-chart'), data, 'calories', options),
  ];
}

function renderResults(data) {
  for (const [id, date] of [['analysis-start', data.startDate], ['analysis-end', data.endDate]]) {
    const time = byId(id);
    time.dateTime = time.textContent = date;
  }
  const { latestWeight, weightChange, weightCount, calorieCount, finalizedCount, meanCalories } = summarizeAnalysis(data);
  renderValue(byId('analysis-latest-weight'), latestWeight === null ? '未記録' : weightFormat.format(latestWeight) + ' kg');
  byId('analysis-latest-date').textContent = data.days.findLast(row => row.weight !== null)?.date ?? '';
  byId('analysis-weight-change').textContent = weightChange === null
    ? (weightCount ? '未算出' : '未記録') : changeFormat.format(weightChange) + ' kg';
  const daysInRange = data.endDay - data.startDay + 1;
  byId('analysis-weight-count').textContent = integerFormat.format(weightCount) + '／' + integerFormat.format(daysInRange) + '日';
  const latestAverage = getLatestWeightMovingAverage(data);
  byId('analysis-average-weight').textContent = latestAverage ? weightFormat.format(latestAverage.averageWeight) + ' kg' : '未集計';
  byId('analysis-average-date').textContent = latestAverage?.date ?? '7日間に4日分以上の体重記録が必要です。';
  renderValue(byId('analysis-calorie-mean'), meanCalories === null ? '未算出' : integerFormat.format(meanCalories) + ' kcal');
  byId('analysis-finalized-count').textContent = integerFormat.format(finalizedCount) + '日';

  const missing = [];
  if (!weightCount) missing.push('体重');
  if (!calorieCount) missing.push('摂取カロリー');
  byId('analysis-record-guide').hidden = !missing.length;
  byId('analysis-record-message').textContent = missing.length
    ? missing.join('と') + 'がこの期間に未記録です。' : '';
  chartSelections = [];
  selectDate = renderDayPicker(picker, data, {
    date: picker.querySelector('input')?.value ?? data.endDate,
    onSelect(row) {
      selectedDay = row?.day;
      for (const update of chartSelections) update?.(selectedDay);
    },
  });
}

async function refreshChartView() {
  const id = ++requestId;
  requestedDay = localDate();
  if (currentData && activeTab !== 'reports') results.classList.add('chart-refreshing');
  currentData = null;
  results.hidden = true;
  retry.hidden = true;
  status.hidden = false;
  status.textContent = '記録を読み込んでいます。';
  try {
    const data = await loadAnalysis(period);
    if (id !== requestId || screen.hidden) return;
    renderResults(data);
    currentData = data;
    renderGraphs(data);
    results.classList.remove('chart-refreshing');
    results.hidden = activeTab === 'reports';
    status.hidden = true;
  } catch {
    if (id !== requestId || screen.hidden) return;
    results.classList.remove('chart-refreshing');
    status.textContent = '記録を読み込めませんでした。';
    retry.hidden = false;
  }
}

function bindReport(kind) {
  const card = byId('analysis-' + kind + '-report');
  card.append(byId('analysis-report-template').content.cloneNode(true));
  const fields = Object.fromEntries([...card.querySelectorAll('[data-report]')]
    .map(element => [element.dataset.report, element]));
  const previous = card.querySelector('[data-report-move="-1"]');
  const next = card.querySelector('[data-report-move="1"]');
  let selectedDate = null;
  let sequence = 0;

  function selectedRange(today) {
    const range = getReportRange(kind, today, selectedDate ?? today);
    return range ?? getReportRange(kind, today);
  }

  function renderSummary(summary) {
    const { targetDays, weightCount, meanWeight, weightChange, weightRate, finalizedCount,
      finalizedRate, totalCalories, pendingDays, missingCalorieDays } = summary;
    fields['weight-mean'].textContent = meanWeight === null ? '未集計' : weightFormat.format(meanWeight) + ' kg';
    fields['weight-change'].textContent = weightChange === null ? '未集計' : changeFormat.format(weightChange) + ' kg';
    fields['weight-mean-note'].hidden = meanWeight !== null;
    fields['weight-change-note'].hidden = weightChange !== null;
    const count = BigInt(finalizedCount);
    // 合計が整数精度の範囲を超えても、表示する平均は分数から正確に四捨五入する。
    const displayedMean = count ? (totalCalories + count / 2n) / count : null;
    fields['calorie-mean'].textContent = displayedMean === null ? '未集計' : integerFormat.format(displayedMean) + ' kcal';
    fields['calorie-total'].textContent = totalCalories === null ? '未集計' : integerFormat.format(totalCalories) + ' kcal';
    fields['calorie-scope'].textContent = finalizedCount
      ? '平均・合計は確定済みの' + integerFormat.format(finalizedCount) + '日分です。'
      : '確定済みの記録がありません。';
    fields.pending.textContent = integerFormat.format(pendingDays) + '日';
    fields.missing.textContent = integerFormat.format(missingCalorieDays) + '日';
    for (const [key, rate, days] of [['weight', weightRate, weightCount], ['finalized', finalizedRate, finalizedCount]]) {
      fields[key + '-rate'].textContent = rateFormat.format(rate) + '（' + days + '／' + targetDays + '日）';
      const progress = fields[key + '-progress'];
      progress.max = targetDays;
      progress.value = days;
    }
  }

  async function refresh(today) {
    const id = ++sequence;
    const range = selectedRange(today);
    previous.disabled = moveReportPeriod(kind, range, -1, today) === null;
    next.disabled = range.isCurrent;
    const [year, month] = range.startDate.split('-');
    fields.period.textContent = (kind === 'month' ? year + '年' + Number(month) + '月　' : '') +
      range.startDate + ' 〜 ' + range.endDate;
    fields.coverage.textContent = '集計は ' + range.calculationEndDate + ' まで（対象 ' + range.targetDays + '日）';
    fields.result.hidden = true;
    fields.status.hidden = false;
    fields.status.textContent = '集計を読み込んでいます。';
    try {
      const summary = await loadReport(range);
      if (id !== sequence || screen.hidden) return;
      renderSummary(summary);
      fields.result.hidden = false;
      fields.status.hidden = true;
    } catch {
      if (id === sequence && !screen.hidden) fields.status.textContent = '集計を読み込めませんでした。';
    }
  }

  for (const [button, direction] of [[previous, -1], [next, 1]]) {
    button.addEventListener('click', () => {
      const today = localDate();
      const range = moveReportPeriod(kind, selectedRange(today), direction, today);
      if (!range) return;
      selectedDate = range.isCurrent ? null : range.startDate;
      void refresh(today);
    });
  }
  return refresh;
}

const refreshWeek = bindReport('week');
const refreshMonth = bindReport('month');

export function refreshAnalysisView() {
  const today = localDate();
  return Promise.all([refreshChartView(), refreshWeek(today), refreshMonth(today)]);
}

for (const button of periodButtons) {
  button.addEventListener('click', () => {
    const value = button.dataset.period;
    const nextPeriod = value === 'all' ? value : Number(value);
    if (nextPeriod === period) return;
    period = nextPeriod;
    for (const item of periodButtons) item.setAttribute('aria-pressed', String(item === button));
    void refreshChartView();
  });
}
retry.addEventListener('click', refreshAnalysisView);
targets.addEventListener('change', () => {
  if (currentData) renderGraphs(currentData);
});
movingAverage.addEventListener('change', () => {
  if (currentData) renderGraphs(currentData);
});
onGoalChange(() => {
  if (!screen.hidden) void refreshAnalysisView();
});
onCorrectionChange(event => {
  if (!screen.hidden && event.detail?.store === 'calorieRecords') void refreshAnalysisView();
});
window.addEventListener('focus', () => {
  if (!screen.hidden) void refreshAnalysisView();
});
window.setInterval(() => {
  if (!screen.hidden && requestedDay !== localDate()) void refreshAnalysisView();
}, 15000);
