/**
 * Attach an ICC profile to a finished classic TIFF without touching its
 * pixels (docs/spec/features-next-2.md G6, "G0 の結果").
 *
 * Why not sharp: on 16-bit (`rgb16`) input sharp assumes a Display P3 source
 * profile, so `withIccProfile('srgb')` CONVERTS P3 → sRGB instead of only
 * attaching (docs/decisions/0007-export-icc-attach-only.md). `withIccProfile
 * ('p3')` is the identity and is used for P3; sRGB TIFFs are written without
 * a profile and get tag 34675 (InterColorProfile) here.
 *
 * How: the profile bytes and a copy of IFD0 with the new entry are APPENDED
 * at the end of the file, and the header's IFD0 offset is then pointed at the
 * new IFD. Nothing before the old end of the file is rewritten except those 4
 * header bytes (the old IFD0 stays behind as unreferenced bytes), so a
 * 200 MB TIFF is never read into memory. Every existing entry is copied
 * verbatim — their value offsets are absolute and stay valid — and the new
 * entry list stays sorted by tag, as TIFF 6.0 requires.
 *
 * Bounds: only classic TIFF ('II' or 'MM', magic 42) is accepted; BigTIFF,
 * a truncated header/IFD, an IFD0 that already carries an ICC profile, and
 * an append that would put any offset past 2 GiB − 1 are refused before
 * anything is written. Classic TIFF offsets are unsigned 32-bit, but readers
 * that store them in signed 32-bit integers are common, so 2^31 − 1 is the
 * limit rather than 2^32 − 1. The caller works on a temp file and deletes it
 * on any error (imageExport.ts), so a refused or failed append never leaves a
 * half-written file under a real name.
 */
import { open } from 'node:fs/promises';

/** TIFF tag InterColorProfile (TIFF/EP, ICC.1 Annex B). */
export const TIFF_TAG_ICC_PROFILE = 34675;
/** Field type UNDEFINED (8-bit bytes) — the type the ICC tag is defined with. */
const TIFF_TYPE_UNDEFINED = 7;
/** Largest offset (and so file size) this module writes — see the module comment. */
export const TIFF_MAX_OFFSET = 0x7fffffff;

const ENTRY_BYTES = 12;

export interface TiffIfd0 {
  littleEndian: boolean;
  /** File offset of IFD0 as the header currently gives it. */
  offset: number;
  /** The raw 12-byte entries, in file order. */
  entries: Uint8Array[];
  /** IFD0's "next IFD" offset (0 for a single-image file). */
  nextIfdOffset: number;
}

function view(b: Uint8Array): DataView {
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
}

/** Byte order + IFD0 offset from the 8-byte header. Throws on anything but a classic TIFF. */
export function parseTiffHeader(header: Uint8Array, fileSize: number): { littleEndian: boolean; ifd0Offset: number } {
  if (header.length < 8 || fileSize < 8) throw new Error('TIFF ICC: file is too short for a TIFF header');
  const order = String.fromCharCode(header[0]!, header[1]!);
  if (order !== 'II' && order !== 'MM') throw new Error('TIFF ICC: not a TIFF file (bad byte order mark)');
  const littleEndian = order === 'II';
  const dv = view(header);
  const magic = dv.getUint16(2, littleEndian);
  if (magic === 43) throw new Error('TIFF ICC: BigTIFF is not supported');
  if (magic !== 42) throw new Error('TIFF ICC: not a TIFF file (bad magic number)');
  const ifd0Offset = dv.getUint32(4, littleEndian);
  if (ifd0Offset < 8 || ifd0Offset + 2 > fileSize) throw new Error('TIFF ICC: IFD0 offset is outside the file');
  return { littleEndian, ifd0Offset };
}

/** Number of IFD0 bytes (count + entries + next offset) for an entry count. */
export function ifdByteLength(count: number): number {
  return 2 + count * ENTRY_BYTES + 4;
}

/** Parse IFD0 from its bytes (`ifdBytes` starts at the IFD offset and holds at least the whole IFD). */
export function parseIfd0(ifdBytes: Uint8Array, littleEndian: boolean, offset: number, fileSize: number): TiffIfd0 {
  if (ifdBytes.length < 2) throw new Error('TIFF ICC: IFD0 is truncated');
  const dv = view(ifdBytes);
  const count = dv.getUint16(0, littleEndian);
  if (count === 0) throw new Error('TIFF ICC: IFD0 has no entries');
  if (offset + ifdByteLength(count) > fileSize || ifdBytes.length < ifdByteLength(count)) {
    throw new Error('TIFF ICC: IFD0 runs past the end of the file');
  }
  const entries: Uint8Array[] = [];
  for (let i = 0; i < count; i++) entries.push(ifdBytes.slice(2 + i * ENTRY_BYTES, 2 + (i + 1) * ENTRY_BYTES));
  const nextIfdOffset = dv.getUint32(2 + count * ENTRY_BYTES, littleEndian);
  return { littleEndian, offset, entries, nextIfdOffset };
}

function entryTag(entry: Uint8Array, littleEndian: boolean): number {
  return view(entry).getUint16(0, littleEndian);
}

