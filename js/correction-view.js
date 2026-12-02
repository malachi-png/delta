import { displayNumber } from './number-format.js';
import { calendarDate, calendarDay } from './analysis.js';
import { getCorrectionWeekKey } from './correction.js';
import {
  approveCorrectionReview, dismissCorrectionReview, expireStaleCorrectionReviews, getCorrectionReviewByWeek,
  getPendingCorrectionReview, getRecentCorrectionReviews, localDate, onCorrectionChange, runWeeklyCorrectionReview,
} from './db.js';

const byId = id => document.getElementById(id);
const confirmed = byId('correction-confirmed');
const eligibility = byId('correction-eligibility');
const approve = byId('correction-approve');
const dismiss = byId('correction-dismiss');
const actionStatus = byId('correction-action-status');
const retry = byId('home-correction-retry');
const previous = byId('correction-history-newer');
const next = byId('correction-history-older');
const pageSize = 12;
const number = displayNumber({ maximumFractionDigits: 1 });
const whole = displayNumber({ maximumFractionDigits: 0 });
const percentage = displayNumber({ style: 'percent', maximumFractionDigits: 1 });
const kcal = value => value == null ? '—' : whole.format(value) + ' kcal';
const kg = value => value == null ? '—' : number.format(value) + ' kg';
const signed = (value, format) => value > 0 ? '+' + format(value) : format(value);
const statusLabels = { pending: '承認待ち', blocked: '保留', applied: '適用済み', dismissed: '見送り', expired: '失効' };
const reasons = {
  'goal-inactive': '表示できる有効な目標がありません。目標設定または再確認が必要です。',
  'data-quality': '補正に必要な記録がそろっていません。',
  'weight-coverage': '期間内の体重記録率が70%未満です。',
  'calorie-coverage': '期間内に摂取カロリーが未記録または未確定の日があります。',
  'weight-gap': '体重が4日以上連続で未記録の区間があります。',
  'start-weight-count': '開始側7日間の有効な体重記録が5日未満です。',
  'end-weight-count': '終了側7日間の有効な体重記録が5日未満です。',
  'endpoint-position': '開始側と終了側で記録日の平均位置が離れています。',
  'zero-calorie-review': '確定済みの0 kcalの記録があります。',
  'review-date-changed': '見直しの作成日を過ぎました。',
  'review-week-changed': '見直し週が変わりました。',
  'clock-rollback': '端末の日付が作成日より前になりました。',
  'inputs-changed': '記録・身体情報・目標のいずれかが変わりました。',
  'candidate-changed': '再計算結果が確認した候補値と一致しません。',
  'calculation-version-changed': '計算方式が変わりました。',
  'profile-changed': '身体情報が変更されています。',
  'goal-reached': '目標体重に到達しています。',
  deadline: '目標期限までの残り日数がありません。',
  age: '自動計算は19〜78歳が対象です。',
  eligibility: '自動計算の対象条件を満たしていません。',
  'eligibility-unconfirmed': '対象者条件の確認が必要です。',
  'safety-changed': '再計算で安全条件を満たしませんでした。',
  'goal-safety': '補正後の計画が安全条件を満たしません。',
  'current-intake-safety': '現行の摂取目標が最新の安全条件を満たしません。',
  'bmi-minimum': '現在または目標のBMIが年齢別下限を下回ります。',
  consult: '現在のBMIでは減量計画の再確認が必要です。',
  'intake-minimum': '摂取量がDELTAの下限を下回ります。',
  'below-bmr': '摂取目標が基礎代謝量を下回ります。',
  'corrected-below-bmr': '補正消費量が基礎代謝量を下回ります。',
  deficit: '日次削減量が500 kcalを超えます。',
  'weekly-loss': '予定の週間減量率が1%を超えます。',
  gain: '増量目標は補正の対象外です。',
  rounding: '整数への丸め後に安全条件を満たしません。',
  'observed-invalid': '記録に基づく消費量を有効な数値として推定できません。',
  'observed-below-bmr': '記録に基づく推定消費量が基礎代謝量を下回ります。',
  'observed-theory-range': '記録に基づく推定消費量が最新理論値の70〜130%の範囲外です。',
  'observed-weekly-change': '端点平均による週間体重変化率が1%を超えます。',
  'limits-disjoint': '今回の変更上限と理論値からの乖離上限を同時に満たせません。',
  'limits-no-integer': '両方の上限を満たす整数値がありません。',
  'intake-decrease': '摂取目標を引き下げる候補のため保留しました。必要に応じて現在の計画を確認してください。',
  'approved-step': '現在値から±100 kcalの制限',
  'theory-distance': '最新理論値から±200 kcalの制限',
  'integer-boundary': '上限・下限を守る整数値に調整',
};
const reasonText = code => reasons[code] ?? '入力と現在の目標を再確認してください。';
const showReasons = (review) => {
  const codes = review.expiryReason ? [review.expiryReason] : review.reasons;
  return [...new Set((codes ?? []).map(reasonText))].join(' ');
};
let active;
let busy = false;
let starting = false;
let startupError = false;
let request = 0;
let historyRequest = 0;
let historyPage = 0;
let shownDay = localDate();

