// Adaptive 5-day rolling time-of-day, non-punitive ±10m rhythm rewards,
// automatic cadence detection (1d, 2-3d, 20d, etc.), and Master Away handling.

export function toDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(dateKey, delta) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

export function diffDays(aKey, bKey) {
  const [ay, am, ad] = aKey.split('-').map(Number);
  const [by, bm, bd] = bKey.split('-').map(Number);
  const utcA = Date.UTC(ay, am - 1, ad);
  const utcB = Date.UTC(by, bm - 1, bd);
  return Math.round((utcB - utcA) / 86400000);
}

export function minutesFromTimestamp(isoStr) {
  const d = new Date(isoStr);
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60;
}

export function formatTimeClock(minutes) {
  if (minutes == null || Number.isNaN(minutes)) return '--:--';
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h24 = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatTime24(minutes) {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  const h = Math.floor(wrapped / 60);
  const m = wrapped % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Circular mean over [0, 1440) minutes so midnight-crossing habits average cleanly
export function circularMeanMinutes(minList) {
  if (!minList.length) return null;
  let sinSum = 0;
  let cosSum = 0;
  for (const m of minList) {
    const rad = (m / 1440) * 2 * Math.PI;
    sinSum += Math.sin(rad);
    cosSum += Math.cos(rad);
  }
  let angle = Math.atan2(sinSum / minList.length, cosSum / minList.length);
  if (angle < 0) angle += 2 * Math.PI;
  return (angle / (2 * Math.PI)) * 1440;
}

// Signed difference (actual - target) in [-720, +720] minutes
export function signedMinuteDiff(actual, target) {
  let diff = actual - target;
  while (diff > 720) diff -= 1440;
  while (diff < -720) diff += 1440;
  return diff;
}

// Count non-away days elapsed from dateA (exclusive) to dateB (inclusive), minimum 1 if dateB > dateA
export function activeDayGap(dateA, dateB, awaySet, homeOnly) {
  const raw = diffDays(dateA, dateB);
  if (raw <= 0) return 0;
  if (!homeOnly || !awaySet || awaySet.size === 0) return raw;
  let awayCount = 0;
  for (let i = 1; i <= raw; i++) {
    if (awaySet.has(addDays(dateA, i))) awayCount++;
  }
  return Math.max(1, raw - awayCount);
}

/**
 * Computes complete adaptive intelligence for one routine:
 * - 5-day rolling average time & ±10m rhythm classification per log (never scolds on late!)
 * - Automatic cadence detection (1d, 2-3d, 20d, etc.)
 * - Current streak (completions in rhythm), rhythm bonus streak, and reward points
 */
export function evaluateRoutine(routine, allLogs, awayDates, todayKey = toDateKey()) {
  const awaySet = new Set(awayDates || []);
  const logs = allLogs
    .filter((l) => l.routineId === routine.id)
    .slice()
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  // Deduplicate to one primary entry per calendar day (latest or first — first scan of the day!)
  const byDate = new Map();
  for (const log of logs) {
    if (!byDate.has(log.date)) byDate.set(log.date, log);
  }
  const uniqueLogs = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));

  // 1. Evaluate 5-day rolling average time & rewards for each log
  const enrichedLogs = [];
  let rhythmPoints = 0;

  for (let i = 0; i < uniqueLogs.length; i++) {
    const log = uniqueLogs[i];
    const mins = minutesFromTimestamp(log.timestamp);
    const prev5 = uniqueLogs.slice(Math.max(0, i - 5), i).map((l) => minutesFromTimestamp(l.timestamp));
    const avg5 = circularMeanMinutes(prev5);

    let rhythmType = 'baseline';
    let diffMins = 0;
    let bonus = 0;

    if (avg5 !== null) {
      diffMins = signedMinuteDiff(mins, avg5);
      if (diffMins < -10) {
        rhythmType = 'early';
        bonus = 15;
      } else if (Math.abs(diffMins) <= 10) {
        rhythmType = 'rhythm';
        bonus = 10;
      } else {
        rhythmType = 'normal';
        bonus = 0;
      }
    }
    rhythmPoints += 10 + bonus;

    enrichedLogs.push({
      ...log,
      minutes: mins,
      avg5AtScan: avg5,
      diffFromAvg: diffMins,
      rhythmType,
      bonus
    });
  }

  // Current 5-day average (next target reference)
  const last5Mins = enrichedLogs.slice(-5).map((l) => l.minutes);
  const currentAvgMinutes = circularMeanMinutes(last5Mins);

  // 2. Automatic cadence detection from recent active gaps (up to last 6 gaps)
  const gaps = [];
  for (let i = 1; i < enrichedLogs.length; i++) {
    const g = activeDayGap(enrichedLogs[i - 1].date, enrichedLogs[i].date, awaySet, routine.homeOnly);
    if (g > 0) gaps.push(g);
  }
  const recentGaps = gaps.slice(-6);

  let cadenceDays = 1;
  let maxAllowedGap = 1;
  let cadenceLabel = 'Learning';

  if (recentGaps.length > 0) {
    const avgGap = recentGaps.reduce((s, x) => s + x, 0) / recentGaps.length;
    const minRecent = Math.min(...recentGaps);
    const maxRecent = Math.max(...recentGaps);
    cadenceDays = Math.max(1, Math.round(avgGap));

    // Allow natural variation (e.g. 2-3 days stays unbroken; 20d haircut gets ±3d flexibility)
    const grace = cadenceDays === 1 ? 0 : cadenceDays <= 4 ? 1 : Math.max(2, Math.round(cadenceDays * 0.15));
    maxAllowedGap = Math.max(cadenceDays + grace, maxRecent <= cadenceDays + 2 ? maxRecent : cadenceDays + grace);

    if (cadenceDays === 1 && maxRecent <= 1) {
      cadenceLabel = 'Daily';
    } else if (minRecent !== maxRecent && maxRecent <= 5) {
      cadenceLabel = `Every ${minRecent}-${maxRecent}d`;
    } else {
      cadenceLabel = `Every ${cadenceDays}d`;
    }
  }

  // 3. Streak calculation (walks backward from latest log)
  let currentStreak = 0;
  let bestStreak = 0;
  let running = 0;

  for (let i = 0; i < enrichedLogs.length; i++) {
    if (i === 0) {
      running = 1;
    } else {
      const g = activeDayGap(enrichedLogs[i - 1].date, enrichedLogs[i].date, awaySet, routine.homeOnly);
      // Use local rolling cadence up to i so early 20d gaps establish cadence cleanly
      const localGaps = gaps.slice(Math.max(0, i - 6), i);
      const localCad = localGaps.length
        ? Math.max(1, Math.round(localGaps.reduce((s, x) => s + x, 0) / localGaps.length))
        : g;
      const localGrace = localCad === 1 ? 0 : localCad <= 4 ? 1 : Math.max(2, Math.round(localCad * 0.15));
      const localMax = Math.max(localCad + localGrace, maxAllowedGap);

      if (g <= localMax) {
        running += 1;
      } else {
        running = 1;
      }
    }
    if (running > bestStreak) bestStreak = running;
  }

  // Check if streak is still active as of todayKey
  const lastLog = enrichedLogs[enrichedLogs.length - 1] || null;
  if (lastLog) {
    const gapToToday = activeDayGap(lastLog.date, todayKey, awaySet, routine.homeOnly);
    if (gapToToday <= maxAllowedGap) {
      currentStreak = running;
    } else {
      currentStreak = 0;
    }
  }

  // Consecutive rhythm/early streak (extra consistency reward!)
  let rhythmStreak = 0;
  for (let i = enrichedLogs.length - 1; i >= 0; i--) {
    const rt = enrichedLogs[i].rhythmType;
    if (rt === 'early' || rt === 'rhythm') rhythmStreak++;
    else if (rt === 'baseline' && i === 0 && enrichedLogs.length === 1) rhythmStreak++;
    else break;
  }

  // Today status
  const todayLog = byDate.get(todayKey) ? enrichedLogs.find((l) => l.date === todayKey) : null;
  const isAwayToday = awaySet.has(todayKey) && routine.homeOnly;

  // Due calculation for "Next Up" ordering
  let daysSinceLast = lastLog ? activeDayGap(lastLog.date, todayKey, awaySet, routine.homeOnly) : cadenceDays;
  const dueToday = !todayLog && !isAwayToday && (!lastLog || daysSinceLast >= cadenceDays);

  // Span in days of current streak (helpful for 20-day / multi-day streaks)
  let streakSpanDays = 0;
  if (currentStreak > 1 && lastLog) {
    const startIdx = enrichedLogs.length - currentStreak;
    streakSpanDays = Math.max(1, diffDays(enrichedLogs[startIdx].date, lastLog.date) + 1);
  } else if (currentStreak === 1) {
    streakSpanDays = 1;
  }

  return {
    logs: enrichedLogs,
    byDate: new Map(enrichedLogs.map((l) => [l.date, l])),
    currentAvgMinutes,
    cadenceDays,
    maxAllowedGap,
    cadenceLabel,
    currentStreak,
    bestStreak,
    streakSpanDays,
    rhythmStreak,
    rhythmPoints,
    todayLog,
    isAwayToday,
    dueToday,
    lastLog
  };
}

