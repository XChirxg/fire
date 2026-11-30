import { icon, ROUTINE_ICONS } from './icons.js';
import { renderQrCardDataUrl } from './qr.js';
import {
  loadState,
  loadFromIdbFallback,
  saveState,
  normalizeState,
  generateShortCode,
  getAllUsedCodes,
  createInitialState
} from './storage.js';
import {
  toDateKey,
  evaluateRoutine,
  describeScanOutcome,
  formatTimeClock
} from './streak.js';
import { buildHeatmapSvg, buildTimeChartSvg } from './heatmap.js';
import { uploadBackupToComputer, downloadBackupJson, FirebaseSync } from './cloud-sync.js';

let state = loadState();
let activeTab = 'today';
let scanBanner = null;
let inspectedMap = {}; // routineId -> text
let syncStatus = null; // { ok, message, receiveUrl }

// Boot
async function init() {
  // Recover from IndexedDB if localStorage was empty
  if (!localStorage.getItem('fire_routine_data_v1')) {
    const idb = await loadFromIdbFallback();
    if (idb) {
      state = normalizeState(idb);
      saveState(state);
    }
  }

  applyTheme();
  registerServiceWorker();
  setupOfflineIndicator();
  handleIncomingScan();
  bindChrome();
  render();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function setupOfflineIndicator() {
  const pill = document.getElementById('offline-pill');
  const update = () => pill.classList.toggle('hidden', navigator.onLine);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
}

function applyTheme() {
  const theme = state.settings.theme || 'dark';
  document.documentElement.setAttribute('data-theme', theme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.content = theme === 'light' ? '#ffffff' : '#0d1117';
}

function bindChrome() {
  document.getElementById('brand-icon').innerHTML = icon('flame', 19);

  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const tab = btn.dataset.tab;
    const icName = tab === 'today' ? 'checkCircle' : tab === 'graphs' ? 'trendingUp' : 'qrCode';
    btn.querySelector('.nav-icon').innerHTML = icon(icName, 19);
    btn.addEventListener('click', () => {
      activeTab = tab;
      document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('active', b === btn));
      render();
    });
  });

  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    state.settings.theme = state.settings.theme === 'light' ? 'dark' : 'light';
    saveState(state);
    applyTheme();
    renderChromeButtons();
  });

  document.getElementById('away-toggle-btn').addEventListener('click', () => {
    toggleAwayToday();
  });

  renderChromeButtons();
}

function renderChromeButtons() {
  const today = toDateKey();
  const isAway = state.awayDates.includes(today);
  const awayBtn = document.getElementById('away-toggle-btn');
  awayBtn.classList.toggle('away-active', isAway);
  awayBtn.innerHTML = `${icon('briefcase', 16)}<span>${isAway ? 'Away' : ''}</span>`;

  const themeBtn = document.getElementById('theme-toggle-btn');
  themeBtn.innerHTML = icon(state.settings.theme === 'light' ? 'moon' : 'sun', 17);
}

// Parse ?q=<code> or #q=<code> on page load for instant zero-click QR check-in
function handleIncomingScan() {
  const params = new URLSearchParams(window.location.search);
  let code = params.get('q');
  if (!code && window.location.hash.startsWith('#q=')) {
    code = window.location.hash.slice(3);
  }
  if (!code) return;

  code = code.trim().toLowerCase();
  // Strip query param immediately so refreshing the browser never double-logs
  if (window.history && window.history.replaceState) {
    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, document.title, cleanUrl);
  }

  processCodeScan(code);
}

function processCodeScan(code) {
  const today = toDateKey();

  if (code === (state.masterAwayCode || 'away').toLowerCase()) {
    if (!state.awayDates.includes(today)) {
      state.awayDates = [...state.awayDates, today].sort();
      saveState(state);
    }
    scanBanner = {
      tone: 'is-away',
      iconName: 'briefcase',
      title: 'Master Away QR logged for today',
      sub: 'Home routines are paused today without breaking your streaks.'
    };
    renderChromeButtons();
    return;
  }

  let matchedRoutine = null;
  let matchedLoc = null;
  for (const r of state.routines) {
    const loc = (r.locations || []).find((l) => l.code.toLowerCase() === code);
    if (loc) {
      matchedRoutine = r;
      matchedLoc = loc;
      break;
    }
  }

  if (!matchedRoutine || !matchedLoc) {
    scanBanner = {
      tone: 'is-neutral',
      iconName: 'qrCode',
      title: `Unknown QR code "${code}"`,
      sub: 'Add or link this code under QRs & Sync.'
    };
    return;
  }

  recordCompletion(matchedRoutine, matchedLoc);
}

