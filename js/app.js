import { parseDroppedFile, formatBytes, formatIsoDate } from './parsers.js';
import { computeHealthSummary } from './apple-health.js';
import { STORIES, loadSampleDataset } from './samples.js';
import {
  escapeHtml,
  exportAsPdf,
  buildPdfFile,
  canSharePdfFiles,
  exportAsCsv,
  exportAsMarkdown,
  exportAsStandaloneHtml,
  buildArchivalDocumentHtml,
  buildPrintableHtmlDocument,
} from './exporters.js';

const state = {
  previewFormat: 'whatsapp',
  previewMode: 'clean',
  activeStory: 'whatsapp',
  dataset: null,
  redactedIds: new Set(),
  meSender: null,
  selectedEmailId: null,
  mboxViewMode: 'split',
  mobileMailReading: false,
  filters: {
    search: '',
    sender: 'ALL',
    folder: 'ALL',
    threadId: 'ALL',
    category: 'ALL',
    datePreset: '90d',
    dateFrom: '',
    dateTo: '',
    mediaOnly: false,
    bookmarksOnly: false,
    includeContext: false,
  },
  visibleLimit: 250,
};

function isChatType(type) {
  return type === 'whatsapp' || type === 'social_dm' || type === 'telegram' || type === 'sms';
}

const SENDER_PALETTE = [
  { fg: '#008069', bg: '#E6F5F0' },
  { fg: '#1D4ED8', bg: '#EBF2FF' },
  { fg: '#B45309', bg: '#FEF3E2' },
  { fg: '#7C3AED', bg: '#F2ECFE' },
  { fg: '#BE185D', bg: '#FCEBF3' },
  { fg: '#047857', bg: '#E6F7F1' },
];

