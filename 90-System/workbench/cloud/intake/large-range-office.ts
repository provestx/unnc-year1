import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser } from "./ports";
import { Inflate } from "fflate";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
type Entry = {
  name: string;
  rawName: string;
  offset: number;
  compressed: number;
  expanded: number;
  method: 0 | 8;
  flags: number;
  crc: number;
};
const bad = () => new IntakeError("INVALID_INPUT", 422);
const limit = () => new IntakeError("INVALID_INPUT", 413);

// This candidate indexes a verified immutable source; it does not return
// document text or establish entry CRC, OOXML safety or rendering fidelity.
// ZIP64 metadata is accepted only after bounded single-disk validation.
export async function inspectLargeOfficeRanges(
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<{
  entries: readonly Entry[];
  centralOffset: number;
  fullIntegrityVerificationRequired: true;
}> {
  if (
    !/\.(docx|pptx)$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 22 ||
    source.byteLength > 100_000_000 ||
    typeof source.read !== "function"
  )
    throw bad();
  let reads = 0,
    totalRead = 0;
  const read = async (offset: number, length: number) => {
    if (
      signal.aborted ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 2 * 1024 * 1024 ||
      offset + length > source.byteLength ||
      ++reads > 8192 ||
      (totalRead += length) > 16 * 1024 * 1024
    )
      throw limit();
    const result = new Uint8Array(length);
    for (let at = 0; at < length; at += 1024 * 1024) {
      const partSize = Math.min(1024 * 1024, length - at);
      const bytes = await source.read(offset + at, partSize);
      if (
        signal.aborted ||
        !(bytes instanceof Uint8Array) ||
        bytes.length !== partSize
      )
        throw new IntakeError("UNAVAILABLE", 503, true);
      result.set(bytes, at);
    }
    return result;
  };
  const tailLength = Math.min(source.byteLength, 65557),
    tail = await read(source.byteLength - tailLength, tailLength);
  const v = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--)
    if (
      v.getUint32(i, true) === 0x06054b50 &&
      i + 22 + v.getUint16(i + 20, true) === tail.length
    ) {
      eocd = i;
      break;
    }
  if (eocd < 0 || v.getUint16(eocd + 4, true) || v.getUint16(eocd + 6, true))
    throw bad();
  const ordinaryDiskCount = v.getUint16(eocd + 8, true),
    ordinaryCount = v.getUint16(eocd + 10, true),
    ordinarySize = v.getUint32(eocd + 12, true),
    ordinaryOffset = v.getUint32(eocd + 16, true);
  let count = ordinaryCount,
    centralSize = ordinarySize,
    centralOffset = ordinaryOffset,
    centralEnd = source.byteLength - tailLength + eocd;
  const read64 = (view: DataView, position: number) => {
    const value = view.getBigUint64(position, true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw limit();
    return Number(value);
  };
  if (
    ordinaryDiskCount === 65535 ||
    ordinaryCount === 65535 ||
    ordinarySize === 0xffffffff ||
    ordinaryOffset === 0xffffffff
  ) {
    const locatorAt = centralEnd - 20;
    if (locatorAt < 0) throw bad();
    const locator = await read(locatorAt, 20),
      l = new DataView(locator.buffer);
    if (
      l.getUint32(0, true) !== 0x07064b50 ||
      l.getUint32(4, true) !== 0 ||
      l.getUint32(16, true) !== 1
    )
      throw bad();
    const zip64At = read64(l, 8);
    if (zip64At + 56 > locatorAt) throw bad();
    const zip64 = await read(zip64At, 56),
      z = new DataView(zip64.buffer);
    if (
      z.getUint32(0, true) !== 0x06064b50 ||
      read64(z, 4) < 44 ||
      zip64At + 12 + read64(z, 4) !== locatorAt ||
      z.getUint32(16, true) ||
      z.getUint32(20, true)
    )
      throw bad();
    const diskCount = read64(z, 24);
    count = read64(z, 32);
    centralSize = read64(z, 40);
    centralOffset = read64(z, 48);
    centralEnd = zip64At;
    if (
      diskCount !== count ||
      (ordinaryDiskCount !== 65535 && ordinaryDiskCount !== count) ||
      (ordinaryCount !== 65535 && ordinaryCount !== count) ||
      (ordinarySize !== 0xffffffff && ordinarySize !== centralSize) ||
      (ordinaryOffset !== 0xffffffff && ordinaryOffset !== centralOffset)
    )
      throw bad();
  }
  if (
    !count ||
    (centralEnd === source.byteLength - tailLength + eocd &&
      count !== ordinaryDiskCount) ||
    centralOffset + centralSize !== centralEnd
  )
    throw bad();
  if (count > 4096 || centralSize > 2 * 1024 * 1024) throw limit();
  const central = await read(centralOffset, centralSize),
    d = new DataView(central.buffer, central.byteOffset, central.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: true }),
    entries: Entry[] = [],
    seen = new Set<string>();
  let pos = 0,
    expandedTotal = 0,
    ratioExcess = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > central.length || d.getUint32(pos, true) !== 0x02014b50)
      throw bad();
    const nameLength = d.getUint16(pos + 28, true),
      extra = d.getUint16(pos + 30, true),
      comment = d.getUint16(pos + 32, true),
      end = pos + 46 + nameLength + extra + comment;
    if (end > central.length) throw bad();
    let raw: string, name: string;
    try {
      raw = decoder.decode(central.subarray(pos + 46, pos + 46 + nameLength));
      if (/%(?:00|0[0-9a-f]|1[0-9a-f]|25|2e|2f|3a|3f|23|5c|7f)/i.test(raw))
        throw bad();
      name = decodeURIComponent(raw);
    } catch {
      throw bad();
    }
    const flags = d.getUint16(pos + 8, true),
      method = d.getUint16(pos + 10, true);
    let compressed = d.getUint32(pos + 20, true),
      expanded = d.getUint32(pos + 24, true),
      offset = d.getUint32(pos + 42, true);
    let extraAt = pos + 46 + nameLength,
      foundZip64 = false;
    const extraEnd = extraAt + extra;
    while (extraAt < extraEnd) {
      if (extraAt + 4 > extraEnd) throw bad();
      const id = d.getUint16(extraAt, true),
        size = d.getUint16(extraAt + 2, true);
      extraAt += 4;
      if (extraAt + size > extraEnd) throw bad();
      if (id === 1) {
        if (foundZip64) throw bad();
        foundZip64 = true;
        let p = extraAt;
        const next = () => {
          if (p + 8 > extraAt + size) throw bad();
          const value = read64(d, p);
          p += 8;
          return value;
        };
        if (expanded === 0xffffffff) expanded = next();
        if (compressed === 0xffffffff) compressed = next();
        if (offset === 0xffffffff) offset = next();
        if (p !== extraAt + size) throw bad();
      }
      extraAt += size;
    }
    if (
      !name ||
      name.length > 240 ||
      /[\x00-\x1f\x7f\\:%?#]/.test(name) ||
      name.startsWith("/") ||
      name.split("/").some((x) => x === "." || x === "..") ||
      seen.has(name.toLowerCase()) ||
      ![0, 8].includes(method) ||
      flags & ~(method === 8 ? 0x80e : 0x808) ||
      d.getUint16(pos + 34, true) ||
      [compressed, expanded, offset].includes(0xffffffff) ||
      /(?:^|\/)(?:vbaProject(?:Signature)?\.bin|activeX)(?:\/|$)|\.(?:exe|dll)$/i.test(
        name,
      )
    )
      throw bad();
    expandedTotal += expanded;
    const image = /^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(name),
      ratio = expanded > Math.max(1, compressed) * 100;
    if (ratio && expanded > 256 * 1024) ratioExcess += expanded - 256 * 1024;
    if (
      expanded > (image ? 100_000_000 : 8 * 1024 * 1024) ||
      expandedTotal > 256 * 1024 * 1024 ||
      (ratio && (expanded > 1024 * 1024 || ratioExcess > 2 * 1024 * 1024))
    )
      throw limit();
    entries.push({
      name,
      rawName: raw,
      offset,
      compressed,
      expanded,
      method: method as 0 | 8,
      flags,
      crc: d.getUint32(pos + 16, true),
    });
    seen.add(name.toLowerCase());
    pos = end;
  }
  if (pos !== central.length) throw bad();
  // The caller cannot treat this as extraction. Local-header matching, CRC,
  // decompression bounds and OOXML content validation remain mandatory.
  return { entries, centralOffset, fullIntegrityVerificationRequired: true };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let n = value;
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function updateCrc(crc: number, bytes: Uint8Array): number {
  for (const byte of bytes)
    crc = (crcTable[(crc ^ byte) & 255] ^ (crc >>> 8)) >>> 0;
  return crc;
}