function recordCompletion(routine, loc) {
  const now = new Date();
  const today = toDateKey(now);

  // Prevent duplicate log on the same day for the same routine
  const existing = state.logs.find((l) => l.routineId === routine.id && l.date === today);
  if (existing) {
    scanBanner = {
      tone: 'is-neutral',
      iconName: 'checkCircle',
      title: `Already logged today — ${routine.name}`,
      sub: `${formatTimeClock(new Date(existing.timestamp).getHours() * 60 + new Date(existing.timestamp).getMinutes())} via ${existing.locLabel}`
    };
    return;
  }

  const entry = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    date: today,
    timestamp: now.toISOString(),
    routineId: routine.id,
    locId: loc.id,
    locLabel: loc.label
  };

  state.logs.push(entry);
  saveState(state);

  const evalAfter = evaluateRoutine(routine, state.logs, state.awayDates, today);
  const enriched = evalAfter.byDate.get(today);
  const outcome = describeScanOutcome(routine.name, loc.label, evalAfter, enriched);
  scanBanner = {
    tone: outcome.tone,
    iconName: enriched.rhythmType === 'early' ? 'sparkles' : enriched.rhythmType === 'rhythm' ? 'award' : 'checkCircle',
    title: outcome.title,
    sub: outcome.sub
  };
}

function toggleAwayToday() {
  const today = toDateKey();
  const idx = state.awayDates.indexOf(today);
  if (idx >= 0) {
    state.awayDates.splice(idx, 1);
    scanBanner = {
      tone: 'is-neutral',
      iconName: 'home',
      title: 'Home mode restored for today',
      sub: 'Home routines are active.'
    };
  } else {
    state.awayDates.push(today);
    state.awayDates.sort();
    scanBanner = {
      tone: 'is-away',
      iconName: 'briefcase',
      title: 'Away mode active for today',
      sub: 'Home-only routines paused; streaks preserved.'
    };
  }
  saveState(state);
  renderChromeButtons();
  render();
}

function renderBanner() {
  const el = document.getElementById('scan-banner');
  if (!scanBanner) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.className = `scan-banner ${scanBanner.tone}`;
  el.innerHTML = `
    <div class="scan-banner-main">
      <span>${icon(scanBanner.iconName, 18)}</span>
      <div>
        <div class="scan-banner-title">${escapeHtml(scanBanner.title)}</div>
        <div class="scan-banner-sub">${escapeHtml(scanBanner.sub)}</div>
      </div>
    </div>
    <button class="icon-btn" id="dismiss-banner-btn" aria-label="Dismiss">${icon('x', 15)}</button>
  `;
  document.getElementById('dismiss-banner-btn').addEventListener('click', () => {
    scanBanner = null;
    renderBanner();
  });
}

function render() {
  renderBanner();
  const container = document.getElementById('view-container');
  if (activeTab === 'today') renderToday(container);
  else if (activeTab === 'graphs') renderGraphs(container);
  else renderSetup(container);
}

