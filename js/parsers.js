import { readZipEntries, guessMime } from './zip.js';
import { parseAppleHealthStream } from './apple-health.js';
import { parseMboxStream, parseMboxText } from './mbox-stream.js';
import {
  isMetaDmJson,
  parseMetaDmJson,
  isTelegramJson,
  parseTelegramJson,
  isAndroidSmsXml,
  parseAndroidSmsXml,
} from './social-parsers.js';

const LARGE_HASH_THRESHOLD = 32 * 1024 * 1024; // 32 MB

export async function sha256Hex(input) {
  let buffer;
  if (typeof input === 'string') {
    buffer = new TextEncoder().encode(input);
  } else if (input instanceof ArrayBuffer) {
    buffer = input;
  } else if (input instanceof Uint8Array) {
    buffer = input;
  } else if (typeof Blob !== 'undefined' && input instanceof Blob) {
    if (input.size > LARGE_HASH_THRESHOLD) {
      // Sampled 8MB head + tail + file size fingerprint prevents OOM on 200MB-2GB Apple Health exports
      const chunkLen = 4 * 1024 * 1024;
      const head = new Uint8Array(await input.slice(0, chunkLen).arrayBuffer());
      const tail = new Uint8Array(await input.slice(Math.max(0, input.size - chunkLen), input.size).arrayBuffer());
      const header = new TextEncoder().encode(`folio-sampled-v1:${input.size}:`);
      const combined = new Uint8Array(header.length + head.length + tail.length);
      combined.set(header, 0);
      combined.set(head, header.length);
      combined.set(tail, header.length + head.length);
      buffer = combined;
    } else {
      buffer = await input.arrayBuffer();
    }
  } else if (input && typeof input.arrayBuffer === 'function') {
    buffer = await input.arrayBuffer();
  } else {
    buffer = new Uint8Array(0);
  }
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function parseDroppedFile(file, onProgress = null) {
  const name = file.name || 'export';
  const lower = name.toLowerCase();
  const sha256 = await sha256Hex(file);
  const metaBase = {
    fileName: name,
    fileSize: file.size,
    sha256,
    sha256Sampled: file.size > LARGE_HASH_THRESHOLD,
    loadedAt: Date.now(),
    isSample: false,
  };

  if (lower.endsWith('.zip')) {
    const entries = await readZipEntries(file);

    const buildZipMediaMap = (excludeSet = new Set()) => {
      const mediaMap = new Map();
      for (const entry of entries) {
        if (excludeSet.has(entry)) continue;
        mediaMap.set(entry.name.toLowerCase(), entry);
        if (!mediaMap.has(entry.baseName.toLowerCase())) {
          mediaMap.set(entry.baseName.toLowerCase(), entry);
        }
      }
      return mediaMap;
    };

    // 1) Check for Apple Health export inside ZIP (must check before generic .txt fallback)
    const appleHealthXml = entries.find((e) => /(^|\/)apple_health_export\/export\.xml$/i.test(e.name))
      || entries.find((e) => /(^|\/)export\.xml$/i.test(e.name));
    if (appleHealthXml) {
      const ecgEntries = entries.filter((e) => /(^|\/)electrocardiograms\/[^/]+\.csv$/i.test(e.name));
      const stream = await appleHealthXml.getStream();
      return parseAppleHealthStream(stream, metaBase, {
        totalBytes: appleHealthXml.uncompressedSize || file.size,
        ecgEntries,
        onProgress,
      });
    }

    // 2) Check for ChatGPT / Claude conversations.json
    const convJson = entries.filter((e) => /conversations(-\d+)?\.json$/i.test(e.baseName));
    if (convJson.length > 0) {
      const merged = [];
      for (const entry of convJson) {
        const parsed = JSON.parse(await entry.getText());
        if (Array.isArray(parsed)) merged.push(...parsed);
      }
      return parseAiExportJson(merged, metaBase);
    }

    // 3) Check for Telegram Desktop result.json inside ZIP
    const telegramJson = entries.find((e) => /(^|\/)result\.json$/i.test(e.name));
    if (telegramJson) {
      try {
        const parsed = JSON.parse(await telegramJson.getText());
        if (isTelegramJson(parsed)) {
          return parseTelegramJson(parsed, metaBase, buildZipMediaMap(new Set([telegramJson])));
        }
      } catch {
        // Fall through to other ZIP checks
      }
    }

    // 4) Check for Instagram / Facebook DM message_*.json inside ZIP
    const metaJsonEntries = entries.filter((e) => /(^|\/)message(_\d+)?\.json$/i.test(e.name));
    if (metaJsonEntries.length > 0) {
      const filesOrObjects = [];
      for (const entry of metaJsonEntries) {
        try {
          const parsed = JSON.parse(await entry.getText());
          if (isMetaDmJson(parsed)) {
            filesOrObjects.push({ threadPath: entry.name, data: parsed });
          }
        } catch {
          // Skip malformed JSON fragments
        }
      }
      if (filesOrObjects.length > 0) {
        return parseMetaDmJson(filesOrObjects, metaBase, buildZipMediaMap(new Set(metaJsonEntries)));
      }
    }

    // 5) Check for Gmail Takeout .mbox inside ZIP (streamed to handle multi-GB archives)
    const mboxEntry = entries.find((e) => e.name.toLowerCase().endsWith('.mbox'));
    if (mboxEntry) {
      const stream = await mboxEntry.getStream();
      return parseMboxStream(stream, metaBase, {
        totalBytes: mboxEntry.uncompressedSize || file.size,
        onProgress,
      });
    }

    // 6) Check for Android SMS Backup & Restore XML inside ZIP
    const smsXmlEntry = entries.find((e) => e.name.toLowerCase().endsWith('.xml'));
    if (smsXmlEntry) {
      const xmlText = await smsXmlEntry.getText();
      if (isAndroidSmsXml(xmlText.slice(0, 4096))) {
        return parseAndroidSmsXml(xmlText, metaBase);
      }
    }

    // 7) Check for WhatsApp export inside ZIP
    const chatTxt = entries.find((e) => /(^|\/)(_chat|whatsapp chat.*)\.txt$/i.test(e.name))
      || entries.find((e) => e.name.toLowerCase().endsWith('.txt'));
    if (chatTxt) {
      const text = await chatTxt.getText();
      const mediaMap = new Map();
      for (const entry of entries) {
        if (entry === chatTxt) continue;
        mediaMap.set(entry.baseName.toLowerCase(), entry);
      }
      return parseWhatsApp(text, metaBase, mediaMap);
    }

    throw new Error('Could not find a supported export (WhatsApp, Apple Health, Gmail MBOX, ChatGPT/Claude, Instagram/Facebook DM, Telegram, or Android SMS) inside this ZIP.');
  }

  // Standalone XML: Apple Health (streamed) or Android SMS Backup & Restore
  if (lower.endsWith('.xml')) {
    const headSample = await file.slice(0, 4096).text();
    if (/<HealthData\b/i.test(headSample) || /HKQuantityTypeIdentifier/i.test(headSample)) {
      return parseAppleHealthStream(file.stream(), metaBase, {
        totalBytes: file.size,
        ecgEntries: [],
        onProgress,
      });
    }
    if (isAndroidSmsXml(headSample)) {
      const xmlText = await file.text();
      return parseAndroidSmsXml(xmlText, metaBase);
    }
  }

  // Standalone .mbox: check header before loading file.text() so 1-4 GB Takeout files stream cleanly
  const headPeek = await file.slice(0, 1024).text();
  if (lower.endsWith('.mbox') || /^From \S+ /m.test(headPeek)) {
    return parseMboxStream(file.stream(), metaBase, {
      totalBytes: file.size,
      onProgress,
    });
  }

  const text = await file.text();
  if (lower.endsWith('.json') || text.trim().startsWith('[') || text.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (isMetaDmJson(parsed)) return parseMetaDmJson(parsed, metaBase);
      if (isTelegramJson(parsed)) return parseTelegramJson(parsed, metaBase);
      return parseAiExportJson(parsed, metaBase);
    } catch {
      // Fall through to WhatsApp check
    }
  }
  if (lower.endsWith('.txt') || looksLikeWhatsApp(text)) {
    return parseWhatsApp(text, metaBase);
  }

  throw new Error('Unsupported file format. Drop a WhatsApp .zip/.txt, Apple Health export.zip/.xml, Gmail .mbox, ChatGPT/Claude JSON, Instagram/Facebook DM JSON, Telegram result.json, or Android SMS XML.');
}

