import { formatDateKey } from './parsers.js';
import { computeHealthSummary } from './apple-health.js';

// Pure JavaScript, zero-dependency, offline PDF 1.4 generator for Folio archival records.
// Uses built-in PDF Type1 fonts (Helvetica, Helvetica-Bold, Helvetica-Oblique, Courier)
// with proper A4 margins, speaker-differentiated cards, clickable URL annotations,
// page footers, and SHA-256 verification stamp.

const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt
const MARGIN_X = 52;   // ~18.3mm left/right margins
const MARGIN_TOP = 54; // ~19mm top margin
const MARGIN_BOTTOM = 58; // ~20.5mm bottom margin (leaves room for page footer)
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const URL_RE = /(https?:\/\/[^\s<>"'\[\]]+)/g;
const REDACTION_TOKEN_RE = /(\[REDACTED(?: (?:PHONE|EMAIL))?\]|\[MESSAGE REDACTED\])/g;
const REDACTION_TOKEN_EXACT_RE = /^\[REDACTED(?: (?:PHONE|EMAIL))?\]$/;
const CHAT_DATASET_TYPES = new Set(['whatsapp', 'social_dm', 'telegram', 'sms']);

export function isChatDatasetType(type) {
  return CHAT_DATASET_TYPES.has(type);
}

export function normalizePatientHeader(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clean = {
    fullName: String(raw.fullName ?? '').trim(),
    dob: String(raw.dob ?? '').trim(),
    clinician: String(raw.clinician ?? '').trim(),
    medications: String(raw.medications ?? '').trim(),
    notes: String(raw.notes ?? '').trim(),
  };
  return Object.values(clean).some(Boolean) ? clean : null;
}

function normalizeRedactedIds(raw) {
  if (!raw) return new Set();
  if (raw instanceof Set) return new Set([...raw].map((v) => String(v)));
  if (Array.isArray(raw)) return new Set(raw.map((v) => String(v)));
  return new Set();
}

function normalizeRedactedTerms(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\n,]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const entry of list) {
    const trimmed = String(entry ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_CANDIDATE_RE = /(?<![A-Za-z0-9_])(?:\+\d{1,3}(?:[\s.-]?\(\d{1,5}\))?(?:[\s.-]?\d{2,5}){1,4}|\(\d{2,4}\)[\s.-]?\d{3,4}[\s.-]?\d{3,4}|\d{2,5}(?:[\s.-]\d{2,5}){1,3})(?![A-Za-z0-9_])/g;

function isLikelyPhoneNumber(candidate) {
  const s = candidate.trim();
  if (!s) return false;
  // Reject ISO and common calendar date formats
  if (/^\d{4}[-./]\d{1,2}[-./]\d{1,2}$/.test(s)) return false;
  if (/^\d{1,2}[-./]\d{1,2}[-./]\d{2,4}$/.test(s)) return false;
  if (/^\d{4}[-./]\d{2}$/.test(s)) return false;
  if (/^(19|20)\d{2}[\s.-](19|20)\d{2}$/.test(s)) return false;
  // Reject dotted IPv4 addresses
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) {
    const octets = s.split('.').map(Number);
    if (octets.every((n) => n >= 0 && n <= 255)) return false;
  }
  const digits = s.replace(/\D/g, '');
  const hasIntlOrArea = s.startsWith('+') || s.includes('(');
  if (hasIntlOrArea) {
    return digits.length >= 7 && digits.length <= 15;
  }
  return digits.length >= 10 && digits.length <= 15;
}

function applyOutsideRedactionTokens(text, transform) {
  if (!text) return text;
  const parts = String(text).split(REDACTION_TOKEN_RE);
  return parts.map((part, idx) => (idx % 2 === 1 ? part : transform(part))).join('');
}

function redactTextString(text, config, stats, allowEmail = true, allowPhone = true, allowTerms = true) {
  if (text == null || text === '') return text;
  let result = String(text);

  if (allowEmail && config.redactEmails) {
    result = applyOutsideRedactionTokens(result, (seg) => seg.replace(EMAIL_RE, () => {
      stats.emailRedactions += 1;
      stats.inlineRedactions += 1;
      return '[REDACTED EMAIL]';
    }));
  }

  if (allowPhone && config.redactPhones) {
    result = applyOutsideRedactionTokens(result, (seg) => seg.replace(PHONE_CANDIDATE_RE, (match) => {
      if (!isLikelyPhoneNumber(match)) return match;
      stats.phoneRedactions += 1;
      stats.inlineRedactions += 1;
      return '[REDACTED PHONE]';
    }));
  }

  if (allowTerms && config.termsRegex) {
    result = applyOutsideRedactionTokens(result, (seg) => seg.replace(config.termsRegex, () => {
      stats.customTermRedactions += 1;
      stats.inlineRedactions += 1;
      return '[REDACTED]';
    }));
  }

  return result;
}

export function formatRedactionSummaryText(stats) {
  if (!stats) return '';
  const m = stats.redactedMessages || 0;
  const t = stats.inlineRedactions || 0;
  return `${m} ${m === 1 ? 'message' : 'messages'} / ${t} ${t === 1 ? 'term' : 'terms'}`;
}

export function applyRedactionsWithStats(items, options = {}) {
  const safeItems = Array.isArray(items) ? items : [];
  const idSet = normalizeRedactedIds(options.redactedIds);
  const terms = normalizeRedactedTerms(options.redactedTerms);
  const redactPhones = Boolean(options.redactPhones);
  const redactEmails = Boolean(options.redactEmails);
  const termsRegex = terms.length ? new RegExp(terms.map(escapeRegExp).join('|'), 'gi') : null;

  const config = { redactPhones, redactEmails, termsRegex };
  const stats = {
    redactedMessages: 0,
    inlineRedactions: 0,
    emailRedactions: 0,
    phoneRedactions: 0,
    customTermRedactions: 0,
    configuredTerms: terms.length,
    hasRedactions: false,
  };

  const hasAnyRule = idSet.size > 0 || redactPhones || redactEmails || terms.length > 0;
  const hasAlreadyRedacted = safeItems.some((item) => item && item._redacted);

  if (!hasAnyRule && !hasAlreadyRedacted) {
    return { items: safeItems, stats };
  }

  const redactedItems = safeItems.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const isFullRedacted = Boolean(item._redacted) || (item.id != null && idSet.has(String(item.id)));
    const clone = { ...item };

    if (isFullRedacted) {
      stats.redactedMessages += 1;
      clone._redacted = true;
      clone.bodyText = '[MESSAGE REDACTED]';
      if ('body' in clone) clone.body = '[MESSAGE REDACTED]';
      clone.attachments = [];
    } else {
      if ('bodyText' in clone && clone.bodyText != null) {
        clone.bodyText = redactTextString(clone.bodyText, config, stats, true, true, true);
      }
      if ('body' in clone && clone.body != null) {
        if ('bodyText' in item && item.body === item.bodyText) {
          clone.body = clone.bodyText;
        } else {
          clone.body = redactTextString(clone.body, config, stats, true, true, true);
          if (!('bodyText' in clone)) clone.bodyText = clone.body;
        }
      }
      if (Array.isArray(clone.attachments) && clone.attachments.length > 0) {
        clone.attachments = clone.attachments.map((att) => (
          att && typeof att === 'object'
            ? { ...att, name: redactTextString(att.name, config, stats, true, true, true) }
            : att
        ));
      }
    }

    if (clone.subject) {
      clone.subject = redactTextString(clone.subject, config, stats, true, true, true);
    }
    if (clone.threadTitle) {
      clone.threadTitle = redactTextString(clone.threadTitle, config, stats, true, true, true);
    }
    if (clone.sender) {
      clone.sender = redactTextString(clone.sender, config, stats, true, true, true);
    }
    if (clone.senderFull) {
      clone.senderFull = redactTextString(clone.senderFull, config, stats, true, true, true);
    }
    if (clone.recipient) {
      clone.recipient = redactTextString(clone.recipient, config, stats, true, true, true);
    }

    return clone;
  });

  stats.hasRedactions = stats.redactedMessages > 0 || stats.inlineRedactions > 0;
  Object.defineProperty(redactedItems, 'redactionStats', {
    value: stats,
    enumerable: false,
    configurable: true,
  });

  return { items: redactedItems, stats };
}

