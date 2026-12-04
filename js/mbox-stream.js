import { guessMime } from './zip.js';

// Zero-dependency chunked streaming Gmail Takeout (.mbox) parser.
// Streams ReadableStream chunks line-by-line with a MIME boundary stack so
// multi-gigabyte (1–4 GB) .mbox archives parse directly in the browser without
// buffering the whole file or multi-megabyte base64 attachments in RAM.

const MAX_HEADER_CHARS = 128 * 1024;
const MAX_PART_HEADER_CHARS = 64 * 1024;
const MAX_PART_RAW_CHARS = 256 * 1024;
const MAX_CARRY_LINE_CHARS = 256 * 1024;
const MAX_MULTIPART_DEPTH = 16;
const PROGRESS_BYTE_INTERVAL = 256 * 1024;
const PROGRESS_TIME_INTERVAL_MS = 60;

const BINARY_MIME_RE = /^(image|application|video|audio|font|model)\//i;

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function yieldToMain() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function formatDateKey(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatTimeShort(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function decodeBytes(bytes, charset = 'utf-8') {
  const cs = (charset || 'utf-8').trim().toLowerCase().replace(/^["']|["']$/g, '');
  try {
    return new TextDecoder(cs).decode(bytes);
  } catch {
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      let out = '';
      for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
      return out;
    }
  }
}

function base64ToBytes(raw) {
  const cleaned = raw.replace(/[^A-Za-z0-9+/=]/g, '');
  if (!cleaned) return new Uint8Array(0);
  const rem = cleaned.length % 4;
  const padded = rem === 0 ? cleaned : cleaned + '='.repeat(4 - rem);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

function decodeBase64Text(raw, charset = 'utf-8') {
  const bytes = base64ToBytes(raw);
  return bytes.length ? decodeBytes(bytes, charset) : '';
}

function hexVal(code) {
  if (code >= 48 && code <= 57) return code - 48; // 0-9
  if (code >= 65 && code <= 70) return code - 55; // A-F
  if (code >= 97 && code <= 102) return code - 87; // a-f
  return -1;
}

function decodeQuotedPrintable(str, charset = 'utf-8') {
  if (!str) return '';
  const cleaned = str.replace(/=\r?\n/g, '');
  const len = cleaned.length;
  let out = '';
  let byteBuf = [];

  const flushBytes = () => {
    if (byteBuf.length === 0) return;
    out += decodeBytes(Uint8Array.from(byteBuf), charset);
    byteBuf = [];
  };

  for (let i = 0; i < len; i++) {
    const code = cleaned.charCodeAt(i);
    if (code === 61 && i + 2 < len) {
      const hi = hexVal(cleaned.charCodeAt(i + 1));
      const lo = hexVal(cleaned.charCodeAt(i + 2));
      if (hi !== -1 && lo !== -1) {
        byteBuf.push((hi << 4) | lo);
        i += 2;
        continue;
      }
    }
    if (code <= 127) {
      byteBuf.push(code);
    } else {
      // Non-ASCII character was already decoded to Unicode by the UTF-8 stream decoder
      flushBytes();
      out += cleaned[i];
    }
  }
  flushBytes();
  return out;
}

function decodeQWordToBytes(data) {
  const bytes = [];
  const len = data.length;
  for (let i = 0; i < len; i++) {
    const code = data.charCodeAt(i);
    if (code === 95) { // '_'
      bytes.push(32);
    } else if (code === 61 && i + 2 < len) {
      const hi = hexVal(data.charCodeAt(i + 1));
      const lo = hexVal(data.charCodeAt(i + 2));
      if (hi !== -1 && lo !== -1) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
      bytes.push(code);
    } else {
      bytes.push(code & 0xff);
    }
  }
  return Uint8Array.from(bytes);
}

function decodeMimeHeader(str) {
  if (!str || !str.includes('=?')) return str || '';
  // RFC 2047 §6.2: linear whitespace between adjacent encoded-words is ignored
  const collapsed = str.replace(/\?=[ \t\r\n]+=\?/g, '?==?');
  const tokenRe = /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi;

  let result = '';
  let lastIdx = 0;
  let pendingCharset = null;
  let pendingChunks = [];

  const flushPending = () => {
    if (!pendingChunks.length) return;
    let total = 0;
    for (const c of pendingChunks) total += c.length;
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of pendingChunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    result += decodeBytes(merged, pendingCharset || 'utf-8');
    pendingCharset = null;
    pendingChunks = [];
  };

  let m;
  while ((m = tokenRe.exec(collapsed)) !== null) {
    if (m.index > lastIdx) {
      flushPending();
      result += collapsed.slice(lastIdx, m.index);
    }
    const charset = m[1].split('*')[0].trim().toLowerCase() || 'utf-8';
    const enc = m[2].toUpperCase();
    const data = m[3];
    let bytes;
    try {
      bytes = enc === 'B' ? base64ToBytes(data) : decodeQWordToBytes(data);
    } catch {
      flushPending();
      result += m[0];
      lastIdx = tokenRe.lastIndex;
      continue;
    }
    if (pendingCharset && pendingCharset !== charset) {
      flushPending();
    }
    pendingCharset = charset;
    pendingChunks.push(bytes);
    lastIdx = tokenRe.lastIndex;
  }

  flushPending();
  if (lastIdx < collapsed.length) {
    result += collapsed.slice(lastIdx);
  }
  return result;
}

function decodeRfc2231Value(rawVal) {
  const val = rawVal.trim().replace(/^["']|["']$/g, '');
  const parts = val.split("'");
  if (parts.length >= 3) {
    const charset = parts[0] || 'utf-8';
    const encoded = parts.slice(2).join("'");
    const bytes = [];
    for (let i = 0; i < encoded.length; i++) {
      if (encoded.charCodeAt(i) === 37 && i + 2 < encoded.length) {
        const hi = hexVal(encoded.charCodeAt(i + 1));
        const lo = hexVal(encoded.charCodeAt(i + 2));
        if (hi !== -1 && lo !== -1) {
          bytes.push((hi << 4) | lo);
          i += 2;
          continue;
        }
      }
      bytes.push(encoded.charCodeAt(i) & 0xff);
    }
    return decodeBytes(Uint8Array.from(bytes), charset);
  }
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function extractHeaderParam(headerValue, paramName) {
  if (!headerValue) return '';
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 1) RFC 2231 extended parameter: param*=charset'lang'value
  const extRe = new RegExp(`(?:^|;)\\s*${escaped}\\*\\s*=\\s*(?:"([^"]*)"|([^;\\r\\n]+))`, 'i');
  const extMatch = headerValue.match(extRe);
  if (extMatch) {
    return decodeRfc2231Value(extMatch[1] ?? extMatch[2] ?? '').trim();
  }

  // 2) RFC 2231 multi-section continuations: param*0*=...; param*1=...
  const contRe = new RegExp(`(?:^|;)\\s*${escaped}\\*(\\d+)(\\*?)\\s*=\\s*(?:"([^"]*)"|([^;\\r\\n]+))`, 'gi');
  const sections = [];
  let cm;
  while ((cm = contRe.exec(headerValue)) !== null) {
    sections.push({
      idx: parseInt(cm[1], 10),
      encoded: cm[2] === '*',
      val: (cm[3] ?? cm[4] ?? '').trim(),
    });
  }
  if (sections.length > 0) {
    sections.sort((a, b) => a.idx - b.idx);
    const joined = sections.map((s) => s.val).join('');
    return sections[0].encoded ? decodeRfc2231Value(joined).trim() : decodeMimeHeader(joined).trim();
  }

  // 3) Standard parameter: param="value" or param=value
  const stdRe = new RegExp(`(?:^|;)\\s*${escaped}\\s*=\\s*(?:"((?:\\\\.|[^"])*)"|([^;\\r\\n]+))`, 'i');
  const stdMatch = headerValue.match(stdRe);
  if (!stdMatch) return '';
  const raw = stdMatch[1] !== undefined
    ? stdMatch[1].replace(/\\(.)/g, '$1')
    : (stdMatch[2] || '').trim();
  return decodeMimeHeader(raw).trim();
}

function parseHeaderLines(lines) {
  const map = new Map();
  let curKey = '';
  let curVal = '';

  const commit = () => {
    if (!curKey) return;
    if (!map.has(curKey)) {
      map.set(curKey, curVal.trim());
    } else if (curKey === 'x-gmail-labels') {
      map.set(curKey, `${map.get(curKey)},${curVal.trim()}`);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const first = line.charCodeAt(0);
    if ((first === 32 || first === 9) && curKey) {
      curVal += ' ' + line.trim();
      continue;
    }
    commit();
    const colon = line.indexOf(':');
    if (colon === -1) {
      curKey = '';
      curVal = '';
      continue;
    }
    curKey = line.slice(0, colon).trim().toLowerCase();
    curVal = line.slice(colon + 1).trim();
  }
  commit();
  return map;
}

function parseGmailLabels(rawHeader) {
  if (!rawHeader) return ['Inbox'];
  const decoded = decodeMimeHeader(rawHeader);
  const labels = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < decoded.length; i++) {
    const ch = decoded[i];
    if (ch === '"') {
      if (inQuotes && decoded[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      const lbl = cur.trim();
      if (lbl) labels.push(lbl);
      cur = '';
    } else {
      cur += ch;
    }
  }
  const last = cur.trim();
  if (last) labels.push(last);

  const filtered = labels.filter((l) => {
    const low = l.toLowerCase();
    return low !== 'opened' && low !== 'unread';
  });
  return filtered.length > 0 ? filtered : ['Inbox'];
}

function extractDisplayName(from) {
  const str = (from || '').trim();
  if (!str) return 'Unknown sender';
  const m = str.match(/^"?([^"<]+)"?\s*</);
  if (m) return m[1].trim();
  const angle = str.match(/<([^>]+)>/);
  if (angle) return angle[1].split('@')[0].trim() || angle[1];
  return str.split('@')[0].trim() || str;
}

function normalizeThreadSubject(subject) {
  const cleaned = (subject || '')
    .replace(/^(?:(?:re|fwd|fw)\s*(?:\[\d+\])?\s*:\s*)+/i, '')
    .trim();
  return cleaned || '(No subject)';
}

function stripHtml(html) {
  if (!html) return '';
  return html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote)>/gi, '\n\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&rsquo;|&lsquo;/gi, "'")
    .replace(/&rdquo;|&ldquo;/gi, '"')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try {
        return String.fromCodePoint(parseInt(hex, 16));
      } catch {
        return '';
      }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try {
        return String.fromCodePoint(parseInt(dec, 10));
      } catch {
        return '';
      }
    })
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function parseEnvelopeDate(fromLine) {
  if (!fromLine) return NaN;
  // "From 1849201948102@xxx Mon Jan 15 09:42:10 +0000 2024" -> "Mon Jan 15 09:42:10 +0000 2024"
  const m = fromLine.match(/^From\s+\S+\s+(.+)$/);
  if (!m) return NaN;
  return Date.parse(m[1].trim());
}

function fallbackAttachmentName(mimeType, idx) {
  const map = {
    'application/pdf': 'pdf',
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'video/mp4': 'mp4',
    'audio/mpeg': 'mp3',
    'application/zip': 'zip',
    'text/csv': 'csv',
  };
  const ext = map[(mimeType || '').toLowerCase()] || 'bin';
  return `attachment-${idx}.${ext}`;
}

function isMboxBoundaryLine(line, hasStartedAnyMessage) {
  if (!line.startsWith('From ')) return false;
  if (!hasStartedAnyMessage) return true;
  return /^From \S+ /.test(line);
}

function unescapeMboxFrom(line) {
  // Standard mboxo / mboxrd unescaping: ">From " -> "From ", ">>From " -> ">From "
  if (line.length >= 6 && line.charCodeAt(0) === 62 && /^>+From /.test(line)) {
    return line.slice(1);
  }
  return line;
}

function createMboxStateMachine(metaBase, options = {}) {
  const maxBodyChars = Number.isFinite(options.maxBodyChars) && options.maxBodyChars > 0
    ? options.maxBodyChars
    : 48000;

  const items = [];
  const labelCounts = new Map();
  const senderCounts = new Map();
  const threadMap = new Map();

  let hasStartedAnyMessage = false;
  let skippedAttachmentBytes = 0;
  let totalAttachments = 0;
  let msg = null;

  function createEmptyPart(mode) {
    return {
      mode, // 'preamble' | 'headers' | 'text' | 'skip'
      headerLines: mode === 'headers' ? [] : null,
      headerChars: 0,
      mimeType: 'text/plain',
      charset: 'utf-8',
      encoding: '',
      chunks: mode === 'text' ? [] : null,
      rawChars: 0,
      truncated: false,
      isAttachment: false,
      attachmentRecord: null,
      skippedBase64Chars: 0,
      skippedBase64Pad: 0,
      skippedRawBytes: 0,
    };
  }

  function startMessage(fromLine) {
    if (msg) finalizeMessage();
    hasStartedAnyMessage = true;
    msg = {
      fromLine,
      inHeaders: true,
      headerLines: [],
      headerChars: 0,
      headers: null,
      boundaryStack: [],
      activePart: null,
      plainParts: [],
      htmlParts: [],
      plainCharsUsed: 0,
      htmlCharsUsed: 0,
      hasNonEmptyPlain: false,
      bodyTruncated: false,
      attachments: [],
      attachmentNameSet: new Set(),
    };
  }

  function configurePartFromHeaders(headers, isTopLevel) {
    const contentType = headers.get('content-type') || '';
    const encoding = (headers.get('content-transfer-encoding') || '').trim().toLowerCase();
    const disposition = headers.get('content-disposition') || '';

    const mimeType = (contentType.split(';')[0] || (isTopLevel ? 'text/plain' : 'text/plain'))
      .trim()
      .toLowerCase() || 'text/plain';
    const charset = extractHeaderParam(contentType, 'charset') || 'utf-8';
    const boundary = extractHeaderParam(contentType, 'boundary');
    const dispositionType = (disposition.split(';')[0] || '').trim().toLowerCase();
    const filename = extractHeaderParam(disposition, 'filename')
      || extractHeaderParam(contentType, 'name')
      || '';

    // 1) Nested or top-level multipart container
    if (mimeType.startsWith('multipart/') && boundary && msg.boundaryStack.length < MAX_MULTIPART_DEPTH) {
      msg.boundaryStack.push({
        boundary,
        dashBoundary: `--${boundary}`,
        endBoundary: `--${boundary}--`,
        subtype: mimeType.slice('multipart/'.length),
      });
      msg.activePart = createEmptyPart('preamble');
      return;
    }

    // 2) Attachment or binary MIME part — NEVER buffer payload lines in RAM
    const isExplicitAttachment = dispositionType === 'attachment';
    const isBinaryMime = BINARY_MIME_RE.test(mimeType);
    const isNonBodyText = mimeType.startsWith('text/')
      && mimeType !== 'text/plain'
      && mimeType !== 'text/html'
      && (Boolean(filename) || isExplicitAttachment);

    if (isExplicitAttachment || isBinaryMime || isNonBodyText) {
      const part = createEmptyPart('skip');
      part.mimeType = mimeType;
      part.encoding = encoding;
      part.isAttachment = true;

      // Record attachment metadata when filename is present or part is an explicit attachment / non-inline binary
      if (filename || isExplicitAttachment || (isBinaryMime && dispositionType !== 'inline')) {
        const name = filename || fallbackAttachmentName(mimeType, msg.attachments.length + 1);
        const att = {
          name,
          mime: mimeType && mimeType !== 'application/octet-stream' ? mimeType : guessMime(name),
          size: 0,
          url: null,
        };
        msg.attachments.push(att);
        msg.attachmentNameSet.add(name);
        part.attachmentRecord = att;
      }
      msg.activePart = part;
      return;
    }

    // 3) Text body part (text/plain or text/html)
    const isHtml = mimeType === 'text/html';
    const parentFrame = msg.boundaryStack.length > 0
      ? msg.boundaryStack[msg.boundaryStack.length - 1]
      : null;

    // If inside multipart/alternative and we already captured non-empty text/plain, skip HTML part
    if (isHtml && parentFrame && parentFrame.subtype === 'alternative' && msg.hasNonEmptyPlain) {
      const part = createEmptyPart('skip');
      part.mimeType = mimeType;
      part.encoding = encoding;
      msg.activePart = part;
      return;
    }

    // Non-plain, non-html text/* (e.g. text/calendar without filename): skip without buffering
    if (mimeType !== 'text/plain' && mimeType !== 'text/html') {
      const part = createEmptyPart('skip');
      part.mimeType = mimeType;
      part.encoding = encoding;
      msg.activePart = part;
      return;
    }

    const part = createEmptyPart('text');
    part.mimeType = mimeType;
    part.charset = charset;
    part.encoding = encoding;
    msg.activePart = part;
  }

  function finalizeActivePart() {
    if (!msg || !msg.activePart) return;
    const part = msg.activePart;
    msg.activePart = null;

    if (part.mode === 'skip') {
      let bytes = 0;
      if (part.encoding === 'base64') {
        bytes = Math.max(0, Math.floor((part.skippedBase64Chars * 3) / 4) - part.skippedBase64Pad);
      } else {
        bytes = part.skippedRawBytes;
      }
      if (part.isAttachment) {
        skippedAttachmentBytes += bytes;
        if (part.attachmentRecord) {
          part.attachmentRecord.size = bytes;
        }
      }
      return;
    }

    if (part.mode !== 'text' || !part.chunks || part.chunks.length === 0) return;

    const raw = part.chunks.join('\n');
    part.chunks = null;

    let decoded = raw;
    if (part.encoding === 'quoted-printable') {
      decoded = decodeQuotedPrintable(raw, part.charset);
    } else if (part.encoding === 'base64') {
      decoded = decodeBase64Text(raw, part.charset);
    }

    if (part.truncated) {
      msg.bodyTruncated = true;
    }

    if (part.mimeType === 'text/html') {
      if (!msg.hasNonEmptyPlain && msg.htmlCharsUsed < MAX_PART_RAW_CHARS) {
        const remaining = MAX_PART_RAW_CHARS - msg.htmlCharsUsed;
        const slice = decoded.length > remaining ? decoded.slice(0, remaining) : decoded;
        msg.htmlParts.push(slice);
        msg.htmlCharsUsed += slice.length;
      }
    } else {
      if (msg.plainCharsUsed < MAX_PART_RAW_CHARS) {
        const remaining = MAX_PART_RAW_CHARS - msg.plainCharsUsed;
        const slice = decoded.length > remaining ? decoded.slice(0, remaining) : decoded;
        msg.plainParts.push(slice);
        msg.plainCharsUsed += slice.length;
        if (slice.trim().length > 0) {
          msg.hasNonEmptyPlain = true;
          // Free any buffered HTML fallback now that we have plain text
          if (msg.htmlParts.length > 0) {
            msg.htmlParts.length = 0;
            msg.htmlCharsUsed = 0;
          }
        }
      }
    }
  }

  function finalizeMessage() {
    if (!msg) return;
    if (msg.inHeaders) {
      msg.headers = parseHeaderLines(msg.headerLines);
      msg.headerLines = null;
      msg.inHeaders = false;
    } else {
      finalizeActivePart();
    }

    const headers = msg.headers || new Map();
    const subject = decodeMimeHeader(headers.get('subject') || '(No subject)').trim() || '(No subject)';
    const from = decodeMimeHeader(headers.get('from') || 'Unknown sender').trim() || 'Unknown sender';
    const to = decodeMimeHeader(headers.get('to') || '').trim();
    const messageId = (headers.get('message-id') || '').trim();
    const dateHeader = headers.get('date') || '';

    let timestamp = Date.parse(dateHeader);
    if (Number.isNaN(timestamp)) {
      timestamp = parseEnvelopeDate(msg.fromLine);
    }
    if (Number.isNaN(timestamp)) {
      timestamp = Date.now();
    }

    const labels = parseGmailLabels(headers.get('x-gmail-labels') || '');
    for (const lbl of labels) {
      labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
    }

    let bodyText = '';
    if (msg.hasNonEmptyPlain) {
      bodyText = msg.plainParts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    } else if (msg.htmlParts.length > 0) {
      bodyText = stripHtml(msg.htmlParts.join('\n'));
    } else if (msg.plainParts.length > 0) {
      bodyText = msg.plainParts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
    }

    if (bodyText.length > maxBodyChars) {
      bodyText = `${bodyText.slice(0, maxBodyChars).trimEnd()}\n\n[Message truncated for display]`;
    } else if (msg.bodyTruncated && bodyText.length > 0) {
      bodyText = `${bodyText}\n\n[Message truncated for display]`;
    }

    const sender = extractDisplayName(from);
    senderCounts.set(sender, (senderCounts.get(sender) || 0) + 1);

    const threadTitle = normalizeThreadSubject(subject);
    const threadKey = threadTitle.toLowerCase();
    let thread = threadMap.get(threadKey);
    if (!thread) {
      thread = {
        id: `thread-${threadMap.size + 1}`,
        title: threadTitle,
        count: 0,
        timestamp,
        dateDisplay: formatDateKey(timestamp),
      };
      threadMap.set(threadKey, thread);
    }
    thread.count += 1;
    if (timestamp > thread.timestamp) {
      thread.timestamp = timestamp;
      thread.dateDisplay = formatDateKey(timestamp);
    }

    totalAttachments += msg.attachments.length;
    const seq = items.length + 1;

    items.push({
      id: `mbox-${seq}`,
      index: seq,
      messageId,
      timestamp,
      dateDisplay: formatDateKey(timestamp),
      timeDisplay: formatTimeShort(timestamp),
      sender,
      senderFull: from,
      recipient: to,
      subject,
      labels,
      bodyText,
      attachments: msg.attachments,
      bookmarked: false,
    });

    // Release all temporary buffers for this message immediately
    msg = null;
  }

  function feedLine(line) {
    if (isMboxBoundaryLine(line, hasStartedAnyMessage)) {
      startMessage(line);
      return;
    }

    if (!msg) {
      // Skip leading blank lines before the first message; if a raw RFC 2822 message
      // without a leading "From " line is supplied, begin parsing at its first header.
      if (!line.trim()) return;
      if (/^[A-Za-z0-9-]+:\s/.test(line)) {
        startMessage('');
      } else {
        return;
      }
    }

    if (msg.inHeaders) {
      if (line === '') {
        msg.headers = parseHeaderLines(msg.headerLines);
        msg.headerLines = null;
        msg.inHeaders = false;
        configurePartFromHeaders(msg.headers, true);
        return;
      }
      if (msg.headerChars < MAX_HEADER_CHARS) {
        msg.headerLines.push(line);
        msg.headerChars += line.length + 1;
      }
      return;
    }

    // Fast MIME boundary check (only when inside multipart and line begins with '--')
    if (msg.boundaryStack.length > 0 && line.length >= 3 && line.charCodeAt(0) === 45 && line.charCodeAt(1) === 45) {
      const trimmed = line.trimEnd();
      for (let k = msg.boundaryStack.length - 1; k >= 0; k--) {
        const frame = msg.boundaryStack[k];
        if (trimmed === frame.dashBoundary) {
          finalizeActivePart();
          msg.boundaryStack.length = k + 1;
          msg.activePart = createEmptyPart('headers');
          return;
        }
        if (trimmed === frame.endBoundary) {
          finalizeActivePart();
          msg.boundaryStack.length = k;
          msg.activePart = createEmptyPart('preamble');
          return;
        }
      }
    }

    const part = msg.activePart;
    if (!part || part.mode === 'preamble') return;

    if (part.mode === 'headers') {
      if (line === '') {
        const partHeaders = parseHeaderLines(part.headerLines);
        part.headerLines = null;
        configurePartFromHeaders(partHeaders, false);
        return;
      }
      if (part.headerChars < MAX_PART_HEADER_CHARS) {
        part.headerLines.push(line);
        part.headerChars += line.length + 1;
      }
      return;
    }

    if (part.mode === 'skip') {
      // Zero-allocation accounting of skipped attachment/binary payload lines
      if (part.encoding === 'base64') {
        let end = line.length;
        while (end > 0) {
          const c = line.charCodeAt(end - 1);
          if (c === 32 || c === 9) end--;
          else break;
        }
        let start = 0;
        while (start < end) {
          const c = line.charCodeAt(start);
          if (c === 32 || c === 9) start++;
          else break;
        }
        const n = end - start;
        if (n > 0) {
          let pad = 0;
          if (line.charCodeAt(end - 1) === 61) pad++;
          if (n >= 2 && line.charCodeAt(end - 2) === 61) pad++;
          part.skippedBase64Chars += n;
          part.skippedBase64Pad += pad;
        }
      } else {
        part.skippedRawBytes += line.length + 1;
      }
      return;
    }

    // part.mode === 'text'
    const cleanLine = unescapeMboxFrom(line);

    // Compatibility with plain-text samples that include inline Content-Disposition attachment notices
    if (msg.boundaryStack.length === 0 && /filename\s*\*?\s*=/i.test(cleanLine)) {
      const inlineName = extractHeaderParam(cleanLine, 'filename');
      if (inlineName && !msg.attachmentNameSet.has(inlineName)) {
        msg.attachmentNameSet.add(inlineName);
        msg.attachments.push({
          name: inlineName,
          mime: guessMime(inlineName),
          size: 0,
          url: null,
        });
      }
    }

    if (part.rawChars < MAX_PART_RAW_CHARS) {
      const remaining = MAX_PART_RAW_CHARS - part.rawChars;
      if (cleanLine.length + 1 > remaining) {
        part.chunks.push(cleanLine.slice(0, Math.max(0, remaining)));
        part.rawChars = MAX_PART_RAW_CHARS;
        part.truncated = true;
      } else {
        part.chunks.push(cleanLine);
        part.rawChars += cleanLine.length + 1;
      }
    } else {
      part.truncated = true;
    }
  }

  function accountOversizedSegment(segmentLen) {
    if (!msg || msg.inHeaders || !msg.activePart) return;
    const part = msg.activePart;
    if (part.mode === 'skip') {
      if (part.encoding === 'base64') {
        part.skippedBase64Chars += segmentLen;
      } else {
        part.skippedRawBytes += segmentLen;
      }
    } else if (part.mode === 'text') {
      part.truncated = true;
    }
  }

  function finalize() {
    finalizeMessage();

    if (items.length === 0) {
      throw new Error('No email messages found in this .mbox file.');
    }

    items.sort((a, b) => b.timestamp - a.timestamp);

    const folders = [...labelCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    const senders = [...senderCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    const threads = [...threadMap.values()].sort((a, b) => b.timestamp - a.timestamp);

    const minDate = items[items.length - 1]?.timestamp || Date.now();
    const maxDate = items[0]?.timestamp || Date.now();
    const title = (metaBase?.fileName || 'Gmail Takeout archive').replace(/\.mbox$/i, '');

    return {
      type: 'mbox',
      typeLabel: 'Gmail Takeout archive',
      label: 'Gmail Takeout (MBOX)',
      title,
      meta: metaBase,
      items,
      facets: {
        folders,
        senders,
        threads,
        minDate,
        maxDate,
      },
      stats: {
        count: items.length,
        sendersCount: senders.length,
        mediaCount: totalAttachments,
        dateStart: minDate,
        dateEnd: maxDate,
        foldersCount: folders.length,
        skippedAttachmentBytes,
      },
    };
  }

  return {
    feedLine,
    accountOversizedSegment,
    finalize,
    getMessageCount: () => items.length,
    isSkippingPayload: () => Boolean(msg && !msg.inHeaders && msg.activePart && msg.activePart.mode === 'skip'),
    isTextCapped: () => Boolean(msg && !msg.inHeaders && msg.activePart && msg.activePart.mode === 'text' && msg.activePart.rawChars >= MAX_PART_RAW_CHARS),
  };
}

/**
 * Stream-parse a Gmail Takeout / RFC 4155 `.mbox` ReadableStream without buffering
 * the whole file or binary attachments in memory.
 */
export async function parseMboxStream(readableStream, metaBase, options = {}) {
  const {
    totalBytes = metaBase?.fileSize || 0,
    onProgress = null,
    maxBodyChars = 48000,
  } = options;

  const parser = createMboxStateMachine(metaBase, { maxBodyChars });
  const reader = readableStream.getReader();
  const decoder = new TextDecoder('utf-8');

  let carry = '';
  let droppingOversizedLine = false;
  let loadedBytes = 0;
  let lastProgressBytes = 0;
  let lastProgressAt = nowMs();
  let lastYieldAt = lastProgressAt;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      loadedBytes += value.byteLength;
      const decoded = decoder.decode(value, { stream: true });

      let text = carry ? carry + decoded : decoded;
      let start = 0;
      let nlIdx;

      while ((nlIdx = text.indexOf('\n', start)) !== -1) {
        if (droppingOversizedLine) {
          parser.accountOversizedSegment(nlIdx - start + 1);
          droppingOversizedLine = false;
        } else {
          const end = nlIdx > start && text.charCodeAt(nlIdx - 1) === 13 ? nlIdx - 1 : nlIdx;
          parser.feedLine(text.slice(start, end));
        }
        start = nlIdx + 1;
      }

      carry = start < text.length ? text.slice(start) : '';

      // Guard against pathological multi-megabyte single lines without newlines
      if (carry.length > MAX_CARRY_LINE_CHARS) {
        if (droppingOversizedLine) {
          parser.accountOversizedSegment(carry.length);
          carry = '';
        } else if (parser.isSkippingPayload() || parser.isTextCapped()) {
          parser.accountOversizedSegment(carry.length);
          carry = '';
          droppingOversizedLine = true;
        } else {
          parser.feedLine(carry);
          carry = '';
          droppingOversizedLine = true;
        }
      }

      const now = nowMs();
      const shouldReport = onProgress && (
        loadedBytes - lastProgressBytes >= PROGRESS_BYTE_INTERVAL ||
        now - lastProgressAt >= PROGRESS_TIME_INTERVAL_MS
      );

      if (shouldReport) {
        lastProgressBytes = loadedBytes;
        lastProgressAt = now;
        const messageCount = parser.getMessageCount();
        const percent = totalBytes > 0
          ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100))
          : 0;
        onProgress({
          stage: 'mbox',
          phase: 'Streaming MBOX archive...',
          loadedBytes,
          bytesRead: loadedBytes,
          totalBytes,
          percent,
          messageCount,
          recordsScanned: messageCount,
        });
      }

      if (now - lastYieldAt >= PROGRESS_TIME_INTERVAL_MS) {
        lastYieldAt = now;
        await yieldToMain();
      }
    }

    const tail = decoder.decode();
    if (tail) carry += tail;
    if (carry.length > 0) {
      if (droppingOversizedLine) {
        parser.accountOversizedSegment(carry.length);
      } else {
        const cleanTail = carry.endsWith('\r') ? carry.slice(0, -1) : carry;
        parser.feedLine(cleanTail);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const dataset = parser.finalize();

  if (onProgress) {
    const finalBytes = totalBytes > 0 ? Math.max(loadedBytes, totalBytes) : loadedBytes;
    onProgress({
      stage: 'mbox',
      phase: 'Streaming MBOX archive...',
      loadedBytes: finalBytes,
      bytesRead: finalBytes,
      totalBytes: totalBytes || finalBytes,
      percent: 100,
      messageCount: dataset.items.length,
      recordsScanned: dataset.items.length,
    });
  }

  return dataset;
}

/**
 * Convenience synchronous wrapper for small strings and built-in sample archives,
 * using the exact same streaming single-message state machine.
 */
export function parseMboxText(text, metaBase, options = {}) {
  const parser = createMboxStateMachine(metaBase, options);
  const src = String(text || '');
  let start = 0;
  let nlIdx;

  while ((nlIdx = src.indexOf('\n', start)) !== -1) {
    const end = nlIdx > start && src.charCodeAt(nlIdx - 1) === 13 ? nlIdx - 1 : nlIdx;
    parser.feedLine(src.slice(start, end));
    start = nlIdx + 1;
  }
  if (start < src.length) {
    const end = src.endsWith('\r') ? src.length - 1 : src.length;
    parser.feedLine(src.slice(start, end));
  }

  return parser.finalize();
}
