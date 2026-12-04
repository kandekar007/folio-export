// Zero-dependency offline parsers for Instagram/Facebook DM JSON (Meta Takeout),
// Telegram Desktop JSON, and Android SMS Backup & Restore XML exports.
// Produces unified Folio dataset objects compatible with Folio's workspace,
// filters, and PDF/CSV/Markdown/HTML exporters.

import { guessMime } from './zip.js';

const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

// ================= SHARED DATE / FORMATTING HELPERS =================

function formatDateKey(ts) {
  const d = new Date(ts);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatIsoDate(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatTimeShort(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function formatDurationSeconds(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  if (total === 0) return '0s';
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const rem = total % 60;
  const parts = [];
  if (hrs) parts.push(`${hrs}h`);
  if (mins) parts.push(`${mins}m`);
  if (rem || parts.length === 0) parts.push(`${rem}s`);
  return parts.join(' ');
}

function basenameOf(path) {
  const clean = String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx === -1 ? clean : clean.slice(idx + 1);
}

function normalizeLookupPath(path) {
  return String(path || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

function safeDecodeUri(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function createMediaResolver(mediaMap) {
  const normalized = new Map();
  const urlCache = new Map();

  if (mediaMap && typeof mediaMap.forEach === 'function') {
    mediaMap.forEach((entry, rawKey) => {
      const keyStr = String(rawKey || '');
      const fullNorm = normalizeLookupPath(keyStr);
      const baseNorm = basenameOf(keyStr).toLowerCase();
      if (fullNorm && !normalized.has(fullNorm)) normalized.set(fullNorm, entry);
      if (baseNorm && !normalized.has(baseNorm)) normalized.set(baseNorm, entry);
      const decodedFull = normalizeLookupPath(safeDecodeUri(keyStr));
      const decodedBase = basenameOf(safeDecodeUri(keyStr)).toLowerCase();
      if (decodedFull && !normalized.has(decodedFull)) normalized.set(decodedFull, entry);
      if (decodedBase && !normalized.has(decodedBase)) normalized.set(decodedBase, entry);
    });
  }

  return async function resolveMediaUrl(uriOrName, mime) {
    if (!uriOrName || normalized.size === 0) return null;
    const raw = String(uriOrName);
    const candidates = [
      normalizeLookupPath(raw),
      normalizeLookupPath(safeDecodeUri(raw)),
      basenameOf(raw).toLowerCase(),
      basenameOf(safeDecodeUri(raw)).toLowerCase(),
    ];

    let entry = null;
    let matchedKey = null;
    for (const key of candidates) {
      if (key && normalized.has(key)) {
        entry = normalized.get(key);
        matchedKey = key;
        break;
      }
    }
    if (!entry) return null;

    if (typeof entry === 'string') return entry;
    if (urlCache.has(entry)) return urlCache.get(entry);

    let url = null;
    if (typeof entry.getBlobUrl === 'function') {
      try {
        url = await entry.getBlobUrl(mime || guessMime(basenameOf(raw)));
      } catch {
        url = null;
      }
    } else if (typeof entry.url === 'string') {
      url = entry.url;
    }

    if (matchedKey) urlCache.set(entry, url);
    return url;
  };
}

function buildDatasetFacetsAndStats(items, threadMetaMap, extraStats = {}) {
  const senderCounts = new Map();
  const threadBuckets = new Map();
  let mediaCount = 0;

  for (const item of items) {
    if (item.sender && !item.isSystem) {
      senderCounts.set(item.sender, (senderCounts.get(item.sender) || 0) + 1);
    } else if (item.sender && item.isSystem && !senderCounts.has(item.sender)) {
      // Keep system senders out of primary participant counts unless no human senders exist
    }
    if (item.attachments && item.attachments.length > 0) {
      mediaCount += item.attachments.length;
    }
    const tid = item.threadId || 'default';
    let tb = threadBuckets.get(tid);
    if (!tb) {
      const meta = threadMetaMap.get(tid);
      tb = {
        id: tid,
        title: (meta && meta.title) || item.threadTitle || 'Conversation',
        timestamp: item.timestamp,
        messageCount: 0,
      };
      threadBuckets.set(tid, tb);
    }
    tb.messageCount += 1;
    if (item.timestamp > tb.timestamp) {
      tb.timestamp = item.timestamp;
    }
  }

  // Fallback if all messages were system notices
  if (senderCounts.size === 0) {
    for (const item of items) {
      if (item.sender) {
        senderCounts.set(item.sender, (senderCounts.get(item.sender) || 0) + 1);
      }
    }
  }

  const senders = [...senderCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));

  const threads = [...threadBuckets.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .map((t) => ({
      id: t.id,
      title: t.title,
      timestamp: t.timestamp,
      dateDisplay: formatDateKey(t.timestamp),
      messageCount: t.messageCount,
    }));

  const minDate = items.length ? items[0].timestamp : Date.now();
  const maxDate = items.length ? items[items.length - 1].timestamp : Date.now();

  return {
    facets: {
      senders,
      primarySender: senders[0]?.name || '',
      threads,
      folders: [],
      minDate,
      maxDate,
    },
    stats: {
      count: items.length,
      sendersCount: senders.length,
      mediaCount,
      dateStart: minDate,
      dateEnd: maxDate,
      threadsCount: threads.length,
      ...extraStats,
    },
  };
}

function finalizeItems(items) {
  items.sort((a, b) => a.timestamp - b.timestamp || a.rawIndex - b.rawIndex);
  for (let i = 0; i < items.length; i += 1) {
    items[i].index = i + 1;
  }
  return items;
}

// ================= 1. META UTF-8 MOJIBAKE REPAIR =================

function decodeLatin1Run(run) {
  const bytes = new Uint8Array(run.length);
  for (let i = 0; i < run.length; i += 1) {
    bytes[i] = run.charCodeAt(i);
  }
  try {
    return utf8FatalDecoder.decode(bytes);
  } catch {
    return run;
  }
}

/**
 * Repairs Meta Takeout JSON UTF-8 mojibake where raw UTF-8 bytes were written as
 * Latin-1 \u00xx escapes (e.g. "ð\u009f\u0098\u0082" -> "😂", "caf\u00c3\u00a9" -> "café").
 * Preserves pure ASCII, genuine Latin-1 text, and already-valid Unicode (> 0xFF).
 */
export function fixMetaMojibake(str) {
  if (typeof str !== 'string' || str.length === 0) return str;

  let hasHighLatin1 = false;
  let hasAboveLatin1 = false;

  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code > 0xff) {
      hasAboveLatin1 = true;
    } else if (code >= 0x80) {
      hasHighLatin1 = true;
    }
  }

  // Pure ASCII or only valid non-Latin-1 Unicode with no 0x80..0xFF bytes
  if (!hasHighLatin1) return str;

  // Fast path: entire string is within Latin-1 range (typical Meta JSON string)
  if (!hasAboveLatin1) {
    return decodeLatin1Run(str);
  }

  // Mixed string: repair contiguous <= 0xFF runs while preserving > 0xFF Unicode untouched
  let out = '';
  let runStart = -1;
  let runHasHigh = false;

  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code <= 0xff) {
      if (runStart === -1) {
        runStart = i;
        runHasHigh = false;
      }
      if (code >= 0x80) runHasHigh = true;
    } else {
      if (runStart !== -1) {
        const run = str.slice(runStart, i);
        out += runHasHigh ? decodeLatin1Run(run) : run;
        runStart = -1;
        runHasHigh = false;
      }
      out += str[i];
    }
  }

  if (runStart !== -1) {
    const run = str.slice(runStart);
    out += runHasHigh ? decodeLatin1Run(run) : run;
  }

  return out;
}

// ================= 2. INSTAGRAM & FACEBOOK DM JSON PARSER =================

export function isMetaDmJson(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (!Array.isArray(parsed.messages)) return false;

  if (Array.isArray(parsed.participants)) {
    if (parsed.participants.length === 0) {
      return typeof parsed.title === 'string' || typeof parsed.thread_path === 'string';
    }
    return parsed.participants.some((p) => p && typeof p.name === 'string');
  }

  return parsed.messages.some(
    (m) => m && typeof m === 'object' && typeof m.sender_name === 'string' && typeof m.timestamp_ms === 'number'
  );
}

function normalizeMetaThreadKey(threadPath, data, fallbackIdx) {
  const raw = threadPath || data?.thread_path || '';
  if (raw) {
    return String(raw)
      .replace(/\\/g, '/')
      .replace(/\/message_\d+\.json$/i, '')
      .replace(/\/+$/, '');
  }
  return `meta-thread-${fallbackIdx + 1}`;
}

function inferMetaMediaMime(uri, kind) {
  const guessed = guessMime(basenameOf(uri));
  if (guessed !== 'application/octet-stream') return guessed;
  if (kind === 'photo') return 'image/jpeg';
  if (kind === 'video') return 'video/mp4';
  if (kind === 'audio') return 'audio/mpeg';
  if (kind === 'gif') return 'image/gif';
  if (kind === 'sticker') return 'image/webp';
  return guessed;
}

function isMetaSystemMessage(msg, content) {
  if (!msg) return false;
  const type = String(msg.type || '').toLowerCase();
  if (type === 'subscribe' || type === 'unsubscribe') return true;
  if (msg.users && Array.isArray(msg.users) && msg.users.length > 0 && !msg.photos && !msg.videos) return true;
  if (
    content &&
    /(named the group|changed the group photo|added .+ to the group|removed .+ from the group|left the group|created the group|set the nickname)/i.test(content)
  ) {
    return true;
  }
  return false;
}

export async function parseMetaDmJson(filesOrObjects, metaBase = {}, mediaMap = new Map()) {
  let mojibakeFixedCount = 0;
  const fix = (val) => {
    if (typeof val !== 'string' || !val) return '';
    const fixed = fixMetaMojibake(val);
    if (fixed !== val) mojibakeFixedCount += 1;
    return fixed;
  };

  // Normalize single object, array of { threadPath, data }, or array of raw Meta JSON objects
  const entries = [];
  if (Array.isArray(filesOrObjects)) {
    for (let i = 0; i < filesOrObjects.length; i += 1) {
      const item = filesOrObjects[i];
      if (!item || typeof item !== 'object') continue;
      if (item.data && typeof item.data === 'object') {
        entries.push({ threadPath: item.threadPath || item.path || '', data: item.data });
      } else if (isMetaDmJson(item)) {
        entries.push({ threadPath: item.thread_path || '', data: item });
      }
    }
  } else if (isMetaDmJson(filesOrObjects)) {
    entries.push({ threadPath: filesOrObjects.thread_path || '', data: filesOrObjects });
  }

  if (entries.length === 0) {
    throw new Error('Could not recognize Instagram or Facebook DM JSON data.');
  }

  // Group multi-part thread files (message_1.json, message_2.json, ...) by thread key
  const groupedThreads = new Map();
  for (let i = 0; i < entries.length; i += 1) {
    const { threadPath, data } = entries[i];
    if (!data || !Array.isArray(data.messages)) continue;
    const threadKey = normalizeMetaThreadKey(threadPath, data, i);
    let bucket = groupedThreads.get(threadKey);
    if (!bucket) {
      const title = fix(data.title || '') || basenameOf(threadKey) || `Thread ${groupedThreads.size + 1}`;
      bucket = {
        id: threadKey,
        title,
        participants: new Set(),
        rawMessages: [],
      };
      groupedThreads.set(threadKey, bucket);
    }
    if (Array.isArray(data.participants)) {
      for (const p of data.participants) {
        const name = fix(p?.name || '').trim();
        if (name) bucket.participants.add(name);
      }
    }
    // Meta stores messages newest-first; reverse each chunk so equal-ms messages stay chronological
    const chunkMsgs = data.messages.slice().reverse();
    for (const m of chunkMsgs) {
      if (m && typeof m === 'object') bucket.rawMessages.push(m);
    }
  }

  const resolveMediaUrl = createMediaResolver(mediaMap);
  const items = [];
  const threadMetaMap = new Map();
  let seq = 0;

  for (const bucket of groupedThreads.values()) {
    const participantList = [...bucket.participants];
    threadMetaMap.set(bucket.id, { title: bucket.title });

    for (let i = 0; i < bucket.rawMessages.length; i += 1) {
      const msg = bucket.rawMessages[i];
      const timestamp = Number.isFinite(Number(msg.timestamp_ms))
        ? Number(msg.timestamp_ms)
        : Date.now();
      const sender = fix(msg.sender_name || '').trim() || 'Unknown';
      const content = fix(msg.content || '').trim();

      const bodyParts = [];
      if (content) bodyParts.push(content);

      // Handle call metadata
      if (typeof msg.call_duration === 'number') {
        const callNote = msg.call_duration > 0
          ? `[Call · ${formatDurationSeconds(msg.call_duration)}]`
          : '[Missed call]';
        if (!content || !/\bcall\b/i.test(content)) {
          bodyParts.push(callNote);
        } else if (msg.call_duration > 0) {
          bodyParts.push(`[Duration: ${formatDurationSeconds(msg.call_duration)}]`);
        }
      }

      // Handle shared links / posts / reels
      if (msg.share && typeof msg.share === 'object') {
        const shareText = fix(msg.share.share_text || '').trim();
        const shareLink = fix(msg.share.link || '').trim();
        const owner = fix(msg.share.original_content_owner || '').trim();
        if (shareText && !content.includes(shareText)) {
          bodyParts.push(owner ? `[Shared from ${owner}] ${shareText}` : shareText);
        }
        if (shareLink && !content.includes(shareLink)) {
          bodyParts.push(shareLink);
        }
      }

      // Collect attachments (photos, videos, audio_files, gifs, files, sticker)
      const attachments = [];
      const mediaGroups = [
        [msg.photos, 'photo'],
        [msg.videos, 'video'],
        [msg.audio_files, 'audio'],
        [msg.gifs, 'gif'],
        [msg.files, 'file'],
      ];

      for (const [list, kind] of mediaGroups) {
        if (!Array.isArray(list)) continue;
        for (const media of list) {
          const uri = media?.uri ? fix(String(media.uri)) : '';
          if (!uri) continue;
          const name = basenameOf(uri) || `${kind}-attachment`;
          const mime = inferMetaMediaMime(uri, kind);
          const url = await resolveMediaUrl(uri, mime);
          attachments.push({ name, mime, url, uri });
        }
      }

      if (msg.sticker && typeof msg.sticker === 'object' && msg.sticker.uri) {
        const uri = fix(String(msg.sticker.uri));
        const name = basenameOf(uri) || 'sticker.webp';
        const mime = inferMetaMediaMime(uri, 'sticker');
        const url = await resolveMediaUrl(uri, mime);
        attachments.push({ name, mime, url, uri });
      }

      // Handle unsent messages
      if (msg.is_unsent && bodyParts.length === 0 && attachments.length === 0) {
        bodyParts.push('[Message unsent]');
      }

      // Append reactions neatly
      if (Array.isArray(msg.reactions) && msg.reactions.length > 0) {
        const formattedReactions = msg.reactions
          .map((r) => {
            const emoji = fix(r?.reaction || '').trim();
            const actor = fix(r?.actor || '').trim();
            if (!emoji && !actor) return '';
            return actor ? `${emoji} ${actor}`.trim() : emoji;
          })
          .filter(Boolean);
        if (formattedReactions.length > 0) {
          bodyParts.push(`[Reactions: ${formattedReactions.join(', ')}]`);
        }
      }

      const bodyText = bodyParts.join('\n').trim();
      const recipients = participantList.filter((p) => p !== sender);
      const isSystem = isMetaSystemMessage(msg, content);
      const rawIndex = seq;
      seq += 1;

      items.push({
        id: `meta-${seq}`,
        index: seq,
        rawIndex,
        timestamp,
        dateKey: formatIsoDate(timestamp),
        dateDisplay: formatDateKey(timestamp),
        timeLabel: formatTimeShort(timestamp),
        timeDisplay: formatTimeShort(timestamp),
        sender,
        recipients,
        subject: '',
        folder: '',
        threadId: bucket.id,
        threadTitle: bucket.title,
        body: bodyText,
        bodyText,
        attachments,
        isSystem,
        bookmarked: false,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No Instagram or Facebook messages were found in this export.');
  }

  finalizeItems(items);
  const { facets, stats } = buildDatasetFacetsAndStats(items, threadMetaMap, { mojibakeFixedCount });
  const title = facets.threads.length === 1
    ? facets.threads[0].title
    : (metaBase?.fileName || 'Instagram / Facebook DM');

  return {
    type: 'social_dm',
    typeLabel: 'Instagram / Facebook DM',
    label: 'Instagram / Facebook DM',
    title,
    meta: metaBase,
    items,
    facets,
    stats,
  };
}

// ================= 3. TELEGRAM DESKTOP JSON PARSER =================

export function isTelegramJson(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;

  // Full-account export: { chats: { list: [...] } }
  if (parsed.chats && Array.isArray(parsed.chats.list)) {
    if (parsed.chats.list.length === 0) return true;
    return parsed.chats.list.some((c) => c && typeof c === 'object' && Array.isArray(c.messages));
  }

  // Single-chat export: { name, type, id, messages: [...] }
  if (Array.isArray(parsed.messages) && !isMetaDmJson(parsed)) {
    if (typeof parsed.type === 'string' && ('name' in parsed || 'id' in parsed)) {
      return true;
    }
    return parsed.messages.some(
      (m) =>
        m &&
        typeof m === 'object' &&
        ('date_unixtime' in m || (typeof m.date === 'string' && ('from' in m || 'actor' in m || 'text' in m)))
    );
  }

  return false;
}

function flattenTelegramText(textField, textEntities = null) {
  const source = textField !== undefined && textField !== null && textField !== ''
    ? textField
    : textEntities;

  if (typeof source === 'string') return source;
  if (!Array.isArray(source)) return '';

  return source
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      const text = typeof part.text === 'string' ? part.text : '';
      if (part.type === 'text_link' && part.href && part.href !== text) {
        return text ? `${text} (${part.href})` : String(part.href);
      }
      return text;
    })
    .join('');
}

function parseTelegramTimestamp(msg) {
  if (msg.date_unixtime !== undefined && msg.date_unixtime !== null && msg.date_unixtime !== '') {
    const sec = Number(msg.date_unixtime);
    if (Number.isFinite(sec) && sec > 0) return Math.round(sec * 1000);
  }
  if (typeof msg.date === 'string' && msg.date) {
    const parsed = Date.parse(msg.date);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

function describeTelegramServiceMessage(msg) {
  const action = String(msg.action || '').trim();
  if (!action) return '[Service message]';
  if (action === 'phone_call') {
    const dur = Number(msg.duration_seconds);
    return Number.isFinite(dur) && dur > 0
      ? `Phone call (${formatDurationSeconds(dur)})`
      : `Phone call (${msg.discard_reason || 'ended'})`;
  }
  if (action === 'pin_message') {
    return msg.message_id ? `Pinned message #${msg.message_id}` : 'Pinned a message';
  }
  if (action === 'create_group' || action === 'create_channel') {
    return msg.title ? `Created "${msg.title}"` : action.replace(/_/g, ' ');
  }
  if (action === 'edit_group_title') {
    return msg.title ? `Changed title to "${msg.title}"` : 'Changed group title';
  }
  if (action === 'invite_members' && Array.isArray(msg.members) && msg.members.length) {
    return `Invited ${msg.members.join(', ')}`;
  }
  if (action === 'remove_members' && Array.isArray(msg.members) && msg.members.length) {
    return `Removed ${msg.members.join(', ')}`;
  }
  const readable = action.replace(/_/g, ' ');
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}

function isTelegramOmittedFile(val) {
  return typeof val === 'string' && /^\(File not included/i.test(val.trim());
}

function inferTelegramMime(name, msg, isPhoto) {
  if (msg.mime_type && typeof msg.mime_type === 'string') return msg.mime_type;
  const guessed = guessMime(name);
  if (guessed !== 'application/octet-stream') return guessed;
  if (isPhoto) return 'image/jpeg';
  const mt = String(msg.media_type || '').toLowerCase();
  if (mt === 'voice_message' || mt === 'audio_file') return 'audio/ogg';
  if (mt === 'video_file' || mt === 'video_message' || mt === 'animation') return 'video/mp4';
  if (mt === 'sticker') return 'image/webp';
  return guessed;
}

export async function parseTelegramJson(parsed, metaBase = {}, mediaMap = new Map()) {
  if (!isTelegramJson(parsed)) {
    throw new Error('Could not recognize Telegram Desktop JSON export format.');
  }

  const chatList = parsed.chats && Array.isArray(parsed.chats.list)
    ? parsed.chats.list
    : [parsed];

  const resolveMediaUrl = createMediaResolver(mediaMap);
  const items = [];
  const threadMetaMap = new Map();
  let seq = 0;

  for (let cIdx = 0; cIdx < chatList.length; cIdx += 1) {
    const chat = chatList[cIdx];
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length === 0) continue;

    const threadId = `tg-${chat.id !== undefined && chat.id !== null ? String(chat.id) : cIdx + 1}`;
    const threadTitle = (typeof chat.name === 'string' && chat.name.trim())
      ? chat.name.trim()
      : (chat.type === 'saved_messages' ? 'Saved Messages' : `Telegram Chat ${cIdx + 1}`);

    threadMetaMap.set(threadId, { title: threadTitle });

    // Index messages in this chat by id for reply context lookup
    const msgById = new Map();
    for (const m of chat.messages) {
      if (m && m.id !== undefined && m.id !== null) {
        msgById.set(m.id, m);
      }
    }

    for (let mIdx = 0; mIdx < chat.messages.length; mIdx += 1) {
      const msg = chat.messages[mIdx];
      if (!msg || typeof msg !== 'object') continue;

      const isSystem = msg.type === 'service';
      const timestamp = parseTelegramTimestamp(msg);
      const sender = (isSystem ? (msg.actor || 'System') : (msg.from || msg.actor || 'Unknown')).trim();
      const rawText = flattenTelegramText(msg.text, msg.text_entities).trim();

      const bodyParts = [];

      if (msg.forwarded_from) {
        bodyParts.push(`[Forwarded from ${msg.forwarded_from}]`);
      }

      if (msg.reply_to_message_id !== undefined && msg.reply_to_message_id !== null) {
        const parent = msgById.get(msg.reply_to_message_id);
        if (parent) {
          const parentSender = parent.from || parent.actor || 'Unknown';
          const parentSnippet = flattenTelegramText(parent.text, parent.text_entities)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 60);
          bodyParts.push(
            parentSnippet
              ? `[Replying to ${parentSender}: "${parentSnippet}"]`
              : `[Replying to ${parentSender}]`
          );
        } else {
          bodyParts.push(`[Replying to #${msg.reply_to_message_id}]`);
        }
      }

      if (rawText) {
        bodyParts.push(rawText);
      } else if (isSystem) {
        bodyParts.push(describeTelegramServiceMessage(msg));
      }

      if (msg.poll && typeof msg.poll === 'object' && msg.poll.question) {
        bodyParts.push(`[Poll: ${flattenTelegramText(msg.poll.question)}]`);
      }
      if (msg.location_information && typeof msg.location_information === 'object') {
        const { latitude, longitude } = msg.location_information;
        if (latitude !== undefined && longitude !== undefined) {
          bodyParts.push(`[Location: ${latitude}, ${longitude}]`);
        }
      }
      if (msg.contact_information && typeof msg.contact_information === 'object') {
        const ci = msg.contact_information;
        const cName = [ci.first_name, ci.last_name].filter(Boolean).join(' ').trim();
        const cPhone = ci.phone_number || '';
        const label = [cName, cPhone].filter(Boolean).join(' · ');
        if (label) bodyParts.push(`[Contact: ${label}]`);
      }

      // Handle attachments (photo, file)
      const attachments = [];
      const seenPaths = new Set();

      const addMedia = async (rawPath, isPhoto) => {
        if (!rawPath || typeof rawPath !== 'string') return;
        if (isTelegramOmittedFile(rawPath)) {
          const label = msg.media_type ? msg.media_type.replace(/_/g, ' ') : (isPhoto ? 'photo' : 'file');
          bodyParts.push(`[${label} not included in export]`);
          return;
        }
        const normKey = normalizeLookupPath(rawPath);
        if (seenPaths.has(normKey)) return;
        seenPaths.add(normKey);

        const name = (!isPhoto && msg.file_name) ? String(msg.file_name) : basenameOf(rawPath);
        const mime = inferTelegramMime(name, msg, isPhoto);
        const url = await resolveMediaUrl(rawPath, mime);
        attachments.push({ name, mime, url, uri: rawPath });
      };

      if (msg.photo) await addMedia(msg.photo, true);
      if (msg.file) await addMedia(msg.file, false);

      const bodyText = bodyParts.join('\n').trim();
      if (!bodyText && attachments.length === 0) continue;

      const rawIndex = seq;
      seq += 1;

      items.push({
        id: `tg-${threadId}-${msg.id ?? seq}`,
        index: seq,
        rawIndex,
        timestamp,
        dateKey: formatIsoDate(timestamp),
        dateDisplay: formatDateKey(timestamp),
        timeLabel: formatTimeShort(timestamp),
        timeDisplay: formatTimeShort(timestamp),
        sender,
        recipients: [],
        subject: '',
        folder: '',
        threadId,
        threadTitle,
        body: bodyText,
        bodyText,
        attachments,
        isSystem,
        bookmarked: false,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No Telegram messages were found in this JSON export.');
  }

  finalizeItems(items);
  const { facets, stats } = buildDatasetFacetsAndStats(items, threadMetaMap);
  const title = facets.threads.length === 1
    ? facets.threads[0].title
    : (metaBase?.fileName || 'Telegram Export');

  return {
    type: 'telegram',
    typeLabel: 'Telegram chat',
    label: 'Telegram chat',
    title,
    meta: metaBase,
    items,
    facets,
    stats,
  };
}

// ================= 4. ANDROID SMS BACKUP & RESTORE XML PARSER =================

export function isAndroidSmsXml(headText) {
  if (typeof headText !== 'string' || !headText) return false;
  return (
    /<smses\b/i.test(headText) ||
    /<sms\b[^>]*\baddress\s*=/i.test(headText) ||
    /<mms\b[^>]*\baddress\s*=/i.test(headText)
  );
}

const NAMED_XML_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(str) {
  if (typeof str !== 'string' || !str.includes('&')) return str || '';
  return str.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g, (match, hex, dec, named) => {
    if (named) return NAMED_XML_ENTITIES[named];
    const code = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
    // Surrogate code units (e.g. Android XmlSerializer &#55357;&#56832;) combine naturally in UTF-16 strings
    if (code >= 0xd800 && code <= 0xdfff) return String.fromCharCode(code);
    try {
      return String.fromCodePoint(code);
    } catch {
      return match;
    }
  });
}

function parseXmlAttributes(attrSource) {
  const attrs = Object.create(null);
  const re = /([a-zA-Z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrSource)) !== null) {
    const rawVal = m[2] !== undefined ? m[2] : m[3];
    attrs[m[1]] = decodeXmlEntities(rawVal);
  }
  return attrs;
}

/**
 * Finds the closing '>' of an XML tag starting at openIdx, safely ignoring '>'
 * inside single- or double-quoted attribute values.
 */
function findTagEnd(xml, openIdx) {
  let quote = '';
  for (let i = openIdx + 1; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function normalizeSmsAddress(rawAddress) {
  const trimmed = String(rawAddress || '').trim();
  if (!trimmed) return 'unknown';
  // Group MMS addresses joined with '~'
  if (trimmed.includes('~')) {
    return trimmed
      .split('~')
      .map((part) => normalizeSmsAddress(part))
      .sort()
      .join('~');
  }
  // Phone-like strings: strip spaces, dashes, parens, dots
  if (/^[+\d\s().-]+$/.test(trimmed) && /\d/.test(trimmed)) {
    return trimmed.replace(/[\s().-]+/g, '');
  }
  return trimmed.toLowerCase();
}

function cleanSmsContactName(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '(Unknown)' || s.toLowerCase() === 'null') return '';
  return s;
}

function parseSmsTimestamp(rawDate, readableDate) {
  const num = Number(rawDate);
  if (Number.isFinite(num) && num > 0) {
    // Android MMS sometimes stores epoch seconds (10 digits) instead of milliseconds (13 digits)
    return num < 1e11 ? Math.round(num * 1000) : Math.round(num);
  }
  if (readableDate) {
    const parsed = Date.parse(readableDate);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now();
}

function extFromMime(mime) {
  const lower = String(mime || '').toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('png')) return 'png';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('mp4')) return 'mp4';
  if (lower.includes('3gpp')) return '3gp';
  if (lower.includes('mpeg')) return 'mp3';
  if (lower.includes('amr')) return 'amr';
  if (lower.includes('pdf')) return 'pdf';
  if (lower.includes('vcard')) return 'vcf';
  return 'bin';
}

function extractMmsChildren(mmsBody) {
  const textParts = [];
  const attachments = [];
  let fromAddr = '';
  let pos = 0;

  while (pos < mmsBody.length) {
    const lt = mmsBody.indexOf('<', pos);
    if (lt === -1) break;

    const head = mmsBody.slice(lt, lt + 6).toLowerCase();
    const isPart = head.startsWith('<part') && /[\s/>]/.test(mmsBody[lt + 5] || '');
    const isAddr = head.startsWith('<addr') && /[\s/>]/.test(mmsBody[lt + 5] || '');

    if (!isPart && !isAddr) {
      pos = lt + 1;
      continue;
    }

    const gt = findTagEnd(mmsBody, lt);
    if (gt === -1) break;
    const attrSlice = mmsBody.slice(lt + 5, gt);
    const attrs = parseXmlAttributes(attrSlice);
    pos = gt + 1;

    if (isAddr) {
      // Android MMS PDU address type 137 = FROM
      if (attrs.type === '137' && attrs.address && attrs.address !== 'insert-address-token') {
        fromAddr = attrs.address.trim();
      }
      continue;
    }

    // <part ... />
    const ct = String(attrs.ct || '').trim().toLowerCase();
    if (!ct || ct === 'application/smil') continue;

    if (ct === 'text/plain') {
      const textVal = attrs.text;
      if (textVal && textVal !== 'null') {
        textParts.push(textVal.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
      }
      continue;
    }

    const rawName = [attrs.cl, attrs.name, attrs.fn].find((v) => v && v !== 'null');
    const name = rawName ? basenameOf(rawName) : `mms-attachment.${extFromMime(ct)}`;
    let url = null;
    if (attrs.data && attrs.data !== 'null' && ct.startsWith('image/')) {
      const b64 = attrs.data.replace(/\s+/g, '');
      if (b64) url = `data:${ct};base64,${b64}`;
    }
    attachments.push({ name, mime: ct, url });
  }

  return { textParts, attachments, fromAddr };
}

export function parseAndroidSmsXml(xmlText, metaBase = {}) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error('Android SMS XML file is empty.');
  }

  const items = [];
  const threadMetaMap = new Map();
  let seq = 0;
  let pos = 0;

  while (pos < xmlText.length) {
    const lt = xmlText.indexOf('<', pos);
    if (lt === -1) break;

    const next4 = xmlText.slice(lt, lt + 5).toLowerCase();
    const isSms = next4.startsWith('<sms') && /[\s/>]/.test(xmlText[lt + 4] || '');
    const isMms = next4.startsWith('<mms') && /[\s/>]/.test(xmlText[lt + 4] || '');

    if (!isSms && !isMms) {
      pos = lt + 1;
      continue;
    }

    const gt = findTagEnd(xmlText, lt);
    if (gt === -1) break;

    const attrSlice = xmlText.slice(lt + 4, gt);
    const attrs = parseXmlAttributes(attrSlice);
    const selfClosing = xmlText[gt - 1] === '/';

    if (isSms) {
      pos = gt + 1;
      const address = String(attrs.address || '').trim() || 'Unknown';
      const contactName = cleanSmsContactName(attrs.contact_name);
      const threadId = normalizeSmsAddress(address);
      const threadTitle = contactName ? `${contactName} (${address})` : address;

      // Upgrade thread title if an earlier message had (Unknown)
      const existingThread = threadMetaMap.get(threadId);
      if (!existingThread || (contactName && !existingThread.hasName)) {
        threadMetaMap.set(threadId, { title: threadTitle, hasName: Boolean(contactName) });
      }

      const smsType = String(attrs.type || '1');
      const isSent = smsType === '2' || smsType === '4' || smsType === '5' || smsType === '6';
      const peerName = contactName || address;
      const sender = isSent ? 'You' : peerName;
      const recipients = isSent ? [peerName] : ['You'];
      const timestamp = parseSmsTimestamp(attrs.date, attrs.readable_date);
      const bodyText = String(attrs.body || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim();

      const rawIndex = seq;
      seq += 1;

      items.push({
        id: `sms-${seq}`,
        index: seq,
        rawIndex,
        timestamp,
        dateKey: formatIsoDate(timestamp),
        dateDisplay: formatDateKey(timestamp),
        timeLabel: formatTimeShort(timestamp),
        timeDisplay: formatTimeShort(timestamp),
        sender,
        recipients,
        subject: '',
        folder: '',
        threadId,
        threadTitle: threadMetaMap.get(threadId).title,
        body: bodyText,
        bodyText,
        attachments: [],
        isSystem: false,
        bookmarked: false,
      });
    } else {
      // <mms ...>...</mms>
      let mmsInner = '';
      if (selfClosing) {
        pos = gt + 1;
      } else {
        const closeIdx = xmlText.indexOf('</mms>', gt + 1);
        if (closeIdx === -1) {
          mmsInner = xmlText.slice(gt + 1);
          pos = xmlText.length;
        } else {
          mmsInner = xmlText.slice(gt + 1, closeIdx);
          pos = closeIdx + 6;
        }
      }

      const { textParts, attachments, fromAddr } = extractMmsChildren(mmsInner);
      const address = String(attrs.address || fromAddr || '').trim() || 'Unknown';
      const contactName = cleanSmsContactName(attrs.contact_name);
      const threadId = normalizeSmsAddress(address);
      const threadTitle = contactName ? `${contactName} (${address})` : address;

      const existingThread = threadMetaMap.get(threadId);
      if (!existingThread || (contactName && !existingThread.hasName)) {
        threadMetaMap.set(threadId, { title: threadTitle, hasName: Boolean(contactName) });
      }

      const msgBox = String(attrs.msg_box || '1');
      const isSent = msgBox === '2' || msgBox === '4' || msgBox === '5' || msgBox === '6';
      const isGroup = address.includes('~');
      const peerName = contactName || (isGroup && fromAddr ? fromAddr : address);
      const sender = isSent ? 'You' : (isGroup && fromAddr ? fromAddr : peerName);
      const recipients = isSent ? [peerName] : ['You'];
      const timestamp = parseSmsTimestamp(attrs.date, attrs.readable_date);
      const subject = attrs.sub && attrs.sub !== 'null' ? attrs.sub.trim() : '';
      const bodyText = textParts.join('\n').trim();

      if (!bodyText && attachments.length === 0 && !subject) continue;

      const rawIndex = seq;
      seq += 1;

      items.push({
        id: `mms-${seq}`,
        index: seq,
        rawIndex,
        timestamp,
        dateKey: formatIsoDate(timestamp),
        dateDisplay: formatDateKey(timestamp),
        timeLabel: formatTimeShort(timestamp),
        timeDisplay: formatTimeShort(timestamp),
        sender,
        recipients,
        subject,
        folder: '',
        threadId,
        threadTitle: threadMetaMap.get(threadId).title,
        body: bodyText,
        bodyText,
        attachments,
        isSystem: false,
        bookmarked: false,
      });
    }
  }

  if (items.length === 0) {
    throw new Error('No SMS or MMS messages were found in this Android XML backup.');
  }

  // Propagate upgraded contact names to earlier items in the same thread
  for (const item of items) {
    const resolved = threadMetaMap.get(item.threadId);
    if (resolved) item.threadTitle = resolved.title;
  }

  finalizeItems(items);
  const { facets, stats } = buildDatasetFacetsAndStats(items, threadMetaMap);
  const title = facets.threads.length === 1
    ? facets.threads[0].title
    : (metaBase?.fileName || 'Android SMS Backup');

  return {
    type: 'sms',
    typeLabel: 'Android SMS',
    label: 'Android SMS',
    title,
    meta: metaBase,
    items,
    facets,
    stats,
  };
}