export function applyRedactions(items, options = {}) {
  return applyRedactionsWithStats(items, options).items;
}

const COLOR = {
  ink: '0.086 0.129 0.173',        // #16212C
  body: '0.129 0.176 0.224',       // #212D39
  muted: '0.322 0.384 0.447',      // #526272
  cobalt: '0.102 0.337 0.859',     // #1A56DB
  pine: '0.106 0.420 0.290',       // #1B6B4A
  slateBar: '0.420 0.506 0.588',   // #6B8196
  rule: '0.816 0.855 0.886',       // #D0DAE2
  ruleSoft: '0.875 0.902 0.925',   // #DFE6EC
  selfBg: '0.949 0.965 0.988',     // #F2F6FC
  selfBorder: '0.827 0.878 0.949', // #D3E0F2
  otherBg: '0.973 0.980 0.984',    // #F8FAFB
  otherBorder: '0.863 0.894 0.925',// #DCE4EC
  stampBg: '0.965 0.973 0.980',    // #F6F8FA
  chipBg: '0.937 0.953 0.965',     // #EFF3F6
  redactionBg: '0.067 0.094 0.153',// #111827
  redactionSub: '0.686 0.722 0.769',// #AFB8C4
  white: '1 1 1',                  // #FFFFFF
};

// Sanitize text for PDF WinAnsiEncoding (standard Type1 Helvetica/Courier).
function toPdfText(str) {
  return String(str ?? '')
    .replace(/\u202f|\u00a0/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/[^\x09\x0A\x20-\x7E\xA0-\xFF]/g, '')
    .replace(/[ \t]{2,}/g, ' ');
}

