// GitHub-style Contribution Heatmap & Time-of-Day Rhythm Trend Chart (pure SVG)

import { addDays, formatTimeClock, toDateKey } from './streak.js';

export function buildHeatmapSvg(routine, evalData, awayDates, todayKey = toDateKey()) {
  const awaySet = new Set(awayDates || []);
  const weeks = 18;
  const totalDays = weeks * 7;

  // Align grid end to Saturday of current week so columns are clean Sun..Sat weeks
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const todayObj = new Date(Date.UTC(ty, tm - 1, td));
  const dow = todayObj.getUTCDay(); // 0=Sun..6=Sat
  const gridEnd = addDays(todayKey, 6 - dow);
  const gridStart = addDays(gridEnd, -(totalDays - 1));

  const cell = 12;
  const gap = 3;
  const step = cell + gap;
  const padLeft = 22;
  const padTop = 16;
  const width = padLeft + weeks * step + 4;
  const height = padTop + 7 * step + 4;

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let monthLabels = '';
  let lastMonth = -1;

  let rects = '';
  for (let w = 0; w < weeks; w++) {
    const colStart = addDays(gridStart, w * 7);
    const mIdx = Number(colStart.slice(5, 7)) - 1;
    if (mIdx !== lastMonth && w < weeks - 1) {
      monthLabels += `<text x="${padLeft + w * step}" y="10" font-size="9" fill="var(--text-dim)" font-family="var(--mono)">${monthNames[mIdx]}</text>`;
      lastMonth = mIdx;
    }

    for (let r = 0; r < 7; r++) {
      const dateKey = addDays(gridStart, w * 7 + r);
      if (dateKey > todayKey) continue;

      const log = evalData.byDate.get(dateKey);
      const isAway = !log && routine.homeOnly && awaySet.has(dateKey);

      let fill = 'var(--heat-0)';
      let kind = 'none';
      if (log) {
        if (log.rhythmType === 'early') {
          fill = 'var(--early)';
          kind = 'early';
        } else if (log.rhythmType === 'rhythm') {
          fill = 'var(--heat-4)';
          kind = 'rhythm';
        } else {
          fill = 'var(--heat-2)';
          kind = log.rhythmType;
        }
      } else if (isAway) {
        fill = 'var(--heat-away)';
        kind = 'away';
      }

      const x = padLeft + w * step;
      const y = padTop + r * step;
      const stroke = dateKey === todayKey ? 'stroke="var(--text-muted)" stroke-width="1"' : '';
      rects += `<rect class="heat-cell" data-routine="${routine.id}" data-date="${dateKey}" data-kind="${kind}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}" ${stroke}/>`;
    }
  }

  const dayLabels = [
    { row: 1, txt: 'M' },
    { row: 3, txt: 'W' },
    { row: 5, txt: 'F' }
  ]
    .map(
      (d) =>
        `<text x="6" y="${padTop + d.row * step + 9}" font-size="9" fill="var(--text-dim)" font-family="var(--mono)">${d.txt}</text>`
    )
    .join('');

  return `<svg class="heatmap-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${routine.name} activity heatmap">${monthLabels}${dayLabels}${rects}</svg>`;
}