function hashString(str) {
  let h = 0;
  for (let i = 0; i < (str || '').length; i += 1) {
    h = ((h << 5) - h + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

function getSenderColor(name) {
  return SENDER_PALETTE[hashString(name || 'User') % SENDER_PALETTE.length];
}

function getInitials(name) {
  const clean = String(name || '?')
    .replace(/<[^>]+>/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/["']/g, '')
    .trim();
  const parts = clean.split(/[\s._-]+/).filter((p) => /[A-Za-z0-9]/.test(p));
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function getDefaultMeSender(dataset) {
  if (!dataset || !isChatType(dataset.type)) return null;
  const senders = (dataset.facets?.senders || []).map((s) => s.name);
  if (senders.length === 0) return null;
  const explicit = senders.find((s) => /^(me|you)$/i.test(s.trim()));
  if (explicit) return explicit;
  if (senders.length >= 2) {
    const firstItemSender = dataset.items[0]?.sender;
    const other = senders.find((s) => s !== firstItemSender);
    if (other) return other;
  }
  return senders[0];
}

const DOUBLE_CHECK_SVG = `<svg class="chat-check-icon" width="15" height="10" viewBox="0 0 16 11" fill="none" aria-hidden="true"><path d="M1.5 5.8L4.6 9L10.5 2.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M5.8 5.8L8.9 9L14.8 2.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const HEALTH_ICONS = {
  heart: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`,
  bp: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>`,
  hrv: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z"/></svg>`,
  sleep: `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  weight: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 10a4 4 0 0 1 8 0"/><line x1="12" y1="10" x2="14" y2="7.5"/></svg>`,
  workout: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`,
};

// Elements
const landingView = document.getElementById('landing-view');
const workspaceView = document.getElementById('workspace-view');
const dropTray = document.getElementById('drop-tray');
const fileInput = document.getElementById('file-input');
const chooseFileBtn = document.getElementById('choose-file-btn');
const uploadError = document.getElementById('upload-error');

// Service worker for genuine Airplane Mode support
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Live network state pills
function updateOnlineStatus() {
  const offline = !navigator.onLine;
  const pills = [
    document.getElementById('landing-network-pill'),
    document.getElementById('ws-network-pill'),
  ];
  for (const pill of pills) {
    if (!pill) continue;
    pill.classList.toggle('is-disconnected', offline);
    const label = pill.querySelector('.status-text');
    if (label) {
      label.textContent = offline ? 'Offline verified' : 'Offline ready';
    }
  }
  const verifyState = document.getElementById('verify-online-state');
  if (verifyState) {
    verifyState.textContent = offline
      ? 'Disconnected (running locally from browser cache)'
      : 'Connected (ready to disconnect)';
    verifyState.classList.toggle('pine-text', offline);
  }
  const dropCopy = document.getElementById('drop-offline-copy');
  if (dropCopy) {
    dropCopy.textContent = offline
      ? 'Offline. No uploads. Everything still works.'
      : 'No uploads. Runs locally. Disconnect Wi-Fi to verify.';
  }
  const supportOfflineHint = document.getElementById('support-popup-offline-hint');
  if (supportOfflineHint) {
    supportOfflineHint.hidden = !offline;
  }
}

window.addEventListener('online', updateOnlineStatus);
window.addEventListener('offline', updateOnlineStatus);
updateOnlineStatus();

// ================= HERO INTERACTIVE ARTIFACT =================
let heroSamplesCache = null;

async function ensureHeroPreviewSamples() {
  if (!heroSamplesCache) {
    const [wa, health, mbox, ai] = await Promise.all([
      loadSampleDataset('whatsapp'),
      loadSampleDataset('health'),
      loadSampleDataset('mbox'),
      loadSampleDataset('ai'),
    ]);
    heroSamplesCache = { whatsapp: wa, health, mbox, ai };
  }
  return heroSamplesCache;
}

async function renderHeroArtifact() {
  const samples = await ensureHeroPreviewSamples();
  const fmt = state.previewFormat;
  const mode = state.previewMode;
  const story = STORIES[fmt];
  const dataset = samples[fmt];

  document.getElementById('artifact-filename').textContent = story.fileName;
  document.getElementById('artifact-state-label').textContent =
    mode === 'raw' ? 'Unreadable raw dump' : 'Formatted locally';
  document.getElementById('artifact-hash').textContent =
    `SHA-256: ${dataset.meta.sha256.slice(0, 14)}...`;

  document.querySelectorAll('[data-preview-format]').forEach((btn) => {
    const active = btn.dataset.previewFormat === fmt;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  document.querySelectorAll('[data-preview-mode]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.previewMode === mode);
  });

  const extMap = { whatsapp: '.ZIP', health: '.XML', mbox: '.MBOX', ai: '.JSON' };
  const dropExtBadge = document.getElementById('drop-ext-badge');
  if (dropExtBadge) dropExtBadge.textContent = extMap[fmt] || '.ZIP';

  const bodyEl = document.getElementById('artifact-body');
  bodyEl.dataset.qlFormat = mode === 'raw' ? 'raw' : fmt;
  if (mode === 'raw') {
    bodyEl.innerHTML = `<pre class="artifact-raw-pre">${escapeHtml(story.rawSnippet)}</pre>`;
    return;
  }

  if (fmt === 'whatsapp') {
    const m0 = dataset.items[0];
    const m1 = dataset.items[1];
    const photoUrl = m0.attachments[0]?.url;
    const c0 = getSenderColor(m0.sender);
    bodyEl.innerHTML = `
      <div class="ql-wa-canvas">
        <div class="ql-wa-header">
          <span class="ql-wa-avatar">${escapeHtml(getInitials(m0.sender))}</span>
          <div class="ql-wa-head-copy">
            <strong>${escapeHtml(m0.sender)} &amp; ${escapeHtml(m1.sender)}</strong>
            <span>WhatsApp chat &middot; local Quick Look</span>
          </div>
        </div>
        <div class="ql-wa-date-pill">${escapeHtml(m0.dateDisplay)}</div>
        <div class="ql-wa-row is-in">
          <div class="ql-wa-bubble is-in">
            <div class="ql-wa-sender" style="color:${c0.fg}">${escapeHtml(m0.sender)}</div>
            ${photoUrl ? `<div class="ql-wa-photo"><img src="${photoUrl}" alt="Boarding pass photo"></div>` : ''}
            <div class="ql-wa-text">${escapeHtml(m0.bodyText)}</div>
            <div class="ql-wa-meta"><span>${escapeHtml(m0.timeDisplay)}</span></div>
          </div>
        </div>
        <div class="ql-wa-row is-out">
          <div class="ql-wa-bubble is-out">
            <div class="ql-wa-text">${escapeHtml(m1.bodyText)}</div>
            <div class="ql-wa-meta"><span>${escapeHtml(m1.timeDisplay)}</span>${DOUBLE_CHECK_SVG}</div>
          </div>
        </div>
      </div>`;
  } else if (fmt === 'health') {
    const summary = computeHealthSummary(dataset, dataset.items.slice(-90));
    const notableBp = dataset.items.find((i) => i.category === 'bp' && i.metrics?.sys >= 130);
    const ecg = dataset.items.find((i) => i.category === 'ecg');
    bodyEl.innerHTML = `
      <div class="ql-health-canvas">
        <div class="ql-health-title">
          <strong>Summary</strong>
          <span>Last 90 days</span>
        </div>
        <div class="ql-health-grid">
          <div class="ql-health-card is-heart">
            <span class="ql-health-lbl">${HEALTH_ICONS.heart} Resting HR</span>
            <strong>${summary.restingHrAvg} <small>bpm</small></strong>
          </div>
          <div class="ql-health-card is-bp">
            <span class="ql-health-lbl">${HEALTH_ICONS.bp} Blood Pressure</span>
            <strong>${summary.bpAvgSys}/${summary.bpAvgDia} <small>mmHg</small></strong>
          </div>
          <div class="ql-health-card is-sleep">
            <span class="ql-health-lbl">${HEALTH_ICONS.sleep} Sleep Avg</span>
            <strong>${summary.sleepAvg} <small>hrs</small></strong>
          </div>
          <div class="ql-health-card is-workout">
            <span class="ql-health-lbl">${HEALTH_ICONS.workout} Daily Steps</span>
            <strong>${summary.stepsAvg.toLocaleString('en-US')}</strong>
          </div>
        </div>
        ${notableBp ? `
          <div class="ql-health-event">
            <div class="ql-health-event-head">
              <strong>${escapeHtml(notableBp.sender)}</strong>
              <span class="health-status-badge is-${escapeHtml(notableBp.metrics?.status?.tone || 'warn')}">${escapeHtml(notableBp.metrics?.status?.label || 'Elevated')}</span>
            </div>
            <div class="ql-health-event-body">${escapeHtml(notableBp.bodyText)}</div>
          </div>` : ''}
        ${ecg ? `
          <div class="ql-health-event">
            <div class="ql-health-event-head">
              <strong>${escapeHtml(ecg.sender)}</strong>
              <span>${escapeHtml(ecg.dateDisplay)}</span>
            </div>
            <div class="ql-health-event-body">${escapeHtml(ecg.bodyText)}</div>
          </div>` : ''}
      </div>`;
  } else if (fmt === 'mbox') {
    const email = dataset.items.find((e) => e.subject.includes('Equity')) || dataset.items[0];
    const col = getSenderColor(email.sender);
    bodyEl.innerHTML = `
      <div class="ql-mail-canvas">
        <div class="ql-mail-head">
          <div class="ql-mail-subject">${escapeHtml(email.subject)}</div>
          <div class="ql-mail-sender-row">
            <span class="mail-avatar" style="background:${col.bg};color:${col.fg}">${escapeHtml(getInitials(email.sender))}</span>
            <div class="ql-mail-sender-meta">
              <strong>${escapeHtml(email.sender)}</strong>
              <span>${escapeHtml(email.senderFull)}</span>
            </div>
            <span class="ql-mail-date">${escapeHtml(email.dateDisplay)}</span>
          </div>
          <div class="artifact-label-row">
            ${email.labels.map((l) => `<span class="mini-label">${escapeHtml(l)}</span>`).join('')}
          </div>
        </div>
        <div class="ql-mail-body">${escapeHtml(email.bodyText.slice(0, 320))}...</div>
      </div>`;
  } else {
    const firstTurn = dataset.items[0];
    const secondTurn = dataset.items[1];
    bodyEl.innerHTML = `
      <div class="ql-ai-canvas">
        <div class="ql-ai-thread">${escapeHtml(firstTurn.threadTitle)}</div>
        <div class="ql-ai-user-row">
          <div class="ql-ai-user-bubble">${escapeHtml(firstTurn.bodyText)}</div>
        </div>
        <div class="ql-ai-assistant">
          <div class="ql-ai-asst-head">
            <span class="ql-ai-badge" aria-hidden="true">AI</span>
            <strong>${escapeHtml(secondTurn.sender)}</strong>
            <span>Active branch</span>
          </div>
          <div class="ql-ai-asst-body">${escapeHtml(secondTurn.bodyText.slice(0, 260))}...</div>
        </div>
      </div>`;
  }
}

document.querySelectorAll('[data-preview-format]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.previewFormat = btn.dataset.previewFormat;
    renderHeroArtifact();
  });
});

document.querySelectorAll('[data-preview-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.previewMode = btn.dataset.previewMode;
    renderHeroArtifact();
  });
});

document.getElementById('artifact-open-btn')?.addEventListener('click', () => {
  openSample(state.previewFormat);
});

document.getElementById('artifact-open-full-btn')?.addEventListener('click', () => {
  openSample(state.previewFormat);
});

document.getElementById('choose-file-btn-top')?.addEventListener('click', () => {
  fileInput.click();
});

// ================= STORY SWITCHER =================
function renderStoryPanel() {
  const story = STORIES[state.activeStory];
  document.getElementById('story-headline').textContent = story.headline;
  document.getElementById('story-body').textContent = story.body;
  document.getElementById('story-filename').textContent = story.fileName;
  document.getElementById('story-raw-snippet').textContent = story.rawSnippet;

  const openBtn = document.getElementById('story-open-btn');
  openBtn.textContent = story.ctaLabel;
  openBtn.onclick = () => openSample(story.id);

  document.querySelectorAll('[data-story-tab]').forEach((tab) => {
    const active = tab.dataset.storyTab === state.activeStory;
    tab.classList.toggle('is-active', active);
    tab.setAttribute('aria-selected', String(active));
  });
}

document.querySelectorAll('[data-story-tab]').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.activeStory = tab.dataset.storyTab;
    renderStoryPanel();
  });
});

document.querySelectorAll('[data-open-sample]').forEach((btn) => {
  btn.addEventListener('click', () => openSample(btn.dataset.openSample));
});

document.querySelectorAll('[data-trigger-upload]').forEach((btn) => {
  btn.addEventListener('click', () => fileInput.click());
});

// ================= FILE DROP & PICKER =================
function showError(msg) {
  uploadError.textContent = msg;
  uploadError.hidden = false;
}

function clearError() {
  uploadError.hidden = true;
  uploadError.textContent = '';
}

function setParseProgress(visible, label = '', pct = 0, meta = '') {
  const inWorkspace = !workspaceView.hidden;
  const landingBox = document.getElementById('parse-progress');
  const wsBox = document.getElementById('ws-parse-progress');
  if (!visible) {
    if (landingBox) landingBox.hidden = true;
    if (wsBox) wsBox.hidden = true;
    return;
  }
  const activeBox = inWorkspace ? wsBox : landingBox;
  const prefix = inWorkspace ? 'ws-parse-progress' : 'parse-progress';
  if (activeBox) activeBox.hidden = false;
  const lblEl = document.getElementById(`${prefix}-label`);
  const metaEl = document.getElementById(`${prefix}-meta`);
  const fillEl = document.getElementById(`${prefix}-fill`);
  if (lblEl) lblEl.textContent = label;
  if (metaEl) metaEl.textContent = meta || `${Math.round(pct)}%`;
  if (fillEl) fillEl.style.width = `${Math.max(4, Math.min(100, Math.round(pct)))}%`;
}

async function handleFile(file) {
  if (!file) return;
  clearError();
  const isLarge = file.size > 4 * 1024 * 1024 || /\.(zip|xml|mbox)$/i.test(file.name || '');
  if (isLarge) {
    setParseProgress(true, `Opening ${file.name}...`, 5, formatBytes(file.size));
  }
  try {
    const dataset = await parseDroppedFile(file, (prog) => {
      if (!prog) return;
      if (prog.stage === 'ecg') {
        setParseProgress(true, `Parsing Apple Watch ECGs (${prog.ecgsParsed || 0})...`, 96, '96%');
      } else {
        const bytesRead = prog.bytesRead ?? prog.loadedBytes ?? 0;
        const pct = prog.percent != null
          ? Math.min(98, prog.percent)
          : (prog.totalBytes ? Math.min(95, (bytesRead / prog.totalBytes) * 95) : 50);
        const countLabel = prog.recordsScanned
          ? `${prog.recordsScanned.toLocaleString('en-US')} records`
          : prog.messageCount
            ? `${prog.messageCount.toLocaleString('en-US')} emails`
            : `${Math.round(pct)}%`;
        setParseProgress(true, `Streaming ${file.name} locally...`, pct, countLabel);
      }
    });
    setParseProgress(false);
    openWorkspace(dataset);
  } catch (err) {
    setParseProgress(false);
    showError(err.message || 'Could not read that file. Make sure it is a valid export.');
  }
}

chooseFileBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  fileInput.click();
});

document.getElementById('footer-open-file').addEventListener('click', () => fileInput.click());
document.getElementById('ws-open-another-btn').addEventListener('click', () => fileInput.click());
document.getElementById('ws-mobile-open-another-btn').addEventListener('click', () => {
  closeMobileFilters();
  fileInput.click();
});
document.getElementById('ws-drop-own-btn').addEventListener('click', () => fileInput.click());

dropTray.addEventListener('click', () => fileInput.click());
dropTray.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

['dragenter', 'dragover'].forEach((ev) => {
  dropTray.addEventListener(ev, (e) => {
    e.preventDefault();
    dropTray.classList.add('is-dragover');
  });
});

['dragleave', 'drop'].forEach((ev) => {
  dropTray.addEventListener(ev, (e) => {
    e.preventDefault();
    dropTray.classList.remove('is-dragover');
  });
});

dropTray.addEventListener('drop', (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) handleFile(file);
  fileInput.value = '';
});

async function openSample(key) {
  clearError();
  const dataset = await loadSampleDataset(key);
  openWorkspace(dataset);
}

// ================= WORKSPACE =================
function computeHealthDateWindow(dataset, preset) {
  const minTs = dataset.facets.minDate;
  const maxTs = dataset.facets.maxDate;
  if (!maxTs) return { from: '', to: '' };
  const to = formatIsoDate(maxTs);
  if (preset === 'all') {
    return { from: minTs ? formatIsoDate(minTs) : '', to };
  }
  const days = preset === '30d' ? 29 : preset === '12m' ? 364 : 89;
  const targetFrom = maxTs - days * 86400000;
  const clamped = minTs ? Math.max(minTs, targetFrom) : targetFrom;
  return { from: formatIsoDate(clamped), to };
}

function updateDatePresetButtons() {
  document.querySelectorAll('[data-date-preset]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.datePreset === state.filters.datePreset);
  });
}

function resetFiltersForDataset(dataset) {
  const isHealth = dataset.type === 'apple_health';
  const healthWindow = isHealth ? computeHealthDateWindow(dataset, '90d') : null;

  state.filters = {
    search: '',
    sender: 'ALL',
    folder: 'ALL',
    threadId: dataset.type === 'ai' ? dataset.facets.threads[0]?.id || 'ALL' : 'ALL',
    category: 'ALL',
    datePreset: isHealth ? '90d' : 'all',
    dateFrom: isHealth ? healthWindow.from : (dataset.facets.minDate ? formatIsoDate(dataset.facets.minDate) : ''),
    dateTo: isHealth ? healthWindow.to : (dataset.facets.maxDate ? formatIsoDate(dataset.facets.maxDate) : ''),
    mediaOnly: false,
    bookmarksOnly: false,
    includeContext: false,
  };
  state.visibleLimit = 250;

  document.getElementById('ws-search-input').value = '';
  document.getElementById('filter-date-from').value = state.filters.dateFrom;
  document.getElementById('filter-date-to').value = state.filters.dateTo;
  document.getElementById('filter-media-only').checked = false;
  document.getElementById('filter-bookmarks-only').checked = false;
  document.getElementById('filter-include-context').checked = false;
  document.getElementById('filter-media-wrap').hidden = dataset.type === 'ai' || isHealth;
  document.getElementById('filter-context-wrap').hidden = dataset.type === 'mbox' || isHealth;
  const presetsEl = document.getElementById('date-presets');
  if (presetsEl) presetsEl.hidden = !isHealth;
  updateDatePresetButtons();
}

function openWorkspace(dataset) {
  state.dataset = dataset;
  state.redactedIds = new Set();
  state.meSender = getDefaultMeSender(dataset);
  state.selectedEmailId = dataset.type === 'mbox' ? (dataset.items[0]?.id || null) : null;
  state.mboxViewMode = 'split';
  state.mobileMailReading = false;
  resetFiltersForDataset(dataset);
  const profileCheck = document.getElementById('opt-health-profile');
  if (profileCheck) profileCheck.checked = false;
  const redactPhones = document.getElementById('opt-redact-phones');
  const redactEmails = document.getElementById('opt-redact-emails');
  const redactTerms = document.getElementById('opt-redact-terms');
  if (redactPhones) redactPhones.checked = false;
  if (redactEmails) redactEmails.checked = false;
  if (redactTerms) redactTerms.value = '';
  ['opt-patient-name', 'opt-patient-dob', 'opt-patient-clinician', 'opt-patient-meds', 'opt-patient-notes'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });

  landingView.hidden = true;
  workspaceView.hidden = false;
  workspaceView.dataset.format = dataset.type;
  window.scrollTo({ top: 0, behavior: 'instant' });

  document.getElementById('ws-filename').textContent = dataset.meta.fileName;
  document.getElementById('ws-type-pill').textContent = dataset.typeLabel;
  document.getElementById('ws-sample-pill').hidden = !dataset.meta.isSample;
  const mojibakeSuffix = dataset.stats?.mojibakeFixedCount
    ? ` · ${dataset.stats.mojibakeFixedCount} encoding fixes`
    : '';
  document.getElementById('ws-count-meta').textContent = dataset.type === 'apple_health' && dataset.stats
    ? `${dataset.stats.recordsScanned.toLocaleString('en-US')} raw records -> ${dataset.items.length} summaries (${formatBytes(dataset.meta.fileSize)})`
    : `${dataset.items.length} records (${formatBytes(dataset.meta.fileSize)})${mojibakeSuffix}`;
  document.getElementById('ws-hash-short').textContent = `${dataset.meta.sha256.slice(0, 12)}...`;

  const banner = document.getElementById('ws-sample-banner');
  if (dataset.meta.isSample) {
    document.getElementById('ws-sample-banner-text').textContent = dataset.meta.sampleNote;
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }

  renderWorkspace();
}

document.getElementById('ws-back-btn').addEventListener('click', () => {
  state.dataset = null;
  workspaceView.hidden = true;
  landingView.hidden = false;
  closeExportDrawer();
});

document.getElementById('ws-hash-btn').addEventListener('click', async () => {
  if (!state.dataset) return;
  try {
    await navigator.clipboard.writeText(state.dataset.meta.sha256);
    const el = document.getElementById('ws-hash-short');
    const prev = el.textContent;
    el.textContent = 'Copied full hash';
    setTimeout(() => { el.textContent = prev; }, 1600);
  } catch {
    // Fallback ignored cleanly
  }
});

function parseSearchTerms(rawQuery) {
  const q = rawQuery.trim();
  if (!q) return [];
  return q
    .split(/\s*\|\s*|\s+OR\s+/i)
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
}

function getFilteredItems() {
  const ds = state.dataset;
  if (!ds) return [];
  const f = state.filters;
  const terms = parseSearchTerms(f.search);
  const fromTs = f.dateFrom ? new Date(`${f.dateFrom}T00:00:00`).getTime() : null;
  const toTs = f.dateTo ? new Date(`${f.dateTo}T23:59:59.999`).getTime() : null;

  const baseMatches = [];
  const matchedIndices = [];

  for (let idx = 0; idx < ds.items.length; idx++) {
    const item = ds.items[idx];
    if (isChatType(ds.type) && f.sender !== 'ALL' && item.sender !== f.sender) continue;
    if (isChatType(ds.type) && f.threadId !== 'ALL' && item.threadId !== f.threadId) continue;
    if (ds.type === 'mbox' && f.folder !== 'ALL' && !(item.labels || []).includes(f.folder)) continue;
    if (ds.type === 'ai' && f.threadId !== 'ALL' && item.threadId !== f.threadId) continue;
    if (ds.type === 'apple_health' && f.category !== 'ALL' && item.category !== f.category) continue;
    if (fromTs && item.timestamp < fromTs) continue;
    if (toTs && item.timestamp > toTs) continue;
    if (f.mediaOnly && (!item.attachments || item.attachments.length === 0)) continue;
    if (f.bookmarksOnly && !item.bookmarked) continue;

    if (terms.length > 0) {
      const hay = `${item.sender} ${item.categoryLabel || ''} ${item.sourceName || ''} ${item.subject || ''} ${item.threadTitle || ''} ${item.bodyText}`.toLowerCase();
      if (!terms.some((t) => hay.includes(t))) continue;
    }

    baseMatches.push(item);
    matchedIndices.push(idx);
  }

  if (f.includeContext && terms.length > 0 && ds.type !== 'mbox') {
    const included = new Set();
    const MAX_GAP_MS = 15 * 60 * 1000;
    for (const idx of matchedIndices) {
      included.add(idx);
      // Include up to 2 preceding messages within 10 min
      let prevIdx = idx;
      for (let step = 1; step <= 2; step++) {
        const candidate = idx - step;
        if (candidate < 0) break;
        if (ds.items[prevIdx].timestamp - ds.items[candidate].timestamp > 10 * 60 * 1000) break;
        if (ds.type === 'ai' && ds.items[candidate].threadId !== ds.items[idx].threadId) break;
        included.add(candidate);
        prevIdx = candidate;
      }
      // Include following reply chain (up to 6 messages while gap <= 15 min)
      let nextIdx = idx;
      for (let step = 1; step <= 6; step++) {
        const candidate = idx + step;
        if (candidate >= ds.items.length) break;
        if (ds.items[candidate].timestamp - ds.items[nextIdx].timestamp > MAX_GAP_MS) break;
        if (ds.type === 'ai' && ds.items[candidate].threadId !== ds.items[idx].threadId) break;
        included.add(candidate);
        nextIdx = candidate;
      }
    }
    return [...included]
      .sort((a, b) => a - b)
      .map((i) => ds.items[i])
      .filter((item) => {
        if (fromTs && item.timestamp < fromTs) return false;
        if (toTs && item.timestamp > toTs) return false;
        return true;
      });
  }

  return baseMatches;
}

function renderPrimaryFacets() {
  const ds = state.dataset;
  const container = document.getElementById('rail-primary-facets');

  if (isChatType(ds.type)) {
    const threads = ds.facets.threads || [];
    const threadSectionHtml = threads.length > 1
      ? `<div class="rail-heading">Conversations</div><div class="facet-list" style="margin-bottom:16px">
          <button type="button" class="facet-btn ${state.filters.threadId === 'ALL' ? 'is-active' : ''}" data-facet-thread="ALL"><span class="facet-title">All threads</span><span class="facet-count">${threads.length}</span></button>
          ${threads.map((t) =>
            `<button type="button" class="facet-btn ${state.filters.threadId === t.id ? 'is-active' : ''}" data-facet-thread="${escapeHtml(t.id)}" title="${escapeHtml(t.title)}"><span class="facet-title">${escapeHtml(t.title)}</span><span class="facet-count">${t.messageCount}</span></button>`
          ).join('')}
        </div>`
      : '';
    const buttons = [
      `<button type="button" class="facet-btn ${state.filters.sender === 'ALL' ? 'is-active' : ''}" data-facet-sender="ALL"><span class="facet-title">All participants</span><span class="facet-count">${ds.items.length}</span></button>`,
      ...ds.facets.senders.map((s) =>
        `<button type="button" class="facet-btn ${state.filters.sender === s.name ? 'is-active' : ''}" data-facet-sender="${escapeHtml(s.name)}"><span class="facet-title">${escapeHtml(s.name)}</span><span class="facet-count">${s.count}</span></button>`
      ),
    ];
    container.innerHTML = `${threadSectionHtml}<div class="rail-heading">Participants</div><div class="facet-list">${buttons.join('')}</div>`;
    container.querySelectorAll('[data-facet-sender]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.sender = btn.dataset.facetSender;
        renderWorkspace();
      });
    });
    container.querySelectorAll('[data-facet-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.threadId = btn.dataset.facetThread;
        renderWorkspace();
      });
    });
  } else if (ds.type === 'mbox') {
    const buttons = [
      `<button type="button" class="facet-btn ${state.filters.folder === 'ALL' ? 'is-active' : ''}" data-facet-folder="ALL"><span class="facet-title">All mail</span><span class="facet-count">${ds.items.length}</span></button>`,
      ...ds.facets.folders.map((f) =>
        `<button type="button" class="facet-btn ${state.filters.folder === f.name ? 'is-active' : ''}" data-facet-folder="${escapeHtml(f.name)}"><span class="facet-title">${escapeHtml(f.name)}</span><span class="facet-count">${f.count}</span></button>`
      ),
    ];
    container.innerHTML = `<div class="rail-heading">Gmail labels</div><div class="facet-list">${buttons.join('')}</div>`;
    container.querySelectorAll('[data-facet-folder]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.folder = btn.dataset.facetFolder;
        renderWorkspace();
      });
    });
  } else if (ds.type === 'apple_health') {
    const buttons = [
      `<button type="button" class="facet-btn ${state.filters.category === 'ALL' ? 'is-active' : ''}" data-facet-category="ALL"><span class="facet-title">All health entries</span><span class="facet-count">${ds.items.length}</span></button>`,
      ...(ds.facets.categories || []).map((c) =>
        `<button type="button" class="facet-btn ${state.filters.category === c.id ? 'is-active' : ''}" data-facet-category="${escapeHtml(c.id)}"><span class="facet-title">${escapeHtml(c.label)}</span><span class="facet-count">${c.count}</span></button>`
      ),
    ];
    container.innerHTML = `<div class="rail-heading">Health sections</div><div class="facet-list">${buttons.join('')}</div>`;
    container.querySelectorAll('[data-facet-category]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.category = btn.dataset.facetCategory;
        state.visibleLimit = 250;
        renderWorkspace();
      });
    });
  } else {
    const buttons = [
      `<button type="button" class="facet-btn ${state.filters.threadId === 'ALL' ? 'is-active' : ''}" data-facet-thread="ALL"><span class="facet-title">All conversations</span><span class="facet-count">${ds.facets.threads.length}</span></button>`,
      ...ds.facets.threads.map((t) =>
        `<button type="button" class="facet-btn ${state.filters.threadId === t.id ? 'is-active' : ''}" data-facet-thread="${escapeHtml(t.id)}" title="${escapeHtml(t.title)}"><span class="facet-title">${escapeHtml(t.title)}</span><span class="facet-count">${t.messageCount}</span></button>`
      ),
    ];
    container.innerHTML = `<div class="rail-heading">Conversations</div><div class="facet-list">${buttons.join('')}</div>`;
    container.querySelectorAll('[data-facet-thread]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.threadId = btn.dataset.facetThread;
        renderWorkspace();
      });
    });
  }
}

function renderBookmarksRail() {
  const bookmarked = state.dataset.items.filter((i) => i.bookmarked);
  document.getElementById('bookmark-count').textContent = String(bookmarked.length);
  const mobileCount = document.getElementById('mobile-bookmark-count');
  if (mobileCount) mobileCount.textContent = String(bookmarked.length);
  const listEl = document.getElementById('rail-bookmarks-list');

  if (bookmarked.length === 0) {
    listEl.innerHTML = `<div class="rail-empty">Click Bookmark on any record to pin key evidence for PDF export.</div>`;
    return;
  }

  listEl.innerHTML = bookmarked.map((item) => `
    <button type="button" class="bookmark-jump" data-jump-id="${escapeHtml(item.id)}">
      <strong>${escapeHtml(item.subject || item.sender)} (${escapeHtml(item.dateDisplay)})</strong>
      <span>${escapeHtml(item.bodyText.slice(0, 64))}</span>
    </button>
  `).join('');

  listEl.querySelectorAll('[data-jump-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.jumpId;
      const item = state.dataset.items.find((i) => i.id === targetId);
      if (state.dataset.type === 'ai' && item && state.filters.threadId !== 'ALL' && state.filters.threadId !== item.threadId) {
        state.filters.threadId = item.threadId;
        renderWorkspace();
      }
      if (state.dataset.type === 'mbox' && item) {
        state.selectedEmailId = item.id;
        state.mobileMailReading = true;
        renderWorkspace();
      }
      const domEl = document.getElementById(`record-${targetId}`);
      closeMobileFilters();
      if (domEl) domEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
}

function highlightText(raw, query) {
  const safe = escapeHtml(raw);
  const terms = parseSearchTerms(query);
  if (terms.length === 0) return safe;
  const pattern = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return safe.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>');
}

function formatEmailBodyHtml(raw, query) {
  const lines = String(raw || '').split(/\r?\n/);
  const blocks = [];
  let quoteBuf = [];
  let normalBuf = [];

  const flushNormal = () => {
    if (!normalBuf.length) return;
    blocks.push(`<div class="mail-body-chunk">${highlightText(normalBuf.join('\n'), query)}</div>`);
    normalBuf = [];
  };
  const flushQuote = () => {
    if (!quoteBuf.length) return;
    blocks.push(`<blockquote class="mail-quote">${highlightText(quoteBuf.join('\n'), query)}</blockquote>`);
    quoteBuf = [];
  };

  for (const line of lines) {
    if (/^\s*>/.test(line)) {
      flushNormal();
      quoteBuf.push(line.replace(/^\s*>\s?/, ''));
    } else {
      flushQuote();
      normalBuf.push(line);
    }
  }
  flushNormal();
  flushQuote();
  return blocks.join('');
}

function renderMarkdownSimple(raw, query) {
  const parts = raw.split(/```(\w*)\n([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < parts.length; i += 3) {
    const textPart = parts[i] || '';
    if (textPart.trim()) {
      const formatted = highlightText(textPart.trim(), query)
        .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
      html += `<div class="item-body">${formatted}</div>`;
    }
    if (i + 2 < parts.length) {
      const lang = (parts[i + 1] || 'code').trim();
      const code = parts[i + 2].trim();
      html += `
        <div class="ai-code-wrap">
          <div class="ai-code-head">
            <span>${escapeHtml(lang)}</span>
            <button type="button" class="ai-copy-btn" data-copy-code>Copy</button>
          </div>
          <pre class="ai-code-block"><code>${escapeHtml(code)}</code></pre>
        </div>`;
    }
  }
  return html;
}

function renderHealthSummaryStrip(filteredItems) {
  const container = document.getElementById('ws-health-summary');
  if (!container) return;
  const ds = state.dataset;
  if (!ds || ds.type !== 'apple_health') {
    container.hidden = true;
    container.innerHTML = '';
    return;
  }

  const s = computeHealthSummary(ds, filteredItems);
  const cards = [
    {
      tone: 'heart',
      icon: HEALTH_ICONS.heart,
      label: 'Resting HR',
      value: s.restingHrAvg != null ? `${s.restingHrAvg} bpm` : 'No data',
      sub: s.restingHrMin != null ? `Range ${s.restingHrMin}-${s.restingHrMax} bpm` : '',
    },
    {
      tone: 'bp',
      icon: HEALTH_ICONS.bp,
      label: 'Blood Pressure',
      value: s.bpAvgSys != null ? `${s.bpAvgSys}/${s.bpAvgDia}` : 'No data',
      sub: s.bpPeakSys != null ? `Peak ${s.bpPeakSys}/${s.bpPeakDia} (${s.bpCount} logs)` : 'No cuff logs',
    },
    {
      tone: 'hrv',
      icon: HEALTH_ICONS.hrv,
      label: 'HRV / SpO2',
      value: s.hrvAvg != null ? `${s.hrvAvg} ms` : (s.spo2Avg != null ? `${s.spo2Avg}%` : 'No data'),
      sub: s.hrvAvg != null && s.spo2Avg != null ? `SpO2 ${s.spo2Avg}% avg` : '',
    },
    {
      tone: 'sleep',
      icon: HEALTH_ICONS.sleep,
      label: 'Sleep Avg',
      value: s.sleepAvg != null ? `${s.sleepAvg} hrs` : 'No data',
      sub: s.stepsAvg != null ? `${s.stepsAvg.toLocaleString('en-US')} steps/day` : '',
    },
    {
      tone: 'weight',
      icon: HEALTH_ICONS.weight,
      label: 'Weight',
      value: s.latestWeight != null ? `${s.latestWeight} ${s.weightUnit}` : 'No data',
      sub: s.weightDelta != null && Math.abs(s.weightDelta) >= 0.1
        ? `${s.weightDelta > 0 ? '+' : ''}${s.weightDelta} ${s.weightUnit} in range`
        : '',
    },
    {
      tone: 'workout',
      icon: HEALTH_ICONS.workout,
      label: 'Workouts & ECG',
      value: `${s.workoutsCount} workouts`,
      sub: s.ecgCount > 0
        ? `${s.ecgCount} ECGs${s.ecgAbnormalCount ? ` (${s.ecgAbnormalCount} flagged)` : ''}`
        : `${s.workoutsTotalMin} min total`,
    },
  ];

  const windowLabel = state.filters.dateFrom && state.filters.dateTo
    ? `${state.filters.dateFrom} to ${state.filters.dateTo}`
    : `${s.daysCount} active days`;

  container.hidden = false;
  container.innerHTML = `
    <div class="health-summary-head">
      <strong>Health Summary</strong>
      <span>${escapeHtml(windowLabel)} &middot; ${s.daysCount} active days</span>
    </div>
    <div class="health-kpi-grid">
      ${cards.map((c) => `
        <div class="health-kpi-card is-${c.tone}">
          <span class="health-kpi-label"><span class="health-kpi-ico">${c.icon}</span>${escapeHtml(c.label)}</span>
          <strong class="health-kpi-value">${escapeHtml(c.value)}</strong>
          ${c.sub ? `<span class="health-kpi-sub">${escapeHtml(c.sub)}</span>` : ''}
        </div>`).join('')}
    </div>`;
}

function renderHealthMetricsHtml(item, query) {
  if (item.category === 'vitals' && item.metrics) {
    const m = item.metrics;
    const chips = [];
    if (m.restingHr != null) chips.push(`<span class="h-metric is-heart"><b>RHR</b> ${m.restingHr} bpm</span>`);
    if (m.hrAvg != null) chips.push(`<span class="h-metric is-heart"><b>HR</b> ${m.hrAvg} (${m.hrMin}-${m.hrMax})</span>`);
    if (m.hrv != null) chips.push(`<span class="h-metric is-hrv"><b>HRV</b> ${m.hrv} ms</span>`);
    if (m.bpSys != null && m.bpDia != null) chips.push(`<span class="h-metric is-bp"><b>BP</b> ${m.bpSys}/${m.bpDia}</span>`);
    if (m.spo2 != null) chips.push(`<span class="h-metric is-hrv"><b>SpO2</b> ${m.spo2}%</span>`);
    if (m.sleepHours != null) chips.push(`<span class="h-metric is-sleep"><b>Sleep</b> ${m.sleepHours}h</span>`);
    if (m.steps != null) {
      const pct = Math.min(100, Math.round((m.steps / 10000) * 100));
      chips.push(`<span class="h-metric is-workout"><b>Steps</b> ${m.steps.toLocaleString('en-US')}<span class="h-step-bar" aria-hidden="true"><span style="width:${pct}%"></span></span></span>`);
    }
    if (m.activeKcal != null) chips.push(`<span class="h-metric is-workout"><b>Active</b> ${m.activeKcal} kcal</span>`);
    if (m.weight != null) chips.push(`<span class="h-metric is-weight"><b>Weight</b> ${m.weight} ${escapeHtml(m.weightUnit)}</span>`);
    if (chips.length && !query) {
      return `<div class="health-metrics-row">${chips.join('')}</div>`;
    }
  }
  return `<div class="item-body">${highlightText(item.bodyText, query)}</div>`;
}

function getMailSnippet(bodyText) {
  return String(bodyText || '').replace(/\s+/g, ' ').trim().slice(0, 110);
}

function renderStream(items) {
  const ds = state.dataset;
  const q = state.filters.search.trim();
  const streamEl = document.getElementById('ws-stream');
  const summaryEl = document.getElementById('ws-search-summary');
  const clearBtn = document.getElementById('ws-clear-search-btn');

  clearBtn.hidden = !q;
  summaryEl.textContent = items.length === ds.items.length
    ? `Showing all ${items.length} records`
    : `Showing ${items.length} of ${ds.items.length} records`;

  streamEl.dataset.format = ds.type;

  if (items.length === 0) {
    streamEl.innerHTML = `
      <div class="empty-state">
        <strong>No records match your current filters</strong>
        <p>Clear your search query or widen the date range to see the rest of the archive.</p>
        <button type="button" class="btn btn-secondary" id="empty-reset-btn">Reset filters</button>
      </div>`;
    document.getElementById('empty-reset-btn')?.addEventListener('click', () => {
      resetFiltersForDataset(ds);
      renderWorkspace();
    });
    return;
  }

  const visibleItems = items.length > state.visibleLimit ? items.slice(0, state.visibleLimit) : items;
  const remaining = items.length - visibleItems.length;
  const loadMoreHtml = remaining > 0
    ? `<div class="stream-load-more"><button type="button" class="btn btn-secondary" id="stream-load-more-btn">Show next ${Math.min(250, remaining)} records (${remaining} more remaining)</button></div>`
    : '';

  if (isChatType(ds.type)) {
    const senders = (ds.facets.senders || []).map((s) => s.name);
    if (!state.meSender || (senders.length && !senders.includes(state.meSender))) {
      state.meSender = getDefaultMeSender(ds);
    }
    const otherSenders = senders.filter((s) => s !== state.meSender);
    const chatTitle = otherSenders.length === 1
      ? otherSenders[0]
      : (otherSenders.length > 1 ? `${otherSenders.slice(0, 2).join(', ')}${otherSenders.length > 2 ? ` +${otherSenders.length - 2}` : ''}` : ds.meta.fileName);
    const headerAvatar = getInitials(chatTitle);
    const headerCol = getSenderColor(chatTitle);
    const showSenderName = senders.length > 2 || ds.type === 'whatsapp';
    const isWaOrTg = ds.type === 'whatsapp' || ds.type === 'telegram';

    const chatHeaderHtml = `
      <div class="chat-stage-header">
        <div class="chat-stage-peer">
          <span class="chat-stage-avatar" style="background:${headerCol.bg};color:${headerCol.fg}">${escapeHtml(headerAvatar)}</span>
          <div class="chat-stage-title">
            <strong>${escapeHtml(chatTitle)}</strong>
            <span>${escapeHtml(ds.typeLabel)} &middot; ${senders.length} participant${senders.length === 1 ? '' : 's'} &middot; ${items.length} messages</span>
          </div>
        </div>
        ${senders.length >= 2 ? `
          <div class="chat-side-switcher">
            <label for="chat-me-select">My side</label>
            <select id="chat-me-select" aria-label="Choose which participant appears on the right">
              ${senders.map((s) => `<option value="${escapeHtml(s)}" ${s === state.meSender ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
            </select>
          </div>` : ''}
      </div>`;

    let lastDate = '';
    let lastThread = '';
    let lastSender = '';
    const multiThread = (ds.facets.threads || []).length > 1;
    const html = visibleItems.map((item) => {
      const threadHeader = multiThread && item.threadTitle && item.threadTitle !== lastThread
        ? `<div class="chat-thread-pill"><span>${escapeHtml(item.threadTitle)}</span></div>`
        : '';
      if (multiThread && item.threadTitle) {
        if (item.threadTitle !== lastThread) lastSender = '';
        lastThread = item.threadTitle;
      }
      const dateChanged = item.dateDisplay !== lastDate;
      const divider = dateChanged
        ? `<div class="chat-date-pill"><span>${escapeHtml(item.dateDisplay)}</span></div>`
        : '';
      if (dateChanged) {
        lastDate = item.dateDisplay;
        lastSender = '';
      }
      const isOutgoing = item.sender === state.meSender;
      const sideClass = isOutgoing ? 'is-outgoing' : 'is-incoming';
      const isContinuation = item.sender === lastSender && !dateChanged;
      lastSender = item.sender;
      const senderColor = getSenderColor(item.sender);
      const isRedacted = state.redactedIds.has(item.id);
      const attachHtml = !isRedacted && item.attachments.length
        ? `<div class="chat-attachments">${item.attachments.map((att) =>
            att.url && att.mime.startsWith('image/')
              ? `<figure class="chat-photo"><img src="${att.url}" alt="${escapeHtml(att.name)}"><figcaption>${escapeHtml(att.name)}</figcaption></figure>`
              : `<span class="att-file-chip">${escapeHtml(att.name)}</span>`
          ).join('')}</div>`
        : '';

      return `
        ${threadHeader}
        ${divider}
        <div class="wa-row ${sideClass} ${isContinuation ? 'is-cont' : 'is-tail'}" id="record-${escapeHtml(item.id)}">
          <div class="wa-bubble ${sideClass} ${item.bookmarked ? 'is-bookmarked' : ''} ${isRedacted ? 'is-redacted' : ''}">
            <div class="chat-bubble-top">
              ${!isOutgoing && showSenderName && !isContinuation
                ? `<span class="chat-sender-name" style="color:${senderColor.fg}">${escapeHtml(item.sender)}</span>`
                : '<span></span>'}
              <span class="chat-bubble-actions ${item.bookmarked || isRedacted ? 'is-pinned' : ''}">
                <button type="button" class="redact-btn ${isRedacted ? 'is-active' : ''}" data-toggle-redact="${escapeHtml(item.id)}">${isRedacted ? 'Redacted' : 'Redact'}</button>
                <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Saved' : 'Bookmark'}</button>
              </span>
            </div>
            ${isRedacted
              ? `<div class="redacted-inline-bar">[REDACTED]</div>`
              : `${attachHtml}${item.bodyText ? `<div class="chat-bubble-text">${highlightText(item.bodyText, q)}</div>` : ''}`}
            <div class="chat-bubble-footer">
              <span class="chat-time">${escapeHtml(item.timeDisplay)}</span>
              ${isOutgoing && isWaOrTg ? DOUBLE_CHECK_SVG : ''}
            </div>
          </div>
        </div>`;
    }).join('');

    streamEl.innerHTML = `<div class="chat-stage is-${escapeHtml(ds.type)}">${chatHeaderHtml}<div class="chat-messages">${html}${loadMoreHtml}</div></div>`;

    document.getElementById('chat-me-select')?.addEventListener('change', (e) => {
      state.meSender = e.target.value;
      renderStream(items);
    });
  } else if (ds.type === 'mbox') {
    const selectedExists = visibleItems.some((i) => i.id === state.selectedEmailId);
    if (!selectedExists) {
      state.selectedEmailId = visibleItems[0]?.id || null;
    }
    const selectedIdx = Math.max(0, visibleItems.findIndex((i) => i.id === state.selectedEmailId));
    const selectedEmail = visibleItems[selectedIdx] || visibleItems[0];

    if (state.mboxViewMode === 'stream') {
      const toolbarHtml = `
        <div class="mail-view-bar">
          <span>Showing ${visibleItems.length} messages in full stream</span>
          <button type="button" class="btn btn-quiet btn-sm" id="mail-toggle-mode">Switch to Split Inbox</button>
        </div>`;
      const cardsHtml = visibleItems.map((item) => {
        const isRedacted = state.redactedIds.has(item.id);
        const col = getSenderColor(item.sender);
        return `
          <article class="email-card ${item.bookmarked ? 'is-bookmarked' : ''} ${isRedacted ? 'is-redacted' : ''}" id="record-${escapeHtml(item.id)}">
            <div class="email-head">
              <div class="email-subject-row">
                <h3 class="email-subject">${highlightText(item.subject, q)}</h3>
                <span class="item-head-right">
                  <button type="button" class="redact-btn ${isRedacted ? 'is-active' : ''}" data-toggle-redact="${escapeHtml(item.id)}">${isRedacted ? 'Redacted' : 'Redact'}</button>
                  <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
                </span>
              </div>
              <div class="email-meta">
                <span class="mail-sender-inline"><span class="mail-avatar mail-avatar-sm" style="background:${col.bg};color:${col.fg}">${escapeHtml(getInitials(item.sender))}</span>${highlightText(item.senderFull || item.sender, q)}</span>
                <span>${escapeHtml(item.dateDisplay)} at ${escapeHtml(item.timeDisplay)}</span>
              </div>
              <div class="email-labels">
                ${(item.labels || []).map((l) => `<span class="mini-label">${escapeHtml(l)}</span>`).join('')}
              </div>
            </div>
            <div class="email-body">${isRedacted ? '<div class="redacted-inline-bar">[REDACTED]</div>' : formatEmailBodyHtml(item.bodyText, q)}</div>
            ${!isRedacted && item.attachments.length ? `<div class="mail-att-row">${item.attachments.map((a) => `<span class="att-file-chip">Attachment: ${escapeHtml(a.name)}</span>`).join(' ')}</div>` : ''}
          </article>`;
      }).join('');
      streamEl.innerHTML = `${toolbarHtml}<div class="mail-stream-list">${cardsHtml}${loadMoreHtml}</div>`;
    } else {
      const selRedacted = state.redactedIds.has(selectedEmail.id);
      const selCol = getSenderColor(selectedEmail.sender);
      const listRowsHtml = visibleItems.map((item) => {
        const active = item.id === selectedEmail.id;
        const isRedacted = state.redactedIds.has(item.id);
        const col = getSenderColor(item.sender);
        return `
          <button type="button" class="mail-list-row ${active ? 'is-selected' : ''} ${item.bookmarked ? 'is-bookmarked' : ''} ${isRedacted ? 'is-redacted' : ''}" id="record-${escapeHtml(item.id)}" data-select-mail="${escapeHtml(item.id)}">
            <span class="mail-avatar" style="background:${active ? 'rgba(255,255,255,0.22)' : col.bg};color:${active ? '#FFFFFF' : col.fg}">${escapeHtml(getInitials(item.sender))}</span>
            <div class="mail-row-content">
              <div class="mail-row-top">
                <strong class="mail-row-sender">${highlightText(item.sender, q)}</strong>
                <span class="mail-row-date">${escapeHtml(item.dateDisplay)}</span>
              </div>
              <div class="mail-row-subject">${highlightText(item.subject, q)}</div>
              <div class="mail-row-snippet">${isRedacted ? '[REDACTED]' : escapeHtml(getMailSnippet(item.bodyText))}</div>
              <div class="mail-row-tags">
                ${item.bookmarked ? '<span class="mail-flag-pill is-saved">Bookmarked</span>' : ''}
                ${isRedacted ? '<span class="mail-flag-pill is-redacted">Redacted</span>' : ''}
                ${(item.labels || []).slice(0, 2).map((l) => `<span class="mail-row-label">${escapeHtml(l)}</span>`).join('')}
              </div>
            </div>
          </button>`;
      }).join('');

      streamEl.innerHTML = `
        <div class="mail-workbench ${state.mobileMailReading ? 'is-reading-mobile' : ''}">
          <div class="mail-inbox-pane" role="listbox" aria-label="Email list">
            <div class="mail-pane-head">
              <strong>Inbox (${items.length})</strong>
              <button type="button" class="link-btn" id="mail-toggle-mode">All cards</button>
            </div>
            <div class="mail-inbox-scroll">
              ${listRowsHtml}
              ${loadMoreHtml}
            </div>
          </div>

          <article class="mail-reader-pane ${selectedEmail.bookmarked ? 'is-bookmarked' : ''} ${selRedacted ? 'is-redacted' : ''}">
            <div class="mail-reader-toolbar">
              <button type="button" class="btn btn-quiet btn-sm mail-mobile-back" id="mail-mobile-back-btn">&larr; Inbox</button>
              <div class="mail-reader-nav">
                <button type="button" class="btn btn-quiet btn-sm" id="mail-prev-btn" ${selectedIdx <= 0 ? 'disabled' : ''}>Prev</button>
                <span class="mail-reader-pos">${selectedIdx + 1} / ${visibleItems.length}</span>
                <button type="button" class="btn btn-quiet btn-sm" id="mail-next-btn" ${selectedIdx >= visibleItems.length - 1 ? 'disabled' : ''}>Next</button>
              </div>
              <div class="mail-reader-actions">
                <button type="button" class="redact-btn ${selRedacted ? 'is-active' : ''}" data-toggle-redact="${escapeHtml(selectedEmail.id)}">${selRedacted ? 'Redacted' : 'Redact'}</button>
                <button type="button" class="bookmark-btn ${selectedEmail.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(selectedEmail.id)}">${selectedEmail.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
              </div>
            </div>

            <div class="mail-reader-header">
              <h2 class="mail-reader-subject">${highlightText(selectedEmail.subject, q)}</h2>
              <div class="mail-reader-from">
                <span class="mail-avatar mail-avatar-lg" style="background:${selCol.bg};color:${selCol.fg}">${escapeHtml(getInitials(selectedEmail.sender))}</span>
                <div class="mail-reader-from-copy">
                  <strong>${highlightText(selectedEmail.sender, q)}</strong>
                  <span>${highlightText(selectedEmail.senderFull || selectedEmail.sender, q)}</span>
                </div>
                <div class="mail-reader-time">
                  <strong>${escapeHtml(selectedEmail.dateDisplay)}</strong>
                  <span>${escapeHtml(selectedEmail.timeDisplay)}</span>
                </div>
              </div>
              ${(selectedEmail.labels || []).length ? `
                <div class="email-labels">
                  ${selectedEmail.labels.map((l) => `<span class="mini-label">${escapeHtml(l)}</span>`).join('')}
                </div>` : ''}
            </div>

            <div class="mail-reader-body">
              ${selRedacted
                ? '<div class="redacted-inline-bar">[REDACTED MESSAGE]</div>'
                : formatEmailBodyHtml(selectedEmail.bodyText, q)}
            </div>

            ${!selRedacted && selectedEmail.attachments.length ? `
              <div class="mail-att-row">
                ${selectedEmail.attachments.map((a) => `<span class="att-file-chip">Attachment: ${escapeHtml(a.name)}</span>`).join('')}
              </div>` : ''}
          </article>
        </div>`;

      streamEl.querySelectorAll('[data-select-mail]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedEmailId = btn.dataset.selectMail;
          state.mobileMailReading = true;
          renderStream(items);
        });
      });

      document.getElementById('mail-mobile-back-btn')?.addEventListener('click', () => {
        state.mobileMailReading = false;
        renderStream(items);
      });

      document.getElementById('mail-prev-btn')?.addEventListener('click', () => {
        if (selectedIdx > 0) {
          state.selectedEmailId = visibleItems[selectedIdx - 1].id;
          renderStream(items);
        }
      });

      document.getElementById('mail-next-btn')?.addEventListener('click', () => {
        if (selectedIdx < visibleItems.length - 1) {
          state.selectedEmailId = visibleItems[selectedIdx + 1].id;
          renderStream(items);
        }
      });
    }

    document.getElementById('mail-toggle-mode')?.addEventListener('click', () => {
      state.mboxViewMode = state.mboxViewMode === 'split' ? 'stream' : 'split';
      renderStream(items);
    });
  } else if (ds.type === 'apple_health') {
    const catIconMap = {
      vitals: HEALTH_ICONS.heart,
      bp: HEALTH_ICONS.bp,
      workout: HEALTH_ICONS.workout,
      workouts: HEALTH_ICONS.workout,
      ecg: HEALTH_ICONS.bp,
    };
    streamEl.innerHTML = `<div class="health-stream">${visibleItems.map((item) => {
      const badgeHtml = item.category === 'bp' && item.metrics?.status
        ? `<span class="health-status-badge is-${escapeHtml(item.metrics.status.tone)}">${escapeHtml(item.metrics.status.label)}</span>`
        : item.sender !== item.categoryLabel
          ? `<span class="health-cat-tag is-${escapeHtml(item.category)}">${escapeHtml(item.categoryLabel)}</span>`
          : '';
      const timeMeta = item.category === 'vitals'
        ? item.dateDisplay
        : `${item.dateDisplay} at ${item.timeDisplay}`;
      const ico = catIconMap[item.category] || HEALTH_ICONS.heart;
      return `
        <article class="health-card is-${escapeHtml(item.category)} ${item.bookmarked ? 'is-bookmarked' : ''}" id="record-${escapeHtml(item.id)}">
          <div class="item-head">
            <span class="health-card-title">
              <span class="health-cat-ico is-${escapeHtml(item.category)}">${ico}</span>
              <span class="item-sender">${highlightText(item.sender, q)}</span>
              ${badgeHtml}
            </span>
            <span class="item-head-right">
              <span class="health-time-meta">${escapeHtml(timeMeta)}</span>
              <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
            </span>
          </div>
          ${renderHealthMetricsHtml(item, q)}
          ${item.sourceName ? `<div class="health-source-meta">Source: ${escapeHtml(item.sourceName)}</div>` : ''}
        </article>`;
    }).join('')}${loadMoreHtml}</div>`;
  } else {
    let lastThread = '';
    streamEl.innerHTML = `<div class="ai-stream">${visibleItems.map((item) => {
      const threadHeader = item.threadTitle !== lastThread
        ? `<div class="ai-thread-header"><h2>${highlightText(item.threadTitle, q)}</h2><span>${escapeHtml(item.dateDisplay)}</span></div>`
        : '';
      lastThread = item.threadTitle;
      const isUser = item.sender === 'You';
      const isRedacted = state.redactedIds.has(item.id);
      return `
        ${threadHeader}
        <article class="ai-turn ${isUser ? 'is-user' : 'is-assistant'} ${item.bookmarked ? 'is-bookmarked' : ''} ${isRedacted ? 'is-redacted' : ''}" id="record-${escapeHtml(item.id)}">
          <div class="item-head">
            <span class="ai-sender-wrap">
              ${isUser ? '' : '<span class="ql-ai-badge" aria-hidden="true">AI</span>'}
              <span class="item-sender">${escapeHtml(item.sender)}</span>
            </span>
            <span class="item-head-right">
              <span>${escapeHtml(item.dateDisplay)} ${escapeHtml(item.timeDisplay)}</span>
              <button type="button" class="redact-btn ${isRedacted ? 'is-active' : ''}" data-toggle-redact="${escapeHtml(item.id)}">${isRedacted ? 'Redacted' : 'Redact'}</button>
              <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
            </span>
          </div>
          ${isRedacted ? '<div class="redacted-inline-bar">[REDACTED]</div>' : renderMarkdownSimple(item.bodyText, q)}
        </article>`;
    }).join('')}${loadMoreHtml}</div>`;

    streamEl.querySelectorAll('[data-copy-code]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const codeText = btn.closest('.ai-code-wrap')?.querySelector('code')?.textContent || '';
        navigator.clipboard?.writeText(codeText).then(() => {
          btn.textContent = 'Copied';
          setTimeout(() => { btn.textContent = 'Copy'; }, 1400);
        }).catch(() => {});
      });
    });
  }

  document.getElementById('stream-load-more-btn')?.addEventListener('click', () => {
    state.visibleLimit += 250;
    renderStream(items);
  });

  streamEl.querySelectorAll('[data-toggle-redact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleRedact;
      if (state.redactedIds.has(id)) state.redactedIds.delete(id);
      else state.redactedIds.add(id);
      renderWorkspace();
    });
  });

  streamEl.querySelectorAll('[data-toggle-bookmark]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleBookmark;
      const item = ds.items.find((i) => i.id === id);
      if (item) {
        item.bookmarked = !item.bookmarked;
        renderWorkspace();
      }
    });
  });
}

// Mobile filter sheet helpers
const wsSidebar = document.getElementById('ws-sidebar');
const filterBackdrop = document.getElementById('filter-backdrop');
const mobileFiltersBtn = document.getElementById('ws-mobile-filters-btn');
const quickBookmarksBtn = document.getElementById('ws-quick-bookmarks-btn');

function openMobileFilters() {
  if (!wsSidebar) return;
  wsSidebar.classList.add('is-open');
  if (filterBackdrop) filterBackdrop.hidden = false;
  if (mobileFiltersBtn) mobileFiltersBtn.setAttribute('aria-expanded', 'true');
}

function closeMobileFilters() {
  if (!wsSidebar) return;
  wsSidebar.classList.remove('is-open');
  if (filterBackdrop) filterBackdrop.hidden = true;
  if (mobileFiltersBtn) mobileFiltersBtn.setAttribute('aria-expanded', 'false');
}

function updateMobileFilterIndicators() {
  if (!state.dataset) return;
  const ds = state.dataset;
  let activeCount = 0;
  if (state.filters.sender !== 'ALL') activeCount += 1;
  if (state.filters.folder !== 'ALL') activeCount += 1;
  if (state.filters.threadId !== 'ALL') activeCount += 1;
  if (state.filters.category !== 'ALL') activeCount += 1;
  if (state.filters.mediaOnly) activeCount += 1;
  if (state.filters.bookmarksOnly) activeCount += 1;
  if (state.filters.includeContext) activeCount += 1;
  if (ds.items.length) {
    const defaultFrom = ds.type === 'apple_health'
      ? computeHealthDateWindow(ds, '90d').from
      : formatIsoDate(ds.facets.minDate || ds.items[0].timestamp);
    const defaultTo = formatIsoDate(ds.facets.maxDate || ds.items[ds.items.length - 1].timestamp);
    if (state.filters.dateFrom && state.filters.dateFrom !== defaultFrom) activeCount += 1;
    if (state.filters.dateTo && state.filters.dateTo !== defaultTo) activeCount += 1;
  }

  const badge = document.getElementById('ws-filter-badge');
  if (badge) {
    badge.textContent = String(activeCount);
    badge.hidden = activeCount === 0;
  }
  if (quickBookmarksBtn) {
    quickBookmarksBtn.classList.toggle('is-active', state.filters.bookmarksOnly);
    quickBookmarksBtn.setAttribute('aria-pressed', String(state.filters.bookmarksOnly));
  }
}

mobileFiltersBtn?.addEventListener('click', () => {
  if (wsSidebar.classList.contains('is-open')) closeMobileFilters();
  else openMobileFilters();
});
document.getElementById('close-filters-btn')?.addEventListener('click', closeMobileFilters);
filterBackdrop?.addEventListener('click', closeMobileFilters);

quickBookmarksBtn?.addEventListener('click', () => {
  state.filters.bookmarksOnly = !state.filters.bookmarksOnly;
  const cb = document.getElementById('filter-bookmarks-only');
  if (cb) cb.checked = state.filters.bookmarksOnly;
  state.visibleLimit = 250;
  renderWorkspace();
});

function renderWorkspace() {
  if (!state.dataset) return;
  const filtered = getFilteredItems();
  renderPrimaryFacets();
  renderBookmarksRail();
  renderHealthSummaryStrip(filtered);
  renderStream(filtered);
  updateMobileFilterIndicators();
}

document.querySelectorAll('[data-date-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (!state.dataset || state.dataset.type !== 'apple_health') return;
    const preset = btn.dataset.datePreset;
    const win = computeHealthDateWindow(state.dataset, preset);
    state.filters.datePreset = preset;
    state.filters.dateFrom = win.from;
    state.filters.dateTo = win.to;
    document.getElementById('filter-date-from').value = win.from;
    document.getElementById('filter-date-to').value = win.to;
    state.visibleLimit = 250;
    updateDatePresetButtons();
    renderWorkspace();
  });
});

// Workspace filter bindings
document.getElementById('ws-search-input').addEventListener('input', (e) => {
  state.filters.search = e.target.value;
  renderWorkspace();
});

document.getElementById('ws-clear-search-btn').addEventListener('click', () => {
  state.filters.search = '';
  document.getElementById('ws-search-input').value = '';
  renderWorkspace();
});

document.getElementById('filter-date-from').addEventListener('change', (e) => {
  state.filters.dateFrom = e.target.value;
  state.filters.datePreset = 'custom';
  updateDatePresetButtons();
  renderWorkspace();
});

document.getElementById('filter-date-to').addEventListener('change', (e) => {
  state.filters.dateTo = e.target.value;
  state.filters.datePreset = 'custom';
  updateDatePresetButtons();
  renderWorkspace();
});

document.getElementById('filter-media-only').addEventListener('change', (e) => {
  state.filters.mediaOnly = e.target.checked;
  renderWorkspace();
});

document.getElementById('filter-bookmarks-only').addEventListener('change', (e) => {
  state.filters.bookmarksOnly = e.target.checked;
  state.visibleLimit = 250;
  renderWorkspace();
});

document.getElementById('filter-include-context').addEventListener('change', (e) => {
  state.filters.includeContext = e.target.checked;
  state.visibleLimit = 250;
  renderWorkspace();
});

document.getElementById('reset-filters-btn').addEventListener('click', () => {
  if (!state.dataset) return;
  resetFiltersForDataset(state.dataset);
  renderWorkspace();
});

// ================= EXPORT DRAWER =================
const exportBackdrop = document.getElementById('export-backdrop');
const exportDrawer = document.getElementById('export-drawer');

function getExportSelection() {
  const ds = state.dataset;
  if (!ds) return [];
  const scope = document.querySelector('input[name="export-scope"]:checked')?.value || 'filtered';
  if (scope === 'bookmarked') return ds.items.filter((i) => i.bookmarked);
  if (scope === 'all') return ds.items;
  return getFilteredItems();
}

function getExportOptions() {
  const isHealth = state.dataset?.type === 'apple_health';
  const patientHeader = isHealth
    ? {
        fullName: document.getElementById('opt-patient-name')?.value.trim() || '',
        dob: document.getElementById('opt-patient-dob')?.value.trim() || '',
        clinician: document.getElementById('opt-patient-clinician')?.value.trim() || '',
        medications: document.getElementById('opt-patient-meds')?.value.trim() || '',
        notes: document.getElementById('opt-patient-notes')?.value.trim() || '',
      }
    : null;

  return {
    title: document.getElementById('export-doc-title').value.trim() || state.dataset.meta.fileName,
    includeImages: document.getElementById('opt-include-images').checked,
    includeHealthProfile: document.getElementById('opt-health-profile')?.checked || false,
    batesNumbers: document.getElementById('opt-bates-numbers').checked,
    includeStamp: document.getElementById('opt-sha-stamp').checked,
    redactedIds: state.redactedIds,
    redactPhones: document.getElementById('opt-redact-phones')?.checked || false,
    redactEmails: document.getElementById('opt-redact-emails')?.checked || false,
    redactedTerms: document.getElementById('opt-redact-terms')?.value || '',
    patientHeader,
  };
}

function updateRedactionDrawerRow() {
  const row = document.getElementById('opt-redacted-msg-row');
  const countEl = document.getElementById('opt-redacted-msg-count');
  const n = state.redactedIds.size;
  if (row) row.hidden = n === 0;
  if (countEl) countEl.textContent = `${n} ${n === 1 ? 'message' : 'messages'} marked redacted`;
}

function renderExportPreview() {
  if (!state.dataset) return;
  const items = getExportSelection();
  const options = getExportOptions();
  document.getElementById('preview-record-count').textContent = `${items.length} records`;
  const mobilePreviewCount = document.getElementById('mobile-preview-count');
  if (mobilePreviewCount) mobilePreviewCount.textContent = String(items.length);
  const container = document.getElementById('export-preview-container');
  if (items.length === 0) {
    container.innerHTML = '<div class="empty-state"><strong>No records selected</strong><p>Switch scope to Current filtered view or Entire archive, or bookmark at least one item.</p></div>';
    return;
  }
  container.innerHTML = buildArchivalDocumentHtml(state.dataset, items, options);
}

function setExportMobileTab(tab) {
  exportDrawer.dataset.mobileTab = tab;
  document.querySelectorAll('#export-mobile-tabs .drawer-tab').forEach((btn) => {
    const active = btn.dataset.exportTab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
}

document.querySelectorAll('#export-mobile-tabs .drawer-tab').forEach((btn) => {
  btn.addEventListener('click', () => setExportMobileTab(btn.dataset.exportTab));
});

function showExportStatus(message, links = []) {
  const box = document.getElementById('export-status');
  if (!box) return;
  const linksHtml = links.length
    ? `<div class="export-status-links">${links.map((l) =>
        `<a href="${l.url}"${l.download ? ` download="${escapeHtml(l.download)}"` : ''}${l.newTab ? ' target="_blank" rel="noopener noreferrer"' : ''}>${escapeHtml(l.label)}</a>`
      ).join('')}</div>`
    : '';
  box.innerHTML = `<div>${escapeHtml(message)}</div>${linksHtml}`;
  box.hidden = false;
}

function clearExportStatus() {
  const box = document.getElementById('export-status');
  if (box) {
    box.hidden = true;
    box.innerHTML = '';
  }
}

function openExportDrawer() {
  if (!state.dataset) return;
  closeMobileFilters();
  const filtered = getFilteredItems();
  const bookmarked = state.dataset.items.filter((i) => i.bookmarked);

  const isHealth = state.dataset.type === 'apple_health';
  document.getElementById('export-filtered-count').textContent = String(filtered.length);
  document.getElementById('export-bookmarked-count').textContent = String(bookmarked.length);
  document.getElementById('export-all-count').textContent = String(state.dataset.items.length);
  document.getElementById('export-doc-title').value = isHealth
    ? 'Apple Health Doctor Summary'
    : state.dataset.meta.fileName.replace(/\.(zip|txt|mbox|json|xml)$/i, '');

  const imgWrap = document.getElementById('opt-include-images-wrap');
  if (imgWrap) imgWrap.hidden = isHealth;

  const profileWrap = document.getElementById('opt-health-profile-wrap');
  const profileCheck = document.getElementById('opt-health-profile');
  const hasProfile = isHealth && state.dataset.profile && (state.dataset.profile.age != null || state.dataset.profile.sex || state.dataset.profile.bloodType);
  if (profileWrap) profileWrap.hidden = !hasProfile;
  if (profileCheck && !hasProfile) profileCheck.checked = false;

  const redactionGroup = document.getElementById('opt-redaction-group');
  if (redactionGroup) redactionGroup.hidden = isHealth;
  updateRedactionDrawerRow();

  const patientHeaderGroup = document.getElementById('opt-patient-header-group');
  if (patientHeaderGroup) patientHeaderGroup.hidden = !isHealth;

  document.getElementById('do-download-pdf-btn').textContent = isHealth ? 'Download Doctor PDF' : 'Download PDF';
  document.getElementById('do-csv-btn').textContent = isHealth ? 'Download Daily CSV' : 'Download CSV';
  document.getElementById('do-md-btn').textContent = isHealth ? 'Download AI Markdown' : 'Download Markdown';

  const shareBtn = document.getElementById('do-share-pdf-btn');
  if (shareBtn) shareBtn.hidden = !canSharePdfFiles();

  clearExportStatus();
  setExportMobileTab('options');
  exportBackdrop.hidden = false;
  exportDrawer.hidden = false;
  renderExportPreview();
}

function closeExportDrawer() {
  exportBackdrop.hidden = true;
  exportDrawer.hidden = true;
  clearExportStatus();
}

document.getElementById('ws-export-btn').addEventListener('click', openExportDrawer);
document.getElementById('close-export-btn').addEventListener('click', closeExportDrawer);
exportBackdrop.addEventListener('click', closeExportDrawer);

document.querySelectorAll('input[name="export-scope"], #opt-include-images, #opt-health-profile, #opt-bates-numbers, #opt-sha-stamp, #opt-redact-phones, #opt-redact-emails').forEach((el) => {
  el.addEventListener('change', () => {
    clearExportStatus();
    renderExportPreview();
  });
});

['export-doc-title', 'opt-redact-terms', 'opt-patient-name', 'opt-patient-dob', 'opt-patient-clinician', 'opt-patient-meds', 'opt-patient-notes'].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', () => {
    clearExportStatus();
    renderExportPreview();
  });
});

document.getElementById('opt-clear-redactions-btn')?.addEventListener('click', () => {
  state.redactedIds.clear();
  updateRedactionDrawerRow();
  renderWorkspace();
  renderExportPreview();
});

document.getElementById('do-download-pdf-btn').addEventListener('click', () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected for PDF export.');
    return;
  }
  const result = exportAsPdf(state.dataset, items, getExportOptions());
  showExportStatus(`PDF ready: ${result.filename} (${formatBytes(result.sizeBytes)})`, [
    { label: 'Save PDF', url: result.url, download: result.filename },
    { label: 'Open PDF', url: result.url, newTab: true },
  ]);
  scheduleSupportPopupAfterExport();
});

document.getElementById('do-share-pdf-btn')?.addEventListener('click', async () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected for PDF export.');
    return;
  }
  const opts = getExportOptions();
  const { filename, file, blob } = buildPdfFile(state.dataset, items, opts);
  try {
    await navigator.share({
      title: opts.title || filename,
      files: [file],
    });
    showExportStatus(`Shared ${filename} (${formatBytes(blob.size)})`);
    scheduleSupportPopupAfterExport();
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    const result = exportAsPdf(state.dataset, items, opts);
    showExportStatus(`Share unavailable. Saved locally: ${result.filename}`, [
      { label: 'Save PDF', url: result.url, download: result.filename },
    ]);
    scheduleSupportPopupAfterExport();
  }
});

document.getElementById('do-print-pdf-btn').addEventListener('click', async () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected to print.');
    return;
  }
  const opts = getExportOptions();
  const html = buildArchivalDocumentHtml(state.dataset, items, opts);
  const printMount = document.getElementById('print-mount');
  printMount.innerHTML = html;

  const imgs = Array.from(printMount.querySelectorAll('img'));
  if (imgs.length) {
    await Promise.all(imgs.map((img) => (
      img.complete ? Promise.resolve() : new Promise((res) => { img.onload = res; img.onerror = res; })
    )));
  }

  const fullDoc = buildPrintableHtmlDocument(state.dataset, items, opts);
  const printableBlob = new Blob([fullDoc], { type: 'text/html;charset=utf-8' });
  const printableUrl = URL.createObjectURL(printableBlob);
  setTimeout(() => URL.revokeObjectURL(printableUrl), 300000);

  showExportStatus('Print dialog opened. If blocked by an embedded browser, open the printable view or click Download PDF.', [
    { label: 'Open printable view', url: printableUrl, newTab: true },
  ]);

  const cleanup = () => {
    printMount.innerHTML = '';
    window.removeEventListener('afterprint', cleanup);
    scheduleSupportPopupAfterExport();
  };
  window.addEventListener('afterprint', cleanup);

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      window.print();
    });
  });
});

document.getElementById('do-csv-btn').addEventListener('click', () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected for CSV export.');
    return;
  }
  const result = exportAsCsv(state.dataset, items, getExportOptions());
  showExportStatus(`CSV ready: ${result.filename} (${formatBytes(result.sizeBytes)})`, [
    { label: 'Save CSV', url: result.url, download: result.filename },
  ]);
  scheduleSupportPopupAfterExport();
});

document.getElementById('do-md-btn').addEventListener('click', () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected for Markdown export.');
    return;
  }
  const result = exportAsMarkdown(state.dataset, items, getExportOptions());
  showExportStatus(`Markdown ready: ${result.filename} (${formatBytes(result.sizeBytes)})`, [
    { label: 'Save Markdown', url: result.url, download: result.filename },
  ]);
  scheduleSupportPopupAfterExport();
});

document.getElementById('do-html-btn').addEventListener('click', () => {
  const items = getExportSelection();
  if (!items.length) {
    showExportStatus('No records selected for HTML export.');
    return;
  }
  const result = exportAsStandaloneHtml(state.dataset, items, getExportOptions());
  showExportStatus(`HTML ready: ${result.filename} (${formatBytes(result.sizeBytes)})`, [
    { label: 'Save HTML', url: result.url, download: result.filename },
    { label: 'Open in tab', url: result.url, newTab: true },
  ]);
  scheduleSupportPopupAfterExport();
});

// ================= SUPPORT POPUP =================
const SUPPORT_DISMISS_KEY = 'folio_support_dismissed_at';
const SUPPORT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;
const supportPopup = document.getElementById('support-popup');
const supportPopupTitle = document.getElementById('support-popup-title');
const supportPopupBody = document.getElementById('support-popup-body');
let supportDismissedThisSession = false;
let supportShownThisSession = false;
let supportExportTimer = null;

function isSupportInCooldown() {
  try {
    const raw = localStorage.getItem(SUPPORT_DISMISS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && (Date.now() - ts) < SUPPORT_COOLDOWN_MS;
  } catch {
    return false;
  }
}

function recordSupportDismissal() {
  supportDismissedThisSession = true;
  try {
    localStorage.setItem(SUPPORT_DISMISS_KEY, String(Date.now()));
  } catch {
    // Ignore storage restriction errors in private browsing
  }
}

function isSupportSectionVisible() {
  const sec = document.getElementById('support');
  if (!sec || !landingView || landingView.hidden) return false;
  const r = sec.getBoundingClientRect();
  return r.top < window.innerHeight - 40 && r.bottom > 40;
}

function openSupportPopup({ reason = 'manual', force = false } = {}) {
  if (!supportPopup) return;
  if (!force) {
    if (supportDismissedThisSession) return;
    if (reason === 'landing' && (supportShownThisSession || isSupportInCooldown() || !landingView || landingView.hidden || isSupportSectionVisible())) return;
    if (reason === 'export' && isSupportInCooldown()) return;
  }

  supportPopup.dataset.reason = reason;

  if (reason === 'export') {
    supportPopupTitle.textContent = 'Record exported cleanly.';
    supportPopupBody.textContent = 'Folio stays free, offline, and watermark-free. If it saved you time today, consider buying Aditya a coffee.';
  } else if (reason === 'landing') {
    supportPopupTitle.textContent = 'Keep Folio free and offline';
    supportPopupBody.textContent = 'Built by one developer with no paywalls or uploads. If Folio helps you out, you can buy Aditya a coffee.';
  } else {
    supportPopupTitle.textContent = 'Support Folio';
    supportPopupBody.textContent = 'Folio has no accounts, file limits, or watermarks. Buy Aditya a coffee to support hosting and new parsers.';
  }

  const offlineHint = document.getElementById('support-popup-offline-hint');
  if (offlineHint) offlineHint.hidden = navigator.onLine;

  supportShownThisSession = true;
  supportPopup.hidden = false;
}

function closeSupportPopup(persist = true) {
  if (!supportPopup) return;
  supportPopup.hidden = true;
  if (persist) recordSupportDismissal();
}

function scheduleSupportPopupAfterExport() {
  if (supportDismissedThisSession) return;
  if (supportExportTimer) clearTimeout(supportExportTimer);
  supportExportTimer = setTimeout(() => {
    openSupportPopup({ reason: 'export' });
  }, 700);
}

document.getElementById('support-popup-close')?.addEventListener('click', () => closeSupportPopup(true));
document.getElementById('support-popup-dismiss')?.addEventListener('click', () => closeSupportPopup(true));
document.getElementById('support-popup-cta')?.addEventListener('click', () => closeSupportPopup(true));
document.getElementById('ws-support-btn')?.addEventListener('click', () => {
  closeMobileFilters();
  openSupportPopup({ reason: 'manual', force: true });
});

// Gentle landing-page popup after visitor explores the page (hides automatically when #support section is visible)
let landingPopTriggered = false;
function maybeTriggerLandingSupportPop() {
  if (landingPopTriggered || supportShownThisSession || supportDismissedThisSession || isSupportInCooldown()) return;
  if (!landingView || landingView.hidden || isSupportSectionVisible()) return;
  landingPopTriggered = true;
  openSupportPopup({ reason: 'landing' });
}

setTimeout(() => {
  maybeTriggerLandingSupportPop();
}, 10000);

window.addEventListener('scroll', () => {
  if (!landingView || landingView.hidden) return;
  if (supportPopup && !supportPopup.hidden && supportPopup.dataset.reason === 'landing' && isSupportSectionVisible()) {
    supportPopup.hidden = true;
    return;
  }
  if (landingPopTriggered) return;
  const scrolledRatio = window.scrollY / Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  if (scrolledRatio >= 0.35 && !isSupportSectionVisible()) {
    maybeTriggerLandingSupportPop();
  }
}, { passive: true });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (supportPopup && !supportPopup.hidden) closeSupportPopup(true);
    else if (!exportDrawer.hidden) closeExportDrawer();
    else if (wsSidebar?.classList.contains('is-open')) closeMobileFilters();
  }
});

// Init landing view & deep-link support (?sample= and ?intent= from SEO landing pages)
function applyInitialUrlParams() {
  const params = new URLSearchParams(window.location.search);
  const intentMap = {
    'whatsapp-to-pdf': 'whatsapp',
    'apple-health-to-pdf': 'health',
    'mbox-viewer': 'mbox',
    'chatgpt-to-markdown': 'ai',
  };
  const intent = params.get('intent');
  if (intent && intentMap[intent]) {
    const key = intentMap[intent];
    state.previewFormat = key;
    state.activeStory = key;
    renderHeroArtifact();
    renderStoryPanel();
    dropTray?.focus?.();
    return;
  }
  const sample = params.get('sample');
  if (sample && ['whatsapp', 'health', 'mbox', 'ai'].includes(sample)) {
    openSample(sample);
  }
}

renderHeroArtifact();
renderStoryPanel();
applyInitialUrlParams();
