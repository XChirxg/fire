// GitHub-style Contribution Heatmap & 24-Hour 3-Zone Time-of-Day Chart (pure SVG)

import { addDays, formatTimeClock, toDateKey } from './streak.js';

export function buildHeatmapSvg(routine, evalData, awayDates, todayKey = toDateKey()) {
  const awaySet = new Set(awayDates || []);
  const weeks = 18;
  const totalDays = weeks * 7;

  const [ty, tm, td] = todayKey.split('-').map(Number);
  const todayObj = new Date(Date.UTC(ty, tm - 1, td));
  const dow = todayObj.getUTCDay();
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
          fill = '#58a6ff';
          kind = 'early';
        } else if (log.rhythmType === 'rhythm') {
          fill = 'var(--heat-4)';
          kind = 'rhythm';
        } else if (log.rhythmType === 'normal') {
          fill = 'var(--heat-2)';
          kind = 'normal';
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

/**
 * 24-Hour Time-of-Day Graph (00:00 at bottom, 24:00 at top):
 * - Upper region (above 5-day avg + 10m, later): Red zone
 * - Middle band (5-day avg ± 10m): Green zone
 * - Lower region (below 5-day avg - 10m, earlier): Blue zone
 */
export function buildTimeChartSvg(routine, evalData) {
  const recent = evalData.logs.slice(-24);
  if (recent.length < 2) {
    return `<div class="hint">Log 2+ completions to plot the 24-hour time graph with 5-day average zones.</div>`;
  }

  const W = 340;
  const H = 196;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xAt = (i) => (recent.length === 1 ? padL + plotW / 2 : padL + (i / (recent.length - 1)) * plotW);
  // 0 min (00:00) at bottom, 1440 min (24:00) at top
  const yAt = (mins) => padT + ((1440 - Math.max(0, Math.min(1440, mins))) / 1440) * plotH;

  // Build rolling average points; fallback to currentAvgMinutes for early points so zones span the full chart cleanly
  const fallbackAvg = evalData.currentAvgMinutes ?? recent[0].minutes;
  const avgSeries = recent.map((l, i) => ({
    x: xAt(i),
    avg: l.avg5AtScan != null ? l.avg5AtScan : fallbackAvg
  }));

  // Ensure the green ±10m corridor is always visibly distinct on a 24h scale
  const topY = padT;
  const botY = padT + plotH;
  const minBandHalfPx = 4;
  const upperBandPts = avgSeries.map((p) => {
    const yMid = yAt(p.avg);
    const yUp = Math.min(yAt(p.avg + 10), yMid - minBandHalfPx);
    return { x: p.x, y: Math.max(topY, yUp) };
  });
  const lowerBandPts = avgSeries.map((p) => {
    const yMid = yAt(p.avg);
    const yLo = Math.max(yAt(p.avg - 10), yMid + minBandHalfPx);
    return { x: p.x, y: Math.min(botY, yLo) };
  });

  // Red upper polygon: top edge -> upperBandPts reversed
  const redPoly = [
    `${xAt(0).toFixed(1)},${topY}`,
    `${xAt(recent.length - 1).toFixed(1)},${topY}`,
    ...upperBandPts.slice().reverse().map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
  ].join(' ');

  // Green ±10m polygon: upperBandPts -> lowerBandPts reversed
  const greenPoly = [
    ...upperBandPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`),
    ...lowerBandPts.slice().reverse().map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
  ].join(' ');

  // Blue lower polygon: lowerBandPts -> bottom edge
  const bluePoly = [
    ...lowerBandPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`),
    `${xAt(recent.length - 1).toFixed(1)},${botY}`,
    `${xAt(0).toFixed(1)},${botY}`
  ].join(' ');

  const zonesSvg = `
    <polygon points="${redPoly}" fill="rgba(248, 81, 73, 0.14)"/>
    <polygon points="${greenPoly}" fill="rgba(63, 185, 80, 0.30)"/>
    <polygon points="${bluePoly}" fill="rgba(88, 166, 255, 0.14)"/>
  `;

  // 24-hour grid ticks (every 6 hours: 0, 6h, 12h, 18h, 24h)
  const ticks = [
    { m: 1440, label: '24:00' },
    { m: 1080, label: '6 PM' },
    { m: 720, label: '12 PM' },
    { m: 360, label: '6 AM' },
    { m: 0, label: '00:00' }
  ];
  let gridSvg = '';
  for (const t of ticks) {
    const y = yAt(t.m).toFixed(1);
    gridSvg += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-opacity="0.7"/>`;
    gridSvg += `<text x="${padL - 5}" y="${Number(y) + 3}" text-anchor="end" font-size="8.5" fill="var(--text-dim)" font-family="var(--mono)">${t.label}</text>`;
  }

  // Average center dashed line
  const avgLinePts = avgSeries.map((p) => `${p.x.toFixed(1)},${yAt(p.avg).toFixed(1)}`).join(' ');
  const avgLineSvg = `<polyline fill="none" stroke="var(--accent)" stroke-width="1.4" stroke-dasharray="3 3" points="${avgLinePts}"/>`;

  // Actual completion line connecting each day's point
  const actualLinePts = recent.map((l, i) => `${xAt(i).toFixed(1)},${yAt(l.minutes).toFixed(1)}`).join(' ');
  const pathSvg = `<polyline fill="none" stroke="var(--text)" stroke-width="1.75" points="${actualLinePts}"/>`;

  // Points colored by zone: Blue (lower/earlier), Green (±10m), Red (upper/later)
  let dotsSvg = '';
  for (let i = 0; i < recent.length; i++) {
    const l = recent[i];
    const cx = xAt(i).toFixed(1);
    const cy = yAt(l.minutes).toFixed(1);
    let fill = '#3fb950';
    if (l.rhythmType === 'early') fill = '#58a6ff';
    else if (l.rhythmType === 'rhythm') fill = '#3fb950';
    else if (l.rhythmType === 'normal') fill = '#f85149';

    dotsSvg += `<circle class="heat-cell" data-routine="${routine.id}" data-date="${l.date}" data-kind="${l.rhythmType}" cx="${cx}" cy="${cy}" r="4.2" fill="${fill}" stroke="var(--bg)" stroke-width="1.3"/>`;
  }

  const firstLabel = recent[0].date.slice(5);
  const lastLabel = recent[recent.length - 1].date.slice(5);
  const xLabels = `
    <text x="${padL}" y="${H - 4}" font-size="8.5" fill="var(--text-dim)" font-family="var(--mono)">${firstLabel}</text>
    <text x="${W - padR}" y="${H - 4}" text-anchor="end" font-size="8.5" fill="var(--text-dim)" font-family="var(--mono)">${lastLabel}</text>
  `;

  const legend = `
    <div class="chart-legend">
      <span><i class="dot blue"></i>Earlier (Blue)</span>
      <span><i class="dot green"></i>±10m Avg (Green)</span>
      <span><i class="dot red"></i>Later (Red)</span>
    </div>
  `;

  return `${legend}<svg width="100%" viewBox="0 0 ${W} ${H}" style="display:block;overflow:visible;" role="img" aria-label="${routine.name} 24-hour completion graph">${zonesSvg}${gridSvg}${avgLineSvg}${pathSvg}${dotsSvg}${xLabels}</svg>`;
}
