import { svgNode } from './graph.js';

const format = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function formatEstimate(value) {
  return value === null ? '—' : format.format(value);
}

export function formatExact(value) {
  const rounded = Math.round(value * 100) / 100;
  return (Math.abs(value - rounded) > 1e-8 ? '≈ ' : '') + formatEstimate(value);
}

export function formatGap(difference) {
  if (difference === null) return '—';
  if (Math.abs(difference) < 1e-9) return 'Exact match';
  const rounded = Math.abs(difference) < 0.005 ? '<0.01' : formatEstimate(Math.abs(difference));
  return rounded + (difference > 0 ? ' above' : ' below');
}

export function estimateChart(result, personalEstimate = null) {
  const distribution = result.distribution;
  const values = [result.exact, ...distribution.map(([value]) => value)];
  const low = Math.min(...values);
  const high = Math.max(...values);
  const spread = high - low;
  const step = result.decimal ? Math.max(0.1, Math.ceil(spread / 11 * 10) / 10) : Math.max(1, Math.ceil(spread / 11));
  const start = Math.floor(low / step) * step - step / 2;
  const binCount = Math.max(1, Math.floor((high - start) / step) + 1);
  const counts = Array(binCount).fill(0);
  for (const [value, count] of distribution) counts[Math.min(binCount - 1, Math.floor((value - start) / step))] += count;

  const left = 25;
  const top = 14;
  const bottom = 98;
  const width = 294;
  const scale = (value) => left + (value - start) / (binCount * step) * width;
  const ceiling = Math.max(1, ...counts);
  const svg = svgNode('svg', {
    class: 'estimate-chart',
    viewBox: '0 0 344 126',
    role: 'img',
    'aria-label': 'Distribution of estimates for ' + result.label + '. Highest bar has ' + ceiling + (ceiling === 1 ? ' vote.' : ' votes.'),
  });
  svg.append(svgNode('line', { x1: left, y1: bottom, x2: left + width, y2: bottom, class: 'estimate-axis' }));
  for (const [value, y] of [[ceiling, top + 8], [0, bottom]]) {
    const label = svgNode('text', { x: left - 6, y: y + 3, 'text-anchor': 'end', class: 'estimate-axis-label' });
    label.textContent = String(value);
    svg.append(label);
  }
  const binWidth = width / binCount;
  counts.forEach((count, i) => {
    if (!count) return;
    const barHeight = count / ceiling * (bottom - top - 8);
    const bar = svgNode('rect', {
      x: left + i * binWidth + 2, y: bottom - barHeight, width: binWidth - 4,
      height: barHeight, rx: 2, class: 'estimate-bar',
    });
    const title = svgNode('title', {});
    const centre = start + (i + 0.5) * step;
    title.textContent = step === 1 && !result.decimal
      ? formatEstimate(centre) + ' · ' + count + (count === 1 ? ' vote' : ' votes')
      : formatEstimate(centre - step / 2) + '–' + formatEstimate(centre + step / 2) + ' · ' + count + (count === 1 ? ' vote' : ' votes');
    bar.append(title);
    svg.append(bar);
  });

  for (const [value, kind] of [[result.exact, 'exact'], [result.mean, 'mean']]) {
    if (value === null) continue;
    const x = scale(value);
    svg.append(svgNode('line', { x1: x, y1: top, x2: x, y2: bottom, class: 'estimate-' + kind }));
    if (kind === 'exact') svg.append(svgNode('circle', { cx: x, cy: top - 4, r: 4, class: 'estimate-exact-point' }));
    else svg.append(svgNode('path', { d: 'M' + (x - 4) + ' 108h8l-4 5z', class: 'estimate-mean-point' }));
  }
  if (personalEstimate !== null) {
    const x = scale(personalEstimate);
    svg.append(svgNode('path', {
      d: 'M' + x + ' ' + (bottom - 5) + 'l5 5-5 5-5-5z',
      class: 'estimate-personal-point',
    }));
  }
  for (const [value, x, anchor] of low === high ? [[low, scale(low), 'middle']] : [[low, left, 'start'], [high, left + width, 'end']]) {
    const label = svgNode('text', { x, y: 121, 'text-anchor': anchor, class: 'estimate-axis-label' });
    label.textContent = formatEstimate(value);
    svg.append(label);
  }
  return svg;
}
