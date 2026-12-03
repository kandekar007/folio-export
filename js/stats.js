import { STATS_API_ORIGIN } from './stats-config.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const state = {
  data: null,
  mode: 'combined', // 'combined' | 'daily' | 'total'
  range: '30',      // '7' | '30' | '90' | 'all'
  hoverIndex: -1,
  windowPoints: [],
  isDemo: false,
  apiOrigin: '',
};

const els = {
  livePill: document.getElementById('stats-live-pill'),
  updatedAt: document.getElementById('stats-updated-at'),
  refreshBtn: document.getElementById('stats-refresh-btn'),
  banner: document.getElementById('stats-banner'),
  bannerText: document.getElementById('stats-banner-text'),
  bannerAction: document.getElementById('stats-banner-action'),
  kpiTotalUsers: document.getElementById('kpi-total-users'),
  kpiFirstDay: document.getElementById('kpi-first-day'),
  kpiTodayUsers: document.getElementById('kpi-today-users'),
  kpiTodayDelta: document.getElementById('kpi-today-delta'),
  kpi7dUsers: document.getElementById('kpi-7d-users'),
  kpi30dSub: document.getElementById('kpi-30d-sub'),
  kpiPeakUsers: document.getElementById('kpi-peak-users'),
  kpiPeakDate: document.getElementById('kpi-peak-date'),
  chartLegend: document.getElementById('chart-legend'),
  chartStage: document.getElementById('chart-stage'),
  chartSvg: document.getElementById('user-chart-svg'),
  chartTooltip: document.getElementById('chart-tooltip'),
  chartWindowSummary: document.getElementById('chart-window-summary'),
  tableBody: document.getElementById('daily-table-body'),
  exportCsvBtn: document.getElementById('stats-export-csv-btn'),
  apiLink: document.getElementById('stats-api-link'),
};

function fmtNum(n) {
  return new Intl.NumberFormat('en-US').format(Number(n) || 0);
}

