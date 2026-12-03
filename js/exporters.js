import { formatDateKey } from './parsers.js';
import { generateArchivalPdfBytes } from './pdf.js';

const activeDownloadUrls = new Set();

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isPrimaryHighlightSender(sender, allSenders) {
  const s = String(sender || '').trim().toLowerCase();
  if (s === 'you' || s === 'me' || s === 'user') return true;
  if (Array.isArray(allSenders) && allSenders.length === 2) {
    const hasExplicitSelf = allSenders.some((n) => ['you', 'me', 'user'].includes(String(n).trim().toLowerCase()));
    if (!hasExplicitSelf) return String(sender || '') === allSenders[1];
  }
  return false;
}

function formatRichBodyHtml(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  if (/^<[^>]+omitted>$/i.test(text)) {
    const label = text.replace(/^<|>$/g, '');
    return `<span class="doc-omitted-chip">${escapeHtml(label)}</span>`;
  }
  const urlRe = /(https?:\/\/[^\s<>"']+)/g;
  const parts = text.split(urlRe);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) {
      const safeUrl = escapeHtml(part);
      return `<a class="doc-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`;
    }
    return escapeHtml(part).replace(/\n/g, '<br>');
  }).join('');
}

export function triggerDownload(filename, content, mimeType) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  activeDownloadUrls.add(url);

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  // Keep blob URL alive for 5 minutes so Safari/WebKit and manual retry links always work
  setTimeout(() => {
    if (activeDownloadUrls.has(url)) {
      URL.revokeObjectURL(url);
      activeDownloadUrls.delete(url);
    }
  }, 300000);

  return { filename, url, sizeBytes: blob.size, mimeType };
}

export function buildPdfFile(dataset, items, options = {}) {
  const bytes = generateArchivalPdfBytes(dataset, items, options);
  const base = sanitizeFileBase(stripExt(options.title || dataset.meta.fileName));
  const filename = `${base}.pdf`;
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const file = typeof File === 'function'
    ? new File([blob], filename, { type: 'application/pdf' })
    : blob;
  return { filename, blob, file, bytes };
}