export function describeScanOutcome(routineName, locLabel, evalAfter, newLog) {
  const timeStr = formatTimeClock(newLog.minutes);
  if (newLog.rhythmType === 'early') {
    const avgStr = formatTimeClock(newLog.avg5AtScan);
    return {
      tone: 'is-early',
      title: `Done early — ${routineName} (${locLabel})`,
      sub: `${timeStr} • Ahead of your ~${avgStr} rhythm • +15 bonus • ${evalAfter.currentStreak}x streak`
    };
  }
  if (newLog.rhythmType === 'rhythm') {
    const avgStr = formatTimeClock(newLog.avg5AtScan);
    return {
      tone: 'is-done',
      title: `Right on rhythm — ${routineName} (${locLabel})`,
      sub: `${timeStr} • Within ±10m of ~${avgStr} • +10 bonus • ${evalAfter.currentStreak}x streak`
    };
  }
  if (newLog.rhythmType === 'baseline') {
    return {
      tone: 'is-done',
      title: `Logged — ${routineName} (${locLabel})`,
      sub: `${timeStr} • Baseline recorded • Streak ${evalAfter.currentStreak}x`
    };
  }
  // Later than usual: NEVER scold, NEVER cut streak!
  return {
    tone: 'is-neutral',
    title: `Logged — ${routineName} (${locLabel})`,
    sub: `${timeStr} • Streak intact (${evalAfter.currentStreak}x) • Rhythm adapts automatically`
  };
}
