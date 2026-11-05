import { IntakeError } from "../../lib/intake/errors";
import type { DocumentParser } from "./ports";

type Source = Parameters<NonNullable<DocumentParser["parseRange"]>>[0];
const table = Uint32Array.from({ length: 256 }, (_, value) => {
  let n = value;
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const update = (crc: number, bytes: Uint8Array) => {
  for (const byte of bytes)
    crc = (table[(crc ^ byte) & 255] ^ (crc >>> 8)) >>> 0;
  return crc;
};

// Candidate validator for static PNG only. JPEG and animation remain on the
// existing parser path; a structural proof is not an OCR or visual proof.
export async function inspectLargeStaticPngRanges(
  source: Source,
  filename: string,
  signal: AbortSignal,
  allowAnimation = false,
): Promise<{
  width: number;
  height: number;
  mediaType: "image/png";
  derivedAnimation?: true;
  segments?: { start: number; end: number }[];
}> {
  if (
    !/\.png$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 45 ||
    source.byteLength > 100_000_000 ||
    typeof source.read !== "function"
  )
    throw new IntakeError("INVALID_INPUT", 422);
  let reads = 0,
    transferred = 0;
  const read = async (offset: number, length: number) => {
    if (
      signal.aborted ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 1024 * 1024 ||
      offset + length > source.byteLength ||
      ++reads > 4096 ||
      (transferred += length) > 100_000_000 + 64 * 1024
    )
      throw new IntakeError("INVALID_INPUT", 413);
    const bytes = await source.read(offset, length);
    if (
      signal.aborted ||
      !(bytes instanceof Uint8Array) ||
      bytes.length !== length
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    return bytes;
  };
  const signature = await read(0, 8);
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((n, i) => signature[i] === n))
    throw new IntakeError("INVALID_INPUT", 415);
  let offset = 8,
    width = 0,
    height = 0,
    count = 0,
    sawData = false,
    sawEnd = false,
    seenControl = false,
    seenFrame = false,
    idatEnded = false,
    frameHasData = false,
    frameUsesIdat = false,
    declaredFrames = 0,
    frames = 0,
    sequence = 0;
  const segments = [{ start: 0, end: 8 }];
  while (offset + 12 <= source.byteLength) {
    if (++count > 1024) throw new IntakeError("INVALID_INPUT", 413);
    const header = await read(offset, 8),
      view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    const size = view.getUint32(0),
      type = new TextDecoder("ascii").decode(header.subarray(4)),
      end = offset + size + 12;
    if (
      !/^[A-Za-z]{4}$/.test(type) ||
      end > source.byteLength ||
      (offset === 8 && (type !== "IHDR" || size !== 13)) ||
      (type === "IHDR" && offset !== 8) ||
      (!allowAnimation && ["acTL", "fcTL", "fdAT"].includes(type))
    )
      throw new IntakeError("INVALID_INPUT", 422);
    let crc = update(0xffffffff, header.subarray(4));
    let metadata: Uint8Array = new Uint8Array(0);
    for (let at = 0; at < size; at += 65536) {
      const bytes = await read(offset + 8 + at, Math.min(65536, size - at));
      if (at === 0 && ["acTL", "fcTL", "fdAT"].includes(type))
        metadata = bytes.subarray(0, 26);
      if (type === "IHDR" && at === 0) {
        const meta = new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength,
        );
        width = meta.getUint32(0);
        height = meta.getUint32(4);
        if (
          !width ||
          !height ||
          width * height > 40_000_000 ||
          bytes[10] !== 0 ||
          bytes[11] !== 0 ||
          bytes[12] > 1
        )
          throw new IntakeError("INVALID_INPUT", 422);
      }
      crc = update(crc, bytes);
    }
    const footer = await read(end - 4, 4),
      expected = new DataView(
        footer.buffer,
        footer.byteOffset,
        footer.byteLength,
      ).getUint32(0);
    if ((crc ^ 0xffffffff) >>> 0 !== expected)
      throw new IntakeError("INVALID_INPUT", 422);
    if (sawData && type !== "IDAT") idatEnded = true;
    const meta = new DataView(
      metadata.buffer,
      metadata.byteOffset,
      metadata.byteLength,
    );
    if (type === "acTL") {
      if (
        seenControl ||
        sawData ||
        size !== 8 ||
        meta.getUint32(0) < 1 ||
        meta.getUint32(0) > 4096
      )
        throw new IntakeError("INVALID_INPUT", 422);
      seenControl = true;
      declaredFrames = meta.getUint32(0);
    } else if (type === "fcTL") {
      if (!seenControl || size !== 26 || (seenFrame && !frameHasData))
        throw new IntakeError("INVALID_INPUT", 422);
      const w = meta.getUint32(4),
        h = meta.getUint32(8),
        x = meta.getUint32(12),
        y = meta.getUint32(16);
      if (
        meta.getUint32(0) !== sequence++ ||
        !w ||
        !h ||
        x + w > width ||
        y + h > height ||
        (!sawData && (x || y || w !== width || h !== height))
      )
        throw new IntakeError("INVALID_INPUT", 422);
      frames++;
      seenFrame = true;
      frameHasData = false;
      frameUsesIdat = !sawData;
    } else if (type === "fdAT") {
      if (
        !seenControl ||
        !sawData ||
        !seenFrame ||
        frameUsesIdat ||
        size < 4 ||
        meta.getUint32(0) !== sequence++
      )
        throw new IntakeError("INVALID_INPUT", 422);
      frameHasData = true;
    } else {
      if (type === "IDAT") {
        if (idatEnded) throw new IntakeError("INVALID_INPUT", 422);
        sawData = true;
        if (seenFrame) frameHasData = true;
      }
      const prior = segments.at(-1)!;
      if (prior.end === offset) prior.end = end;
      else segments.push({ start: offset, end });
    }
    offset = end;
    if (type === "IEND") {
      if (size || offset !== source.byteLength)
        throw new IntakeError("INVALID_INPUT", 422);
      sawEnd = true;
      break;
    }
  }
  if (
    !sawData ||
    !sawEnd ||
    (seenControl && (!seenFrame || !frameHasData || frames !== declaredFrames))
  )
    throw new IntakeError("INVALID_INPUT", 422);
  return {
    width,
    height,
    mediaType: "image/png",
    ...(seenControl ? { derivedAnimation: true as const, segments } : {}),
  };
}

// Static JPEG header inspection follows the existing parser's marker and size
// checks. Motion JPEG and trailing data are rejected rather than downgraded.
export async function inspectLargeStaticJpegRanges(
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<{ width: number; height: number; mediaType: "image/jpeg" }> {
  if (
    !/\.jpe?g$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 4 ||
    source.byteLength > 100_000_000 ||
    typeof source.read !== "function"
  )
    throw new IntakeError("INVALID_INPUT", 422);
  let reads = 0;
  const read = async (offset: number, length: number) => {
    if (
      signal.aborted ||
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 1 ||
      length > 1024 * 1024 ||
      offset + length > source.byteLength ||
      ++reads > 4096
    )
      throw new IntakeError("INVALID_INPUT", 413);
    const bytes = await source.read(offset, length);
    if (
      signal.aborted ||
      !(bytes instanceof Uint8Array) ||
      bytes.length !== length
    )
      throw new IntakeError("UNAVAILABLE", 503, true);
    return bytes;
  };
  const signature = await read(0, 3),
    tail = await read(source.byteLength - 2, 2);
  if (
    signature[0] !== 255 ||
    signature[1] !== 216 ||
    signature[2] !== 255 ||
    tail[0] !== 255 ||
    tail[1] !== 217
  )
    throw new IntakeError("INVALID_INPUT", 415);
  let offset = 2,
    dimensions: { width: number; height: number } | undefined;
  while (offset < source.byteLength - 2) {
    const head = await read(offset, Math.min(16, source.byteLength - offset));
    if (head[0] !== 255) throw new IntakeError("INVALID_INPUT", 422);
    let at = 1;
    while (at < head.length && head[at] === 255) at++;
    if (at >= head.length || at + 3 > head.length)
      throw new IntakeError("INVALID_INPUT", 422);
    const marker = head[at++];
    offset += at;
    const header = head.subarray(at),
      view = new DataView(header.buffer, header.byteOffset, header.byteLength),
      size = view.getUint16(0);
    if (marker === 0xda) {
      if (!dimensions || offset + 2 > source.byteLength)
        throw new IntakeError("INVALID_INPUT", 422);
      if (size < 2 || offset + size >= source.byteLength - 2)
        throw new IntakeError("INVALID_INPUT", 422);
      return { ...dimensions, mediaType: "image/jpeg" };
    }
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0 ||
      (marker >= 0xd0 && marker <= 0xd7) ||
      offset + 2 > source.byteLength
    )
      throw new IntakeError("INVALID_INPUT", 422);
    if (size < 2 || offset + size > source.byteLength - 2)
      throw new IntakeError("INVALID_INPUT", 422);
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (size < 8 || dimensions || header.length < 7)
        throw new IntakeError("INVALID_INPUT", 422);
      const height = view.getUint16(3),
        width = view.getUint16(5);
      if (!width || !height || width * height > 40_000_000)
        throw new IntakeError("INVALID_INPUT", 422);
      dimensions = { width, height };
    }
    offset += size;
  }
  throw new IntakeError("INVALID_INPUT", 422);
}

