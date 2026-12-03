// Zero-dependency browser-native ZIP reader using Blob.slice() + DecompressionStream('deflate-raw').
// Supports Store (method 0), Deflate (method 8), ZIP64 archives, and true streaming reads
// so multi-hundred-MB archives (like Apple Health export.zip) never load fully into RAM.

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;

function readUint64LE(view, offset) {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

function parseZip64Extra(view, extraOffset, extraLen, uSize32, cSize32, lfhOffset32) {
  let uncompressedSize = uSize32;
  let compressedSize = cSize32;
  let localHeaderOffset = lfhOffset32;
  let pos = extraOffset;
  const end = extraOffset + extraLen;
  while (pos + 4 <= end) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    pos += 4;
    if (headerId === 0x0001) {
      let cursor = pos;
      const fieldEnd = Math.min(end, pos + dataSize);
      if (uncompressedSize === 0xffffffff && cursor + 8 <= fieldEnd) {
        uncompressedSize = readUint64LE(view, cursor);
        cursor += 8;
      }
      if (compressedSize === 0xffffffff && cursor + 8 <= fieldEnd) {
        compressedSize = readUint64LE(view, cursor);
        cursor += 8;
      }
      if (localHeaderOffset === 0xffffffff && cursor + 8 <= fieldEnd) {
        localHeaderOffset = readUint64LE(view, cursor);
        cursor += 8;
      }
      break;
    }
    pos += dataSize;
  }
  return { uncompressedSize, compressedSize, localHeaderOffset };
}

export async function readZipEntries(fileOrBuffer) {
  const isBlob = typeof Blob !== 'undefined' && fileOrBuffer instanceof Blob;
  const totalSize = isBlob ? fileOrBuffer.size : fileOrBuffer.byteLength;
  const fullBytes = isBlob ? null : new Uint8Array(fileOrBuffer);

  async function readRange(start, end) {
    const safeStart = Math.max(0, start);
    const safeEnd = Math.min(totalSize, end);
    if (isBlob) {
      const buf = await fileOrBuffer.slice(safeStart, safeEnd).arrayBuffer();
      return new Uint8Array(buf);
    }
    return fullBytes.subarray(safeStart, safeEnd);
  }

  // Locate End of Central Directory record (up to 65KB from end of file)
  const tailLen = Math.min(totalSize, 65557);
  const tailStart = totalSize - tailLen;
  const tailBytes = await readRange(tailStart, totalSize);
  const tailView = new DataView(tailBytes.buffer, tailBytes.byteOffset, tailBytes.byteLength);

  let eocdRel = -1;
  for (let i = tailBytes.length - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === EOCD_SIG) {
      eocdRel = i;
      break;
    }
  }
  if (eocdRel === -1) {
    throw new Error('This file does not look like a valid ZIP archive.');
  }

  let totalEntries = tailView.getUint16(eocdRel + 10, true);
  let cdSize = tailView.getUint32(eocdRel + 12, true);
  let cdOffset = tailView.getUint32(eocdRel + 16, true);

  // Check for ZIP64 EOCD Locator immediately before EOCD
  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdRel >= 20 &&
    tailView.getUint32(eocdRel - 20, true) === ZIP64_LOCATOR_SIG
  ) {
    const zip64EocdOffset = readUint64LE(tailView, eocdRel - 12);
    const z64Bytes = await readRange(zip64EocdOffset, zip64EocdOffset + 56);
    const z64View = new DataView(z64Bytes.buffer, z64Bytes.byteOffset, z64Bytes.byteLength);
    if (z64Bytes.length >= 56 && z64View.getUint32(0, true) === ZIP64_EOCD_SIG) {
      totalEntries = readUint64LE(z64View, 32);
      cdSize = readUint64LE(z64View, 40);
      cdOffset = readUint64LE(z64View, 48);
    }
  }

  const cdBytes = await readRange(cdOffset, cdOffset + cdSize);
  const cdView = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = [];

  let offset = 0;
  for (let i = 0; i < totalEntries && offset + 46 <= cdBytes.length; i++) {
    if (cdView.getUint32(offset, true) !== CD_SIG) break;
    const method = cdView.getUint16(offset + 10, true);
    const cSize32 = cdView.getUint32(offset + 20, true);
    const uSize32 = cdView.getUint32(offset + 24, true);
    const nameLen = cdView.getUint16(offset + 28, true);
    const extraLen = cdView.getUint16(offset + 30, true);
    const commentLen = cdView.getUint16(offset + 32, true);
    const lfhOffset32 = cdView.getUint32(offset + 42, true);

    const nameBytes = cdBytes.subarray(offset + 46, offset + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    const extraOffset = offset + 46 + nameLen;
    const sizes = (cSize32 === 0xffffffff || uSize32 === 0xffffffff || lfhOffset32 === 0xffffffff)
      ? parseZip64Extra(cdView, extraOffset, extraLen, uSize32, cSize32, lfhOffset32)
      : { uncompressedSize: uSize32, compressedSize: cSize32, localHeaderOffset: lfhOffset32 };

    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/') || name.startsWith('__MACOSX/')) continue;

    const { compressedSize, uncompressedSize, localHeaderOffset } = sizes;

    entries.push({
      name,
      baseName: name.split('/').pop(),
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      async getDataRange() {
        const lfhBytes = await readRange(localHeaderOffset, localHeaderOffset + 30);
        const lfhView = new DataView(lfhBytes.buffer, lfhBytes.byteOffset, lfhBytes.byteLength);
        if (lfhBytes.length < 30 || lfhView.getUint32(0, true) !== LFH_SIG) {
          throw new Error(`Corrupt local header for ${name}`);
        }
        const lfhNameLen = lfhView.getUint16(26, true);
        const lfhExtraLen = lfhView.getUint16(28, true);
        const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        return { start: dataStart, end: dataStart + compressedSize };
      },
      async getStream() {
        const { start, end } = await this.getDataRange();
        let rawStream;
        if (isBlob) {
          rawStream = fileOrBuffer.slice(start, end).stream();
        } else {
          const slice = fullBytes.subarray(start, end);
          rawStream = new Blob([slice]).stream();
        }
        if (method === 0) return rawStream;
        if (method === 8) {
          return rawStream.pipeThrough(new DecompressionStream('deflate-raw'));
        }
        throw new Error(`Unsupported ZIP compression method (${method}) for ${name}`);
      },
      async getBytes() {
        const { start, end } = await this.getDataRange();
        const slice = await readRange(start, end);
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
  if (lower.endsWith('.csv')) return 'text/csv';
  if (lower.endsWith('.xml')) return 'application/xml';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.opus') || lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  return 'application/octet-stream';
}
