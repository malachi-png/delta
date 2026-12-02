import { displayNumber } from './number-format.js';
import { calendarDate, calendarDay, getAnalysisDay, getWeightMovingAverage } from './analysis.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const DIMENSIONS = { width: 320, height: 230, left: 52, right: 308, top: 24, bottom: 204 };
const COMPACT = { width: 320, height: 111, left: 52, right: 308, top: 12, bottom: 86 };
const MAX_BUCKETS = 90;
const SERIES = {
  weight: { title: '体重推移', unit: 'kg', empty: '表示できる体重記録はありません。' },
  calories: { title: '摂取カロリー推移', unit: 'kcal', empty: '表示できる摂取カロリー記録はありません。' },
};
const numberText = displayNumber({ maximumFractionDigits: 1 });
const decimalWeight = displayNumber({ minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatValue = (value) => value !== 0 && (Math.abs(value) >= 1e7 || Math.abs(value) < 0.1)
  ? value.toExponential(2) : numberText.format(value);

function element(document, name, text, className) {
  const node = document.createElement(name);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function svgNode(parent, name, attrs, text) {
  const node = parent.ownerDocument.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  if (text) node.textContent = text;
  parent.append(node);
  return node;
}

function validValue(value, key) {
  return Number.isFinite(value) && (key === 'weight' ? value > 0 : value >= 0);
}

function niceStep(raw) {
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].find(multiplier => raw <= multiplier * magnitude) * magnitude;
}

function axisTicks(values, key, target) {
  let min = target ?? values[0].value;
  let max = min;
  for (const { value } of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (key === 'weight' && max > 1e12) {
    return [0, max / 4, max / 2, max * 0.75, max];
  }
  if (key === 'calories') {
    const step = niceStep(Math.max(1, max / 4));
    return Array.from({ length: Math.max(2, Math.ceil(max / step)) + 1 }, (_, index) => index * step);
  }
  // 0.1 kgを1単位にし、上下限を刻みに揃えてから同じ刻みで目盛りを並べる。
  const lowerWeight = min * 10;
  const upperWeight = max * 10;
  const span = upperWeight - lowerWeight;
  const padding = Math.max((20 - span) / 2, span * 0.1);
  const lower = Math.max(0, lowerWeight - padding);
  const upper = Math.max(20, upperWeight + padding);
  const step = niceStep(Math.max(1, (upper - lower) / 4));
  const start = Math.floor(lower / step);
  const finish = Math.ceil(upper / step);
  return Array.from({ length: finish - start + 1 }, (_, index) => (start + index) * step / 10);
}

function sampledValues(values, startDay, dayCount, key) {
  if (values.length <= MAX_BUCKETS) return values;
  const buckets = new Map();
  const bucketSize = Math.ceil(dayCount / MAX_BUCKETS);
  if (bucketSize === 1) return values;
  for (const point of values) {
    const index = Math.floor((point.day - startDay) / bucketSize);
    let bucket = buckets.get(index);
    if (!bucket) {
      bucket = { first: point, last: point, min: point, max: point, marks: new Map() };
      buckets.set(index, bucket);
    }
    if (key === 'weight') {
      bucket.last = point;
      if (point.value < bucket.min.value) bucket.min = point;
      if (point.value > bucket.max.value) bucket.max = point;
    } else {
      // 確定状態ごとの最大値と、明示的な0 kcalの例を残す。
      const type = String(point.finalized) + (point.value === 0 ? '-zero' : '-positive');
      if (!bucket.marks.has(type) || point.value > bucket.marks.get(type).value) bucket.marks.set(type, point);
    }
  }
  return [...buckets.values()].flatMap(({ first, last, min, max, marks }) =>
    [...new Set(key === 'weight' ? [first, min, max, last] : marks.values())]
      .sort((left, right) => left.day - right.day));
}

function drawAxes(svg, ticks, startDay, dayCount, x, y, key, compact) {
  const { left, right, top, bottom, width } = compact ? COMPACT : DIMENSIONS;
  svgNode(svg, 'path', { d: `M${left} ${top}V${bottom}H${right}`, class: 'chart-axis' });
  const shownTicks = compact && ticks.length > 4
    ? [ticks[0], ticks[Math.floor((ticks.length - 1) / 2)], ticks.at(-1)] : ticks;
  for (const value of shownTicks) {
    const height = y(value);
    svgNode(svg, 'line', { x1: left, x2: right, y1: height, y2: height, class: 'chart-grid' });
    const label = value >= 1e5 ? value.toExponential(1)
      : key === 'weight' ? decimalWeight.format(value) : formatValue(value);
    svgNode(svg, 'text', { x: left - 5, y: height, 'text-anchor': 'end',
      'dominant-baseline': 'middle', class: 'chart-value-tick' }, label);
  }
  if (!compact) svgNode(svg, 'text', { x: left - 5, y: 10, 'text-anchor': 'end' }, SERIES[key].unit);
  const labelCount = compact ? Math.min(3, dayCount) : dayCount <= 7 ? dayCount : 4;
  for (let index = 0; index < labelCount; index++) {
    const offset = labelCount === 1 ? 0 : Math.round(index * (dayCount - 1) / (labelCount - 1));
    const date = calendarDate(startDay + offset);
    const text = dayCount > 365 ? date : date.slice(5).replace('-', '/');
    const position = x(startDay + offset);
    const anchor = position + text.length * 3.7 > width - 2 ? 'end' : 'middle';
    svgNode(svg, 'text', { x: position, y: bottom + 17, 'text-anchor': anchor,
      'data-date': date, class: 'chart-date-tick' }, text);
  }
}

function drawWeightSeries(svg, points, x, y, className, showAllPoints = true) {
  function connected(first, second) {
    // 間引き前の記録順と暦日の差が一致する場合だけ線で結ぶ。
    return first && second && second.day - first.day === second.index - first.index;
  }
  const line = [];
  for (const [index, point] of points.entries()) {
    const previous = points[index - 1];
    if (connected(previous, point)) {
      if (!connected(points[index - 2], previous)) line.push(`M${x(previous.day)} ${y(previous.value)}`);
      line.push(`L${x(point.day)} ${y(point.value)}`);
    }
  }
  if (line.length) svgNode(svg, 'path', { d: line.join(' '), class: className + '-line' });
  for (const [index, point] of points.entries()) {
    if (showAllPoints || (!connected(points[index - 1], point) && !connected(point, points[index + 1]))) {
      const { day, value } = point;
      svgNode(svg, 'circle', { cx: x(day), cy: y(value), r: 2.5, class: className + '-point', 'data-day': day });
    }
  }
}

function drawWeightLabels(svg, points, x, y) {
  const laneEnds = [-Infinity, -Infinity];
  for (const { day, value } of points) {
    const text = value < 1000 ? value.toFixed(1) : value.toExponential(1);
    const halfWidth = text.length * 3.1;
    const center = Math.min(DIMENSIONS.width - halfWidth - 2, Math.max(halfWidth + 2, x(day)));
    const lane = center - halfWidth > laneEnds[0] + 2 ? 0 : 1;
    laneEnds[lane] = center + halfWidth;
    const position = y(value);
    svgNode(svg, 'text', { x: center, y: lane ? Math.min(position + 13, DIMENSIONS.bottom + 4) : position - 7,
      'text-anchor': 'middle', class: 'chart-weight-label' }, text);
  }
}

function drawCalories(svg, points, x, scaleHeight, slotWidth, bottom) {
  const width = Math.min(slotWidth * 0.68, 24);
  let hasTiny = false;
  for (const { day, value, finalized } of points) {
    const left = x(day) - width / 2;
    const state = finalized ? 'finalized' : 'pending';
    if (value === 0) {
      svgNode(svg, 'circle', { cx: x(day), cy: bottom, r: Math.min(2.5, slotWidth * 0.4), class: 'chart-zero ' + state });
    } else {
      const height = scaleHeight(value);
      const radius = Math.min(3, width / 2, height / 2);
      svgNode(svg, 'rect', { x: left, width, height, y: bottom - height, rx: radius,
        style: `--bar-outline: ${Math.min(.65, (slotWidth - width) / 2)}px`, class: 'chart-bar ' + state });
      if (height < 1) {
        hasTiny = true;
        svgNode(svg, 'path', { d: `M${x(day)} ${bottom - 7}v3`, class: 'chart-tiny ' + state });
      }
    }
  }
  return hasTiny;
}

function addLegend(container, entries) {
  const { ownerDocument: document } = container;
  const legend = element(document, 'ul', '', 'chart-legend note');
  for (const [label, name] of entries) {
    const item = element(document, 'li');
    const icon = svgNode(item, 'svg', { viewBox: '0 0 32 12', 'aria-hidden': 'true' });
    if (['finalized', 'pending'].includes(name)) {
      svgNode(icon, 'rect', { x: 10, y: 1, width: 12, height: 10, rx: 3, class: 'chart-key-' + name });
    } else if (name === 'zero') {
      svgNode(icon, 'circle', { cx: 10, cy: 6, r: 2.5, class: 'chart-key-finalized' });
      svgNode(icon, 'circle', { cx: 22, cy: 6, r: 2.5, class: 'chart-key-pending' });
    } else if (name !== 'missing') {
      svgNode(icon, 'path', { d: 'M1 6H31', class: 'chart-key-' + name });
      if (name === 'weight') svgNode(icon, 'circle', { cx: 16, cy: 6, r: 2.5, class: 'chart-key-point' });
    }
    item.append(element(document, 'span', label));
    legend.append(item);
  }
  container.append(legend);
}

export function renderChart(container, analysis, key, { showTarget = true, showMovingAverage = true, selectedDay,
  forecast = [], compact = false, onSelect } = {}) {
  const config = SERIES[key];
  if (!Object.hasOwn(SERIES, key)) throw new RangeError('グラフの種類が無効です。');
  const { ownerDocument: document } = container;
  container.replaceChildren();
  const values = [];
  for (const row of analysis.days) {
    if (Number.isInteger(row?.day) && row.day >= analysis.startDay && row.day <= analysis.endDay &&
        validValue(row[key], key)) {
      values.push({ day: row.day, value: row[key], finalized: row.finalized, index: values.length });
    }
  }
  const averages = [];
  if (key === 'weight' && showMovingAverage) {
    for (const { day, averageWeight } of analysis.movingAverages.values()) {
      if (day >= analysis.startDay && day <= analysis.endDay && validValue(averageWeight, key)) {
        averages.push({ day, value: averageWeight, index: averages.length });
      }
    }
  }
  if (!values.length && !averages.length) {
    container.append(element(document, 'p', config.empty, 'empty'));
    return;
  }

  const { width, height, left, right, top, bottom } = compact ? COMPACT : DIMENSIONS;
  const projection = key === 'weight' ? forecast : [];
  const lastDay = projection.at(-1)?.day ?? analysis.endDay;
  const dayCount = lastDay - analysis.startDay + 1;
  const slot = (right - left) / dayCount;
  const target = showTarget && validValue(analysis.targets?.[key], key) && analysis.targets[key] > 0
    ? analysis.targets[key] : null;
  const range = showTarget && key === 'weight' ? analysis.maintenanceRange : null;
  const boundaries = range ? [range.lower, range.upper] : [];
  const ticks = axisTicks([...values, ...averages, ...projection, ...boundaries.map(value => ({ value }))], key, target);
  const min = ticks[0];
  const max = ticks.at(-1);
  const x = (day) => left + (day - analysis.startDay + 0.5) * slot;
  const y = (value) => bottom - (value - min) / (max - min) * (bottom - top);
  const svg = svgNode(container, 'svg', {
    viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': projection.length ? '体重推移と将来の参考予測' : config.title, class: compact ? 'analysis-chart chart-compact' : 'analysis-chart',
  });
  drawAxes(svg, ticks, analysis.startDay, dayCount, x, y, key, compact);
  if (range) svgNode(svg, 'rect', { x: left, y: y(range.upper), width: right - left,
    height: y(range.lower) - y(range.upper), class: 'chart-maintenance-band' });
  for (const value of boundaries) {
    svgNode(svg, 'line', { x1: left, x2: right, y1: y(value), y2: y(value), class: 'chart-maintenance-boundary' });
  }
  if (target !== null) {
    svgNode(svg, 'line', { x1: left, x2: right, y1: y(target), y2: y(target), class: 'chart-target' });
  }
  if (projection.length) {
    const start = x(projection[0].day);
    svgNode(svg, 'rect', { x: start, y: top, width: right - start, height: bottom - top, class: 'chart-forecast-area' });
    svgNode(svg, 'text', { x: right - 2, y: 13, 'text-anchor': 'end' }, '参考予測');
  }

  const points = sampledValues(values, analysis.startDay, dayCount, key);
  let averagedPoints = [];
  let hasTiny = false;
  if (key === 'weight') {
    averagedPoints = sampledValues(averages, analysis.startDay, dayCount, 'weight');
    drawWeightSeries(svg, averagedPoints, x, y, 'chart-average', dayCount <= 7);
    drawWeightSeries(svg, points, x, y, 'chart-weight');
    if (!compact && dayCount <= 7) drawWeightLabels(svg, points, x, y);
    if (projection.length) {
      const path = projection.map(({ day, value }, index) => (index ? 'L' : 'M') + x(day) + ' ' + y(value)).join(' ');
      svgNode(svg, 'path', { d: path, class: 'chart-forecast-line' });
      const end = projection.at(-1);
      svgNode(svg, 'circle', { cx: x(end.day), cy: y(end.value), r: 3, class: 'chart-forecast-end' });
    }
  } else {
    hasTiny = drawCalories(svg, points, x, value => value / max * (bottom - top), slot, bottom);
  }
  if (compact) return;

  const legends = [];
  if (key === 'weight') {
    if (values.length) legends.push(['実測体重', 'weight']);
    if (averages.length) legends.push(['7日間移動平均', 'average']);
    if (projection.length) legends.push(['将来の参考予測', 'forecast']);
  } else {
    legends.push(['確定済み', 'finalized'], ['入力中', 'pending'], ['0 kcal（確定済み／入力中）', 'zero']);
    if (points.length === values.length) legends.push(['空白は未記録', 'missing']);
  }
  if (target !== null) {
    legends.push([`現在の目標の参考線（${formatValue(target)} ${config.unit}）`, 'target']);
  }
  if (range) {
    legends.push([`維持基準範囲 ${formatValue(range.lower)}〜${formatValue(range.upper)} kg`, 'maintenance']);
  }
  addLegend(container, legends);
  if (hasTiny) container.append(element(document, 'p', '軸の上の短い印は、ごく低い正の摂取量です。', 'note'));
  if (points.length < values.length || averagedPoints.length < averages.length) {
    const details = key === 'weight' ? '区間の最初・最後・最低・最高値'
      : '区間ごとの確定状態別の最大値と0 kcalの代表値';
    container.append(element(document, 'p', '長期間のため' + details + 'を表示しています。元の値は日別確認で見られます。', 'note'));
  }

  if (!onSelect && !Number.isInteger(selectedDay)) return;
  const selection = svgNode(svg, 'g', { 'pointer-events': 'none' });
  function updateSelection(day) {
    selectedDay = day;
    selection.replaceChildren();
    if (onSelect) svg.setAttribute('aria-label', config.title);
    if (!Number.isInteger(day) || day < analysis.startDay || day > analysis.endDay) return;
    const position = x(day);
    svgNode(selection, 'line', { x1: position, x2: position, y1: top, y2: bottom, class: 'chart-selection' });
    const row = getAnalysisDay(analysis, calendarDate(day));
    if (key === 'weight' && dayCount > 7 && row.weight !== null) {
      drawWeightLabels(selection, [{ day, value: row.weight }], x, y);
    }
    if (onSelect) {
      const label = '選択 ' + row.date;
      // 選択日ラベルは描画面の左右端に収める。
      svgNode(selection, 'text', { x: Math.max(95, Math.min(width - 55, position)), y: 12,
        'text-anchor': 'middle', class: 'chart-selected-date' }, label);
      svg.setAttribute('aria-label', config.title + '、' + label);
    }
  }
  updateSelection(selectedDay);
  if (!onSelect) return updateSelection;

  svg.classList.add('chart-interactive');
  svg.setAttribute('tabindex', '0');
  svg.setAttribute('role', 'group');
  svg.setAttribute('aria-describedby', 'analysis-chart-keyboard');
  svgNode(svg, 'rect', { x: left, y: top, width: right - left, height: bottom - top, class: 'chart-hit-area' });
  function select(day) {
    onSelect(calendarDate(Math.max(analysis.startDay, Math.min(analysis.endDay, day))));
  }
  svg.addEventListener('click', event => {
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    if (point.x < left || point.x > right || point.y < top || point.y > bottom) return;
    select(analysis.startDay + Math.floor((point.x - left) / slot));
  });
  svg.addEventListener('keydown', event => {
    const day = selectedDay ?? analysis.endDay;
    const next = { ArrowLeft: day - 1, ArrowRight: day + 1, Home: analysis.startDay, End: analysis.endDay }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(next);
  });
  return updateSelection;
}

export function renderDayPicker(container, analysis, { date = analysis.endDate, onSelect } = {}) {
  const { ownerDocument: document } = container;
  const label = element(document, 'label', '確認する日付');
  const input = element(document, 'input');
  input.type = 'date';
  input.min = analysis.startDate;
  input.max = analysis.endDate;
  input.value = date;
  if (!input.value || !input.validity.valid) input.value = analysis.endDate;
  label.append(input);
  const previous = element(document, 'button', '前の日');
  const next = element(document, 'button', '次の日');
  previous.type = next.type = 'button';
  const actions = element(document, 'div', '', 'actions');
  actions.append(previous, next);
  const details = element(document, 'p', '', 'chart-day-details');
  details.setAttribute('role', 'status');
  const average = element(document, 'p', '', 'chart-day-details');
  average.setAttribute('role', 'status');

  function update() {
    const row = input.value && input.validity.valid ? getAnalysisDay(analysis, input.value) : null;
    previous.disabled = !row || row.day === analysis.startDay;
    next.disabled = !row || row.day === analysis.endDay;
    onSelect?.(row);
    if (!row) {
      details.textContent = '表示期間内の日付を選んでください。';
      average.textContent = '';
      return;
    }
    const weight = row.weight === null ? '未記録' : numberText.format(row.weight) + ' kg';
    const intake = row.calories === null ? '未記録' : numberText.format(row.calories) + ' kcal';
    const status = row.finalized === null ? '' : row.finalized ? '（確定済み）' : '（入力中）';
    details.textContent = row.date + '　体重 ' + weight + '　摂取 ' + intake + status;
    const mean = getWeightMovingAverage(analysis, row.date);
    average.textContent = '7日間移動平均 ' + (mean.averageWeight === null ? '未集計'
      : decimalWeight.format(mean.averageWeight) + ' kg') + '　有効記録日数 ' + mean.weightCount + '/7日';
  }

  function move(offset) {
    input.value = calendarDate(calendarDay(input.value) + offset);
    update();
  }
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  input.addEventListener('input', update);
  input.addEventListener('change', update);
  container.replaceChildren(label, actions, details, average,
    element(document, 'p', '移動平均の計算には、対象日を含む7日間のうち4日以上の体重記録が必要です。', 'note'));
  container.classList.add('chart-day-picker');
  update();
  return selectedDate => {
    input.value = selectedDate;
    update();
  };
}