function fmtShortDate(dayStr) {
  if (!dayStr) return '';
  const d = new Date(`${dayStr}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function fmtFullDate(dayStr) {
  if (!dayStr) return '';
  const d = new Date(`${dayStr}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function addDays(dayStr, delta) {
  const d = new Date(`${dayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

function utcToday() {
  return new Date().toISOString().slice(0, 10);
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function niceMax(val) {
  const v = Math.max(0, Number(val) || 0);
  if (v <= 4) return 4;
  // Choose a clean ceiling divisible by 4 so all 4 gridline ticks are exact integers
  const rawStep = v / 4;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let step;
  if (norm <= 1) step = 1;
  else if (norm <= 1.25) step = 1.25;
  else if (norm <= 1.5) step = 1.5;
  else if (norm <= 2) step = 2;
  else if (norm <= 2.5) step = 2.5;
  else if (norm <= 3) step = 3;
  else if (norm <= 4) step = 4;
  else if (norm <= 5) step = 5;
  else if (norm <= 6) step = 6;
  else if (norm <= 8) step = 8;
  else step = 10;
  return Math.ceil(step * mag) * 4;
}

function buildDemoPayload() {
  const today = utcToday();
  const series = [];
  let cumulative = 0;
  const baseCounts = [
    12, 18, 24, 19, 31, 46, 88, 134, 112, 95,
    78, 84, 102, 118, 145, 162, 138, 129, 151, 174,
    196, 182, 168, 205, 224, 211, 239, 256, 248, 274,
  ];
  for (let i = 0; i < baseCounts.length; i++) {
    const day = addDays(today, i - (baseCounts.length - 1));
    const uniqueVisitors = baseCounts[i];
    const newVisitors = Math.max(1, Math.round(uniqueVisitors * 0.72));
    cumulative += newVisitors;
    series.push({
      day,
      uniqueVisitors,
      newVisitors,
      cumulativeUsers: cumulative,
      pageviews: Math.round(uniqueVisitors * 1.45),
    });
  }
  const todayPt = series[series.length - 1];
  const yestPt = series[series.length - 2];
  const last7 = series.slice(-7).reduce((acc, p) => acc + p.uniqueVisitors, 0);
  const last30 = series.reduce((acc, p) => acc + p.uniqueVisitors, 0);
  const peak = series.reduce((best, p) => (p.uniqueVisitors > best.uniqueVisitors ? p : best), series[0]);

  return {
    site: 'foliokit.top',
    todayUtc: today,
    updatedAt: new Date().toISOString(),
    totals: {
      totalUniqueUsers: cumulative,
      todayUniqueVisitors: todayPt.uniqueVisitors,
      yesterdayUniqueVisitors: yestPt.uniqueVisitors,
      last7dUniqueSum: last7,
      last30dUniqueSum: last30,
      totalPageviews: series.reduce((acc, p) => acc + p.pageviews, 0),
      peakDay: { day: peak.day, uniqueVisitors: peak.uniqueVisitors },
      firstDay: series[0].day,
    },
    series,
  };
}

function getWindowPoints(data, range) {
  const today = data.todayUtc || utcToday();
  const byDay = new Map((data.series || []).map((pt) => [pt.day, pt]));

  let startDay;
  if (range === 'all') {
    const first = data.totals?.firstDay || addDays(today, -6);
    const minStart = addDays(today, -6);
    startDay = first < minStart ? first : minStart;
  } else {
    const span = Number(range) || 30;
    startDay = addDays(today, -(span - 1));
  }

  // Carry forward cumulative total from any days strictly before startDay
  let carryCumulative = 0;
  for (const pt of data.series || []) {
    if (pt.day < startDay) {
      carryCumulative = pt.cumulativeUsers;
    }
  }

  const points = [];
  let cursor = startDay;
  let guard = 0;
  let runningTotal = carryCumulative;
  while (cursor <= today && guard < 2000) {
    const rec = byDay.get(cursor);
    if (rec) {
      runningTotal = rec.cumulativeUsers;
      points.push({
        day: cursor,
        uniqueVisitors: rec.uniqueVisitors,
        newVisitors: rec.newVisitors,
        cumulativeUsers: rec.cumulativeUsers,
        pageviews: rec.pageviews,
        hasData: true,
      });
    } else {
      points.push({
        day: cursor,
        uniqueVisitors: 0,
        newVisitors: 0,
        cumulativeUsers: runningTotal,
        pageviews: 0,
        hasData: false,
      });
    }
    cursor = addDays(cursor, 1);
    guard++;
  }

  return points;
}

function renderKpis(data) {
  const t = data.totals || {};
  els.kpiTotalUsers.textContent = fmtNum(t.totalUniqueUsers || 0);
  els.kpiFirstDay.textContent = t.firstDay ? `Tracking since ${fmtFullDate(t.firstDay)}` : 'Waiting for first visit';

  const todayVal = t.todayUniqueVisitors || 0;
  const yestVal = t.yesterdayUniqueVisitors || 0;
  els.kpiTodayUsers.textContent = fmtNum(todayVal);
  if (yestVal > 0) {
    const diff = todayVal - yestVal;
    const sign = diff > 0 ? '+' : '';
    els.kpiTodayDelta.textContent = `${sign}${fmtNum(diff)} vs yesterday (${fmtNum(yestVal)})`;
    els.kpiTodayDelta.classList.toggle('is-up', diff >= 0);
  } else {
    els.kpiTodayDelta.textContent = `UTC ${data.todayUtc || utcToday()}`;
    els.kpiTodayDelta.classList.remove('is-up');
  }

  els.kpi7dUsers.textContent = fmtNum(t.last7dUniqueSum || 0);
  els.kpi30dSub.textContent = `30d sum: ${fmtNum(t.last30dUniqueSum || 0)}`;

  if (t.peakDay && t.peakDay.uniqueVisitors > 0) {
    els.kpiPeakUsers.textContent = fmtNum(t.peakDay.uniqueVisitors);
    els.kpiPeakDate.textContent = fmtFullDate(t.peakDay.day);
  } else {
    els.kpiPeakUsers.textContent = '0';
    els.kpiPeakDate.textContent = 'No visits recorded yet';
  }

  if (data.updatedAt) {
    const dt = new Date(data.updatedAt);
    els.updatedAt.textContent = `Updated ${dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  }
}

function updateLegend() {
  const dailyItem = els.chartLegend.querySelector('[data-series="daily"]');
  const totalItem = els.chartLegend.querySelector('[data-series="total"]');
  if (dailyItem) dailyItem.hidden = state.mode === 'total';
  if (totalItem) totalItem.hidden = state.mode === 'daily';
}

function renderChart() {
  if (!state.data) return;
  updateLegend();

  const pts = getWindowPoints(state.data, state.range);
  state.windowPoints = pts;

  const svg = els.chartSvg;
  svg.innerHTML = '';

  const isMobile = window.innerWidth <= 600;
  const W = isMobile ? 420 : 880;
  const H = isMobile ? 260 : 320;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const showDaily = state.mode === 'combined' || state.mode === 'daily';
  const showTotal = state.mode === 'combined' || state.mode === 'total';

  const pad = {
    top: 26,
    right: showTotal && showDaily ? (isMobile ? 44 : 58) : 18,
    bottom: 32,
    left: isMobile ? 40 : 52,
  };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  // Gradient for cumulative area fill
  const defs = svgEl('defs');
  const grad = svgEl('linearGradient', { id: 'pineAreaGrad', x1: '0', y1: '0', x2: '0', y2: '1' });
  grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#1B6B4A', 'stop-opacity': '0.18' }));
  grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#1B6B4A', 'stop-opacity': '0.01' }));
  defs.appendChild(grad);
  svg.appendChild(defs);

  const maxDaily = niceMax(Math.max(...pts.map((p) => p.uniqueVisitors), 0));
  const maxTotal = niceMax(Math.max(...pts.map((p) => p.cumulativeUsers), 0));

  const yDaily = (val) => pad.top + plotH - (val / maxDaily) * plotH;
  const yTotal = (val) => pad.top + plotH - (val / maxTotal) * plotH;

  const n = Math.max(pts.length, 1);
  const slotW = plotW / n;
  const xCenter = (i) => pad.left + slotW * i + slotW / 2;

  // Gridlines + Y-axis labels (4 ticks)
  const ticks = 4;
  for (let t = 0; t <= ticks; t++) {
    const frac = t / ticks;
    const y = pad.top + plotH - frac * plotH;
    svg.appendChild(svgEl('line', {
      x1: pad.left,
      y1: y,
      x2: W - pad.right,
      y2: y,
      class: t === 0 ? 'chart-axis-line' : 'chart-grid-line',
    }));

    // Left Y-axis labels
    const leftVal = Math.round((showDaily ? maxDaily : maxTotal) * frac);
    const leftLbl = svgEl('text', {
      x: pad.left - 10,
      y: y + 4,
      'text-anchor': 'end',
      class: 'chart-axis-label',
    });
    leftLbl.textContent = fmtNum(leftVal);
    svg.appendChild(leftLbl);

    // Right Y-axis labels when dual-axis combined
    if (showDaily && showTotal) {
      const rightVal = Math.round(maxTotal * frac);
      const rightLbl = svgEl('text', {
        x: W - pad.right + 10,
        y: y + 4,
        'text-anchor': 'start',
        class: 'chart-axis-label',
      });
      rightLbl.textContent = fmtNum(rightVal);
      svg.appendChild(rightLbl);
    }
  }

  // Axis captions
  const leftTitle = svgEl('text', {
    x: pad.left,
    y: 13,
    class: 'chart-axis-title',
    fill: showDaily ? '#1A56DB' : '#1B6B4A',
  });
  leftTitle.textContent = showDaily ? 'Daily visitors' : 'Total users';
  svg.appendChild(leftTitle);

  if (showDaily && showTotal) {
    const rightTitle = svgEl('text', {
      x: W - pad.right,
      y: 13,
      'text-anchor': 'end',
      class: 'chart-axis-title',
      fill: '#1B6B4A',
    });
    rightTitle.textContent = 'Total users';
    svg.appendChild(rightTitle);
  }

  // Cumulative area (drawn behind bars in combined mode for legibility)
  if (showTotal && pts.length > 0) {
    const yFn = yTotal;
    const linePts = pts.map((p, i) => `${xCenter(i).toFixed(1)},${yFn(p.cumulativeUsers).toFixed(1)}`);
    const areaD = `M ${xCenter(0).toFixed(1)},${(pad.top + plotH).toFixed(1)} L ${linePts.join(' L ')} L ${xCenter(pts.length - 1).toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`;
    svg.appendChild(svgEl('path', { d: areaD, class: 'chart-total-area' }));
  }

  // Daily unique bars
  const barEls = [];
  if (showDaily) {
    const barW = Math.max(3, Math.min(28, slotW * 0.62));
    pts.forEach((p, i) => {
      const x = xCenter(i) - barW / 2;
      const topY = yDaily(p.uniqueVisitors);
      const barH = p.uniqueVisitors > 0 ? Math.max(2, pad.top + plotH - topY) : 2;
      const rect = svgEl('rect', {
        x: x.toFixed(1),
        y: (p.uniqueVisitors > 0 ? topY : pad.top + plotH - 2).toFixed(1),
        width: barW.toFixed(1),
        height: barH.toFixed(1),
        rx: barW >= 8 ? 2 : 1,
        class: p.uniqueVisitors > 0 ? 'chart-bar' : 'chart-bar is-zero',
      });
      svg.appendChild(rect);
      barEls.push(rect);
    });

    // 7-day rolling average in Daily-only mode when >= 7 points
    if (state.mode === 'daily' && pts.length >= 7) {
      const avgCoords = pts.map((_, i) => {
        const start = Math.max(0, i - 6);
        let sum = 0;
        for (let j = start; j <= i; j++) sum += pts[j].uniqueVisitors;
        const avg = sum / (i - start + 1);
        return `${xCenter(i).toFixed(1)},${yDaily(avg).toFixed(1)}`;
      });
      svg.appendChild(svgEl('path', { d: `M ${avgCoords.join(' L ')}`, class: 'chart-avg-line' }));
    }
  }

  // Cumulative total line (drawn above bars)
  if (showTotal && pts.length > 0) {
    const lineCoords = pts.map((p, i) => `${xCenter(i).toFixed(1)},${yTotal(p.cumulativeUsers).toFixed(1)}`);
    svg.appendChild(svgEl('path', { d: `M ${lineCoords.join(' L ')}`, class: 'chart-total-line' }));

    // Highlight latest point
    const lastIdx = pts.length - 1;
    svg.appendChild(svgEl('circle', {
      cx: xCenter(lastIdx).toFixed(1),
      cy: yTotal(pts[lastIdx].cumulativeUsers).toFixed(1),
      r: 3.5,
      fill: '#1B6B4A',
    }));
  }

  // X-axis date labels (6 evenly spaced labels)
  const labelTarget = isMobile ? 4 : 6;
  const step = Math.max(1, Math.ceil((pts.length - 1) / Math.max(1, labelTarget - 1)));
  const shownIndices = new Set();
  for (let i = 0; i < pts.length; i += step) shownIndices.add(i);
  shownIndices.add(pts.length - 1);

  for (const idx of shownIndices) {
    // Avoid label collision with the very last label
    if (idx !== pts.length - 1 && pts.length - 1 - idx < step * 0.45) continue;
    const lbl = svgEl('text', {
      x: xCenter(idx).toFixed(1),
      y: H - 10,
      'text-anchor': idx === 0 ? 'start' : idx === pts.length - 1 ? 'end' : 'middle',
      class: 'chart-axis-label',
    });
    lbl.textContent = fmtShortDate(pts[idx].day);
    svg.appendChild(lbl);
  }

  // Hover overlay elements
  const crosshair = svgEl('line', {
    x1: 0,
    y1: pad.top,
    x2: 0,
    y2: pad.top + plotH,
    class: 'chart-crosshair',
    visibility: 'hidden',
  });
  const totalDot = svgEl('circle', { cx: 0, cy: 0, r: 4.5, class: 'chart-hover-dot', visibility: 'hidden' });
  const dailyDot = svgEl('circle', { cx: 0, cy: 0, r: 4, class: 'chart-hover-dot-daily', visibility: 'hidden' });
  svg.appendChild(crosshair);
  svg.appendChild(dailyDot);
  svg.appendChild(totalDot);

  // Invisible hit-capture plane
  const hitRect = svgEl('rect', {
    x: pad.left,
    y: pad.top,
    width: plotW,
    height: plotH,
    fill: 'transparent',
    style: 'cursor: crosshair;',
  });
  svg.appendChild(hitRect);

  const showAtIndex = (idx) => {
    if (idx < 0 || idx >= pts.length) return;
    state.hoverIndex = idx;
    const p = pts[idx];
    const cx = xCenter(idx);

    crosshair.setAttribute('x1', cx.toFixed(1));
    crosshair.setAttribute('x2', cx.toFixed(1));
    crosshair.setAttribute('visibility', 'visible');

    if (showTotal) {
      totalDot.setAttribute('cx', cx.toFixed(1));
      totalDot.setAttribute('cy', yTotal(p.cumulativeUsers).toFixed(1));
      totalDot.setAttribute('visibility', 'visible');
    } else {
      totalDot.setAttribute('visibility', 'hidden');
    }

    if (showDaily) {
      dailyDot.setAttribute('cx', cx.toFixed(1));
      dailyDot.setAttribute('cy', yDaily(p.uniqueVisitors).toFixed(1));
      dailyDot.setAttribute('visibility', 'visible');
      barEls.forEach((b, bi) => b.classList.toggle('is-active', bi === idx));
    } else {
      dailyDot.setAttribute('visibility', 'hidden');
    }

    els.chartTooltip.innerHTML = `
      <div class="chart-tooltip-date">${fmtFullDate(p.day)}</div>
      <div class="chart-tooltip-row">
        <span class="chart-tooltip-key"><span class="chart-tooltip-dot" style="background:#5B93FF"></span>Daily visitors</span>
        <span class="chart-tooltip-val">${fmtNum(p.uniqueVisitors)}</span>
      </div>
      <div class="chart-tooltip-row">
        <span class="chart-tooltip-key"><span class="chart-tooltip-dot" style="background:#9CC5B2"></span>New users</span>
        <span class="chart-tooltip-val">+${fmtNum(p.newVisitors)}</span>
      </div>
      <div class="chart-tooltip-row">
        <span class="chart-tooltip-key"><span class="chart-tooltip-dot" style="background:#38B884"></span>Total users</span>
        <span class="chart-tooltip-val">${fmtNum(p.cumulativeUsers)}</span>
      </div>
    `;
    els.chartTooltip.hidden = false;

    const stageRect = els.chartStage.getBoundingClientRect();
    const pxX = (cx / W) * stageRect.width;
    const tipW = els.chartTooltip.offsetWidth || 200;
    const placeLeft = pxX > stageRect.width * 0.58;
    const leftPos = placeLeft
      ? Math.max(8, pxX - tipW - 14)
      : Math.min(stageRect.width - tipW - 8, pxX + 14);
    els.chartTooltip.style.left = `${leftPos}px`;
  };

  const hideHover = () => {
    state.hoverIndex = -1;
    crosshair.setAttribute('visibility', 'hidden');
    totalDot.setAttribute('visibility', 'hidden');
    dailyDot.setAttribute('visibility', 'hidden');
    barEls.forEach((b) => b.classList.remove('is-active'));
    els.chartTooltip.hidden = true;
  };

  const handlePointer = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const relX = ((clientX - rect.left) / rect.width) * W;
    const rawIdx = Math.floor((relX - pad.left) / slotW);
    const idx = Math.max(0, Math.min(pts.length - 1, rawIdx));
    showAtIndex(idx);
  };

  hitRect.addEventListener('pointermove', (e) => handlePointer(e.clientX));
  hitRect.addEventListener('pointerdown', (e) => handlePointer(e.clientX));
  hitRect.addEventListener('pointerleave', hideHover);

  // Window summary footnote
  const windowDailySum = pts.reduce((acc, p) => acc + p.uniqueVisitors, 0);
  const windowNewSum = pts.reduce((acc, p) => acc + p.newVisitors, 0);
  els.chartWindowSummary.textContent = `${pts.length}d window: ${fmtNum(windowDailySum)} daily visits, +${fmtNum(windowNewSum)} new users`;
}

function renderTable(data) {
  const rows = [...(data.series || [])].reverse().slice(0, 14);
  if (rows.length === 0) {
    els.tableBody.innerHTML = '<tr><td colspan="5" style="color: var(--ink-muted);">No visits recorded yet. Open foliokit.top to record the first visit.</td></tr>';
    return;
  }

  const maxDaily = Math.max(...rows.map((r) => r.uniqueVisitors), 1);
  els.tableBody.innerHTML = rows.map((r) => {
    const pct = Math.round((r.uniqueVisitors / maxDaily) * 100);
    return `
      <tr>
        <td class="day-cell">${r.day}</td>
        <td class="num">${fmtNum(r.uniqueVisitors)}</td>
        <td class="num">+${fmtNum(r.newVisitors)}</td>
        <td class="num">${fmtNum(r.cumulativeUsers)}</td>
        <td class="bar-cell">
          <div class="inline-bar-track">
            <div class="inline-bar-fill" style="width:${pct}%"></div>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function downloadCsv() {
  if (!state.data || !Array.isArray(state.data.series)) return;
  const lines = ['day_utc,daily_unique_visitors,new_users,cumulative_total_users,pageviews'];
  for (const r of state.data.series) {
    lines.push(`${r.day},${r.uniqueVisitors},${r.newVisitors},${r.cumulativeUsers},${r.pageviews}`);
  }
  const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `folio-user-stats-${utcToday()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showBanner(text, { isError = false, actionLabel = '', onAction = null } = {}) {
  els.bannerText.textContent = text;
  els.banner.classList.toggle('is-error', isError);
  els.banner.hidden = false;
  if (actionLabel && onAction) {
    els.bannerAction.textContent = actionLabel;
    els.bannerAction.hidden = false;
    els.bannerAction.onclick = onAction;
  } else {
    els.bannerAction.hidden = true;
    els.bannerAction.onclick = null;
  }
}

function hideBanner() {
  els.banner.hidden = true;
}

function resolveApiOrigin() {
  const params = new URLSearchParams(window.location.search);
  const override = params.get('api');
  if (override && /^https?:\/\/[^/\s]+$/i.test(override)) {
    return override.replace(/\/$/, '');
  }
  return (STATS_API_ORIGIN || '').replace(/\/$/, '');
}

async function loadStats({ fresh = false } = {}) {
  const params = new URLSearchParams(window.location.search);
  const forceDemo = params.get('demo') === '1';
  const origin = resolveApiOrigin();
  state.apiOrigin = origin;

  if (origin) {
    const endpoint = `${origin}/api/stats`;
    els.apiLink.textContent = endpoint;
    els.apiLink.href = endpoint;
  } else {
    els.apiLink.textContent = 'Pending Worker deploy';
    els.apiLink.removeAttribute('href');
  }

  if (forceDemo || !origin) {
    state.isDemo = true;
    state.data = buildDemoPayload();
    els.livePill.textContent = 'Sample preview';
    showBanner(
      forceDemo
        ? 'Showing sample preview data (?demo=1).'
        : 'Stats Worker URL is not configured yet. Showing sample preview data until deployed.',
      {}
    );
    renderKpis(state.data);
    renderChart();
    renderTable(state.data);
    return;
  }

  els.refreshBtn.disabled = true;
  els.updatedAt.textContent = 'Refreshing...';

  try {
    const res = await fetch(`${origin}/api/stats${fresh ? '?fresh=1' : ''}`, {
      mode: 'cors',
      cache: fresh ? 'no-store' : 'default',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    state.isDemo = false;
    state.data = payload;
    els.livePill.textContent = 'Live counter';
    hideBanner();
    renderKpis(payload);
    renderChart();
    renderTable(payload);
  } catch (err) {
    els.livePill.textContent = 'Offline / unreachable';
    els.updatedAt.textContent = 'Could not load stats';
    showBanner(`Could not fetch live stats from ${origin}/api/stats (${err.message}).`, {
      isError: true,
      actionLabel: 'Preview sample chart',
      onAction: () => {
        state.isDemo = true;
        state.data = buildDemoPayload();
        els.livePill.textContent = 'Sample preview';
        showBanner('Showing sample preview data while live endpoint is unreachable.');
        renderKpis(state.data);
        renderChart();
        renderTable(state.data);
      },
    });
  } finally {
    els.refreshBtn.disabled = false;
  }
}

function bindEvents() {
  document.querySelectorAll('.seg-btn[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      document.querySelectorAll('.seg-btn[data-mode]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      renderChart();
    });
  });

  document.querySelectorAll('.seg-btn[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.range = btn.dataset.range;
      document.querySelectorAll('.seg-btn[data-range]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      renderChart();
    });
  });

  els.refreshBtn.addEventListener('click', () => loadStats({ fresh: true }));
  els.exportCsvBtn.addEventListener('click', downloadCsv);

  let resizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.data) renderChart();
    }, 120);
  });
}

bindEvents();
loadStats();
