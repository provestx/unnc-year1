import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser } from "./ports";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
type Entry = {
  name: string;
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
// ZIP64 is deliberately rejected until its range validation is implemented.
export async function inspectLargeOfficeRanges(
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<{
  entries: readonly Entry[];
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
  const count = v.getUint16(eocd + 10, true),
    centralSize = v.getUint32(eocd + 12, true),
    centralOffset = v.getUint32(eocd + 16, true);
  if (
    !count ||
    count === 65535 ||
    count !== v.getUint16(eocd + 8, true) ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    centralOffset + centralSize !== source.byteLength - tailLength + eocd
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
      method = d.getUint16(pos + 10, true),
      compressed = d.getUint32(pos + 20, true),
      expanded = d.getUint32(pos + 24, true),
      offset = d.getUint32(pos + 42, true);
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
  return { entries, fullIntegrityVerificationRequired: true };
}