// ---------------- TODAY VIEW ----------------
function renderToday(container) {
  const today = toDateKey();
  const sorted = state.routines.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  const evals = sorted.map((r) => ({ routine: r, ev: evaluateRoutine(r, state.logs, state.awayDates, today) }));

  const doneToday = evals.filter((x) => x.ev.todayLog).length;
  const activeStreaks = evals.filter((x) => x.ev.currentStreak > 0).length;
  const totalPoints = evals.reduce((s, x) => s + x.ev.rhythmPoints, 0);
  const nextUp = evals.find((x) => x.ev.dueToday) || evals.find((x) => !x.ev.todayLog && !x.ev.isAwayToday);

  let html = `
    <div class="summary-strip">
      <div class="summary-stat">
        <span class="summary-val">${doneToday}/${sorted.length}</span>
        <span class="summary-lbl">Today</span>
      </div>
      <div class="summary-stat">
        <span class="summary-val">${activeStreaks}</span>
        <span class="summary-lbl">Active Streaks</span>
      </div>
      <div class="summary-stat">
        <span class="summary-val">${totalPoints}</span>
        <span class="summary-lbl">Rhythm Pts</span>
      </div>
    </div>
  `;

  if (nextUp) {
    const r = nextUp.routine;
    const ev = nextUp.ev;
    const timeHint = ev.currentAvgMinutes != null ? `around ${formatTimeClock(ev.currentAvgMinutes)} (±10m)` : 'scan QR to start rhythm';
    html += `
      <div class="next-strip">
        <div class="next-strip-left">
          <span class="next-tag">Next</span>
          <span><strong>${escapeHtml(r.name)}</strong> · ${timeHint}</span>
        </div>
        <span class="mono" style="font-size:11.5px;color:var(--text-muted);">${ev.cadenceLabel}</span>
      </div>
    `;
  }

  html += `<div class="section-head"><span>Routines</span><span class="mono">${today}</span></div>`;
  html += `<div class="routine-list">`;

  if (!evals.length) {
    html += `<div style="padding:24px 14px;color:var(--text-muted);font-size:13.5px;">No routines yet. Open <strong>QRs &amp; Sync</strong> to create your first routine.</div>`;
  }

  for (const { routine, ev } of evals) {
    const tLog = ev.todayLog;
    let rowClass = '';
    if (tLog) {
      rowClass = tLog.rhythmType === 'early' ? 'is-early' : 'is-done';
    } else if (ev.isAwayToday) {
      rowClass = 'is-away';
    }

    const avgText = ev.currentAvgMinutes != null ? `~${formatTimeClock(ev.currentAvgMinutes)} ±10m` : 'No avg yet';
    let statusPill = `<span class="pill">${avgText}</span>`;
    if (tLog) {
      const timeStr = formatTimeClock(tLog.minutes);
      const badgeTxt =
        tLog.rhythmType === 'early'
          ? `${timeStr} • ${tLog.locLabel} • Early`
          : tLog.rhythmType === 'rhythm'
            ? `${timeStr} • ${tLog.locLabel} • On rhythm`
            : `${timeStr} • ${tLog.locLabel}`;
      const cls = tLog.rhythmType === 'early' ? 'early' : 'accent';
      statusPill = `<span class="pill ${cls}">${escapeHtml(badgeTxt)}</span>`;
    } else if (ev.isAwayToday) {
      statusPill = `<span class="pill away">Away today • Paused</span>`;
    }

    const spanBadge = ev.cadenceDays > 1 && ev.streakSpanDays > 1 ? ` (${ev.streakSpanDays}d)` : '';

    html += `
      <div class="routine-row ${rowClass}">
        <div class="routine-row-left">
          <div class="routine-icon-wrap">${icon(routine.icon || 'activity', 18)}</div>
          <div class="routine-meta">
            <div class="routine-title-line">
              <span class="routine-name">${escapeHtml(routine.name)}</span>
              <span class="pill">${escapeHtml(ev.cadenceLabel)}</span>
            </div>
            <div class="routine-sub">
              ${statusPill}
              ${tLog && ev.currentAvgMinutes != null ? `<span class="mono" style="font-size:11px;">${avgText}</span>` : ''}
            </div>
          </div>
        </div>
        <div class="routine-row-right">
          <div class="streak-badge ${ev.currentStreak > 0 ? 'has-streak' : ''}" title="Active streak">
            ${icon('flame', 14)}
            <span>${ev.currentStreak}x${spanBadge}</span>
          </div>
          <button class="quick-log-btn ${tLog ? 'done' : ''}" data-manual-log="${routine.id}">
            ${tLog ? icon('check', 14) : icon('plus', 14)}
            <span>${tLog ? 'Done' : 'Log'}</span>
          </button>
        </div>
      </div>
    `;
  }

  html += `</div>`;
  container.innerHTML = html;

  container.querySelectorAll('[data-manual-log]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const r = state.routines.find((x) => x.id === btn.dataset.manualLog);
      if (!r) return;
      if ((r.locations || []).length <= 1) {
        const loc = r.locations[0] || { id: 'manual', code: 'manual', label: 'Manual' };
        recordCompletion(r, loc);
        render();
      } else {
        openLocationPickModal(r);
      }
    });
  });
}