function looksLikeWhatsApp(text) {
  const sample = text.slice(0, 1200).replace(/[\u200e\u200f\u202a-\u202e]/g, '');
  return /^\[?\d{1,4}[\/.-]\d{1,2}[\/.-]\d{2,4},?\s+\d{1,2}:\d{2}/m.test(sample);
}

// Parse WhatsApp iOS and Android text exports
export async function parseWhatsApp(rawText, meta, mediaMap = new Map(), prebuiltMediaUrls = null) {
  const clean = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = clean.split('\n');

  // Matches iOS: [14/03/24, 09:12:04] Name: msg  and Android: 14/03/2024, 09:12 - Name: msg
  const iosRe = /^[\u200e\u200f\u202a-\u202e]*\[(\d{1,4}[\/.-]\d{1,2}[\/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]?[APMapm]{2})?)\]\s+([^:]+?):\s([\s\S]*)$/;
  const androidRe = /^[\u200e\u200f\u202a-\u202e]*(\d{1,4}[\/.-]\d{1,2}[\/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]?[APMapm]{2})?)\s+-\s+([^:]+?):\s([\s\S]*)$/;
  const systemRe = /^[\u200e\u200f\u202a-\u202e]*\[?(\d{1,4}[\/.-]\d{1,2}[\/.-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\u202f\u00a0]?[APMapm]{2})?)\]?(?:\s+-\s+|\s+)([\s\S]*)$/;

  const items = [];
  let current = null;
  const dateOrder = detectDateOrder(lines, iosRe, androidRe);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() && !current) continue;

    const match = line.match(iosRe) || line.match(androidRe);
    if (match) {
      if (current) {
        current.bodyText = current.bodyText.trimEnd();
        items.push(current);
      }
      const [, dateStr, timeStr, senderRaw, bodyRaw] = match;
      const timestamp = parseFlexibleDate(dateStr, timeStr, dateOrder);
      const sender = stripBidi(senderRaw).trim();
      const body = stripBidi(bodyRaw);
      current = {
        id: `wa-${items.length + 1}`,
        index: items.length + 1,
        timestamp,
        dateDisplay: formatDateKey(timestamp),
        timeDisplay: formatTimeShort(timestamp),
        sender,
        bodyText: body,
        attachments: [],
        bookmarked: false,
      };
    } else if (systemRe.test(line)) {
      // Flush current message and skip system/call notices so they never append to previous text
      if (current) {
        current.bodyText = current.bodyText.trimEnd();
        items.push(current);
        current = null;
      }
      continue;
    } else if (current) {
      current.bodyText += '\n' + stripBidi(line);
    }
  }
  if (current) {
    current.bodyText = current.bodyText.trimEnd();
    items.push(current);
  }

  if (items.length === 0) {
    throw new Error('No WhatsApp messages were recognized in this text file.');
  }

  // Extract attachment references and lazily wire blob/data URLs
  const attachRe = /<attached:\s*([^>]+)>|([^\s]+\.(?:jpg|jpeg|png|webp|gif|pdf|mp4|opus|m4a))\s*\(file attached\)/gi;
  const senderCounts = new Map();

  for (const item of items) {
    senderCounts.set(item.sender, (senderCounts.get(item.sender) || 0) + 1);
    const matches = [...item.bodyText.matchAll(attachRe)];
    if (matches.length > 0) {
      for (const m of matches) {
        const filename = (m[1] || m[2] || '').trim();
        const key = filename.toLowerCase();
        let url = null;
        if (prebuiltMediaUrls && prebuiltMediaUrls[filename]) {
          url = prebuiltMediaUrls[filename];
        } else if (mediaMap.has(key)) {
          try {
            url = await mediaMap.get(key).getBlobUrl(guessMime(filename));
          } catch {
            url = null;
          }
        }
        item.attachments.push({
          name: filename,
          mime: guessMime(filename),
          url,
        });
      }
      item.bodyText = item.bodyText.replace(attachRe, '').trim();
    }
  }

  const senders = [...senderCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));

  return {
    type: 'whatsapp',
    typeLabel: 'WhatsApp chat',
    meta,
    items,
    facets: {
      senders,
      primarySender: senders[0]?.name || '',
      minDate: items[0]?.timestamp || Date.now(),
      maxDate: items[items.length - 1]?.timestamp || Date.now(),
    },
  };
}