export interface IccAppendPlan {
  /** Where the appended bytes start: the current end of the file. */
  writeOffset: number;
  /** [pad][ICC profile][pad][new IFD0], to be written at `writeOffset`. */
  bytes: Uint8Array;
  /** The value for the header's IFD0 offset (bytes 4..8) once `bytes` are on disk. */
  newIfd0Offset: number;
}

/**
 * Plan the append (pure): the bytes to write at the end of a `fileSize`-byte
 * file whose IFD0 is `ifd0`, so that the new IFD0 carries `icc` under tag
 * 34675. Both the profile and the new IFD start on a word (2-byte) boundary.
 * Throws when IFD0 already has a profile, when the entry count would overflow,
 * or when the result would pass TIFF_MAX_OFFSET.
 */
export function planIccAppend(ifd0: TiffIfd0, fileSize: number, icc: Uint8Array): IccAppendPlan {
  const le = ifd0.littleEndian;
  if (icc.length === 0) throw new Error('TIFF ICC: the profile is empty');
  if (ifd0.entries.some((e) => entryTag(e, le) === TIFF_TAG_ICC_PROFILE)) {
    throw new Error('TIFF ICC: IFD0 already carries an ICC profile');
  }
  if (ifd0.entries.length + 1 > 0xffff) throw new Error('TIFF ICC: IFD0 has too many entries');
  const iccOffset = fileSize + (fileSize & 1);
  const ifdOffset = iccOffset + icc.length + (icc.length & 1);
  const count = ifd0.entries.length + 1;
  const end = ifdOffset + ifdByteLength(count);
  if (end > TIFF_MAX_OFFSET) {
    throw new Error(`TIFF ICC: the file would grow past ${TIFF_MAX_OFFSET} bytes, which 32-bit TIFF offsets cannot address safely`);
  }

  const entry = new Uint8Array(ENTRY_BYTES);
  const ev = view(entry);
  ev.setUint16(0, TIFF_TAG_ICC_PROFILE, le);
  ev.setUint16(2, TIFF_TYPE_UNDEFINED, le);
  ev.setUint32(4, icc.length, le);
  ev.setUint32(8, iccOffset, le);
  // Stable sort: existing entries keep their relative order (already sorted
  // in any well-formed file); the new entry lands at its tag's position.
  const sorted = [...ifd0.entries, entry]
    .map((e, i) => ({ e, i, tag: entryTag(e, le) }))
    .sort((a, b) => a.tag - b.tag || a.i - b.i)
    .map((x) => x.e);

  const bytes = new Uint8Array(end - fileSize);
  bytes.set(icc, iccOffset - fileSize);
  const ifdAt = ifdOffset - fileSize;
  const bv = view(bytes);
  bv.setUint16(ifdAt, count, le);
  sorted.forEach((e, i) => bytes.set(e, ifdAt + 2 + i * ENTRY_BYTES));
  bv.setUint32(ifdAt + 2 + count * ENTRY_BYTES, ifd0.nextIfdOffset, le);
  return { writeOffset: fileSize, bytes, newIfd0Offset: ifdOffset };
}

/**
 * Append `icc` to the classic TIFF at `path` as IFD0's tag 34675 (see the
 * module comment). Reads only the header and IFD0; writes the appended
 * bytes, then the 4-byte header offset last, so the file only points at the
 * new IFD once it is complete.
 */
export async function appendIccProfileTag(path: string, icc: Uint8Array): Promise<void> {
  const fh = await open(path, 'r+');
  try {
    const { size } = await fh.stat();
    const header = new Uint8Array(8);
    await fh.read(header, 0, 8, 0);
    const { littleEndian, ifd0Offset } = parseTiffHeader(header, size);
    const countBytes = new Uint8Array(2);
    await fh.read(countBytes, 0, 2, ifd0Offset);
    const count = view(countBytes).getUint16(0, littleEndian);
    const ifdLength = Math.min(ifdByteLength(count), size - ifd0Offset);
    const ifdBytes = new Uint8Array(ifdLength);
    await fh.read(ifdBytes, 0, ifdLength, ifd0Offset);
    const ifd0 = parseIfd0(ifdBytes, littleEndian, ifd0Offset, size);
    const plan = planIccAppend(ifd0, size, icc);
    await fh.write(plan.bytes, 0, plan.bytes.length, plan.writeOffset);
    const offsetBytes = new Uint8Array(4);
    view(offsetBytes).setUint32(0, plan.newIfd0Offset, littleEndian);
    await fh.write(offsetBytes, 0, 4, 4);
  } finally {
    await fh.close();
  }
}

/**
 * The same append on a TIFF held in memory: returns a new buffer. Used for the
 * intermediate image of an AdobeRGB-compatible JPEG/PNG (exportIcc.ts).
 */
export function withIccProfileTag(tiff: Uint8Array, icc: Uint8Array): Uint8Array {
  const { littleEndian, ifd0Offset } = parseTiffHeader(tiff.subarray(0, 8), tiff.length);
  const plan = planIccAppend(parseIfd0(tiff.subarray(ifd0Offset), littleEndian, ifd0Offset, tiff.length), tiff.length, icc);
  const out = new Uint8Array(tiff.length + plan.bytes.length);
  out.set(tiff);
  out.set(plan.bytes, plan.writeOffset);
  view(out).setUint32(4, plan.newIfd0Offset, littleEndian);
  return out;
}
