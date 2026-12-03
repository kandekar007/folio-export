import { parseDroppedFile, formatBytes, formatIsoDate } from './parsers.js';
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
  filters: {
    search: '',
    sender: 'ALL',
    folder: 'ALL',
    threadId: 'ALL',
    dateFrom: '',
    dateTo: '',
    mediaOnly: false,
    bookmarksOnly: false,
    includeContext: false,
  },
  visibleLimit: 250,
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
      ? 'You are offline. Everything still works.'
      : 'Runs locally. Disconnect Wi-Fi to verify.';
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
    const [wa, mbox, ai] = await Promise.all([
      loadSampleDataset('whatsapp'),
      loadSampleDataset('mbox'),
      loadSampleDataset('ai'),
    ]);
    heroSamplesCache = { whatsapp: wa, mbox, ai };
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

  const bodyEl = document.getElementById('artifact-body');
  if (mode === 'raw') {
    bodyEl.innerHTML = `<pre class="artifact-raw-pre">${escapeHtml(story.rawSnippet)}</pre>`;
    return;
  }

  if (fmt === 'whatsapp') {
    const m0 = dataset.items[0];
    const m1 = dataset.items[1];
    const photoUrl = m0.attachments[0]?.url;
    bodyEl.innerHTML = `
      <div class="artifact-clean-doc">
        <div class="artifact-clean-date">${escapeHtml(m0.dateDisplay)}</div>
        <div class="artifact-msg">
          <div class="artifact-msg-head">
            <strong>${escapeHtml(m0.sender)}</strong>
            <span>${escapeHtml(m0.timeDisplay)}</span>
          </div>
          ${photoUrl ? `<div class="artifact-photo-card"><img src="${photoUrl}" alt="Boarding pass photo"></div>` : ''}
          <div class="artifact-msg-text">${escapeHtml(m0.bodyText)}</div>
        </div>
        <div class="artifact-msg">
          <div class="artifact-msg-head">
            <strong>${escapeHtml(m1.sender)}</strong>
            <span>${escapeHtml(m1.timeDisplay)}</span>
          </div>
          <div class="artifact-msg-text">${escapeHtml(m1.bodyText)}</div>
        </div>
      </div>`;
  } else if (fmt === 'mbox') {
    const email = dataset.items.find((e) => e.subject.includes('Equity')) || dataset.items[0];
    bodyEl.innerHTML = `
      <div class="artifact-clean-doc">
        <div class="artifact-label-row">
          ${email.labels.map((l) => `<span class="mini-label">${escapeHtml(l)}</span>`).join('')}
        </div>
        <div class="artifact-msg">
          <div class="artifact-msg-head">
            <strong>${escapeHtml(email.subject)}</strong>
            <span>${escapeHtml(email.dateDisplay)}</span>
          </div>
          <div class="artifact-msg-text" style="margin-bottom:8px;font-family:var(--font-sans);font-size:12.5px;color:var(--ink-secondary)">From ${escapeHtml(email.senderFull)}</div>
          <div class="artifact-msg-text">${escapeHtml(email.bodyText.slice(0, 320))}...</div>
        </div>
      </div>`;
  } else {
    const firstTurn = dataset.items[0];
    const secondTurn = dataset.items[1];
    bodyEl.innerHTML = `
      <div class="artifact-clean-doc">
        <div class="artifact-clean-date">${escapeHtml(firstTurn.threadTitle)}</div>
        <div class="artifact-msg">
          <div class="artifact-msg-head">
            <strong>${escapeHtml(firstTurn.sender)}</strong>
            <span>${escapeHtml(firstTurn.dateDisplay)}</span>
          </div>
          <div class="artifact-msg-text">${escapeHtml(firstTurn.bodyText)}</div>
        </div>
        <div class="artifact-msg">
          <div class="artifact-msg-head">
            <strong>${escapeHtml(secondTurn.sender)}</strong>
            <span>Active branch</span>
          </div>
          <div class="artifact-msg-text">${escapeHtml(secondTurn.bodyText.slice(0, 260))}...</div>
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

document.getElementById('artifact-open-btn').addEventListener('click', () => {
  openSample(state.previewFormat);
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

// ================= FILE DROP & PICKER =================
function showError(msg) {
  uploadError.textContent = msg;
  uploadError.hidden = false;
}

function clearError() {
  uploadError.hidden = true;
  uploadError.textContent = '';
}

async function handleFile(file) {
  if (!file) return;
  clearError();
  try {
    const dataset = await parseDroppedFile(file);
    openWorkspace(dataset);
  } catch (err) {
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
function resetFiltersForDataset(dataset) {
  state.filters = {
    search: '',
    sender: 'ALL',
    folder: 'ALL',
    threadId: dataset.type === 'ai' ? dataset.facets.threads[0]?.id || 'ALL' : 'ALL',
    dateFrom: dataset.facets.minDate ? formatIsoDate(dataset.facets.minDate) : '',
    dateTo: dataset.facets.maxDate ? formatIsoDate(dataset.facets.maxDate) : '',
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
  document.getElementById('filter-media-wrap').hidden = dataset.type === 'ai';
  document.getElementById('filter-context-wrap').hidden = dataset.type === 'mbox';
}

function openWorkspace(dataset) {
  state.dataset = dataset;
  resetFiltersForDataset(dataset);

  landingView.hidden = true;
  workspaceView.hidden = false;
  window.scrollTo({ top: 0, behavior: 'instant' });

  document.getElementById('ws-filename').textContent = dataset.meta.fileName;
  document.getElementById('ws-type-pill').textContent = dataset.typeLabel;
  document.getElementById('ws-sample-pill').hidden = !dataset.meta.isSample;
  document.getElementById('ws-count-meta').textContent =
    `${dataset.items.length} records (${formatBytes(dataset.meta.fileSize)})`;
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
    if (ds.type === 'whatsapp' && f.sender !== 'ALL' && item.sender !== f.sender) continue;
    if (ds.type === 'mbox' && f.folder !== 'ALL' && !(item.labels || []).includes(f.folder)) continue;
    if (ds.type === 'ai' && f.threadId !== 'ALL' && item.threadId !== f.threadId) continue;
    if (fromTs && item.timestamp < fromTs) continue;
    if (toTs && item.timestamp > toTs) continue;
    if (f.mediaOnly && (!item.attachments || item.attachments.length === 0)) continue;
    if (f.bookmarksOnly && !item.bookmarked) continue;

    if (terms.length > 0) {
      const hay = `${item.sender} ${item.subject || ''} ${item.threadTitle || ''} ${item.bodyText}`.toLowerCase();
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

  if (ds.type === 'whatsapp') {
    const buttons = [
      `<button type="button" class="facet-btn ${state.filters.sender === 'ALL' ? 'is-active' : ''}" data-facet-sender="ALL"><span class="facet-title">All participants</span><span class="facet-count">${ds.items.length}</span></button>`,
      ...ds.facets.senders.map((s) =>
        `<button type="button" class="facet-btn ${state.filters.sender === s.name ? 'is-active' : ''}" data-facet-sender="${escapeHtml(s.name)}"><span class="facet-title">${escapeHtml(s.name)}</span><span class="facet-count">${s.count}</span></button>`
      ),
    ];
    container.innerHTML = `<div class="rail-heading">Participants</div><div class="facet-list">${buttons.join('')}</div>`;
    container.querySelectorAll('[data-facet-sender]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.sender = btn.dataset.facetSender;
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

function renderMarkdownSimple(raw, query) {
  const parts = raw.split(/```(\w*)\n([\s\S]*?)```/g);
  let html = '';
  for (let i = 0; i < parts.length; i += 3) {
    const textPart = parts[i] || '';
    const formatted = highlightText(textPart, query)
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
    html += `<div class="item-body">${formatted}</div>`;
    if (i + 2 < parts.length) {
      const code = parts[i + 2];
      html += `<pre class="ai-code-block"><code>${escapeHtml(code.trim())}</code></pre>`;
    }
  }
  return html;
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

  if (ds.type === 'whatsapp') {
    let lastDate = '';
    const html = visibleItems.map((item) => {
      const divider = item.dateDisplay !== lastDate
        ? `<div class="date-divider">${escapeHtml(item.dateDisplay)}</div>`
        : '';
      lastDate = item.dateDisplay;
      const sideClass = item.sender === ds.facets.primarySender ? 'is-primary' : 'is-other';
      const attachHtml = item.attachments.length
        ? `<div class="item-attachments">${item.attachments.map((att) =>
            att.url && att.mime.startsWith('image/')
              ? `<figure class="inline-photo"><img src="${att.url}" alt="${escapeHtml(att.name)}"><figcaption>${escapeHtml(att.name)}</figcaption></figure>`
              : `<span class="att-file-chip">${escapeHtml(att.name)}</span>`
          ).join('')}</div>`
        : '';

      return `
        ${divider}
        <div class="wa-row ${sideClass}" id="record-${escapeHtml(item.id)}">
          <div class="wa-bubble ${item.bookmarked ? 'is-bookmarked' : ''}">
            <div class="item-head">
              <span class="item-sender">${escapeHtml(item.sender)}</span>
              <span class="item-head-right">
                <span>${escapeHtml(item.timeDisplay)}</span>
                <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
              </span>
            </div>
            ${item.bodyText ? `<div class="item-body">${highlightText(item.bodyText, q)}</div>` : ''}
            ${attachHtml}
          </div>
        </div>`;
    }).join('');
    streamEl.innerHTML = html + loadMoreHtml;
  } else if (ds.type === 'mbox') {
    streamEl.innerHTML = visibleItems.map((item) => `
      <article class="email-card ${item.bookmarked ? 'is-bookmarked' : ''}" id="record-${escapeHtml(item.id)}">
        <div class="email-head">
          <div class="email-subject-row">
            <h3 class="email-subject">${highlightText(item.subject, q)}</h3>
            <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
          </div>
          <div class="email-meta">
            <span>From: ${highlightText(item.senderFull || item.sender, q)}</span>
            <span>${escapeHtml(item.dateDisplay)} at ${escapeHtml(item.timeDisplay)}</span>
          </div>
          <div class="email-labels">
            ${(item.labels || []).map((l) => `<span class="mini-label">${escapeHtml(l)}</span>`).join('')}
          </div>
        </div>
        <div class="email-body">${highlightText(item.bodyText, q)}</div>
        ${item.attachments.length ? `<div style="padding:0 16px 14px">${item.attachments.map((a) => `<span class="att-file-chip">Attachment: ${escapeHtml(a.name)}</span>`).join(' ')}</div>` : ''}
      </article>
    `).join('') + loadMoreHtml;
  } else {
    let lastThread = '';
    streamEl.innerHTML = visibleItems.map((item) => {
      const threadHeader = item.threadTitle !== lastThread
        ? `<div class="ai-thread-header"><h2>${highlightText(item.threadTitle, q)}</h2><span>${escapeHtml(item.dateDisplay)}</span></div>`
        : '';
      lastThread = item.threadTitle;
      const isUser = item.sender === 'You';
      return `
        ${threadHeader}
        <article class="ai-turn ${isUser ? 'is-user' : ''} ${item.bookmarked ? 'is-bookmarked' : ''}" id="record-${escapeHtml(item.id)}">
          <div class="item-head">
            <span class="item-sender">${escapeHtml(item.sender)}</span>
            <span class="item-head-right">
              <span>${escapeHtml(item.dateDisplay)} ${escapeHtml(item.timeDisplay)}</span>
              <button type="button" class="bookmark-btn ${item.bookmarked ? 'is-active' : ''}" data-toggle-bookmark="${escapeHtml(item.id)}">${item.bookmarked ? 'Bookmarked' : 'Bookmark'}</button>
            </span>
          </div>
          ${renderMarkdownSimple(item.bodyText, q)}
        </article>`;
    }).join('') + loadMoreHtml;
  }

  document.getElementById('stream-load-more-btn')?.addEventListener('click', () => {
    state.visibleLimit += 250;
    renderStream(items);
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
  if (state.filters.mediaOnly) activeCount += 1;
  if (state.filters.bookmarksOnly) activeCount += 1;
  if (state.filters.includeContext) activeCount += 1;
  if (ds.items.length) {
    const minDate = formatIsoDate(ds.items[0].timestamp);
    const maxDate = formatIsoDate(ds.items[ds.items.length - 1].timestamp);
    if (state.filters.dateFrom && state.filters.dateFrom !== minDate) activeCount += 1;
    if (state.filters.dateTo && state.filters.dateTo !== maxDate) activeCount += 1;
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
  renderStream(filtered);
  updateMobileFilterIndicators();
}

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
  renderWorkspace();
});

document.getElementById('filter-date-to').addEventListener('change', (e) => {
  state.filters.dateTo = e.target.value;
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
  return {
    title: document.getElementById('export-doc-title').value.trim() || state.dataset.meta.fileName,
    includeImages: document.getElementById('opt-include-images').checked,
    batesNumbers: document.getElementById('opt-bates-numbers').checked,
    includeStamp: document.getElementById('opt-sha-stamp').checked,
  };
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

  document.getElementById('export-filtered-count').textContent = String(filtered.length);
  document.getElementById('export-bookmarked-count').textContent = String(bookmarked.length);
  document.getElementById('export-all-count').textContent = String(state.dataset.items.length);
  document.getElementById('export-doc-title').value = state.dataset.meta.fileName.replace(/\.(zip|txt|mbox|json)$/i, '');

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

document.querySelectorAll('input[name="export-scope"], #opt-include-images, #opt-bates-numbers, #opt-sha-stamp').forEach((el) => {
  el.addEventListener('change', () => {
    clearExportStatus();
    renderExportPreview();
  });
});
document.getElementById('export-doc-title').addEventListener('input', renderExportPreview);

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

// Init landing view
renderHeroArtifact();
renderStoryPanel();
