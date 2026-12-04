import { formatDateKey } from './parsers.js';
import {
  generateArchivalPdfBytes,
  applyRedactions,
  applyRedactionsWithStats,
  formatRedactionSummaryText,
  normalizePatientHeader,
  isChatDatasetType,
} from './pdf.js';
import { computeHealthSummary } from './apple-health.js';

export { applyRedactions };

const activeDownloadUrls = new Set();
const REDACTION_TOKEN_SPLIT_RE = /(\[REDACTED(?: (?:PHONE|EMAIL))?\]|\[MESSAGE REDACTED\])/g;
const REDACTION_TOKEN_EXACT_RE = /^\[(?:MESSAGE REDACTED|REDACTED(?: (?:PHONE|EMAIL))?)\]$/;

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

function formatTextSegmentWithRedactionsHtml(text) {
  const tokens = String(text || '').split(REDACTION_TOKEN_SPLIT_RE);
  return tokens.map((tok, idx) => {
    if (idx % 2 === 1 && REDACTION_TOKEN_EXACT_RE.test(tok)) {
      return `<span class="doc-redacted-token">${escapeHtml(tok)}</span>`;
    }
    return escapeHtml(tok).replace(/\n/g, '<br>');
  }).join('');
}

function formatRichBodyHtml(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return '';
  if (/^<[^>]+omitted>$/i.test(text)) {
    const label = text.replace(/^<|>$/g, '');
    return `<span class="doc-omitted-chip">${escapeHtml(label)}</span>`;
  }
  const urlRe = /(https?:\/\/[^\s<>"'\[\]]+)/g;
  const parts = text.split(urlRe);
  return parts.map((part, idx) => {
    if (idx % 2 === 1 && !part.includes('[REDACTED')) {
      const safeUrl = escapeHtml(part);
      return `<a class="doc-link" href="${safeUrl}" target="_blank" rel="noopener noreferrer">${safeUrl}</a>`;
    }
    return formatTextSegmentWithRedactionsHtml(part);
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
  const base = sanitizeFileBase(stripExt(options.title || dataset.meta?.fileName || 'archive'));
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

export function buildCsvContent(dataset, rawItems, options = {}) {
  const { items } = applyRedactionsWithStats(rawItems, options);
  const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
  const base = sanitizeFileBase(stripExt(options.title || dataset.meta?.fileName || 'archive'));

  if (dataset.type === 'apple_health') {
    const hasDailyItems = items.some((i) => i.category === 'vitals');
    const summary = computeHealthSummary(dataset, items);

    if (hasDailyItems && summary.dailySlice.length > 0) {
      const headers = [
        'Date', 'RestingHR_bpm', 'HR_Avg_bpm', 'HR_Min_bpm', 'HR_Max_bpm',
        'HRV_ms', 'BP_Systolic_mmHg', 'BP_Diastolic_mmHg', 'SpO2_pct',
        'RespRate_bpm', 'Sleep_hrs', 'Steps', 'Active_kcal', 'Exercise_min',
        'Weight', 'Weight_Unit', 'Workouts',
      ];
      const rows = [headers.map(csvCell).join(',')];
      for (const d of summary.dailySlice) {
        rows.push([
          d.dateKey,
          d.restingHr ?? '',
          d.hrAvg ?? '',
          d.hrMin ?? '',
          d.hrMax ?? '',
          d.hrv ?? '',
          d.bpSys ?? '',
          d.bpDia ?? '',
          d.spo2 ?? '',
          d.respRate ?? '',
          d.sleepHours ?? '',
          d.steps ?? '',
          d.activeKcal ?? '',
          d.exerciseMin ?? '',
          d.weight ?? '',
          d.weight != null ? d.weightUnit : '',
          d.workoutCount || 0,
        ].map(csvCell).join(','));
      }
      return { filename: `${base}-daily-vitals.csv`, content: rows.join('\n') };
    }

    const headers = ['Record', 'Category', 'Date', 'Time', 'Title', 'Source', 'Details'];
    const rows = [headers.map(csvCell).join(',')];
    items.forEach((item, idx) => {
      rows.push([
        String(idx + 1).padStart(4, '0'),
        item.categoryLabel || item.category || '',
        item.dateDisplay || (item.timestamp ? formatDateKey(item.timestamp) : ''),
        item.timeDisplay || '',
        item.sender || '',
        item.sourceName || '',
        item.bodyText ?? item.body ?? '',
      ].map(csvCell).join(','));
    });
    return { filename: `${base}-records.csv`, content: rows.join('\n') };
  }

  const headers = dataset.type === 'mbox'
    ? ['Record', 'Date', 'Time', 'From', 'To', 'Subject', 'Labels', 'Body', 'Attachments']
    : dataset.type === 'ai'
      ? ['Record', 'Thread', 'Date', 'Time', 'Speaker', 'Message']
      : ['Record', 'Date', 'Time', 'Sender', 'Message', 'Attachments'];

  const rows = [headers.map(csvCell).join(',')];

  items.forEach((item, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const att = item._redacted ? '' : (item.attachments || []).map((a) => a.name).join('; ');
    const itemDate = item.dateDisplay || (item.timestamp ? formatDateKey(item.timestamp) : '');
    const itemTime = item.timeDisplay || '';
    const itemBody = item.bodyText ?? item.body ?? '';
    if (dataset.type === 'mbox') {
      rows.push([
        num, itemDate, itemTime, item.senderFull || item.sender || '',
        item.recipient || '', item.subject || '', (item.labels || []).join('; '),
        itemBody, att,
      ].map(csvCell).join(','));
    } else if (dataset.type === 'ai') {
      rows.push([
        num, item.threadTitle || '', itemDate, itemTime,
        item.sender || '', itemBody,
      ].map(csvCell).join(','));
    } else {
      rows.push([
        num, itemDate, itemTime, item.sender || '', itemBody, att,
      ].map(csvCell).join(','));
    }
  });

  return { filename: `${base}-export.csv`, content: rows.join('\n') };
}

export function exportAsCsv(dataset, items, options = {}) {
  const { filename, content } = buildCsvContent(dataset, items, options);
  return triggerDownload(filename, content, 'text/csv;charset=utf-8');
}

export function buildMarkdownContent(dataset, rawItems, options = {}) {
  const { items, stats: redactionStats } = applyRedactionsWithStats(rawItems, options);
  const sourceFileName = dataset.meta?.fileName || 'archive';
  const sourceSha256 = dataset.meta?.sha256 || 'N/A';
  const docTitle = options.title || sourceFileName;
  const base = sanitizeFileBase(stripExt(docTitle));

  if (dataset.type === 'apple_health') {
    const summary = computeHealthSummary(dataset, items);
    const patientHeader = normalizePatientHeader(options.patientHeader);
    const lines = [
      `# ${docTitle}`,
      '',
      `- Source file: ${sourceFileName}`,
      `- Date range: ${summary.startDate || 'N/A'} to ${summary.endDate || 'N/A'} (${summary.daysCount} active days)`,
      `- Entries included: ${items.length}`,
      `- Exported locally: ${new Date().toISOString()}`,
    ];
    if (redactionStats.hasRedactions) {
      lines.push(`- Redactions applied: ${formatRedactionSummaryText(redactionStats)}`);
    }
    lines.push('');

    if (patientHeader) {
      lines.push('## Patient information', '');
      if (patientHeader.fullName) lines.push(`- **Name:** ${patientHeader.fullName}`);
      if (patientHeader.dob) lines.push(`- **DOB / Age:** ${patientHeader.dob}`);
      if (patientHeader.clinician) lines.push(`- **Prepared for:** ${patientHeader.clinician}`);
      if (patientHeader.medications) lines.push(`- **Current medications:** ${patientHeader.medications}`);
      if (patientHeader.notes) lines.push(`- **Visit notes:** ${patientHeader.notes}`);
      lines.push('');
    }

    if (options.includeHealthProfile && dataset.profile) {
      const p = dataset.profile;
      const parts = [];
      if (p.age != null) parts.push(`Age ${p.age} (DOB ${p.dob})`);
      if (p.sex) parts.push(p.sex);
      if (p.bloodType) parts.push(`Blood Type ${p.bloodType}`);
      if (parts.length) {
        lines.push(`**Patient Profile:** ${parts.join(' | ')}`, '');
      }
    }

    lines.push(
      '## Clinical Summary',
      '',
      '| Metric | Value |',
      '| --- | --- |',
      `| Resting Heart Rate | ${summary.restingHrAvg != null ? `${summary.restingHrAvg} bpm (${summary.restingHrMin}-${summary.restingHrMax})` : 'No data'} |`,
      `| Heart Rate Range | ${summary.hrAvg != null ? `${summary.hrMin}-${summary.hrMax} bpm (avg ${summary.hrAvg})` : 'No data'} |`,
      `| HRV (SDNN) | ${summary.hrvAvg != null ? `${summary.hrvAvg} ms avg` : 'No data'} |`,
      `| Blood Pressure | ${summary.bpAvgSys != null ? `${summary.bpAvgSys}/${summary.bpAvgDia} mmHg avg (peak ${summary.bpPeakSys}/${summary.bpPeakDia}, ${summary.bpCount} readings)` : 'No data'} |`,
      `| Blood Oxygen (SpO2) | ${summary.spo2Avg != null ? `${summary.spo2Avg}% avg` : 'No data'} |`,
      `| Sleep | ${summary.sleepAvg != null ? `${summary.sleepAvg} hrs/night avg` : 'No data'} |`,
      `| Daily Steps | ${summary.stepsAvg != null ? `${summary.stepsAvg.toLocaleString('en-US')}/day avg` : 'No data'} |`,
      `| Latest Weight | ${summary.latestWeight != null ? `${summary.latestWeight} ${summary.weightUnit}` : 'No data'} |`,
      `| Workouts | ${summary.workoutsCount} sessions (${summary.workoutsTotalMin} min) |`,
      `| Apple Watch ECGs | ${summary.ecgCount} recorded (${summary.ecgAbnormalCount} flagged) |`,
      ''
    );

    const notableBp = items.filter((i) => i.category === 'bp');
    if (notableBp.length) {
      lines.push('## Blood Pressure Log', '');
      notableBp.forEach((b) => {
        lines.push(`- **${b.dateDisplay} ${b.timeDisplay}**: ${b.bodyText ?? b.body ?? ''}`);
      });
      lines.push('');
    }

    const ecgs = items.filter((i) => i.category === 'ecg');
    if (ecgs.length) {
      lines.push('## Apple Watch ECG Recordings', '');
      ecgs.forEach((e) => {
        lines.push(`- **${e.dateDisplay} ${e.timeDisplay}**: ${e.bodyText ?? e.body ?? ''}`);
      });
      lines.push('');
    }

    const workouts = items.filter((i) => i.category === 'workouts');
    if (workouts.length) {
      lines.push('## Workouts', '');
      workouts.forEach((w) => {
        lines.push(`- **${w.dateDisplay} ${w.timeDisplay}** (${w.sender}): ${w.bodyText ?? w.body ?? ''}`);
      });
      lines.push('');
    }

    if (summary.dailySlice.length && items.some((i) => i.category === 'vitals')) {
      lines.push(
        '## Daily Vitals Table',
        '',
        '| Date | RHR | HR Avg | HRV | SpO2 | Sleep | Steps | Weight |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |'
      );
      summary.dailySlice.forEach((d) => {
        lines.push(
          `| ${d.dateKey} | ${d.restingHr ?? '-'} | ${d.hrAvg ?? '-'} | ${d.hrv ?? '-'} | ${d.spo2 != null ? `${d.spo2}%` : '-'} | ${d.sleepHours != null ? `${d.sleepHours}h` : '-'} | ${d.steps != null ? d.steps.toLocaleString('en-US') : '-'} | ${d.weight != null ? `${d.weight}${d.weightUnit}` : '-'} |`
        );
      });
      lines.push('');
    }

    return { filename: `${base}-health-summary.md`, content: lines.join('\n') };
  }

  const lines = [
    `# ${docTitle}`,
    '',
    `- Source file: ${sourceFileName}`,
    `- Source type: ${dataset.typeLabel || dataset.type || 'Archive'}`,
    `- Records included: ${items.length}`,
    `- Source SHA-256: \`${sourceSha256}\``,
  ];
  if (redactionStats.hasRedactions) {
    lines.push(`- Redactions applied: ${formatRedactionSummaryText(redactionStats)} (original source SHA-256 preserved)`);
  }
  lines.push(
    `- Exported locally: ${new Date().toISOString()}`,
    '',
    '---',
    ''
  );

  let lastThread = null;
  items.forEach((item, idx) => {
    const bates = options.batesNumbers ? `[#${String(idx + 1).padStart(4, '0')}] ` : '';
    const itemDate = item.dateDisplay || (item.timestamp ? formatDateKey(item.timestamp) : '');
    const itemTime = item.timeDisplay || '';
    const itemBody = item.bodyText ?? item.body ?? '';
    const timestampPart = [itemDate, itemTime].filter(Boolean).join(' ');

    if (dataset.type === 'ai' && item.threadTitle !== lastThread) {
      lines.push(`## ${item.threadTitle || 'Conversation'}`, '');
      lastThread = item.threadTitle;
    }
    if (dataset.type === 'mbox') {
      lines.push(
        `### ${bates}${item.subject || '(no subject)'}`,
        `**From:** ${item.senderFull || item.sender || 'Unknown'}  `,
        `**Date:** ${timestampPart}  `,
        `**Labels:** ${(item.labels || []).join(', ')}`,
        '',
        itemBody,
        '',
        '---',
        ''
      );
    } else {
      lines.push(`**${bates}${item.sender || 'Unknown'}**${timestampPart ? ` (${timestampPart})` : ''}`, '', itemBody, '');
      if (!item._redacted && item.attachments?.length) {
        lines.push(`*Attachments: ${item.attachments.map((a) => a.name).join(', ')}*`, '');
      }
    }
  });

  return { filename: `${base}-export.md`, content: lines.join('\n') };
}

export function exportAsMarkdown(dataset, items, options = {}) {
  const { filename, content } = buildMarkdownContent(dataset, items, options);
  return triggerDownload(filename, content, 'text/markdown;charset=utf-8');
}

export function buildArchivalDocumentHtml(dataset, rawItems, options = {}) {
  const {
    includeImages = true,
    batesNumbers = true,
    includeStamp = true,
    includeHealthProfile = false,
    patientHeader: rawPatientHeader = null,
    title = dataset.meta?.fileName || 'Archive',
  } = options;

  const { items, stats: redactionStats } = applyRedactionsWithStats(rawItems, options);
  const patientHeader = normalizePatientHeader(rawPatientHeader);
  const sourceFileName = dataset.meta?.fileName || 'archive';
  const sourceSha256 = dataset.meta?.sha256 || 'N/A';
  const totalDatasetCount = dataset.items?.length ?? items.length;
  const typeLabel = dataset.typeLabel || dataset.type || 'Archive';
  const isChat = isChatDatasetType(dataset.type);

  const exportedOn = new Date().toLocaleString('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });

  const redactionBannerHtml = redactionStats.hasRedactions
    ? `<div class="doc-redaction-banner">
        <div class="doc-redaction-banner-title">Redactions applied: ${escapeHtml(formatRedactionSummaryText(redactionStats))}</div>
        <div class="doc-redaction-banner-hash">Source SHA-256 (original file preserved): <code>${escapeHtml(sourceSha256)}</code></div>
      </div>`
    : '';

  const isHealth = dataset.type === 'apple_health';
  let healthHeaderHtml = '';
  if (isHealth) {
    const summary = computeHealthSummary(dataset, items);

    let patientBoxHtml = '';
    if (patientHeader) {
      const shortFields = [];
      if (patientHeader.fullName) shortFields.push(['Name', patientHeader.fullName]);
      if (patientHeader.dob) shortFields.push(['DOB / Age', patientHeader.dob]);
      if (patientHeader.clinician) shortFields.push(['Prepared for', patientHeader.clinician]);

      const wideFields = [];
      if (patientHeader.medications) wideFields.push(['Current medications', patientHeader.medications]);
      if (patientHeader.notes) wideFields.push(['Visit notes', patientHeader.notes]);

      patientBoxHtml = `
        <section class="doc-patient-header">
          <div class="doc-patient-title">Patient Information (entered locally)</div>
          ${shortFields.length ? `
            <div class="doc-patient-grid">
              ${shortFields.map(([lbl, val]) => `
                <div class="doc-patient-field">
                  <div class="doc-patient-lbl">${escapeHtml(lbl)}</div>
                  <div class="doc-patient-val">${escapeHtml(val)}</div>
                </div>`).join('')}
            </div>` : ''}
          ${wideFields.map(([lbl, val]) => `
            <div class="doc-patient-field doc-patient-field-wide">
              <div class="doc-patient-lbl">${escapeHtml(lbl)}</div>
              <div class="doc-patient-val">${escapeHtml(val).replace(/\n/g, '<br>')}</div>
            </div>`).join('')}
        </section>`;
    }

    let profileBar = '';
    if (includeHealthProfile && dataset.profile) {
      const p = dataset.profile;
      const parts = [];
      if (p.age != null) parts.push(`Age ${p.age} (DOB ${p.dob})`);
      if (p.sex) parts.push(p.sex);
      if (p.bloodType) parts.push(`Blood Type ${p.bloodType}`);
      if (parts.length) {
        profileBar = `<div class="doc-health-profile"><strong>Patient Profile:</strong> ${escapeHtml(parts.join('  |  '))}</div>`;
      }
    }

    const kpis = [
      ['Resting HR', summary.restingHrAvg != null ? `${summary.restingHrAvg} bpm` : 'No data', summary.restingHrMin != null ? `Range ${summary.restingHrMin}-${summary.restingHrMax}` : ''],
      ['Blood Pressure', summary.bpAvgSys != null ? `${summary.bpAvgSys}/${summary.bpAvgDia}` : 'No data', summary.bpPeakSys != null ? `Peak ${summary.bpPeakSys}/${summary.bpPeakDia} (${summary.bpCount})` : ''],
      ['HRV (SDNN)', summary.hrvAvg != null ? `${summary.hrvAvg} ms` : 'No data', summary.spo2Avg != null ? `SpO2 ${summary.spo2Avg}%` : ''],
      ['Sleep Avg', summary.sleepAvg != null ? `${summary.sleepAvg} hrs` : 'No data', summary.stepsAvg != null ? `${summary.stepsAvg.toLocaleString('en-US')} steps/day` : ''],
      ['Weight', summary.latestWeight != null ? `${summary.latestWeight} ${summary.weightUnit}` : 'No data', summary.weightDelta != null && Math.abs(summary.weightDelta) >= 0.1 ? `${summary.weightDelta > 0 ? '+' : ''}${summary.weightDelta} ${summary.weightUnit} change` : ''],
      ['Workouts & ECG', `${summary.workoutsCount} workouts`, summary.ecgCount > 0 ? `${summary.ecgCount} ECGs (${summary.ecgAbnormalCount} flagged)` : `${summary.workoutsTotalMin} min total`],
    ];

    healthHeaderHtml = `
      ${patientBoxHtml}
      ${profileBar}
      <section class="doc-health-summary">
        <div class="doc-health-summary-title">Clinical Summary (${summary.daysCount} active days)</div>
        <div class="doc-health-grid">
          ${kpis.map(([lbl, val, sub]) => `
            <div class="doc-health-cell">
              <div class="doc-health-lbl">${escapeHtml(lbl)}</div>
              <div class="doc-health-val">${escapeHtml(val)}</div>
              ${sub ? `<div class="doc-health-sub">${escapeHtml(sub)}</div>` : ''}
            </div>`).join('')}
        </div>
      </section>`;
  }

  let lastGroup = '';
  let lastTimestamp = null;
  const uniqueSenders = [...new Set(items.map((i) => i.sender).filter(Boolean))];

  const bodyHtml = items.map((item, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const itemDate = item.dateDisplay || (item.timestamp ? formatDateKey(item.timestamp) : '');
    const itemTime = item.timeDisplay || '';
    const itemBody = item.bodyText ?? item.body ?? '';
    let divider = '';

    if (isChat && itemDate && itemDate !== lastGroup) {
      lastGroup = itemDate;
      lastTimestamp = null;
      divider = `<div class="doc-date-divider"><span>${escapeHtml(itemDate)}</span></div>`;
    } else if (dataset.type === 'ai' && item.threadTitle !== lastGroup) {
      lastGroup = item.threadTitle;
      divider = `<h2 class="doc-thread-heading">${escapeHtml(item.threadTitle || 'Conversation')}</h2>`;
    } else if (
      isChat &&
      lastTimestamp &&
      item.timestamp &&
      (item.timestamp - lastTimestamp) > 30 * 60 * 1000
    ) {
      divider = '<div class="doc-gap-divider" aria-hidden="true"></div>';
    }
    lastTimestamp = item.timestamp || lastTimestamp;

    const batesHtml = batesNumbers ? `<span class="doc-bates">ITEM ${num}</span>` : '';
    const isRedactedMessage = Boolean(item._redacted);
    const attachHtml = isRedactedMessage
      ? ''
      : includeImages && item.attachments?.length
        ? `<div class="doc-attachments">${item.attachments.map((att) =>
            att.url && att.mime?.startsWith('image/')
              ? `<figure class="doc-fig"><img src="${att.url}" alt="${escapeHtml(att.name)}"><figcaption>${escapeHtml(att.name)}</figcaption></figure>`
              : `<div class="doc-att-chip">Attachment: ${escapeHtml(att.name)}</div>`
          ).join('')}</div>`
        : (item.attachments?.length
            ? `<div class="doc-att-chip">Attachments omitted (${item.attachments.map((a) => escapeHtml(a.name)).join(', ')})</div>`
            : '');

    const renderedBodyHtml = isRedactedMessage
      ? '<div class="doc-body"><span class="doc-redacted-bar">REDACTED</span></div>'
      : (itemBody ? `<div class="doc-body">${formatRichBodyHtml(itemBody)}</div>` : '');

    if (dataset.type === 'mbox') {
      return `
        <article class="doc-entry doc-entry-email${isRedactedMessage ? ' doc-entry-redacted' : ''}">
          <div class="doc-entry-head">
            <div class="doc-email-meta">
              <div class="doc-email-subject">${escapeHtml(item.subject || '(no subject)')}</div>
              <div class="doc-meta-line">From: ${escapeHtml(item.senderFull || item.sender || 'Unknown')}</div>
              <div class="doc-meta-line">Date: ${escapeHtml(itemDate)}${itemTime ? ` at ${escapeHtml(itemTime)}` : ''}</div>
            </div>
            <div class="doc-head-right">${batesHtml}</div>
          </div>
          ${renderedBodyHtml}
          ${attachHtml}
        </article>`;
    }

    const self = isHealth
      ? (item.category === 'bp' || item.category === 'ecg')
      : isPrimaryHighlightSender(item.sender, uniqueSenders);
    const entryClass = `${self ? 'doc-entry doc-entry-self' : 'doc-entry doc-entry-other'}${isRedactedMessage ? ' doc-entry-redacted' : ''}`;
    const timeLabel = isChat
      ? (itemTime || itemDate)
      : isHealth && item.category === 'vitals'
        ? itemDate
        : [itemDate, itemTime].filter(Boolean).join(' ');

    return `
      ${divider}
      <article class="${entryClass}">
        <div class="doc-entry-head">
          <span class="doc-sender">${escapeHtml(item.sender || 'Unknown')}</span>
          <span class="doc-head-right">
            <span class="doc-time">${escapeHtml(timeLabel)}</span>
            ${batesHtml}
          </span>
        </div>
        ${renderedBodyHtml}
        ${attachHtml}
      </article>`;
  }).join('\n');

  const stampRedactionLine = redactionStats.hasRedactions
    ? `<div><strong>Redactions applied:</strong> ${escapeHtml(formatRedactionSummaryText(redactionStats))} (original source SHA-256 preserved)</div>`
    : '';

  const stampHtml = includeStamp ? `
    <footer class="doc-stamp">
      <div class="doc-stamp-title">Archival Verification Stamp</div>
      <div>Source file: <code>${escapeHtml(sourceFileName)}</code></div>
      <div>Source SHA-256: <code>${escapeHtml(sourceSha256)}</code></div>
      ${stampRedactionLine}
      <div>Records exported: ${items.length} of ${totalDatasetCount} &middot; Generated locally in browser on ${escapeHtml(exportedOn)}</div>
    </footer>` : '';

  const firstTs = items.length ? items[0].timestamp : null;
  const lastTs = items.length ? items[items.length - 1].timestamp : null;
  const rangeText = firstTs && lastTs
    ? `${formatDateKey(firstTs)} to ${formatDateKey(lastTs)}`
    : (items.length && items[0].dateDisplay && items[items.length - 1].dateDisplay
        ? `${items[0].dateDisplay} to ${items[items.length - 1].dateDisplay}`
        : '');

  return `
    <div class="archival-sheet">
      <header class="doc-header">
        <div class="doc-header-main">
          <h1 class="doc-title">${escapeHtml(title)}</h1>
          <div class="doc-subtitle">${escapeHtml(isHealth ? 'Apple Health Doctor Summary' : typeLabel)} &middot; ${items.length} ${isHealth ? 'entries' : 'records'}</div>
        </div>
        ${rangeText ? `<div class="doc-range">${escapeHtml(rangeText)}</div>` : ''}
      </header>
      ${redactionBannerHtml}
      ${healthHeaderHtml}
      <div class="doc-records">${bodyHtml}</div>
      ${stampHtml}
    </div>`;
}

export function buildPrintableHtmlDocument(dataset, items, options = {}) {
  const inner = buildArchivalDocumentHtml(dataset, items, options);
  const docTitle = options?.title || dataset.meta?.fileName || 'Archive';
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
  .doc-health-profile {
    margin-bottom: 12px;
    padding: 8px 12px;
    border: 1px solid #D3E0F2;
    background: #F2F6FC;
    border-radius: 3px;
    font-size: 11.5px;
    color: #16212C;
  }
  .doc-health-summary {
    margin-bottom: 18px;
    padding: 12px 14px;
    border: 1px solid #D0DAE2;
    background: #F8FAFB;
    border-radius: 3px;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .doc-health-summary-title {
    font-size: 11.5px;
    font-weight: 600;
    color: #16212C;
    border-bottom: 1px solid #DFE6EC;
    padding-bottom: 6px;
    margin-bottom: 10px;
  }
  .doc-health-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px 14px;
  }
  .doc-health-lbl {
    font-size: 10px;
    color: #526272;
  }
  .doc-health-val {
    font-size: 13px;
    font-weight: 600;
    color: #16212C;
    font-variant-numeric: tabular-nums;
  }
  .doc-health-sub {
    font-size: 10px;
    color: #5A6B7C;
  }
  .doc-redaction-banner {
    margin-bottom: 16px;
    padding: 9px 13px;
    border: 1px solid #CBD6E0;
    border-left: 3px solid #111827;
    background: #F7F9FB;
    border-radius: 3px;
    font-size: 11px;
    color: #16212C;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .doc-redaction-banner-title {
    font-weight: 600;
    margin-bottom: 2px;
  }
  .doc-redaction-banner-hash {
    font-size: 10px;
    color: #526272;
  }
  .doc-redaction-banner-hash code {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #1B6B4A;
    word-break: break-all;
  }
  .doc-entry-redacted {
    border-left-color: #111827;
  }
  .doc-redacted-bar {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 140px;
    padding: 3px 12px;
    background: #111827;
    color: #FFFFFF;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10.5px;
    font-weight: 700;
    letter-spacing: 0.08em;
    border-radius: 2px;
  }
  .doc-redacted-token {
    display: inline-block;
    padding: 0 5px;
    background: #111827;
    color: #FFFFFF;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.03em;
    border-radius: 2px;
    vertical-align: baseline;
  }
  .doc-patient-header {
    margin-bottom: 14px;
    padding: 11px 14px;
    border: 1px solid #D0DAE2;
    border-left: 3px solid #1A56DB;
    background: #F8FAFB;
    border-radius: 3px;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  .doc-patient-title {
    font-size: 11px;
    font-weight: 600;
    color: #16212C;
    border-bottom: 1px solid #DFE6EC;
    padding-bottom: 5px;
    margin-bottom: 9px;
  }
  .doc-patient-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px 14px;
    margin-bottom: 8px;
  }
  .doc-patient-field-wide {
    margin-top: 6px;
  }
  .doc-patient-lbl {
    font-size: 9.5px;
    color: #526272;
    margin-bottom: 1px;
  }
  .doc-patient-val {
    font-size: 11.5px;
    font-weight: 500;
    color: #16212C;
    overflow-wrap: anywhere;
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
  const base = sanitizeFileBase(stripExt(options.title || dataset.meta?.fileName || 'archive'));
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