// Parse Gmail Takeout .mbox archives
export function parseMbox(rawText, meta) {
  const normalized = rawText.replace(/\r\n/g, '\n');
  const rawChunks = normalized.split(/^From [^\n]*\n/m).filter((c) => c.trim().length > 0);
  const items = [];
  const labelCounts = new Map();

  for (let i = 0; i < rawChunks.length; i++) {
    const chunk = rawChunks[i];
    const splitIdx = chunk.indexOf('\n\n');
    const headerBlock = splitIdx !== -1 ? chunk.slice(0, splitIdx) : chunk;
    const rawBody = splitIdx !== -1 ? chunk.slice(splitIdx + 2) : '';

    const headers = parseHeaders(headerBlock);
    const subject = decodeMimeHeader(headers.get('subject') || '(No subject)');
    const from = decodeMimeHeader(headers.get('from') || 'Unknown sender');
    const to = decodeMimeHeader(headers.get('to') || '');
    const dateHeader = headers.get('date') || '';
    const parsedDate = Date.parse(dateHeader);
    const timestamp = Number.isNaN(parsedDate) ? Date.now() : parsedDate;

    const rawLabels = headers.get('x-gmail-labels') || 'Inbox';
    const labels = rawLabels
      .split(',')
      .map((l) => l.trim().replace(/^"|"$/g, ''))
      .filter((l) => l && l.toLowerCase() !== 'opened' && l.toLowerCase() !== 'unread');

    if (labels.length === 0) labels.push('Inbox');
    for (const lbl of labels) {
      labelCounts.set(lbl, (labelCounts.get(lbl) || 0) + 1);
    }

    const bodyText = extractCleanEmailBody(rawBody, headers.get('content-type') || '', headers.get('content-transfer-encoding') || '');
    const attachmentNames = extractAttachmentNames(rawBody);

    items.push({
      id: `mbox-${i + 1}`,
      index: i + 1,
      timestamp,
      dateDisplay: formatDateKey(timestamp),
      timeDisplay: formatTimeShort(timestamp),
      sender: extractDisplayName(from),
      senderFull: from,
      recipient: to,
      subject,
      labels,
      bodyText: bodyText.trim(),
      attachments: attachmentNames.map((n) => ({ name: n, mime: guessMime(n), url: null })),
      bookmarked: false,
    });
  }

  if (items.length === 0) {
    throw new Error('No email messages found in this .mbox file.');
  }

  items.sort((a, b) => b.timestamp - a.timestamp);
  const folders = [...labelCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([name, count]) => ({ name, count }));

  return {
    type: 'mbox',
    typeLabel: 'Gmail Takeout archive',
    meta,
    items,
    facets: {
      folders,
      minDate: items[items.length - 1]?.timestamp || Date.now(),
      maxDate: items[0]?.timestamp || Date.now(),
    },
  };
}