function openLocationPickModal(routine) {
  const modal = document.getElementById('modal-root');
  modal.classList.remove('hidden');
  modal.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-head">
        <span class="modal-title">Log ${escapeHtml(routine.name)} — Where?</span>
        <button class="icon-btn" id="close-modal-btn">${icon('x', 18)}</button>
      </div>
      <div class="routine-list">
        ${routine.locations
          .map(
            (loc) => `
          <button class="routine-row" data-pick-loc="${loc.id}" style="width:100%;text-align:left;">
            <span style="display:flex;align-items:center;gap:8px;">
              ${icon('mapPin', 16)}
              <strong>${escapeHtml(loc.label)}</strong>
            </span>
            <span class="mono" style="font-size:12px;color:var(--text-muted);">?q=${escapeHtml(loc.code)}</span>
          </button>
        `
          )
          .join('')}
      </div>
    </div>
  `;
  modal.querySelector('#close-modal-btn').addEventListener('click', closeModal);
  modal.querySelectorAll('[data-pick-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      const loc = routine.locations.find((l) => l.id === b.dataset.pickLoc);
      if (loc) recordCompletion(routine, loc);
      closeModal();
      render();
    });
  });
}

// ---------------- GRAPHS VIEW ----------------
function renderGraphs(container) {
  const today = toDateKey();
  const sorted = state.routines.slice().sort((a, b) => (a.order || 0) - (b.order || 0));

  if (!sorted.length) {
    container.innerHTML = `<div style="padding:24px 14px;color:var(--text-muted);">Add a routine under QRs &amp; Sync to view heatmaps and time graphs.</div>`;
    return;
  }

  let html = '';
  for (const r of sorted) {
    const ev = evaluateRoutine(r, state.logs, state.awayDates, today);
    const avgText = ev.currentAvgMinutes != null ? `${formatTimeClock(ev.currentAvgMinutes)} ±10m` : 'Learning';
    const inspected = inspectedMap[r.id] || 'Tap any square or dot to inspect time and location';

    html += `
      <section class="graph-block">
        <div class="graph-header">
          <div class="graph-title-group">
            ${icon(r.icon || 'activity', 17)}
            <span class="graph-title">${escapeHtml(r.name)}</span>
          </div>
          <span class="pill accent">${escapeHtml(ev.cadenceLabel)}</span>
        </div>

        <div class="graph-stats-row">
          <span>Streak <strong>${ev.currentStreak}x</strong></span>
          <span>Best <strong>${ev.bestStreak}x</strong></span>
          <span>Rhythm <strong>${avgText}</strong></span>
          <span>Bonus <strong>${ev.rhythmStreak}x</strong></span>
        </div>

        <div class="heatmap-scroll">
          ${buildHeatmapSvg(r, ev, state.awayDates, today)}
        </div>

        <div class="inspect-bar" id="inspect-${r.id}">
          <span>${escapeHtml(inspected)}</span>
        </div>

        <div class="time-chart-wrap">
          <div class="chart-caption">
            <span>Completion Time &amp; 5-Day Average (±10m band)</span>
            <span class="mono">${ev.logs.length} logs</span>
          </div>
          ${buildTimeChartSvg(r, ev)}
        </div>
      </section>
    `;
  }

  container.innerHTML = html;

  container.querySelectorAll('.heat-cell').forEach((cell) => {
    cell.addEventListener('click', () => {
      const rid = cell.dataset.routine;
      const dateKey = cell.dataset.date;
      const r = state.routines.find((x) => x.id === rid);
      if (!r) return;
      const ev = evaluateRoutine(r, state.logs, state.awayDates, today);
      const log = ev.byDate.get(dateKey);
      let text = `${dateKey} • No entry`;
      if (log) {
        const tag =
          log.rhythmType === 'early'
            ? 'Done early (+15)'
            : log.rhythmType === 'rhythm'
              ? 'On rhythm ±10m (+10)'
              : log.rhythmType === 'baseline'
                ? 'Baseline'
                : 'Logged';
        text = `${dateKey} • ${formatTimeClock(log.minutes)} • ${log.locLabel} • ${tag}`;
      } else if (r.homeOnly && state.awayDates.includes(dateKey)) {
        text = `${dateKey} • Away (Master QR)`;
      }
      inspectedMap[rid] = text;
      const bar = document.getElementById(`inspect-${rid}`);
      if (bar) bar.innerHTML = `<span>${escapeHtml(text)}</span>`;
    });
  });
}

// ---------------- SETUP / QRS & SYNC VIEW ----------------
function renderSetup(container) {
  const baseUrl = (state.settings.baseUrl || '').trim();
  const masterUrl = buildScanUrl(baseUrl, state.masterAwayCode || 'away');

  let html = `
    <section class="setup-section">
      <div class="setup-head">
        <span class="setup-title">${icon('qrCode', 15)} Routines &amp; QR Codes</span>
        <div class="btn-row">
          <button class="btn btn-sm" id="print-all-btn">${icon('printer', 14)} Print All</button>
          <button class="btn btn-sm btn-primary" id="new-routine-btn">${icon('plus', 14)} Routine</button>
        </div>
      </div>

      <div class="field">
        <label for="base-url-input">Hosted GitHub Pages URL (encoded in QRs, max V4)</label>
        <input class="input mono" id="base-url-input" type="url" value="${escapeHtml(baseUrl)}" placeholder="https://xchirxg.github.io/fire/" />
        <span class="hint">QR codes auto-fit Versions 1–4 (21x21 to 33x33) for crisp low-quality printing.</span>
      </div>

      <div class="qr-routine-group">
        <div class="qr-routine-top">
          <span style="display:flex;align-items:center;gap:7px;font-weight:600;">
            ${icon('briefcase', 16)} Master Away QR (Wallet)
          </span>
          <button class="btn btn-sm" data-preview-qr="__master__">${icon('qrCode', 14)} QR</button>
        </div>
        <div class="qr-loc-code">${escapeHtml(masterUrl)}</div>
      </div>
  `;

  const sorted = state.routines.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const r of sorted) {
    html += `
      <div class="qr-routine-group">
        <div class="qr-routine-top">
          <span style="display:flex;align-items:center;gap:7px;font-weight:600;">
            ${icon(r.icon || 'activity', 16)}
            <span>${escapeHtml(r.name)}</span>
            <span class="pill">${r.homeOnly ? 'Home-only' : 'Always'}</span>
          </span>
          <div class="btn-row">
            <button class="btn btn-sm" data-add-loc="${r.id}">${icon('plus', 13)} Place</button>
            <button class="btn btn-sm" data-edit-routine="${r.id}">${icon('edit', 13)}</button>
          </div>
        </div>
    `;

    for (const loc of r.locations || []) {
      const scanUrl = buildScanUrl(baseUrl, loc.code);
      html += `
        <div class="qr-loc-row">
          <div class="qr-loc-info">
            <div class="qr-loc-name">${escapeHtml(loc.label)}</div>
            <div class="qr-loc-code">?q=${escapeHtml(loc.code)} · ${escapeHtml(scanUrl)}</div>
          </div>
          <div class="btn-row">
            <button class="btn btn-sm" data-preview-qr="${r.id}::${loc.id}">${icon('download', 13)} QR</button>
            ${
              (r.locations || []).length > 1
                ? `<button class="btn btn-sm btn-danger" data-del-loc="${r.id}::${loc.id}">${icon('trash', 13)}</button>`
                : ''
            }
          </div>
        </div>
      `;
    }
    html += `</div>`;
  }
  html += `</section>`;

  // Wi-Fi Upload to Computer & Backup
  html += `
    <section class="setup-section">
      <div class="setup-head">
        <span class="setup-title">${icon('wifi', 15)} Backup &amp; Computer Sync</span>
      </div>
      <div class="field">
        <label for="sync-url-input">Computer Wi-Fi Receiver URL (from sync_server.py)</label>
        <input class="input mono" id="sync-url-input" type="url" value="${escapeHtml(state.settings.syncUrl || '')}" placeholder="http://192.168.1.10:8765" />
      </div>
      <div class="btn-row">
        <button class="btn btn-primary" id="upload-pc-btn">${icon('upload', 15)} Upload to Computer</button>
        <button class="btn" id="export-json-btn">${icon('download', 15)} Export JSON</button>
        <label class="btn" style="cursor:pointer;">
          ${icon('upload', 15)} Import JSON
          <input type="file" id="import-json-input" accept=".json,application/json" class="hidden" />
        </label>
      </div>
      ${
        syncStatus
          ? `<div class="inspect-bar" style="margin-top:10px;">
              <span>${escapeHtml(syncStatus.message)}</span>
              ${
                syncStatus.receiveUrl
                  ? `<a class="btn btn-sm btn-primary" href="${escapeHtml(syncStatus.receiveUrl)}" target="_blank" rel="noopener">Open Wi-Fi Receiver</a>`
                  : ''
              }
            </div>`
          : ''
      }
      <div class="hint" style="margin-top:8px;">
        All data is stored in local browser cache for offline use. Run <code>python sync_server.py</code> in your Desktop <code>FIRE</code> folder to save backups directly onto your laptop over Wi-Fi.
      </div>
    </section>
  `;

  // Future Firebase Hook
  html += `
    <section class="setup-section">
      <div class="setup-head">
        <span class="setup-title">${icon('cloud', 15)} Future Firebase Storage</span>
      </div>
      <div class="hint" style="margin-bottom:8px;">${escapeHtml(FirebaseSync.getStatusLabel(state))}</div>
      <div class="field">
        <label for="firebase-cfg-input">Firebase Config JSON (optional, for future cloud sync)</label>
        <textarea class="input mono" id="firebase-cfg-input" rows="3" style="height:auto;padding:8px 10px;" placeholder='{"apiKey":"...","projectId":"..."}'>${escapeHtml(state.settings.firebaseConfig || '')}</textarea>
      </div>
      <button class="btn btn-sm" id="save-firebase-btn">Save Config</button>
    </section>
  `;

  container.innerHTML = html;

  // Bind Setup events
  document.getElementById('base-url-input').addEventListener('change', (e) => {
    state.settings.baseUrl = e.target.value.trim();
    saveState(state);
    render();
  });

  document.getElementById('sync-url-input').addEventListener('change', (e) => {
    state.settings.syncUrl = e.target.value.trim();
    saveState(state);
  });

  document.getElementById('new-routine-btn').addEventListener('click', () => openRoutineModal(null));

  document.getElementById('print-all-btn').addEventListener('click', () => openPrintAllModal());

  container.querySelectorAll('[data-edit-routine]').forEach((b) => {
    b.addEventListener('click', () => {
      const r = state.routines.find((x) => x.id === b.dataset.editRoutine);
      if (r) openRoutineModal(r);
    });
  });

  container.querySelectorAll('[data-add-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      const r = state.routines.find((x) => x.id === b.dataset.addLoc);
      if (r) openAddLocationModal(r);
    });
  });

  container.querySelectorAll('[data-del-loc]').forEach((b) => {
    b.addEventListener('click', () => {
      const [rid, lid] = b.dataset.delLoc.split('::');
      const r = state.routines.find((x) => x.id === rid);
      if (r && r.locations.length > 1) {
        r.locations = r.locations.filter((l) => l.id !== lid);
        saveState(state);
        render();
      }
    });
  });

  container.querySelectorAll('[data-preview-qr]').forEach((b) => {
    b.addEventListener('click', () => {
      const val = b.dataset.previewQr;
      if (val === '__master__') {
        openQrPreviewModal({
          url: masterUrl,
          title: 'MASTER QR',
          subtitle: 'OUTSIDE / AWAY',
          meta: 'PAUSES HOME ROUTINES',
          filename: 'fire-qr-master-away.png'
        });
      } else {
        const [rid, lid] = val.split('::');
        const r = state.routines.find((x) => x.id === rid);
        const loc = r?.locations.find((l) => l.id === lid);
        if (r && loc) {
          openQrPreviewModal({
            url: buildScanUrl(baseUrl, loc.code),
            title: r.name,
            subtitle: loc.label,
            meta: `?q=${loc.code}`,
            filename: `fire-qr-${slug(r.name)}-${slug(loc.label)}.png`
          });
        }
      }
    });
  });

  document.getElementById('upload-pc-btn').addEventListener('click', async () => {
    state.settings.syncUrl = document.getElementById('sync-url-input').value.trim();
    saveState(state);
    syncStatus = { message: 'Uploading to computer...' };
    render();
    const res = await uploadBackupToComputer(state, state.settings.syncUrl);
    if (res.ok) {
      state.settings.lastBackupAt = new Date().toISOString();
      saveState(state);
    }
    syncStatus = res;
    render();
  });

  document.getElementById('export-json-btn').addEventListener('click', () => {
    downloadBackupJson(state);
  });

  document.getElementById('import-json-input').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const incoming = parsed.data ? parsed.data : parsed;
        state = normalizeState(incoming);
        saveState(state);
        applyTheme();
        scanBanner = {
          tone: 'is-done',
          iconName: 'checkCircle',
          title: 'Backup imported',
          sub: `${state.routines.length} routines and ${state.logs.length} logs loaded.`
        };
        render();
      } catch {
        syncStatus = { message: 'Invalid JSON backup file.' };
        render();
      }
    };
    reader.readAsText(file);
  });

  document.getElementById('save-firebase-btn').addEventListener('click', () => {
    state.settings.firebaseConfig = document.getElementById('firebase-cfg-input').value.trim();
    saveState(state);
    render();
  });
}

function buildScanUrl(baseUrl, code) {
  const clean = (baseUrl || 'https://xchirxg.github.io/fire/').trim();
  const sep = clean.includes('?') ? '&' : clean.endsWith('/') ? '?' : '/?';
  return `${clean}${sep}q=${code}`;
}

function slug(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// ---------------- MODALS ----------------
function closeModal() {
  const modal = document.getElementById('modal-root');
  modal.classList.add('hidden');
  modal.innerHTML = '';
}

function openRoutineModal(existing) {
  const modal = document.getElementById('modal-root');
  modal.classList.remove('hidden');
  let selectedIcon = existing?.icon || 'activity';

  modal.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-head">
        <span class="modal-title">${existing ? 'Edit Routine' : 'New Routine'}</span>
        <button class="icon-btn" id="close-modal-btn">${icon('x', 18)}</button>
      </div>
      <div class="field">
        <label>Routine Name</label>
        <input class="input" id="r-name-inp" value="${escapeHtml(existing?.name || '')}" placeholder="e.g. Morning Walk, Haircut, Vitamins" />
      </div>
      ${
        !existing
          ? `<div class="field">
              <label>First QR Location Name</label>
              <input class="input" id="r-loc-inp" value="" placeholder="e.g. Park Gate, Bathroom 1, Desk" />
            </div>`
          : ''
      }
      <div class="field">
        <label>Icon</label>
        <div class="icon-grid">
          ${ROUTINE_ICONS.map(
            (ic) => `
            <button type="button" class="icon-choice ${ic.id === selectedIcon ? 'selected' : ''}" data-ic="${ic.id}" title="${ic.label}">
              ${icon(ic.id, 18)}
            </button>
          `
          ).join('')}
        </div>
      </div>
      <div class="field" style="flex-direction:row;align-items:center;justify-content:space-between;padding:6px 0;">
        <label for="r-home-chk" style="margin:0;">Home-only (Master Away QR pauses this)</label>
        <input type="checkbox" id="r-home-chk" ${existing ? (existing.homeOnly ? 'checked' : '') : 'checked'} style="width:18px;height:18px;" />
      </div>
      <div class="btn-row" style="margin-top:12px;">
        <button class="btn btn-primary" id="save-routine-btn" style="flex:1;">${existing ? 'Save Changes' : 'Create Routine'}</button>
        ${existing ? `<button class="btn btn-danger" id="del-routine-btn">${icon('trash', 15)} Delete</button>` : ''}
      </div>
    </div>
  `;

  modal.querySelector('#close-modal-btn').addEventListener('click', closeModal);
  modal.querySelectorAll('[data-ic]').forEach((b) => {
    b.addEventListener('click', () => {
      selectedIcon = b.dataset.ic;
      modal.querySelectorAll('[data-ic]').forEach((x) => x.classList.toggle('selected', x === b));
    });
  });

  modal.querySelector('#save-routine-btn').addEventListener('click', () => {
    const name = modal.querySelector('#r-name-inp').value.trim();
    if (!name) return;
    const homeOnly = modal.querySelector('#r-home-chk').checked;

    if (existing) {
      existing.name = name;
      existing.icon = selectedIcon;
      existing.homeOnly = homeOnly;
    } else {
      const locName = modal.querySelector('#r-loc-inp').value.trim() || 'Default';
      const used = getAllUsedCodes(state);
      const code = generateShortCode(used);
      const maxOrder = state.routines.reduce((m, x) => Math.max(m, x.order || 0), 0);
      state.routines.push({
        id: `r_${Date.now()}`,
        name,
        icon: selectedIcon,
        homeOnly,
        order: maxOrder + 1,
        locations: [{ id: `loc_${Date.now()}`, code, label: locName }]
      });
    }
    saveState(state);
    closeModal();
    render();
  });

  const delBtn = modal.querySelector('#del-routine-btn');
  if (delBtn) {
    delBtn.addEventListener('click', () => {
      state.routines = state.routines.filter((x) => x.id !== existing.id);
      saveState(state);
      closeModal();
      render();
    });
  }
}