function buttons() {
  approve.disabled = busy || !active || !confirmed.checked || !eligibility.checked;
  dismiss.disabled = busy || !active;
}

function statusText(review) {
  if (!review) return startupError ? '見直しを保存できませんでした。再試行できます。' : '今週の見直し結果はありません。';
  if (review.status === 'pending') return '今週の補正候補があります。';
  if (review.status === 'applied') return '今回の補正は適用済みです。';
  if (review.status === 'dismissed') return '今回は補正を見送りました。';
  if (review.status === 'expired') return '補正候補の有効期限が切れたか、関連データが変更されました。 ' + showReasons(review);
  return '今回は補正を保留しました。 ' + showReasons(review);
}

function render(review, candidate) {
  active = candidate;
  confirmed.checked = eligibility.checked = false;
  const message = statusText(review);
  byId('home-correction-status').textContent = message;
  byId('goal-correction-status').textContent = message;
  byId('home-correction-open').hidden = !active;
  byId('correction-actions').hidden = !active;
  retry.hidden = !startupError;
  buttons();
  const nextWeek = calendarDate(calendarDay(getCorrectionWeekKey()) + 7);
  byId('home-correction-next').textContent = byId('goal-correction-next').textContent = '次回の見直し予定日 ' + nextWeek;
  const details = byId('goal-correction-details');
  const keyDetails = byId('goal-correction-key');
  byId('goal-correction-extra').hidden = !review;
  details.replaceChildren();
  keyDetails.replaceChildren();
  keyDetails.hidden = !active;
  if (!review) return;
  const period = review.period;
  const ratio = (count, rate) => period ? count + '／' + period.targetDays + '日（' + percentage.format(rate) + '）' : '—';
  const rows = [
    ['見直し実施日', review.reviewDate],
    ['分析対象期間', period ? period.calorieRange.startDate + ' 〜 ' + period.calorieRange.endDate : '—'],
    ['体重記録', ratio(period?.weightCount, period?.weightRate)],
    ['カロリー確定', ratio(period?.finalizedCount, period?.finalizedRate)],
    ['開始側の平均体重', kg(review.startMeanWeight)],
    ['終了側の平均体重', kg(review.endMeanWeight)],
    ['期間内の体重変化', signed(review.weightChange, kg)],
    ['平均摂取カロリー', kcal(review.meanCalories)],
    ['最新の理論消費量', kcal(review.latestTheory)],
    ['記録に基づく推定消費量', kcal(review.observedExpenditure)],
    ['見直し前の承認済み消費量', kcal(review.currentExpenditure), true],
    ['制限後の計算値（診断）', kcal(review.limitedExpenditure)],
    ['適用候補の消費量', active ? kcal(active.proposedExpenditure) : '—', true],
    ['補正量（候補または適用値）', active || review.status === 'applied' ? signed(review.expenditureChange, kcal) : '—'],
    ['適用された上限制限', review.limits.length ? review.limits.map(reasonText).join('、') : '—'],
    ['見直し前の摂取目標', kcal(review.currentIntake), true],
    ['変更後の摂取目標候補', active ? kcal(active.proposedIntake) : '—', true],
    ['目標体重', kg(review.targetWeight)], ['目標期限', review.targetDate ?? '—'],
  ];
  if (review.status === 'applied') {
    rows.push(['適用した消費量', kcal(review.appliedExpenditure)], ['適用後の摂取目標', kcal(review.appliedIntake)]);
  }
  for (const [label, value, priority] of rows) {
    const group = document.createElement('div');
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    group.append(term, description);
    (active && priority ? keyDetails : details).append(group);
  }
}

