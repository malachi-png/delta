import { displayNumber } from './number-format.js';
import { buildAnalysisData } from './analysis.js';
import { renderChart } from './charts.js';
import { getGoalDisplay, getWeightRecordsByRange, localDate, onGoalChange } from './db.js';
import { calculateWeightForecast, getForecastRange } from './forecast.js';

const byId = (id) => document.getElementById(id);
const details = byId('analysis-forecast-details');
const chart = byId('analysis-forecast-chart');
const number = displayNumber({ maximumFractionDigits: 2 });
const percent = displayNumber({ style: 'percent', maximumFractionDigits: 1 });
const compare = { earlier: '目標期限より前', same: '目標期限と同日', later: '目標期限より後' };
const reasonText = {
  'no-goal': '有効な減量目標がありません。',
  'no-loss-goal': '維持目標の到達日は予測しません。',
  coverage: '体重の記録が十分にそろっていません。',
  gap: '体重が4日以上連続で未記録の区間があります。',
  endpoints: '開始側と終了側の各7日間に5日以上の記録が必要です。',
  review: '目標の再確認が必要です。',
  held: '安全判定により予測を保留しています。',
  expired: '目標期限を過ぎています。',
  'no-decline': '直近の記録では体重の減少傾向を確認できません。',
  'rapid-change': '直近の体重変化が大きいため、予測を保留しています。',
  'inconsistent-arrival': '現在の目標の到達判定と予測が一致しません。',
  horizon: '90日の予測範囲内では到達日を算出できません。',
  invalid: '予測に使える値を確認できません。',
};
let view;
let request = 0;
let requestedDay;

function renderChartIfOpen() {
  chart.replaceChildren();
  if (!details.open || view?.prediction.state !== 'ready') return;
  const { prediction, weights } = view;
  const analysis = buildAnalysisData({ today: prediction.range.endDate, weights });
  analysis.targets.weight = prediction.targetWeight;
  renderChart(chart, analysis, 'weight', { forecast: prediction.projection });
}

function render(prediction, weights) {
  view = { prediction, weights };
  const { state, reasons, arrivalDate, daysFromToday, targetDate, deadlineComparison, range } = prediction;
  const message = state === 'ready' ? '参考到達日 ' + arrivalDate + '（' + compare[deadlineComparison] + '）'
    : state === 'reached' ? '目標体重に到達しました。'
      : reasons.map(reason => reasonText[reason] ?? reasonText.invalid).join(' ');
  byId('analysis-forecast-status').textContent = message;
  byId('analysis-forecast').hidden = reasons.includes('no-loss-goal');
  byId('home-forecast').hidden = state !== 'ready';
  byId('home-forecast-status').textContent = state === 'ready'
    ? '約' + (daysFromToday >= 14 ? Math.round(daysFromToday / 7) + '週間後' : daysFromToday + '日後') + '（参考）'
    : (state === 'reached' ? message : reasonText[reasons[0]] ?? reasonText.invalid);
  const goal = byId('goal-forecast');
  goal.hidden = state !== 'ready';
  goal.textContent = state === 'ready' ? '目標期限 ' + targetDate + ' ／ ' + message : message;

  details.hidden = state === 'unavailable' || state === 'reached';
  const basis = [];
  if (prediction.recordCount) {
    basis.push(range.startDate + ' 〜 ' + range.endDate + 'の記録 ' +
      prediction.recordCount + '／30日（' + percent.format(prediction.recordRate) + '）。');
  }
  if (prediction.weeklyTrend != null) {
    basis.push('実測の暦日を使った週あたりの傾向 ' + number.format(prediction.weeklyTrend) + ' kg。');
    basis.push('基準体重は昨日までの7暦日の平均 ' + number.format(prediction.referenceWeight) +
      ' kg。基準時点は、その平均に使った記録日の平均です。');
  }
  byId('analysis-forecast-basis').textContent = basis.join(' ');
  renderChartIfOpen();
}

export async function refreshForecastView() {
  const id = ++request;
  const today = localDate();
  requestedDay = today;
  const range = getForecastRange(today);
  try {
    const [goalDisplay, weights] = await Promise.all([
      getGoalDisplay(), getWeightRecordsByRange(range.startDate, range.endDate),
    ]);
    if (id !== request || localDate() !== today) return;
    render(calculateWeightForecast({ today, weights, goalDisplay }), weights);
  } catch {
    if (id !== request) return;
    view = null;
    byId('analysis-forecast').hidden = false;
    byId('home-forecast').hidden = byId('goal-forecast').hidden = details.hidden = true;
    byId('analysis-forecast-status').textContent = '予測に必要な記録を読み込めませんでした。';
    chart.replaceChildren();
  }
}

details.addEventListener('toggle', renderChartIfOpen);
onGoalChange(() => {
  view = null;
  chart.replaceChildren();
  byId('home-forecast').hidden = byId('goal-forecast').hidden = details.hidden = true;
  byId('analysis-forecast-status').textContent = '予測を更新しています。';
  void refreshForecastView();
});
window.addEventListener('focus', () => void refreshForecastView());
window.setInterval(() => { if (localDate() !== requestedDay) void refreshForecastView(); }, 15000);