function pdfEscape(str) {
  return toPdfText(str)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function approxCharWidth(ch, fontSize, isMono) {
  if (isMono) return fontSize * 0.6;
  if ('ilIjtfr.,;:\'|! '.includes(ch)) return fontSize * 0.28;
  if ('mwMW@#%'.includes(ch)) return fontSize * 0.82;
  if (ch >= 'A' && ch <= 'Z') return fontSize * 0.66;
  return fontSize * 0.52;
}

function measureText(str, fontSize, isMono = false) {
  const clean = toPdfText(str);
  let w = 0;
  for (let i = 0; i < clean.length; i += 1) {
    w += approxCharWidth(clean[i], fontSize, isMono);
  }
  return w;
}

function wrapTextLines(rawText, maxWidth, fontSize, isMono = false) {
  const clean = toPdfText(rawText).trim();
  if (!clean) return [];
  const paragraphs = clean.split('\n');
  const lines = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push({ text: '', url: null });
      continue;
    }
    const words = para.match(/\[(?:MESSAGE REDACTED|REDACTED(?: (?:PHONE|EMAIL))?)\]|\S+/g) || [];
    let current = '';

    const pushLine = (lineStr) => {
      const m = lineStr.match(/https?:\/\/[^\s<>"'\[\]]+/);
      lines.push({ text: lineStr, url: m ? m[0] : null });
    };

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureText(candidate, fontSize, isMono) <= maxWidth) {
        current = candidate;
        continue;
      }
      if (current) {
        pushLine(current);
        current = '';
      }
      if (measureText(word, fontSize, isMono) <= maxWidth) {
        current = word;
      } else {
        // Hard-break long tokens (such as URLs) so they never overflow card borders.
        let chunk = '';
        for (let i = 0; i < word.length; i += 1) {
          const next = chunk + word[i];
          if (measureText(next, fontSize, isMono) > maxWidth && chunk) {
            lines.push({ text: chunk, url: /^https?:\/\//.test(word) ? word : null });
            chunk = word[i];
          } else {
            chunk = next;
          }
        }
        current = chunk;
      }
    }
    if (current) pushLine(current);
  }
  return lines;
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

export function generateAppleHealthPdfBytes(dataset, items, options = {}) {
  return generateArchivalPdfBytes(dataset, items, options);
}

export function generateArchivalPdfBytes(dataset, rawItems, options = {}) {
  const {
    batesNumbers = true,
    includeStamp = true,
    includeHealthProfile = false,
    patientHeader: rawPatientHeader = null,
    title = dataset.meta?.fileName || 'Archive',
  } = options;

  const { items, stats: redactionStats } = applyRedactionsWithStats(rawItems, options);
  const patientHeader = normalizePatientHeader(rawPatientHeader);
  const isHealth = dataset.type === 'apple_health';
  const isChat = isChatDatasetType(dataset.type);
  const sourceFileName = dataset.meta?.fileName || 'archive';
  const sourceSha256 = dataset.meta?.sha256 || 'N/A';
  const shaLabel = dataset.meta?.sha256Sampled ? 'Source SHA-256 (sampled head/tail)' : 'Source SHA-256';
  const typeLabel = dataset.typeLabel || dataset.type || 'Archive';
  const totalDatasetCount = dataset.items?.length ?? items.length;

  const exportedOn = new Date().toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const pages = [];
  let cmds = [];
  let annots = [];
  let y = PAGE_H - MARGIN_TOP;

  function startPage() {
    if (cmds.length) {
      pages.push({ cmds, annots });
    }
    cmds = [];
    annots = [];
    y = PAGE_H - MARGIN_TOP;
  }

  function ensureSpace(heightNeeded) {
    if (y - heightNeeded < MARGIN_BOTTOM) {
      startPage();
    }
  }

  function drawRect(x, topY, w, h, fillColor, strokeColor = null, lineWidth = 0.6) {
    const bottomY = topY - h;
    cmds.push('q');
    if (fillColor) cmds.push(`${fillColor} rg`);
    if (strokeColor) {
      cmds.push(`${strokeColor} RG`);
      cmds.push(`${lineWidth.toFixed(2)} w`);
    }
    const op = fillColor && strokeColor ? 'B' : fillColor ? 'f' : 'S';
    cmds.push(`${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`);
    cmds.push('Q');
  }

  function drawLine(x1, y1, x2, y2, strokeColor, lineWidth = 0.75) {
    cmds.push('q');
    cmds.push(`${strokeColor} RG`);
    cmds.push(`${lineWidth.toFixed(2)} w`);
    cmds.push(`${x1.toFixed(2)} ${y1.toFixed(2)} m ${x2.toFixed(2)} ${y2.toFixed(2)} l S`);
    cmds.push('Q');
  }

  function drawText(text, x, baselineY, fontKey, fontSize, color) {
    cmds.push('BT');
    cmds.push(`/${fontKey} ${fontSize.toFixed(2)} Tf`);
    cmds.push(`${color} rg`);
    cmds.push(`1 0 0 1 ${x.toFixed(2)} ${baselineY.toFixed(2)} Tm`);
    cmds.push(`(${pdfEscape(text)}) Tj`);
    cmds.push('ET');
  }

  function drawRightText(text, rightX, baselineY, fontKey, fontSize, color, isMono = false) {
    const w = measureText(text, fontSize, isMono);
    drawText(text, rightX - w, baselineY, fontKey, fontSize, color);
  }

  function drawLineWithRedactions(lineText, lineX, baseline, fontSize, maxW) {
    if (!/\[REDACTED(?: (?:PHONE|EMAIL))?\]/.test(lineText)) {
      drawText(lineText, lineX, baseline, 'F1', fontSize, COLOR.body);
      return;
    }
    const parts = lineText.split(REDACTION_TOKEN_RE);
    let cursorX = lineX;
    const maxRight = lineX + maxW;

    for (const part of parts) {
      if (!part) continue;
      if (REDACTION_TOKEN_EXACT_RE.test(part)) {
        const pillFontSize = 7.5;
        const padPillX = 3.5;
        const textW = measureText(part, pillFontSize, false);
        const pillW = Math.min(textW + padPillX * 2, Math.max(24, maxRight - cursorX));
        const pillH = 11.2;
        drawRect(cursorX, baseline + 8.6, pillW, pillH, COLOR.redactionBg, null);
        drawText(part, cursorX + padPillX, baseline + 0.7, 'F2', pillFontSize, COLOR.white);
        cursorX += pillW + 2;
      } else {
        drawText(part, cursorX, baseline, 'F1', fontSize, COLOR.body);
        cursorX += measureText(part, fontSize, false);
      }
    }
  }

  // ---- Document Header ----
  const firstTs = items.length ? items[0].timestamp : null;
  const lastTs = items.length ? items[items.length - 1].timestamp : null;
  const dateRange = firstTs && lastTs
    ? `${formatDateKey(firstTs)} to ${formatDateKey(lastTs)}`
    : (items.length && items[0].dateDisplay && items[items.length - 1].dateDisplay
        ? `${items[0].dateDisplay} to ${items[items.length - 1].dateDisplay}`
        : '');
  const titleLines = wrapTextLines(title, CONTENT_W - 150, 17);
  const headerStartY = y;

  titleLines.forEach((line, idx) => {
    drawText(line.text, MARGIN_X, y - 14 - idx * 20, 'F2', 17, COLOR.ink);
  });
  if (dateRange) {
    drawRightText(dateRange, PAGE_W - MARGIN_X, headerStartY - 13, 'F1', 9.5, COLOR.muted);
  }

  const subtitleY = headerStartY - 14 - Math.max(1, titleLines.length) * 20 + 4;
  const subtitleText = isHealth
    ? `Apple Health Doctor Summary  |  ${items.length} entries`
    : `${typeLabel}  |  ${items.length} records`;
  drawText(subtitleText, MARGIN_X, subtitleY, 'F1', 9.5, COLOR.muted);

  y = subtitleY - 12;
  drawLine(MARGIN_X, y, PAGE_W - MARGIN_X, y, COLOR.ink, 1.5);
  y -= 14;

  // ---- Archival Redaction & Hash Header Metadata Box ----
  if (redactionStats.hasRedactions) {
    const metaBoxH = 36;
    ensureSpace(metaBoxH + 10);
    drawRect(MARGIN_X, y, CONTENT_W, metaBoxH, COLOR.stampBg, COLOR.rule, 0.7);
    drawRect(MARGIN_X, y, 3, metaBoxH, COLOR.redactionBg, null);
    drawText(
      `Redactions applied: ${formatRedactionSummaryText(redactionStats)}`,
      MARGIN_X + 12,
      y - 13.5,
      'F2',
      8.8,
      COLOR.ink
    );
    drawText(
      `${shaLabel}: ${sourceSha256}`,
      MARGIN_X + 12,
      y - 26.5,
      'F4',
      7.4,
      COLOR.pine
    );
    y -= metaBoxH + 12;
  }

  // ---- Apple Health Clinical Summary Block (Page 1) ----
  if (isHealth) {
    const summary = computeHealthSummary(dataset, items);

    // Optional local-only Patient Information box directly under title bar, before KPI summary
    if (patientHeader) {
      const pPadX = 12;
      const pInnerW = CONTENT_W - pPadX * 2;
      const pColGap = 14;
      const pColW = (pInnerW - pColGap) / 2;

      const shortFields = [];
      if (patientHeader.fullName) shortFields.push(['Name', patientHeader.fullName]);
      if (patientHeader.dob) {
        const dobVal = includeHealthProfile && dataset.profile?.age != null && !/\bage\b/i.test(patientHeader.dob)
          ? `${patientHeader.dob} (Age ${dataset.profile.age})`
          : patientHeader.dob;
        shortFields.push(['DOB / Age', dobVal]);
      }
      if (patientHeader.clinician) shortFields.push(['Prepared for', patientHeader.clinician]);

      const wideFields = [];
      if (patientHeader.medications) wideFields.push(['Current medications', patientHeader.medications]);
      if (patientHeader.notes) wideFields.push(['Visit notes', patientHeader.notes]);

      const shortRows = [];
      for (let i = 0; i < shortFields.length; i += 2) {
        const left = shortFields[i];
        const right = shortFields[i + 1] || null;
        const leftLines = wrapTextLines(left[1], pColW, 8.8);
        const rightLines = right ? wrapTextLines(right[1], pColW, 8.8) : [];
        const lineCount = Math.max(1, leftLines.length, rightLines.length);
        const rowHeight = 16 + lineCount * 11.5;
        shortRows.push({ left, leftLines, right, rightLines, rowHeight });
      }

      const wideRows = wideFields.map(([label, val]) => {
        const lines = wrapTextLines(val, pInnerW, 8.8);
        const lineCount = Math.max(1, lines.length);
        const rowHeight = 16 + lineCount * 11.5;
        return { label, lines, rowHeight };
      });

      const bodyRowsH = shortRows.reduce((s, r) => s + r.rowHeight, 0)
        + wideRows.reduce((s, r) => s + r.rowHeight, 0);
      const patientBoxH = 26 + bodyRowsH + 4;

      ensureSpace(patientBoxH + 14);
      drawRect(MARGIN_X, y, CONTENT_W, patientBoxH, COLOR.otherBg, COLOR.rule, 0.7);
      drawRect(MARGIN_X, y, 2.5, patientBoxH, COLOR.cobalt, null);
      drawText('Patient Information (entered locally)', MARGIN_X + pPadX, y - 14.5, 'F2', 9.2, COLOR.ink);
      drawLine(MARGIN_X + pPadX, y - 20.5, PAGE_W - MARGIN_X - pPadX, y - 20.5, COLOR.ruleSoft, 0.6);

      let pCurY = y - 25;
      for (const row of shortRows) {
        const leftX = MARGIN_X + pPadX;
        drawText(row.left[0], leftX, pCurY - 8, 'F1', 7.6, COLOR.muted);
        row.leftLines.forEach((ln, li) => {
          drawText(ln.text, leftX, pCurY - 18.5 - li * 11.5, 'F2', 8.8, COLOR.ink);
        });
        if (row.right) {
          const rightX = MARGIN_X + pPadX + pColW + pColGap;
          drawText(row.right[0], rightX, pCurY - 8, 'F1', 7.6, COLOR.muted);
          row.rightLines.forEach((ln, li) => {
            drawText(ln.text, rightX, pCurY - 18.5 - li * 11.5, 'F2', 8.8, COLOR.ink);
          });
        }
        pCurY -= row.rowHeight;
      }

      for (const row of wideRows) {
        const leftX = MARGIN_X + pPadX;
        drawText(row.label, leftX, pCurY - 8, 'F1', 7.6, COLOR.muted);
        row.lines.forEach((ln, li) => {
          drawText(ln.text, leftX, pCurY - 18.5 - li * 11.5, 'F1', 8.8, COLOR.body);
        });
        pCurY -= row.rowHeight;
      }

      y -= patientBoxH + 12;
    }

    if (includeHealthProfile && dataset.profile) {
      const p = dataset.profile;
      const parts = [];
      if (p.age != null) parts.push(`Age: ${p.age} (DOB ${p.dob})`);
      if (p.sex) parts.push(`Sex: ${p.sex}`);
      if (p.bloodType) parts.push(`Blood Type: ${p.bloodType}`);
      if (parts.length) {
        ensureSpace(34);
        drawRect(MARGIN_X, y, CONTENT_W, 24, COLOR.selfBg, COLOR.selfBorder, 0.6);
        drawText(`Patient Profile: ${parts.join('   |   ')}`, MARGIN_X + 10, y - 15, 'F2', 8.8, COLOR.ink);
        y -= 32;
      }
    }

    const metrics = [
      ['Resting Heart Rate', summary.restingHrAvg != null ? `${summary.restingHrAvg} bpm (${summary.restingHrMin}-${summary.restingHrMax})` : 'No data'],
      ['Heart Rate Range', summary.hrAvg != null ? `${summary.hrMin}-${summary.hrMax} bpm (avg ${summary.hrAvg})` : 'No data'],
      ['HRV (SDNN)', summary.hrvAvg != null ? `${summary.hrvAvg} ms avg` : 'No data'],
      ['Blood Pressure', summary.bpAvgSys != null ? `${summary.bpAvgSys}/${summary.bpAvgDia} mmHg avg (peak ${summary.bpPeakSys}/${summary.bpPeakDia}, n=${summary.bpCount})` : 'No data'],
      ['Blood Oxygen (SpO2)', summary.spo2Avg != null ? `${summary.spo2Avg}% avg` : 'No data'],
      ['Sleep Duration', summary.sleepAvg != null ? `${summary.sleepAvg} hrs/night avg` : 'No data'],
      ['Daily Steps', summary.stepsAvg != null ? `${summary.stepsAvg.toLocaleString('en-US')}/day avg` : 'No data'],
      ['Weight', summary.latestWeight != null
        ? `${summary.latestWeight} ${summary.weightUnit}${summary.weightDelta != null && Math.abs(summary.weightDelta) >= 0.1 ? ` (${summary.weightDelta > 0 ? '+' : ''}${summary.weightDelta} ${summary.weightUnit})` : ''}`
        : 'No data'],
      ['Workouts', summary.workoutsCount > 0 ? `${summary.workoutsCount} sessions (${summary.workoutsTotalMin} min total)` : 'None in range'],
      ['Apple Watch ECGs', summary.ecgCount > 0 ? `${summary.ecgCount} recorded (${summary.ecgAbnormalCount} flagged)` : 'None in range'],
    ];

    const colW = (CONTENT_W - 12) / 2;
    const rowH = 26;
    const rowsCount = Math.ceil(metrics.length / 2);
    const boxH = 24 + rowsCount * rowH + 8;
    ensureSpace(boxH + 14);

    drawRect(MARGIN_X, y, CONTENT_W, boxH, COLOR.stampBg, COLOR.rule, 0.7);
    drawText(`Clinical Summary (${summary.daysCount} active days)`, MARGIN_X + 12, y - 15, 'F2', 9.5, COLOR.ink);
    drawLine(MARGIN_X + 12, y - 21, PAGE_W - MARGIN_X - 12, y - 21, COLOR.ruleSoft, 0.6);

    metrics.forEach(([label, value], i) => {
      const col = i % 2;
      const row = Math.floor(i / 2);
      const cellX = MARGIN_X + 12 + col * (colW + 12);
      const cellTop = y - 28 - row * rowH;
      drawText(label, cellX, cellTop - 8, 'F1', 7.8, COLOR.muted);
      drawText(value, cellX, cellTop - 19, 'F2', 9.2, COLOR.ink);
    });

    y -= boxH + 16;
    ensureSpace(26);
    drawText('Chronological Health Log', MARGIN_X, y - 9, 'F2', 10, COLOR.ink);
    drawLine(MARGIN_X, y - 14, PAGE_W - MARGIN_X, y - 14, COLOR.rule, 0.75);
    y -= 24;
  } else {
    y -= 2;
  }

  // ---- Records ----
  let lastGroup = '';
  let lastTimestamp = null;
  const uniqueSenders = [...new Set(items.map((i) => i.sender).filter(Boolean))];

  items.forEach((item, idx) => {
    const num = String(idx + 1).padStart(4, '0');
    const itemDate = item.dateDisplay || (item.timestamp ? formatDateKey(item.timestamp) : '');
    const itemTime = item.timeDisplay || '';
    const sameDay = isChat && itemDate === lastGroup;

    // Date / Thread Divider
    if (isChat && itemDate && itemDate !== lastGroup) {
      lastGroup = itemDate;
      lastTimestamp = null;
      ensureSpace(44);
      y -= 6;
      drawText(itemDate, MARGIN_X, y - 11, 'F2', 10, COLOR.muted);
      drawLine(MARGIN_X, y - 16, PAGE_W - MARGIN_X, y - 16, COLOR.rule, 0.75);
      y -= 26;
    } else if (dataset.type === 'ai' && item.threadTitle !== lastGroup) {
      lastGroup = item.threadTitle;
      ensureSpace(46);
      y -= 8;
      drawText(item.threadTitle || 'Conversation', MARGIN_X, y - 12, 'F2', 11.5, COLOR.ink);
      drawLine(MARGIN_X, y - 18, PAGE_W - MARGIN_X, y - 18, COLOR.rule, 0.75);
      y -= 28;
    } else if (sameDay && lastTimestamp && item.timestamp && (item.timestamp - lastTimestamp) > 30 * 60 * 1000) {
      // Visual breathing room between separate exchanges on the same day
      ensureSpace(16);
      y -= 4;
      drawLine(MARGIN_X + 160, y - 3, PAGE_W - MARGIN_X - 160, y - 3, COLOR.ruleSoft, 0.5);
      y -= 10;
    }
    lastTimestamp = item.timestamp || lastTimestamp;

    const padX = 12;
    const padTop = 9;
    const padBottom = 10;
    const bodyMaxW = CONTENT_W - padX * 2 - 4;
    const isRedactedMessage = Boolean(item._redacted);
    const rawBody = String(item.bodyText ?? item.body ?? '').trim();
    const isOmittedPlaceholder = !isRedactedMessage && /^<[^>]+omitted>$/i.test(rawBody);
    const bodyLines = isRedactedMessage
      ? []
      : isOmittedPlaceholder
        ? [{ text: rawBody.replace(/^<|>$/g, ''), url: null, isPlaceholder: true }]
        : wrapTextLines(rawBody || (item.attachments?.length ? '' : '(empty message)'), bodyMaxW, 10);

    const attLines = isRedactedMessage ? [] : (item.attachments || []).map((a) => `Attachment: ${a.name}`);
    const isEmail = dataset.type === 'mbox';
    const headerHeight = isEmail ? 38 : 15;
    const lineHeight = 14;
    const redactionBarHeight = 18;
    const bodyHeight = isRedactedMessage ? redactionBarHeight + 2 : bodyLines.length * lineHeight;
    const attHeight = attLines.length ? attLines.length * 13 + 4 : 0;
    const cardHeight = padTop + headerHeight + (bodyHeight ? 5 + bodyHeight : 0) + attHeight + padBottom;

    // If a single long message exceeds one page, split cleanly; otherwise keep card intact.
    if (cardHeight < PAGE_H - MARGIN_TOP - MARGIN_BOTTOM - 20) {
      ensureSpace(cardHeight + 8);
    } else {
      ensureSpace(64);
    }

    const self = isHealth
      ? (item.category === 'bp' || item.category === 'ecg')
      : isPrimaryHighlightSender(item.sender, uniqueSenders);
    const bgColor = isEmail ? COLOR.otherBg : self ? COLOR.selfBg : COLOR.otherBg;
    const borderColor = isEmail ? COLOR.rule : self ? COLOR.selfBorder : COLOR.otherBorder;
    const barColor = isRedactedMessage
      ? COLOR.redactionBg
      : isEmail
        ? COLOR.ink
        : isHealth
          ? (item.category === 'workouts' ? COLOR.pine : self ? COLOR.cobalt : COLOR.slateBar)
          : self ? COLOR.cobalt : COLOR.slateBar;

    const cardTopY = y;
    const drawHeight = Math.min(cardHeight, y - MARGIN_BOTTOM);
    drawRect(MARGIN_X, cardTopY, CONTENT_W, drawHeight, bgColor, borderColor, 0.6);
    drawRect(MARGIN_X, cardTopY, 3, drawHeight, barColor, null);

    let cursorY = cardTopY - padTop;

    if (isEmail) {
      const subj = wrapTextLines(item.subject || '(no subject)', bodyMaxW - 70, 10.5)[0]?.text || '(no subject)';
      drawText(subj, MARGIN_X + padX + 2, cursorY - 10, 'F2', 10.5, COLOR.ink);
      if (batesNumbers) {
        drawRightText(`ITEM ${num}`, PAGE_W - MARGIN_X - padX, cursorY - 10, 'F4', 8.5, COLOR.pine, true);
      }
      drawText(`From: ${item.senderFull || item.sender || 'Unknown'}`, MARGIN_X + padX + 2, cursorY - 23, 'F1', 8.5, COLOR.muted);
      drawText(`Date: ${itemDate}${itemTime ? ` at ${itemTime}` : ''}`, MARGIN_X + padX + 2, cursorY - 34, 'F1', 8.5, COLOR.muted);
      cursorY -= headerHeight + 5;
    } else {
      drawText(item.sender || 'Unknown', MARGIN_X + padX + 2, cursorY - 10, 'F2', 9.5, self ? COLOR.cobalt : COLOR.ink);
      const timeLabel = isChat ? (itemTime || itemDate) : `${itemDate}${itemTime ? ` ${itemTime}` : ''}`.trim();
      let rightCursor = PAGE_W - MARGIN_X - padX;
      if (batesNumbers) {
        const batesText = `ITEM ${num}`;
        drawRightText(batesText, rightCursor, cursorY - 10, 'F4', 8, COLOR.pine, true);
        rightCursor -= measureText(batesText, 8, true) + 10;
      }
      if (timeLabel) {
        drawRightText(timeLabel, rightCursor, cursorY - 10, 'F1', 8.5, COLOR.muted);
      }
      cursorY -= headerHeight + 5;
    }

    if (isRedactedMessage) {
      const barX = MARGIN_X + padX + 2;
      drawRect(barX, cursorY - 1, bodyMaxW, redactionBarHeight, COLOR.redactionBg, null);
      drawText('REDACTED', barX + 9, cursorY - 13, 'F2', 8.2, COLOR.white);
      drawRightText('MESSAGE REDACTED', barX + bodyMaxW - 9, cursorY - 13, 'F4', 7.2, COLOR.redactionSub, true);
      cursorY -= redactionBarHeight + 2;
    } else {
      // Body lines (with clickable URL annotations and inline redaction pills)
      for (const line of bodyLines) {
        if (cursorY - lineHeight < MARGIN_BOTTOM) {
          startPage();
          cursorY = y - padTop;
        }
        if (!line.text) {
          cursorY -= lineHeight * 0.65;
          continue;
        }
        const lineX = MARGIN_X + padX + 2;
        const baseline = cursorY - 10;
        const hasRedactionToken = /\[REDACTED(?: (?:PHONE|EMAIL))?\]/.test(line.text);
        if (line.isPlaceholder) {
          drawText(line.text, lineX, baseline, 'F3', 9, COLOR.muted);
        } else if (!hasRedactionToken && line.url && /^https?:\/\//.test(line.text.trim())) {
          drawText(line.text, lineX, baseline, 'F1', 9.5, COLOR.cobalt);
          const w = Math.min(bodyMaxW, measureText(line.text, 9.5));
          drawLine(lineX, baseline - 1.5, lineX + w, baseline - 1.5, COLOR.cobalt, 0.45);
          annots.push({
            rect: [lineX, baseline - 3, lineX + w, baseline + 10],
            uri: line.url,
          });
        } else {
          drawLineWithRedactions(line.text, lineX, baseline, 10, bodyMaxW);
          if (line.url && !line.url.includes('[REDACTED')) {
            const w = Math.min(bodyMaxW, measureText(line.text, 10));
            annots.push({
              rect: [lineX, baseline - 3, lineX + w, baseline + 10],
              uri: line.url,
            });
          }
        }
        cursorY -= lineHeight;
      }

      // Attachment tags
      for (const att of attLines) {
        if (cursorY - 14 < MARGIN_BOTTOM) {
          startPage();
          cursorY = y - padTop;
        }
        drawText(att, MARGIN_X + padX + 2, cursorY - 10, 'F4', 8.5, COLOR.muted);
        cursorY -= 13;
      }
    }

    y = Math.min(cardTopY - cardHeight, cursorY - padBottom) - 7;
  });

  // ---- Archival Verification Stamp ----
  if (includeStamp) {
    const stampH = redactionStats.hasRedactions ? 88 : 74;
    ensureSpace(stampH + 16);
    y -= 10;
    drawRect(MARGIN_X, y, CONTENT_W, stampH, COLOR.stampBg, COLOR.rule, 0.75);
    drawLine(MARGIN_X, y, PAGE_W - MARGIN_X, y, COLOR.ink, 1.5);
    drawText('Archival Verification Stamp', MARGIN_X + 14, y - 17, 'F2', 9.5, COLOR.ink);
    drawText(`Source file: ${sourceFileName}`, MARGIN_X + 14, y - 32, 'F1', 8.5, COLOR.muted);
    drawText(`${shaLabel}: ${sourceSha256}`, MARGIN_X + 14, y - 46, 'F4', 7.8, COLOR.pine);
    if (redactionStats.hasRedactions) {
      drawText(
        `Redactions applied: ${formatRedactionSummaryText(redactionStats)} (original source SHA-256 preserved)`,
        MARGIN_X + 14,
        y - 60,
        'F2',
        8.2,
        COLOR.ink
      );
      drawText(
        `Records exported: ${items.length} of ${totalDatasetCount}  |  Generated locally in browser on ${exportedOn}`,
        MARGIN_X + 14,
        y - 74,
        'F1',
        8.5,
        COLOR.muted
      );
    } else {
      drawText(
        `Records exported: ${items.length} of ${totalDatasetCount}  |  Generated locally in browser on ${exportedOn}`,
        MARGIN_X + 14,
        y - 60,
        'F1',
        8.5,
        COLOR.muted
      );
    }
    y -= stampH + 10;
  }

  if (cmds.length) {
    pages.push({ cmds, annots });
  }
  if (!pages.length) {
    pages.push({ cmds: [], annots: [] });
  }

  // ---- Add crisp running footer to every page ----
  const totalPages = pages.length;
  pages.forEach((pg, index) => {
    const footerY = 30;
    const footerCmds = [
      'q',
      `${COLOR.rule} RG`,
      '0.5 w',
      `${MARGIN_X.toFixed(2)} ${(footerY + 12).toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${(footerY + 12).toFixed(2)} l S`,
      'Q',
      'BT',
      '/F1 8.00 Tf',
      `${COLOR.muted} rg`,
      `1 0 0 1 ${MARGIN_X.toFixed(2)} ${footerY.toFixed(2)} Tm`,
      `(${pdfEscape(`Folio Local Archival Record  |  ${title}`)}) Tj`,
      'ET',
    ];
    const pageLabel = `Page ${index + 1} of ${totalPages}`;
    const labelW = measureText(pageLabel, 8);
    footerCmds.push(
      'BT',
      '/F1 8.00 Tf',
      `${COLOR.muted} rg`,
      `1 0 0 1 ${(PAGE_W - MARGIN_X - labelW).toFixed(2)} ${footerY.toFixed(2)} Tm`,
      `(${pdfEscape(pageLabel)}) Tj`,
      'ET'
    );
    pg.cmds.push(...footerCmds);
  });

  // ---- Serialize PDF 1.4 Objects ----
  // Object IDs:
  // 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold, 5: F3 Helvetica-Oblique, 6: F4 Courier
  const objects = [];
  const addObj = (body) => {
    objects.push(body);
    return objects.length;
  };

  addObj(''); // 1 Catalog (filled after pages)
  addObj(''); // 2 Pages (filled after pages)
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');         // 3 F1
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');    // 4 F2
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique /Encoding /WinAnsiEncoding >>'); // 5 F3
  addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>');           // 6 F4

  const pageObjIds = [];
  for (const pg of pages) {
    const streamStr = pg.cmds.join('\n');
    const contentId = addObj(`<< /Length ${streamStr.length} >>\nstream\n${streamStr}\nendstream`);

    const annotIds = pg.annots.map((a) => {
      const [x1, y1, x2, y2] = a.rect.map((n) => n.toFixed(2));
      return addObj(
        `<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /S /URI /URI (${pdfEscape(a.uri)}) >> >>`
      );
    });

    const annotsEntry = annotIds.length
      ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(' ')}]`
      : '';

    const pageId = addObj(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentId} 0 R${annotsEntry} >>`
    );
    pageObjIds.push(pageId);
  }

  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`;

  // Assemble binary bytes with 1:1 Latin-1/WinAnsi byte mapping so /Length and xref offsets are exact
  const toBytes = (s) => {
    const arr = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i += 1) {
      arr[i] = s.charCodeAt(i) & 0xFF;
    }
    return arr;
  };
  const chunks = [];
  const offsets = [0];
  let bytePos = 0;

  const pushStr = (s) => {
    const b = toBytes(s);
    chunks.push(b);
    bytePos += b.length;
  };

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(bytePos);
    pushStr(`${i + 1} 0 obj\n${objects[i]}\nendobj\n`);
  }

  const xrefPos = bytePos;
  pushStr(`xref\n0 ${objects.length + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(bytePos);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}