export function canSharePdfFiles() {
  try {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function' || typeof File !== 'function') {
      return false;
    }
    const probe = new File(['%PDF-1.4\n'], 'folio-test.pdf', { type: 'application/pdf' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function exportAsPdf(dataset, items, options = {}) {
  const { filename, blob } = buildPdfFile(dataset, items, options);
  return triggerDownload(filename, blob, 'application/pdf');
}

export function exportAsCsv(dataset, items, options = {}) {
  const headers = dataset.type === 'mbox'
    ? ['Record', 'Date', 'Time', 'From', 'To', 'Subject', 'Labels', 'Body', 'Attachments']
    : dataset.type === 'ai'
      ? ['Record', 'Thread', 'Date', 'Time', 'Speaker', 'Message']
      : ['Record', 'Date', 'Time', 'Sender', 'Message', 'Attachments'];

  const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const rows = [headers.map(csvCell).join(',')];

  items.forEach((item, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const att = (item.attachments || []).map((a) => a.name).join('; ');
    if (dataset.type === 'mbox') {
      rows.push([
        num, item.dateDisplay, item.timeDisplay, item.senderFull || item.sender,
        item.recipient || '', item.subject || '', (item.labels || []).join('; '),
        item.bodyText, att,
      ].map(csvCell).join(','));
    } else if (dataset.type === 'ai') {
      rows.push([
        num, item.threadTitle || '', item.dateDisplay, item.timeDisplay,
        item.sender, item.bodyText,
      ].map(csvCell).join(','));
    } else {
      rows.push([
        num, item.dateDisplay, item.timeDisplay, item.sender, item.bodyText, att,
      ].map(csvCell).join(','));
    }
  });

  const base = sanitizeFileBase(stripExt(options.title || dataset.meta.fileName));
  return triggerDownload(`${base}-export.csv`, rows.join('\n'), 'text/csv;charset=utf-8');
}

export function exportAsMarkdown(dataset, items, options = {}) {
  const docTitle = options.title || dataset.meta.fileName;
  const lines = [
    `# ${docTitle}`,
    '',
    `- Source file: ${dataset.meta.fileName}`,
    `- Source type: ${dataset.typeLabel}`,
    `- Records included: ${items.length}`,
    `- Source SHA-256: \`${dataset.meta.sha256}\``,
    `- Exported locally: ${new Date().toISOString()}`,
    '',
    '---',
    '',
  ];

  let lastThread = null;
  items.forEach((item, idx) => {
    const bates = options.batesNumbers ? `[#${String(idx + 1).padStart(4, '0')}] ` : '';
    if (dataset.type === 'ai' && item.threadTitle !== lastThread) {
      lines.push(`## ${item.threadTitle}`, '');
      lastThread = item.threadTitle;
    }
    if (dataset.type === 'mbox') {
      lines.push(
        `### ${bates}${item.subject}`,
        `**From:** ${item.senderFull || item.sender}  `,
        `**Date:** ${item.dateDisplay} ${item.timeDisplay}  `,
        `**Labels:** ${(item.labels || []).join(', ')}`,
        '',
        item.bodyText,
        '',
        '---',
        ''
      );
    } else {
      lines.push(`**${bates}${item.sender}** (${item.dateDisplay} ${item.timeDisplay})`, '', item.bodyText, '');
      if (item.attachments?.length) {
        lines.push(`*Attachments: ${item.attachments.map((a) => a.name).join(', ')}*`, '');
      }
    }
  });

  const base = sanitizeFileBase(stripExt(options.title || dataset.meta.fileName));
  return triggerDownload(`${base}-export.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
}

export function buildArchivalDocumentHtml(dataset, items, options = {}) {
  const { includeImages = true, batesNumbers = true, includeStamp = true, title = dataset.meta.fileName } = options;
  const exportedOn = new Date().toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  let lastGroup = '';
  let lastTimestamp = null;
  const uniqueSenders = [...new Set(items.map((i) => i.sender).filter(Boolean))];

  const bodyHtml = items.map((item, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    let divider = '';

    if (dataset.type === 'whatsapp' && item.dateDisplay !== lastGroup) {
      lastGroup = item.dateDisplay;
      lastTimestamp = null;
      divider = `<div class="doc-date-divider"><span>${escapeHtml(item.dateDisplay)}</span></div>`;
    } else if (dataset.type === 'ai' && item.threadTitle !== lastGroup) {
      lastGroup = item.threadTitle;
      divider = `<h2 class="doc-thread-heading">${escapeHtml(item.threadTitle)}</h2>`;
    } else if (
      dataset.type === 'whatsapp' &&
      lastTimestamp &&
      item.timestamp &&
      (item.timestamp - lastTimestamp) > 30 * 60 * 1000
    ) {
      divider = '<div class="doc-gap-divider" aria-hidden="true"></div>';
    }
    lastTimestamp = item.timestamp || lastTimestamp;

    const batesHtml = batesNumbers ? `<span class="doc-bates">ITEM ${num}</span>` : '';
    const attachHtml = includeImages && item.attachments?.length
      ? `<div class="doc-attachments">${item.attachments.map((att) =>
          att.url && att.mime.startsWith('image/')
            ? `<figure class="doc-fig"><img src="${att.url}" alt="${escapeHtml(att.name)}"><figcaption>${escapeHtml(att.name)}</figcaption></figure>`
            : `<div class="doc-att-chip">Attachment: ${escapeHtml(att.name)}</div>`
        ).join('')}</div>`
      : (item.attachments?.length
          ? `<div class="doc-att-chip">Attachments omitted (${item.attachments.map((a) => escapeHtml(a.name)).join(', ')})</div>`
          : '');

    if (dataset.type === 'mbox') {
      return `
        <article class="doc-entry doc-entry-email">
          <div class="doc-entry-head">
            <div class="doc-email-meta">
              <div class="doc-email-subject">${escapeHtml(item.subject)}</div>
              <div class="doc-meta-line">From: ${escapeHtml(item.senderFull || item.sender)}</div>
              <div class="doc-meta-line">Date: ${escapeHtml(item.dateDisplay)} at ${escapeHtml(item.timeDisplay)}</div>
            </div>
            <div class="doc-head-right">${batesHtml}</div>
          </div>
          <div class="doc-body">${formatRichBodyHtml(item.bodyText)}</div>
          ${attachHtml}
        </article>`;
    }

    const self = isPrimaryHighlightSender(item.sender, uniqueSenders);
    const entryClass = self ? 'doc-entry doc-entry-self' : 'doc-entry doc-entry-other';
    const timeLabel = dataset.type === 'whatsapp'
      ? item.timeDisplay
      : `${item.dateDisplay} ${item.timeDisplay}`;

    return `
      ${divider}
      <article class="${entryClass}">
        <div class="doc-entry-head">
          <span class="doc-sender">${escapeHtml(item.sender)}</span>
          <span class="doc-head-right">
            <span class="doc-time">${escapeHtml(timeLabel)}</span>
            ${batesHtml}
          </span>
        </div>
        ${item.bodyText ? `<div class="doc-body">${formatRichBodyHtml(item.bodyText)}</div>` : ''}
        ${attachHtml}
      </article>`;
  }).join('\n');

  const stampHtml = includeStamp ? `
    <footer class="doc-stamp">
      <div class="doc-stamp-title">Archival Verification Stamp</div>
      <div>Source file: <code>${escapeHtml(dataset.meta.fileName)}</code></div>
      <div>Source SHA-256: <code>${escapeHtml(dataset.meta.sha256)}</code></div>
      <div>Records exported: ${items.length} of ${dataset.items.length} &middot; Generated locally in browser on ${escapeHtml(exportedOn)}</div>
    </footer>` : '';

  const rangeText = items.length
    ? `${formatDateKey(items[0].timestamp)} to ${formatDateKey(items[items.length - 1].timestamp)}`
    : '';

  return `
    <div class="archival-sheet">
      <header class="doc-header">
        <div class="doc-header-main">
          <h1 class="doc-title">${escapeHtml(title)}</h1>
          <div class="doc-subtitle">${escapeHtml(dataset.typeLabel)} &middot; ${items.length} records</div>
        </div>
        ${rangeText ? `<div class="doc-range">${escapeHtml(rangeText)}</div>` : ''}
      </header>
      <div class="doc-records">${bodyHtml}</div>
      ${stampHtml}
    </div>`;
}

export function buildPrintableHtmlDocument(dataset, items, options = {}) {
  const inner = buildArchivalDocumentHtml(dataset, items, options);
  const docTitle = options?.title || dataset.meta.fileName;
  const safeFooterTitle = escapeHtml(docTitle).replace(/"/g, '\\"');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(docTitle)} - Folio Export</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  @page {
    size: A4;
    margin: 20mm 18mm 22mm 18mm;
    @bottom-left {
      content: "Folio Local Archival Record  |  ${safeFooterTitle}";
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 8pt;
      color: #526272;
    }
    @bottom-right {
      content: "Page " counter(page) " of " counter(pages);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      font-size: 8pt;
      color: #526272;
    }
  }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    color: #16212C;
    background: #F5F7F8;
    margin: 0;
    padding: 32px 20px;
    line-height: 1.55;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .archival-sheet {
    max-width: 740px;
    margin: 0 auto;
    background: #FFFFFF;
    border: 1px solid #D0DAE2;
    padding: 40px 44px;
  }
  .doc-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    border-bottom: 2px solid #16212C;
    padding-bottom: 14px;
    margin-bottom: 22px;
    gap: 20px;
  }
  .doc-header-main { min-width: 0; }
  .doc-title {
    margin: 0 0 4px;
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 21px;
    line-height: 1.25;
    color: #16212C;
  }
  .doc-subtitle, .doc-range, .doc-meta-line {
    font-size: 11.5px;
    color: #526272;
  }
  .doc-range {
    white-space: nowrap;
    flex-shrink: 0;
    font-weight: 500;
  }
  .doc-date-divider {
    display: flex;
    align-items: center;
    gap: 10px;
    margin: 22px 0 11px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .doc-date-divider span {
    font-size: 11px;
    font-weight: 600;
    color: #3E5060;
    background: #EEF3F7;
    border: 1px solid #D4DFE8;
    border-radius: 3px;
    padding: 2px 9px;
    white-space: nowrap;
  }
  .doc-date-divider::after {
    content: "";
    flex: 1;
    height: 1px;
    background: #DCE4EC;
  }
  .doc-gap-divider {
    height: 1px;
    margin: 12px 22%;
    background: #E4EBF0;
  }
  .doc-thread-heading {
    font-family: Georgia, 'Times New Roman', serif;
    font-size: 16px;
    border-bottom: 1px solid #D0DAE2;
    padding-bottom: 6px;
    margin: 24px 0 12px;
    page-break-after: avoid;
    break-after: avoid;
  }
  .doc-entry {
    margin-bottom: 8px;
    padding: 9px 14px;
    border: 1px solid #DCE4EC;
    border-left: 3px solid #6B8196;
    border-radius: 3px;
    background: #F8FAFB;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .doc-entry-self {
    background: #F2F6FC;
    border-color: #D3E0F2;
    border-left-color: #1A56DB;
  }
  .doc-entry-email {
    background: #FFFFFF;
    border-color: #D0DAE2;
    border-left-color: #16212C;
    padding: 12px 15px;
    margin-bottom: 12px;
  }
  .doc-entry-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 14px;
    margin-bottom: 4px;
    font-size: 12px;
  }
  .doc-email-meta { min-width: 0; }
  .doc-email-subject {
    font-size: 13.5px;
    font-weight: 600;
    color: #16212C;
    margin-bottom: 2px;
  }
  .doc-sender {
    font-weight: 600;
    color: #16212C;
  }
  .doc-entry-self .doc-sender {
    color: #1648B8;
  }
  .doc-head-right {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .doc-time {
    font-size: 11px;
    color: #5A6B7C;
    font-variant-numeric: tabular-nums;
  }
  .doc-bates {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 9.5px;
    color: #1B6B4A;
    background: #FFFFFF;
    border: 1px solid #C8DDD3;
    border-radius: 2px;
    padding: 1px 5px;
  }
  .doc-body {
    font-size: 13px;
    line-height: 1.52;
    color: #1E2B37;
    overflow-wrap: anywhere;
    word-break: break-word;
  }
  .doc-link {
    color: #1A56DB;
    text-decoration: underline;
    text-underline-offset: 2px;
    overflow-wrap: anywhere;
    word-break: break-all;
  }
  .doc-omitted-chip {
    display: inline-block;
    font-size: 11px;
    font-style: italic;
    color: #5A6B7C;
    background: #EDF2F6;
    border: 1px solid #D6E0E8;
    border-radius: 3px;
    padding: 1px 7px;
  }
  .doc-fig { margin: 10px 0 0; }
  .doc-fig img { max-width: 100%; max-height: 260px; border: 1px solid #D0DAE2; display: block; border-radius: 2px; }
  .doc-fig figcaption { font-family: ui-monospace, monospace; font-size: 10.5px; color: #526272; margin-top: 4px; }
  .doc-att-chip {
    font-family: ui-monospace, monospace;
    font-size: 10.5px;
    color: #465768;
    background: #FFFFFF;
    padding: 3px 8px;
    border: 1px solid #D0DAE2;
    border-radius: 2px;
    display: inline-block;
    margin-top: 6px;
  }
  .doc-stamp {
    margin-top: 26px;
    padding: 13px 16px;
    border: 1px solid #CBD6E0;
    border-top: 2px solid #16212C;
    background: #F7F9FB;
    border-radius: 2px;
    font-size: 10.5px;
    color: #465768;
    line-height: 1.65;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .doc-stamp-title {
    font-weight: 600;
    color: #16212C;
    margin-bottom: 3px;
  }
  .doc-stamp code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #1B6B4A;
    word-break: break-all;
  }
  @media print {
    body { background: #FFFFFF; padding: 0; }
    .archival-sheet { border: none; padding: 0; max-width: none; margin: 0; }
  }
</style>
</head>
<body>${inner}</body>
</html>`;
}

export function exportAsStandaloneHtml(dataset, items, options = {}) {
  const fullHtml = buildPrintableHtmlDocument(dataset, items, options);
  const base = sanitizeFileBase(stripExt(options.title || dataset.meta.fileName));
  return triggerDownload(`${base}-record.html`, fullHtml, 'text/html;charset=utf-8');
}

function stripExt(name) {
  return String(name || 'archive').replace(/\.[^.]+$/, '');
}

function sanitizeFileBase(name) {
  const clean = String(name || 'folio-record')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return clean || 'folio-record';
}

