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
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;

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
    const words = para.split(/\s+/).filter(Boolean);
    let current = '';

    const pushLine = (lineStr) => {
      const m = lineStr.match(/https?:\/\/[^\s<>"']+/);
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

export function generateArchivalPdfBytes(dataset, items, options = {}) {
  const {
    batesNumbers = true,
    includeStamp = true,
    includeHealthProfile = false,
    title = dataset.meta.fileName,
  } = options;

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

  // ---- Document Header ----
  const dateRange = items.length
    ? `${formatDateKey(items[0].timestamp)} to ${formatDateKey(items[items.length - 1].timestamp)}`
    : '';
  const titleLines = wrapTextLines(title, CONTENT_W - 150, 17);
  const headerStartY = y;

  titleLines.forEach((line, idx) => {
    drawText(line.text, MARGIN_X, y - 14 - idx * 20, 'F2', 17, COLOR.ink);
  });
  if (dateRange) {
    drawRightText(dateRange, PAGE_W - MARGIN_X, headerStartY - 13, 'F1', 9.5, COLOR.muted);
  }

  const subtitleY = headerStartY - 14 - Math.max(1, titleLines.length) * 20 + 4;
  const isHealth = dataset.type === 'apple_health';
  const subtitleText = isHealth
    ? `Apple Health Doctor Summary  |  ${items.length} entries`
    : `${dataset.typeLabel}  |  ${items.length} records`;
  drawText(subtitleText, MARGIN_X, subtitleY, 'F1', 9.5, COLOR.muted);

  y = subtitleY - 12;
  drawLine(MARGIN_X, y, PAGE_W - MARGIN_X, y, COLOR.ink, 1.5);
  y -= 16;

  // ---- Apple Health Clinical Summary Block (Page 1) ----
  if (isHealth) {
    const summary = computeHealthSummary(dataset, items);

    if (includeHealthProfile && dataset.profile) {
      const p = dataset.profile;
      const parts = [];
      if (p.age != null) parts.push(`Age: ${p.age} (DOB ${p.dob})`);
      if (p.sex) parts.push(`Sex: ${p.sex}`);
      if (p.bloodType) parts.push(`Blood Type: ${p.bloodType}`);
      if (parts.length) {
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
    const sameDay = dataset.type === 'whatsapp' && item.dateDisplay === lastGroup;

    // Date / Thread Divider
    if (dataset.type === 'whatsapp' && item.dateDisplay !== lastGroup) {
      lastGroup = item.dateDisplay;
      lastTimestamp = null;
      ensureSpace(44);
      y -= 6;
      drawText(item.dateDisplay, MARGIN_X, y - 11, 'F2', 10, COLOR.muted);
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
    const rawBody = (item.bodyText || '').trim();
    const isOmittedPlaceholder = /^<[^>]+omitted>$/i.test(rawBody);
    const bodyLines = isOmittedPlaceholder
      ? [{ text: rawBody.replace(/^<|>$/g, ''), url: null, isPlaceholder: true }]
      : wrapTextLines(rawBody || (item.attachments?.length ? '' : '(empty message)'), bodyMaxW, 10);

    const attLines = (item.attachments || []).map((a) => `Attachment: ${a.name}`);
    const isEmail = dataset.type === 'mbox';
    const headerHeight = isEmail ? 38 : 15;
    const lineHeight = 14;
    const bodyHeight = bodyLines.length * lineHeight;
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
    const barColor = isEmail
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
      drawText(`From: ${item.senderFull || item.sender}`, MARGIN_X + padX + 2, cursorY - 23, 'F1', 8.5, COLOR.muted);
      drawText(`Date: ${item.dateDisplay} at ${item.timeDisplay}`, MARGIN_X + padX + 2, cursorY - 34, 'F1', 8.5, COLOR.muted);
      cursorY -= headerHeight + 5;
    } else {
      drawText(item.sender || 'Unknown', MARGIN_X + padX + 2, cursorY - 10, 'F2', 9.5, self ? COLOR.cobalt : COLOR.ink);
      const timeLabel = dataset.type === 'whatsapp' ? item.timeDisplay : `${item.dateDisplay} ${item.timeDisplay}`;
      let rightCursor = PAGE_W - MARGIN_X - padX;
      if (batesNumbers) {
        const batesText = `ITEM ${num}`;
        drawRightText(batesText, rightCursor, cursorY - 10, 'F4', 8, COLOR.pine, true);
        rightCursor -= measureText(batesText, 8, true) + 10;
      }
      drawRightText(timeLabel, rightCursor, cursorY - 10, 'F1', 8.5, COLOR.muted);
      cursorY -= headerHeight + 5;
    }

    // Body lines (with clickable URL annotations)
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
      if (line.isPlaceholder) {
        drawText(line.text, lineX, baseline, 'F3', 9, COLOR.muted);
      } else if (line.url && /^https?:\/\//.test(line.text.trim())) {
        drawText(line.text, lineX, baseline, 'F1', 9.5, COLOR.cobalt);
        const w = Math.min(bodyMaxW, measureText(line.text, 9.5));
        drawLine(lineX, baseline - 1.5, lineX + w, baseline - 1.5, COLOR.cobalt, 0.45);
        annots.push({
          rect: [lineX, baseline - 3, lineX + w, baseline + 10],
          uri: line.url,
        });
      } else {
        drawText(line.text, lineX, baseline, 'F1', 10, COLOR.body);
        if (line.url) {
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

    y = Math.min(cardTopY - cardHeight, cursorY - padBottom) - 7;
  });

  // ---- Archival Verification Stamp ----
  if (includeStamp) {
    const stampH = 74;
    ensureSpace(stampH + 16);
    y -= 10;
    drawRect(MARGIN_X, y, CONTENT_W, stampH, COLOR.stampBg, COLOR.rule, 0.75);
    drawLine(MARGIN_X, y, PAGE_W - MARGIN_X, y, COLOR.ink, 1.5);
    drawText('Archival Verification Stamp', MARGIN_X + 14, y - 17, 'F2', 9.5, COLOR.ink);
    drawText(`Source file: ${dataset.meta.fileName}`, MARGIN_X + 14, y - 32, 'F1', 8.5, COLOR.muted);
    const shaLabel = dataset.meta.sha256Sampled ? 'Source SHA-256 (sampled head/tail)' : 'Source SHA-256';
    drawText(`${shaLabel}: ${dataset.meta.sha256}`, MARGIN_X + 14, y - 46, 'F4', 7.8, COLOR.pine);
    drawText(
      `Records exported: ${items.length} of ${dataset.items.length}  |  Generated locally in browser on ${exportedOn}`,
      MARGIN_X + 14,
      y - 60,
      'F1',
      8.5,
      COLOR.muted
    );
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