export function buildTimeChartSvg(routine, evalData) {
  const recent = evalData.logs.slice(-20);
  if (recent.length < 2) {
    return `<div class="hint">Log 2+ completions to plot your time-of-day rhythm and 5-day average band.</div>`;
  }

  const W = 340;
  const H = 118;
  const padL = 52;
  const padR = 12;
  const padT = 12;
  const padB = 20;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const allMins = [];
  for (const l of recent) {
    allMins.push(l.minutes);
    if (l.avg5AtScan != null) {
      allMins.push(l.avg5AtScan - 10, l.avg5AtScan + 10);
    }
  }
  let minM = Math.min(...allMins) - 20;
  let maxM = Math.max(...allMins) + 20;
  if (maxM - minM < 60) {
    const mid = (minM + maxM) / 2;
    minM = mid - 30;
    maxM = mid + 30;
  }
  minM = Math.max(0, Math.floor(minM / 15) * 15);
  maxM = Math.min(1440, Math.ceil(maxM / 15) * 15);

  const xAt = (i) => (recent.length === 1 ? padL + plotW / 2 : padL + (i / (recent.length - 1)) * plotW);
  const yAt = (m) => padT + ((m - minM) / Math.max(1, maxM - minM)) * plotH;

  // Grid lines (top, mid, bottom)
  const midM = (minM + maxM) / 2;
  const ticks = [minM, midM, maxM];
  let gridSvg = '';
  for (const t of ticks) {
    const y = yAt(t).toFixed(1);
    gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1"/>`;
    gridSvg += `<text x="${padL - 6}" y="${Number(y) + 3}" text-anchor="end" font-size="9" fill="var(--text-dim)" font-family="var(--mono)">${formatTimeClock(t)}</text>`;
  }

  // Shaded ±10 min band around 5-day rolling average
  const avgPts = recent
    .map((l, i) => (l.avg5AtScan != null ? { i, avg: l.avg5AtScan } : null))
    .filter(Boolean);

  let bandSvg = '';
  if (avgPts.length >= 2) {
    const upper = avgPts.map((p) => `${xAt(p.i).toFixed(1)},${yAt(Math.max(minM, p.avg - 10)).toFixed(1)}`);
    const lower = avgPts
      .slice()
      .reverse()
      .map((p) => `${xAt(p.i).toFixed(1)},${yAt(Math.min(maxM, p.avg + 10)).toFixed(1)}`);
    bandSvg += `<polygon points="${upper.concat(lower).join(' ')}" fill="var(--accent-dim)"/>`;

    const avgLine = avgPts.map((p) => `${xAt(p.i).toFixed(1)},${yAt(p.avg).toFixed(1)}`).join(' ');
    bandSvg += `<polyline fill="none" stroke="var(--accent)" stroke-width="1.4" stroke-dasharray="3 3" points="${avgLine}"/>`;
  }

  // Completion path
  const linePts = recent.map((l, i) => `${xAt(i).toFixed(1)},${yAt(l.minutes).toFixed(1)}`).join(' ');
  const pathSvg = `<polyline fill="none" stroke="var(--text-muted)" stroke-width="1.5" points="${linePts}"/>`;

  // Completion dots
  let dotsSvg = '';
  for (let i = 0; i < recent.length; i++) {
    const l = recent[i];
    const cx = xAt(i).toFixed(1);
    const cy = yAt(l.minutes).toFixed(1);
    let fill = 'var(--text)';
    if (l.rhythmType === 'early') fill = 'var(--early)';
    else if (l.rhythmType === 'rhythm') fill = 'var(--accent-bright)';
    else if (l.rhythmType === 'normal') fill = 'var(--text-muted)';

    dotsSvg += `<circle class="heat-cell" data-routine="${routine.id}" data-date="${l.date}" data-kind="${l.rhythmType}" cx="${cx}" cy="${cy}" r="4" fill="${fill}" stroke="var(--bg)" stroke-width="1.2"/>`;
  }

  // First & last date labels
  const firstLabel = recent[0].date.slice(5);
  const lastLabel = recent[recent.length - 1].date.slice(5);
  const xLabels = `
    <text x="${padL}" y="${H - 4}" font-size="9" fill="var(--text-dim)" font-family="var(--mono)">${firstLabel}</text>
    <text x="${W - padR}" y="${H - 4}" text-anchor="end" font-size="9" fill="var(--text-dim)" font-family="var(--mono)">${lastLabel}</text>
  `;

  return `<svg width="100%" viewBox="0 0 ${W} ${H}" style="display:block;overflow:visible;" role="img" aria-label="${routine.name} completion times">${gridSvg}${bandSvg}${pathSvg}${dotsSvg}${xLabels}</svg>`;
}