function openAddLocationModal(routine) {
  const modal = document.getElementById('modal-root');
  modal.classList.remove('hidden');
  modal.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-head">
        <span class="modal-title">Add QR Place — ${escapeHtml(routine.name)}</span>
        <button class="icon-btn" id="close-modal-btn">${icon('x', 18)}</button>
      </div>
      <div class="field">
        <label>Place / Room Label</label>
        <input class="input" id="loc-label-inp" placeholder="e.g. Upstairs Bathroom, Office, Gym" />
      </div>
      <button class="btn btn-primary" id="save-loc-btn" style="width:100%;">Create Location QR</button>
    </div>
  `;
  modal.querySelector('#close-modal-btn').addEventListener('click', closeModal);
  modal.querySelector('#save-loc-btn').addEventListener('click', () => {
    const label = modal.querySelector('#loc-label-inp').value.trim();
    if (!label) return;
    const code = generateShortCode(getAllUsedCodes(state));
    routine.locations.push({ id: `loc_${Date.now()}`, code, label });
    saveState(state);
    closeModal();
    render();
  });
}

function openQrPreviewModal({ url, title, subtitle, meta, filename }) {
  const modal = document.getElementById('modal-root');
  modal.classList.remove('hidden');
  const rendered = renderQrCardDataUrl({ url, title, subtitle, meta, preferredEc: 'M' });

  modal.innerHTML = `
    <div class="modal-sheet">
      <div class="modal-head">
        <span class="modal-title">${escapeHtml(title)} — ${escapeHtml(subtitle)}</span>
        <button class="icon-btn" id="close-modal-btn">${icon('x', 18)}</button>
      </div>
      ${
        rendered.error
          ? `<div class="inspect-bar">${escapeHtml(rendered.error)}</div>`
          : `
            <div class="qr-preview-box">
              <img src="${rendered.dataUrl}" alt="${escapeHtml(title)} QR" />
            </div>
            <div class="hint mono" style="word-break:break-all;margin-bottom:10px;">${escapeHtml(url)}</div>
            <a class="btn btn-primary" href="${rendered.dataUrl}" download="${escapeHtml(filename)}" style="width:100%;text-decoration:none;">
              ${icon('download', 16)} Download Printable PNG (V${rendered.version}-${rendered.ec})
            </a>
          `
      }
    </div>
  `;
  modal.querySelector('#close-modal-btn').addEventListener('click', closeModal);
}

function openPrintAllModal() {
  const modal = document.getElementById('modal-root');
  modal.classList.remove('hidden');
  const baseUrl = state.settings.baseUrl || '';

  const cards = [
    renderQrCardDataUrl({
      url: buildScanUrl(baseUrl, state.masterAwayCode || 'away'),
      title: 'MASTER QR',
      subtitle: 'OUTSIDE / AWAY',
      meta: 'WALLET',
      preferredEc: 'M'
    })
  ];

  for (const r of state.routines) {
    for (const loc of r.locations || []) {
      cards.push(
        renderQrCardDataUrl({
          url: buildScanUrl(baseUrl, loc.code),
          title: r.name,
          subtitle: loc.label,
          meta: `?q=${loc.code}`,
          preferredEc: 'M'
        })
      );
    }
  }

  modal.innerHTML = `
    <div class="modal-sheet" style="max-height:94dvh;">
      <div class="modal-head no-print">
        <span class="modal-title">Print Sheet (${cards.length} QRs)</span>
        <div class="btn-row">
          <button class="btn btn-sm btn-primary" id="do-print-btn">${icon('printer', 14)} Print</button>
          <button class="icon-btn" id="close-modal-btn">${icon('x', 18)}</button>
        </div>
      </div>
      <div class="print-grid">
        ${cards
          .map((c) =>
            c.error
              ? `<div class="print-card">${escapeHtml(c.error)}</div>`
              : `<div class="print-card"><img src="${c.dataUrl}" alt="QR card" /></div>`
          )
          .join('')}
      </div>
    </div>
  `;
  modal.querySelector('#close-modal-btn').addEventListener('click', closeModal);
  modal.querySelector('#do-print-btn').addEventListener('click', () => window.print());
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

init();