// Find the first actual EOI outside marker payloads and byte-stuffed entropy.
// When a bounded ISO-BMFF video follows, only the JPEG prefix is rendered.
export async function inspectLargeJpegRanges(
  source: Source,
  filename: string,
  signal: AbortSignal,
): Promise<{
  width: number;
  height: number;
  mediaType: "image/jpeg";
  derivedAnimation?: true;
  segments?: { start: number; end: number }[];
}> {
  if (
    !/\.jpe?g$/i.test(filename) ||
    !/^[a-f0-9]{64}$/.test(source.serverSha256) ||
    !Number.isSafeInteger(source.byteLength) ||
    source.byteLength < 4 ||
    source.byteLength > 100_000_000
  )
    throw new IntakeError("INVALID_INPUT", 422);
  let cache: Uint8Array = new Uint8Array(0),
    cacheAt = 0,
    reads = 0;
  const read = async (position: number) => {
    if (signal.aborted || position < 0 || position >= source.byteLength)
      throw new IntakeError("INVALID_INPUT", 422);
    if (position < cacheAt || position >= cacheAt + cache.length) {
      if (++reads > 4096) throw new IntakeError("INVALID_INPUT", 413);
      cacheAt = position;
      cache = await source.read(
        position,
        Math.min(65536, source.byteLength - position),
      );
      if (
        !(cache instanceof Uint8Array) ||
        cache.length !== Math.min(65536, source.byteLength - position)
      )
        throw new IntakeError("UNAVAILABLE", 503, true);
    }
    return cache[position - cacheAt];
  };
  if (
    (await read(0)) !== 255 ||
    (await read(1)) !== 216 ||
    (await read(2)) !== 255
  )
    throw new IntakeError("INVALID_INPUT", 415);
  let position = 2,
    scanning = false,
    end = -1,
    markerSteps = 0;
  while (position < source.byteLength) {
    if (scanning && (await read(position)) !== 255) {
      const index = cache.indexOf(255, position - cacheAt);
      position = index < 0 ? cacheAt + cache.length : cacheAt + index;
      continue;
    }
    if ((await read(position)) !== 255)
      throw new IntakeError("INVALID_INPUT", 422);
    do {
      if (++markerSteps > 1_000_000)
        throw new IntakeError("INVALID_INPUT", 413);
      position++;
    } while (position < source.byteLength && (await read(position)) === 255);
    if (position >= source.byteLength)
      throw new IntakeError("INVALID_INPUT", 422);
    const marker = await read(position++);
    if (
      scanning &&
      (marker === 0 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7))
    )
      continue;
    if (marker === 0xd9) {
      if (!scanning) throw new IntakeError("INVALID_INPUT", 422);
      end = position;
      break;
    }
    if (
      marker === 0xd8 ||
      marker === 0 ||
      marker === 1 ||
      (marker >= 0xd0 && marker <= 0xd7) ||
      position + 2 > source.byteLength
    )
      throw new IntakeError("INVALID_INPUT", 422);
    const length = (await read(position)) * 256 + (await read(position + 1));
    if (length < 2 || position + length > source.byteLength)
      throw new IntakeError("INVALID_INPUT", 422);
    position += length;
    scanning = marker === 0xda;
  }
  if (end < 0) throw new IntakeError("INVALID_INPUT", 422);
  if (end < source.byteLength) {
    let tail = -1;
    for (
      let candidate = end;
      candidate <= Math.min(end + 64, source.byteLength - 8);
      candidate++
    ) {
      if (candidate > end && (await read(candidate - 1)) !== 0) break;
      if (
        String.fromCharCode(
          await read(candidate + 4),
          await read(candidate + 5),
          await read(candidate + 6),
          await read(candidate + 7),
        ) === "ftyp"
      ) {
        tail = candidate;
        break;
      }
    }
    if (tail < 0) throw new IntakeError("INVALID_INPUT", 422);
    let boxes = 0,
      first = true;
    while (tail < source.byteLength) {
      if (++boxes > 4096 || tail + 8 > source.byteLength)
        throw new IntakeError("INVALID_INPUT", 422);
      const header = new Uint8Array(8);
      for (let i = 0; i < 8; i++) header[i] = await read(tail + i);
      const d = new DataView(header.buffer),
        type = new TextDecoder("ascii").decode(header.subarray(4));
      let size = d.getUint32(0),
        headerSize = 8;
      if (first && type !== "ftyp") throw new IntakeError("INVALID_INPUT", 422);
      if (size === 1) {
        if (tail + 16 > source.byteLength)
          throw new IntakeError("INVALID_INPUT", 422);
        let value = BigInt(0);
        for (let i = 8; i < 16; i++)
          value = (value << BigInt(8)) | BigInt(await read(tail + i));
        if (value > BigInt(Number.MAX_SAFE_INTEGER))
          throw new IntakeError("INVALID_INPUT", 413);
        size = Number(value);
        headerSize = 16;
      } else if (size === 0) size = source.byteLength - tail;
      if (
        size < headerSize ||
        (first && size < headerSize + 8) ||
        tail + size > source.byteLength
      )
        throw new IntakeError("INVALID_INPUT", 422);
      tail += size;
      first = false;
    }
    if (first || tail !== source.byteLength)
      throw new IntakeError("INVALID_INPUT", 422);
  }
  const still = { ...source, byteLength: end };
  const inspection = await inspectLargeStaticJpegRanges(
    still,
    filename,
    signal,
  );
  return {
    ...inspection,
    ...(end < source.byteLength
      ? { derivedAnimation: true as const, segments: [{ start: 0, end }] }
      : {}),
  };
}