async function refreshHistory() {
  if (byId('analysis').hidden) return;
  const id = ++historyRequest;
  try {
    const records = await getRecentCorrectionReviews(pageSize + 1, historyPage * pageSize);
    if (id !== historyRequest || byId('analysis').hidden) return;
    const list = byId('correction-history-list');
    list.replaceChildren();
    for (const record of records.slice(0, pageSize)) {
      const item = document.createElement('li');
      const details = document.createElement('details');
      const title = document.createElement('summary');
      title.textContent = record.reviewDate + '　' + statusLabels[record.status];
      const text = document.createElement('p');
      const applied = record.status === 'applied';
      const applicable = applied || record.status === 'pending';
      const reason = showReasons(record) || (record.status === 'dismissed' ? '利用者が見送りました。' :
        '最新の理論値と記録に基づく推定値から計算。');
      text.textContent = '消費量 ' + kcal(record.currentExpenditure) + ' → ' +
        kcal(applied ? record.appliedExpenditure : applicable ? record.proposedExpenditure : null) +
        '　摂取目標 ' + kcal(record.currentIntake) + ' → ' +
        kcal(applied ? record.appliedIntake : applicable ? record.proposedIntake : null) + '。 ' + reason +
        (applied ? ' 適用日時 ' + new Date(record.approvedAt).toLocaleString('ja-JP') : '');
      details.append(title, text);
      item.append(details);
      list.append(item);
    }
    byId('correction-history-status').textContent = records.length ? '' : 'このページに見直し履歴はありません。';
    previous.hidden = historyPage === 0;
    next.hidden = records.length <= pageSize;
  } catch {
    if (id === historyRequest) byId('correction-history-status').textContent = '見直し履歴を読み込めませんでした。';
  }
}

export async function refreshCorrectionView() {
  const id = ++request;
  const today = localDate();
  shownDay = today;
  void refreshHistory();
  try {
    const [saved, candidate] = await Promise.all([
      getCorrectionReviewByWeek(getCorrectionWeekKey(today)), getPendingCorrectionReview(),
    ]);
    if (id !== request || today !== localDate()) return;
    const review = saved?.status === 'pending' && !candidate
      ? { ...saved, status: 'expired', expiryReason: saved.reviewDate === today ? 'inputs-changed' : 'review-date-changed' }
      : saved;
    render(review, candidate?.id === saved?.id ? candidate : null);
  } catch {
    if (id !== request) return;
    render(null, null);
    byId('home-correction-status').textContent = '見直し結果を読み込めませんでした。';
  }
}

async function syncValidity() {
  try { await expireStaleCorrectionReviews(); } catch { /* 表示の読み取りは続ける。 */ }
  await refreshCorrectionView();
}

export async function startCorrectionReview() {
  if (starting) return;
  starting = retry.disabled = true;
  try {
    // 有効目標の候補を試算する。適用には使用者の当日の自己確認を別途必須とする。
    const result = await runWeeklyCorrectionReview({ eligibility: true });
    startupError = result.state === 'retry';
  } catch {
    startupError = true;
  } finally {
    starting = retry.disabled = false;
    await refreshCorrectionView();
  }
}

async function act(apply) {
  if (busy || !active || (apply && (!confirmed.checked || !eligibility.checked))) return;
  const review = active;
  busy = true;
  actionStatus.textContent = '';
  buttons();
  try {
    if (apply) {
      const result = await approveCorrectionReview(review.id, { confirmed: confirmed.checked, eligibility: eligibility.checked,
        expenditure: review.proposedExpenditure, intake: review.proposedIntake, fingerprint: review.fingerprint });
      actionStatus.textContent = result.state === 'applied' ? '補正を適用しました。' :
        '補正を適用できませんでした。 ' + reasonText(result.reason ?? result.state);
    } else {
      const record = await dismissCorrectionReview(review.id, 'user-dismissed');
      actionStatus.textContent = record ? '今回の補正を見送りました。' : 'この候補はすでに処理されています。';
    }
  } catch {
    actionStatus.textContent = '保存できませんでした。もう一度お試しください。';
  } finally {
    busy = false;
    await refreshCorrectionView();
    buttons();
  }
}

for (const input of [confirmed, eligibility]) input.addEventListener('change', buttons);
approve.addEventListener('click', () => void act(true));
dismiss.addEventListener('click', () => void act(false));
retry.addEventListener('click', () => void startCorrectionReview());
previous.addEventListener('click', () => { historyPage--; void refreshHistory(); });
next.addEventListener('click', () => { historyPage++; void refreshHistory(); });
onCorrectionChange(() => void syncValidity());
window.addEventListener('focus', () => void syncValidity());
window.setInterval(() => { if (shownDay !== localDate()) void syncValidity(); }, 15000);
