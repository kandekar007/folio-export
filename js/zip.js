// Zero-dependency browser-native ZIP reader using DecompressionStream('deflate-raw').
// Supports Store (method 0) and Deflate (method 8) entries without uploading anything.

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

export async function readZipEntries(fileOrBuffer) {
  const buffer = fileOrBuffer instanceof ArrayBuffer
    ? fileOrBuffer
    : await fileOrBuffer.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Locate End of Central Directory record (up to 65KB from end)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('This file does not look like a valid ZIP archive.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = [];

  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (view.getUint32(offset, true) !== CD_SIG) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;

    entries.push({
      name,
      baseName: name.split('/').pop(),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      async getBytes() {
        if (view.getUint32(localHeaderOffset, true) !== LFH_SIG) {
          throw new Error(`Corrupt local header for ${name}`);
        }
        const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        const slice = bytes.subarray(dataStart, dataStart + compressedSize);

        if (method === 0) {
          return slice.slice();
        }
        if (method === 8) {
          const ds = new DecompressionStream('deflate-raw');
          const writer = ds.writable.getWriter();
          writer.write(slice);
          writer.close();
          const outBuffer = await new Response(ds.readable).arrayBuffer();
          return new Uint8Array(outBuffer);
        }
        throw new Error(`Unsupported ZIP compression method (${method}) for ${name}`);
      },
      async getText() {
        const raw = await this.getBytes();
        return new TextDecoder('utf-8').decode(raw);
      },
      async getBlobUrl(mime) {
        const raw = await this.getBytes();
        const blob = new Blob([raw], { type: mime || guessMime(name) });
        return URL.createObjectURL(blob);
      },
    });
  }

  return entries;
}

export function guessMime(filename) {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.opus') || lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  return 'application/octet-stream';
}