// Parse ChatGPT (mapping tree) and Claude (chat_messages) conversations.json
export function parseAiExportJson(parsed, meta) {
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.conversations)
      ? parsed.conversations
      : [parsed];

  const threads = [];
  const flatItems = [];

  for (let t = 0; t < rawList.length; t++) {
    const conv = rawList[t];
    if (!conv || typeof conv !== 'object') continue;

    let messages = [];
    let sourceApp = 'ChatGPT';

    if (conv.mapping && typeof conv.mapping === 'object') {
      // OpenAI ChatGPT format
      sourceApp = 'ChatGPT';
      const nodes = [];
      let nodeId = conv.current_node;
      if (!nodeId || !conv.mapping[nodeId]) {
        // Fallback: find leaf node with latest timestamp
        const allNodes = Object.values(conv.mapping);
        const leaf = allNodes.find((n) => !n.children || n.children.length === 0);
        nodeId = leaf?.id;
      }
      const seen = new Set();
      while (nodeId && conv.mapping[nodeId] && !seen.has(nodeId)) {
        seen.add(nodeId);
        nodes.push(conv.mapping[nodeId]);
        nodeId = conv.mapping[nodeId].parent;
      }
      nodes.reverse();

      for (const node of nodes) {
        const msg = node.message;
        if (!msg || !msg.author) continue;
        const role = msg.author.role;
        if (role !== 'user' && role !== 'assistant') continue;
        const parts = msg.content?.parts;
        const text = Array.isArray(parts)
          ? parts.filter((p) => typeof p === 'string').join('\n').trim()
          : (typeof msg.content?.text === 'string' ? msg.content.text.trim() : '');
        if (!text) continue;
        const ts = msg.create_time ? Math.round(msg.create_time * 1000) : Math.round((conv.create_time || Date.now() / 1000) * 1000);
        messages.push({
          role: role === 'user' ? 'You' : 'ChatGPT',
          timestamp: ts,
          bodyText: text,
        });
      }
    } else if (Array.isArray(conv.chat_messages)) {
      // Claude export format
      sourceApp = 'Claude';
      for (const m of conv.chat_messages) {
        const text = (m.text || '').trim();
        if (!text) continue;
        const ts = m.created_at ? Date.parse(m.created_at) : Date.now();
        messages.push({
          role: m.sender === 'human' ? 'You' : 'Claude',
          timestamp: Number.isNaN(ts) ? Date.now() : ts,
          bodyText: text,
        });
      }
    }

    if (messages.length === 0) continue;

    const threadId = conv.id || conv.uuid || `thread-${t + 1}`;
    const title = conv.title || conv.name || `Untitled conversation ${t + 1}`;
    const createdTs = conv.create_time
      ? Math.round(conv.create_time * 1000)
      : conv.created_at
        ? Date.parse(conv.created_at)
        : messages[0].timestamp;

    threads.push({
      id: threadId,
      title,
      sourceApp,
      timestamp: createdTs,
      dateDisplay: formatDateKey(createdTs),
      messageCount: messages.length,
    });

    for (let mIdx = 0; mIdx < messages.length; mIdx++) {
      const m = messages[mIdx];
      flatItems.push({
        id: `${threadId}-m${mIdx + 1}`,
        index: flatItems.length + 1,
        threadId,
        threadTitle: title,
        timestamp: m.timestamp,
        dateDisplay: formatDateKey(m.timestamp),
        timeDisplay: formatTimeShort(m.timestamp),
        sender: m.role,
        bodyText: m.bodyText,
        attachments: [],
        bookmarked: false,
      });
    }
  }

  if (threads.length === 0) {
    throw new Error('Could not find any ChatGPT or Claude conversations in this JSON file.');
  }

  threads.sort((a, b) => b.timestamp - a.timestamp);

  return {
    type: 'ai',
    typeLabel: `${threads[0].sourceApp} export`,
    meta,
    items: flatItems,
    facets: {
      threads,
      minDate: threads[threads.length - 1]?.timestamp || Date.now(),
      maxDate: threads[0]?.timestamp || Date.now(),
    },
  };
}