// Internal to the experimental parser. Never treat central-directory metadata
// as content until every local header, range and CRC has been verified.
export async function readValidatedLargeOfficeParts(
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<Map<string, Uint8Array>> {
  const { entries, centralOffset } = await inspectLargeOfficeRanges(
    source,
    filename,
    signal,
  );
  const prefix = await source.read(0, 4);
  if (
    prefix.length !== 4 ||
    prefix[0] !== 80 ||
    prefix[1] !== 75 ||
    prefix[2] !== 3 ||
    prefix[3] !== 4
  )
    throw bad();
  // One bounded read-ahead window per verified source. Header, name and
  // inflater reads otherwise make thousands of round trips for a slide deck.
  // Keep individual proof-bound reads at 1 MiB. Three adjacent ranges
  // overlap their network waits, while ZIP validation stays in byte order.
  const rangeSize = 1024 * 1024;
  const rangeCount = 3;
  let windowStart = 0;
  let windowBytes: Uint8Array = new Uint8Array();
  const read = async (offset: number, length: number) => {
    if (
      signal.aborted ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 1024 * 1024 ||
      offset + length > centralOffset
    )
      throw bad();
    if (
      offset >= windowStart &&
      offset + length <= windowStart + windowBytes.length
    )
      return windowBytes.subarray(
        offset - windowStart,
        offset - windowStart + length,
      );
    const size = Math.min(rangeCount * rangeSize, centralOffset - offset);
    const bytes = new Uint8Array(size);
    await Promise.all(
      Array.from({ length: Math.ceil(size / rangeSize) }, async (_, index) => {
        const at = index * rangeSize;
        const count = Math.min(rangeSize, size - at);
        const part = await source.read(offset + at, count);
        if (
          signal.aborted ||
          !(part instanceof Uint8Array) ||
          part.length !== count
        )
          throw new IntakeError("UNAVAILABLE", 503, true);
        bytes.set(part, at);
      }),
    );
    if (signal.aborted) throw new IntakeError("UNAVAILABLE", 503, true);
    windowStart = offset;
    windowBytes = bytes;
    return bytes.subarray(0, length);
  };
  const decoder = new TextDecoder("utf-8", { fatal: true }),
    parts = new Map<string, Uint8Array>();
  let previousEnd = 0;
  let retained = 0;
  for (const entry of [...entries].sort((a, b) => a.offset - b.offset)) {
    if (entry.offset < previousEnd) throw bad();
    const header = await read(entry.offset, 30),
      view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (
      view.getUint32(0, true) !== 0x04034b50 ||
      view.getUint16(6, true) !== entry.flags ||
      view.getUint16(8, true) !== entry.method
    )
      throw bad();
    const nameLength = view.getUint16(26, true),
      extraLength = view.getUint16(28, true),
      start = entry.offset + 30 + nameLength + extraLength,
      end = start + entry.compressed;
    if (!nameLength || end > centralOffset) throw bad();
    let localName: string;
    try {
      localName = decoder.decode(await read(entry.offset + 30, nameLength));
    } catch {
      throw bad();
    }
    if (localName !== entry.rawName) throw bad();
    if (!(entry.flags & 8)) {
      let compressed = view.getUint32(18, true),
        expanded = view.getUint32(22, true);
      if (compressed === 0xffffffff || expanded === 0xffffffff) {
        if (!extraLength) throw bad();
        const extra = await read(entry.offset + 30 + nameLength, extraLength),
          x = new DataView(extra.buffer, extra.byteOffset, extra.byteLength);
        let at = 0,
          seen = false;
        while (at < extra.length) {
          if (at + 4 > extra.length) throw bad();
          const id = x.getUint16(at, true),
            length = x.getUint16(at + 2, true);
          at += 4;
          if (at + length > extra.length) throw bad();
          if (id === 1) {
            if (seen) throw bad();
            seen = true;
            let p = at;
            const next = () => {
              if (p + 8 > at + length) throw bad();
              const n = x.getBigUint64(p, true);
              p += 8;
              if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw limit();
              return Number(n);
            };
            if (expanded === 0xffffffff) expanded = next();
            if (compressed === 0xffffffff) compressed = next();
            if (p !== at + length) throw bad();
          }
          at += length;
        }
      }
      if (
        view.getUint32(14, true) !== entry.crc ||
        compressed !== entry.compressed ||
        expanded !== entry.expanded
      )
        throw bad();
    }
    previousEnd = end;
    // Text extraction needs image relationships, not pixels. Still inflate
    // every image and verify its size and CRC before keeping the part name.
    const discard = /^(?:word|ppt)\/media\/[^/]+\.(?:png|jpe?g)$/i.test(
      entry.name,
    );
    if (!discard && (retained += entry.expanded) > 16 * 1024 * 1024)
      throw limit();
    let crc = 0xffffffff,
      size = 0;
    const chunks: Uint8Array[] = [];
    const accept = (chunk: Uint8Array) => {
      size += chunk.length;
      if (size > entry.expanded || (!discard && size > 8 * 1024 * 1024))
        throw limit();
      crc = updateCrc(crc, chunk);
      if (!discard) chunks.push(chunk.slice());
    };
    if (entry.method === 0 && entry.compressed !== entry.expanded) throw bad();
    const inflater = entry.method === 8 ? new Inflate(accept) : null;
    try {
      for (let at = 0; at < entry.compressed; at += 65536) {
        const length = Math.min(65536, entry.compressed - at),
          bytes = await read(start + at, length);
        if (inflater) {
          for (let p = 0; p < bytes.length; p += 1024)
            inflater.push(
              bytes.subarray(p, Math.min(bytes.length, p + 1024)),
              at + p + 1024 >= entry.compressed,
            );
        } else accept(bytes);
      }
      if (inflater && entry.compressed === 0)
        inflater.push(new Uint8Array(), true);
    } catch (error) {
      if (error instanceof IntakeError) throw error;
      throw bad();
    }
    if (size !== entry.expanded || (crc ^ 0xffffffff) >>> 0 !== entry.crc)
      throw bad();
    const data = new Uint8Array(discard ? 0 : size);
    let at = 0;
    for (const chunk of chunks) {
      data.set(chunk, at);
      at += chunk.length;
    }
    parts.set(entry.name, data);
  }
  return parts;
}
