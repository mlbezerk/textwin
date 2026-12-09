import { inflateRawSync } from 'node:zlib';
/** Thrown when a ZIP file (a Word or PowerPoint file, say) is damaged or too large. */
export class ZipError extends Error {}

export interface ZipLimits {
  /** Maximum number of entries in the archive. */
  maxEntries: number;
  /** Maximum total uncompressed size of all entries, in bytes. */
  maxTotalBytes: number;
}

/** A path inside the archive with `.` and `..` resolved, or undefined if it escapes the root. */
export function normalizePath(path: string): string | undefined {
  let p = path.replace(/\\/g, '/');
  try {
    p = p.includes('%') ? decodeURIComponent(p) : p;
  } catch {
    // keep the raw path when it is not valid percent-encoding
  }
  const parts: string[] = [];
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return undefined;
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.length ? parts.join('/') : undefined;
}

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/**
 * A small, defensive ZIP reader. It reads the central directory, rejects
 * encrypted entries and paths that escape the root, and enforces limits on
 * entry count and total unpacked size (protecting against zip bombs).
 */
export function readZip(data: Uint8Array, limits: ZipLimits): Map<string, Uint8Array> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const eocd = findEocd(buf);
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  if (count === 0xffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc >= 0 && buf.readUInt32LE(loc) === ZIP64_LOCATOR) {
      const z64 = Number(buf.readBigUInt64LE(loc + 8));
      if (z64 + 56 > buf.length || buf.readUInt32LE(z64) !== ZIP64_EOCD) corrupt();
      count = Number(buf.readBigUInt64LE(z64 + 32));
      cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
    }
  }

  if (count > limits.maxEntries) {
    throw new ZipError(
      `The archive has too many files (${count}). The limit is ${limits.maxEntries}.`,
    );
  }

  const out = new Map<string, Uint8Array>();
  let total = 0;
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) corrupt();
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    let compSize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    p += 46 + nameLen + extraLen + commentLen;

    // ZIP64 extended information extra field
    for (let e = 0; e + 4 <= extra.length;) {
      const id = extra.readUInt16LE(e);
      const len = extra.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff && q + 8 <= e + 4 + len) {
          size = Number(extra.readBigUInt64LE(q));
          q += 8;
        }
        if (compSize === 0xffffffff && q + 8 <= e + 4 + len) {
          compSize = Number(extra.readBigUInt64LE(q));
          q += 8;
        }
        if (localOffset === 0xffffffff && q + 8 <= e + 4 + len)
          localOffset = Number(extra.readBigUInt64LE(q));
      }
      e += 4 + len;
    }

    if (rawName.endsWith('/')) continue; // directory
    const name = normalizePath(rawName);
    if (name === undefined) continue; // unsafe path such as ../../etc/passwd: ignore
    if (flags & 0x1)
      throw new ZipError('The archive is password protected. Export it again without a password.');

    total += size;
    if (total > limits.maxTotalBytes) tooLarge();

    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL) corrupt();
    const start =
      localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const compressed = buf.subarray(start, start + compSize);
    if (compressed.length !== compSize) corrupt();

    let content: Uint8Array;
    if (method === 0) {
      content = new Uint8Array(compressed);
    } else if (method === 8) {
      try {
        // The declared size can be a lie, so cap the real output too.
        content = inflateRawSync(compressed, { maxOutputLength: Math.max(size, 1) });
      } catch (err) {
        if (err instanceof RangeError) tooLarge();
        corrupt();
      }
    } else {
      throw new ZipError(`The archive uses an unsupported compression method (${method}).`);
    }
    out.set(name, content);
  }
  return out;
}

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === EOCD) return i;
  }
  return corrupt();
}

function corrupt(): never {
  throw new ZipError('The archive is damaged or is not a valid ZIP file.');
}

function tooLarge(): never {
  throw new ZipError('The archive is larger than the allowed size once unpacked.');
}