// Helpers
function stripBidi(str) {
  return (str || '').replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g, '');
}

function detectDateOrder(lines, iosRe, androidRe) {
  let dmyEvidence = 0;
  let mdyEvidence = 0;
  const pairs = [];

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(iosRe) || lines[i].match(androidRe);
    if (!match) continue;
    const parts = match[1].split(/[\/.-]/).map((n) => parseInt(n, 10));
    if (parts.length < 3 || parts[0] > 1900) continue;
    if (parts[0] > 12) dmyEvidence++;
    if (parts[1] > 12) mdyEvidence++;
    if (pairs.length < 200) pairs.push(parts);
  }

  if (mdyEvidence > dmyEvidence) return 'mdy';
  if (dmyEvidence > mdyEvidence) return 'dmy';

  // Tie-breaker for short chats where all day/month values are <= 12:
  // pick the interpretation with fewer backward date jumps
  let dmyBackward = 0;
  let mdyBackward = 0;
  let prevDmy = 0;
  let prevMdy = 0;
  for (const [a, b, yRaw] of pairs) {
    const y = yRaw < 100 ? yRaw + 2000 : yRaw;
    const tDmy = new Date(y, b - 1, a).getTime();
    const tMdy = new Date(y, a - 1, b).getTime();
    if (prevDmy && tDmy < prevDmy) dmyBackward++;
    if (prevMdy && tMdy < prevMdy) mdyBackward++;
    prevDmy = tDmy;
    prevMdy = tMdy;
  }
  if (mdyBackward < dmyBackward) return 'mdy';
  return 'dmy';
}

function parseFlexibleDate(dateStr, timeStr, preferredOrder = 'dmy') {
  const parts = dateStr.split(/[\/.-]/).map((n) => parseInt(n, 10));
  let day, month, year;
  if (parts[0] > 1900) {
    [year, month, day] = parts;
  } else if (parts[0] > 12) {
    [day, month, year] = parts;
  } else if (parts[1] > 12) {
    [month, day, year] = parts;
  } else if (preferredOrder === 'mdy') {
    [month, day, year] = parts;
  } else {
    [day, month, year] = parts;
  }
  if (year < 100) year += 2000;

  let t = timeStr.replace(/[\u202f\u00a0]/g, ' ').trim().toUpperCase();
  const isPM = t.includes('PM');
  const isAM = t.includes('AM');
  t = t.replace(/[APM\s]/g, '');
  const [hRaw, mRaw, sRaw] = t.split(':').map((n) => parseInt(n, 10) || 0);
  let hours = hRaw;
  if (isPM && hours < 12) hours += 12;
  if (isAM && hours === 12) hours = 0;

  return new Date(year, (month || 1) - 1, day || 1, hours, mRaw, sRaw).getTime();
}

function parseHeaders(block) {
  const map = new Map();
  const unfolded = block.replace(/\n[ \t]+/g, ' ');
  for (const line of unfolded.split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (!map.has(key)) map.set(key, val);
  }
  return map;
}

function decodeMimeHeader(str) {
  return str.replace(/=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi, (_, _cs, enc, data) => {
    try {
      if (enc.toUpperCase() === 'B') {
        const bin = atob(data);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return new TextDecoder('utf-8').decode(bytes);
      }
      const qp = data.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, h) => String.fromCharCode(parseInt(h, 16)));
      return qp;
    } catch {
      return data;
    }
  });
}

function extractDisplayName(from) {
  const m = from.match(/^"?([^"<]+)"?\s*</);
  return m ? m[1].trim() : from.split('@')[0];
}

function extractCleanEmailBody(rawBody, contentType, encoding) {
  let body = rawBody;
  const boundaryMatch = contentType.match(/boundary="?([^";\s]+)"?/i);
  if (boundaryMatch) {
    const parts = rawBody.split(`--${boundaryMatch[1]}`);
    const plainPart = parts.find((p) => /content-type:\s*text\/plain/i.test(p));
    const htmlPart = parts.find((p) => /content-type:\s*text\/html/i.test(p));
    const chosen = plainPart || htmlPart || parts[1] || rawBody;
    const split = chosen.indexOf('\n\n');
    const pHead = split !== -1 ? chosen.slice(0, split) : '';
    body = split !== -1 ? chosen.slice(split + 2) : chosen;
    if (/quoted-printable/i.test(pHead)) body = decodeQuotedPrintable(body);
    if (!plainPart && htmlPart) body = stripHtml(body);
  } else {
    if (/quoted-printable/i.test(encoding)) body = decodeQuotedPrintable(body);
    if (/text\/html/i.test(contentType)) body = stripHtml(body);
  }
  return body.replace(/\n{3,}/g, '\n\n').trim();
}

function decodeQuotedPrintable(str) {
  return str
    .replace(/=\n/g, '')
    .replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripHtml(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

function extractAttachmentNames(rawBody) {
  const names = [];
  const re = /filename="?([^";\r\n]+)"?/gi;
  let m;
  while ((m = re.exec(rawBody)) !== null) {
    if (!names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

export function formatDateKey(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function formatIsoDate(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatTimeShort(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
