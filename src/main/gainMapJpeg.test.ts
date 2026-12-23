import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import sharp, { type Sharp } from 'sharp';
import { combineGainMapJpeg, type GainMapMetadata } from './gainMapJpeg';
import { buildXmpPacket, reproductionXmpProperties } from './exportXmp';

// --- A reader written independently of the module under test. ---

interface Segment {
  marker: number;
  /** File offset of the segment's 0xFF. */
  at: number;
  /** Payload, without the marker and the length field. */
  body: Buffer;
}

/** Segments before the first SOS, plus everything from that SOS on. */
function readJpeg(b: Buffer): { segments: Segment[]; scans: Buffer } {
  expect(b.readUInt16BE(0)).toBe(0xffd8);
  const segments: Segment[] = [];
  let p = 2;
  while (b[p + 1] !== 0xda) {
    expect(b[p]).toBe(0xff);
    const length = b.readUInt16BE(p + 2);
    segments.push({ marker: b[p + 1]!, at: p, body: b.subarray(p + 4, p + 2 + length) });
    p += 2 + length;
  }
  return { segments, scans: b.subarray(p) };
}

const XMP_SIG = 'http://ns.adobe.com/xap/1.0/\0';
const ISO_SIG = 'urn:iso:std:iso:ts:21496:-1\0';
const MPF_SIG = 'MPF\0';

function find(b: Buffer, marker: number, signature: string): Segment & { data: Buffer } {
  const hits = readJpeg(b).segments.filter((s) => s.marker === marker && s.body.toString('latin1').startsWith(signature));
  expect(hits.length).toBe(1);
  return { ...hits[0]!, data: hits[0]!.body.subarray(signature.length) };
}
const xmpOf = (b: Buffer) => find(b, 0xe1, XMP_SIG).data.toString('utf8');
const isoOf = (b: Buffer) => find(b, 0xe2, ISO_SIG).data;

/** The MP Index IFD (CIPA DC-007), with offsets resolved to file positions. */
function readMpf(b: Buffer) {
  const seg = find(b, 0xe2, MPF_SIG);
  const base = seg.at + 4 + MPF_SIG.length;
  const d = seg.data;
  expect(d.subarray(0, 4).toString('hex')).toBe('4d4d002a');
  const ifd = d.readUInt32BE(4);
  const count = d.readUInt16BE(ifd);
  const tags = new Map<number, { type: number; count: number; at: number }>();
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    tags.set(d.readUInt16BE(e), { type: d.readUInt16BE(e + 2), count: d.readUInt32BE(e + 4), at: e + 8 });
  }
  expect(d.readUInt32BE(ifd + 2 + count * 12)).toBe(0);
  const entries = tags.get(0xb002)!;
  const table = d.readUInt32BE(entries.at);
  expect(table + entries.count).toBe(d.length);
  return {
    version: d.subarray(tags.get(0xb000)!.at, tags.get(0xb000)!.at + 4).toString('latin1'),
    imageCount: d.readUInt32BE(tags.get(0xb001)!.at),
    images: Array.from({ length: entries.count / 16 }, (_, i) => {
      const e = table + i * 16;
      const offset = d.readUInt32BE(e + 8);
      return { attributes: d.readUInt32BE(e), size: d.readUInt32BE(e + 4), start: offset === 0 ? 0 : base + offset };
    }),
  };
}

/** ISO 21496-1 gain map metadata, every fraction as a number. */
function readIso(d: Buffer) {
  const flags = d.readUInt8(4);
  let p = 5;
  const u = () => ((p += 8), d.readUInt32BE(p - 8) / d.readUInt32BE(p - 4));
  const s = () => ((p += 8), d.readInt32BE(p - 8) / d.readUInt32BE(p - 4));
  const baseHeadroom = u();
  const alternateHeadroom = u();
  const channels = Array.from({ length: flags & 0x80 ? 3 : 1 }, () => ({
    min: s(),
    max: s(),
    gamma: u(),
    baseOffset: s(),
    alternateOffset: s(),
  }));
  expect(p).toBe(d.length);
  return { minimumVersion: d.readUInt16BE(0), writerVersion: d.readUInt16BE(2), flags, baseHeadroom, alternateHeadroom, channels };
}

/** An XMP property written either as an attribute, or as an element holding an rdf:Seq. */
function xmpNumbers(xmp: string, name: string): number[] {
  const attribute = new RegExp(`\\s${name}="([^"]*)"`).exec(xmp);
  if (attribute) return [Number(attribute[1])];
  const element = new RegExp(`<${name}>\\s*<rdf:Seq>([\\s\\S]*?)</rdf:Seq>\\s*</${name}>`).exec(xmp);
  expect(element, name).not.toBeNull();
  return [...element![1]!.matchAll(/<rdf:li>([^<]*)<\/rdf:li>/g)].map((m) => Number(m[1]));
}

/** Split a combined file at the position its MPF gives for the second image. */
function split(b: Buffer): { primary: Buffer; gainMap: Buffer } {
  const [first, second] = readMpf(b).images;
  return { primary: b.subarray(first!.start, first!.start + first!.size), gainMap: b.subarray(second!.start, second!.start + second!.size) };
}

// --- Inputs. ---

const META: GainMapMetadata = {
  alternateHeadroom: 3,
  gainMapMin: -0.25,
  gainMapMax: 2.7,
  gamma: 1,
  baseOffset: 1 / 64,
  alternateOffset: 1 / 64,
};

function pixels(width: number, height: number, channels: 1 | 3): Sharp {
  const data = Buffer.alloc(width * height * channels);
  for (let i = 0; i < data.length; i++) data[i] = (i * 37 + ((i / width) | 0) * 11) % 256;
  const img = sharp(data, { raw: { width, height, channels } });
  return channels === 1 ? img.toColourspace('b-w') : img;
}
const sdrJpeg = () => pixels(64, 48, 3).jpeg({ quality: 90 }).toBuffer();
const mapJpeg = () => pixels(32, 24, 1).jpeg({ quality: 90 }).toBuffer();
const decode = (b: Buffer) => sharp(b).raw().toBuffer();

// 8x8 and 4x4 grey JPEGs as literal bytes, so the pinned hash below does not depend on the encoder's version.
const FIXED_SDR = Buffer.from(
  '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAf/EABkQAAEFAAAAAAAAAAAAAAAAAAAEBiMxof/aAAgBAQAAPwATsWocP//Z',
  'base64'
);
const FIXED_MAP = Buffer.from(
  '/9j/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAAEAAQBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAABv/EABsQAAAHAQAAAAAAAAAAAAAAAAACBAUGFCSx/9oACAEBAAA/AECKIMtYubg//9k=',
  'base64'
);

describe('combineGainMapJpeg: the whole file', () => {
  it('opens as a JPEG with the SDR size, and its pixels equal the SDR input', async () => {
    const sdr = await sdrJpeg();
    const out = combineGainMapJpeg(sdr, await mapJpeg(), META);
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 64, 48]);
    expect((await decode(out)).equals(await decode(sdr))).toBe(true);
  });

  it.each([false, true])('keeps every SDR byte but the added segments (progressive: %s)', async (progressive) => {
    const sdr = await pixels(64, 48, 3).withMetadata({ icc: 'p3', exif: { IFD0: { Model: 'TEST' } } }).jpeg({ progressive }).toBuffer();
    const { primary } = split(combineGainMapJpeg(sdr, await mapJpeg(), META));
    const before = readJpeg(sdr);
    const after = readJpeg(primary);
    expect(after.scans.equals(before.scans)).toBe(true);
    const added = (s: Segment) => [XMP_SIG, ISO_SIG, MPF_SIG].some((sig) => s.body.toString('latin1').startsWith(sig));
    expect(after.segments.filter(added).length).toBe(3);
    const kept = after.segments.filter((s) => !added(s)).map((s) => [s.marker, s.body.toString('hex')]);
    expect(kept).toEqual(before.segments.map((s) => [s.marker, s.body.toString('hex')]));
    // EXIF has to stay the first segment after SOI.
    expect(after.segments[0]!.body.toString('latin1').startsWith('Exif\0')).toBe(true);
    const meta = await sharp(primary).metadata();
    expect(meta.exif && meta.icc).toBeTruthy();
  });

  it('keeps the gain map image unchanged and decodable on its own', async () => {
    const map = await mapJpeg();
    const { gainMap } = split(combineGainMapJpeg(await sdrJpeg(), map, META));
    expect((await decode(gainMap)).equals(await decode(map))).toBe(true);
  });

  it('is byte-reproducible, down to a pinned hash for fixed input', () => {
    const sdrBefore = Buffer.from(FIXED_SDR);
    const a = combineGainMapJpeg(FIXED_SDR, FIXED_MAP, META);
    expect(combineGainMapJpeg(FIXED_SDR, FIXED_MAP, META).equals(a)).toBe(true);
    expect(FIXED_SDR.equals(sdrBefore)).toBe(true);
    expect(createHash('sha256').update(a).digest('hex')).toBe('db6f9a6508aba284c66e6525dae346b0cb15ab8c464f6fd469941c094d43de2a');
  });
});

describe('combineGainMapJpeg: MPF', () => {
  it('lists two JPEGs that start with SOI, end with EOI and cover the file', async () => {
    const out = combineGainMapJpeg(await sdrJpeg(), await mapJpeg(), META);
    const mpf = readMpf(out);
    expect(mpf.version).toBe('0100');
    expect(mpf.imageCount).toBe(2);
    expect(mpf.images.map((i) => i.attributes)).toEqual([0x030000, 0]);
    const [first, second] = mpf.images;
    expect(first!.start).toBe(0);
    expect(second!.start).toBe(first!.size);
    expect(second!.start + second!.size).toBe(out.length);
    for (const i of mpf.images) {
      expect(out.readUInt16BE(i.start)).toBe(0xffd8);
      expect(out.readUInt16BE(i.start + i.size - 2)).toBe(0xffd9);
    }
  });
});

describe('combineGainMapJpeg: ISO 21496-1', () => {
  it('writes the version alone in the SDR image and the full metadata in the gain map', async () => {
    const { primary, gainMap } = split(combineGainMapJpeg(await sdrJpeg(), await mapJpeg(), META));
    expect(isoOf(primary).toString('hex')).toBe('00000000');
    const iso = readIso(isoOf(gainMap));
    expect([iso.minimumVersion, iso.writerVersion]).toEqual([0, 0]);
    // Single channel, gain applied in the base image's colour space.
    expect(iso.flags).toBe(0x40);
    expect([iso.baseHeadroom, iso.alternateHeadroom]).toEqual([0, 3]);
    expect(iso.channels.length).toBe(1);
    const c = iso.channels[0]!;
    expect([c.min, c.gamma, c.baseOffset, c.alternateOffset]).toEqual([-0.25, 1, 1 / 64, 1 / 64]);
    expect(c.max).toBeCloseTo(2.7, 6);
  });

  it('writes three channels when they differ, one when they are equal', async () => {
    const map = await pixels(32, 24, 3).jpeg({ chromaSubsampling: '4:4:4' }).toBuffer();
    const three = { ...META, gainMapMax: [1, 2, 3] as [number, number, number] };
    const iso = readIso(isoOf(split(combineGainMapJpeg(await sdrJpeg(), map, three)).gainMap));
    expect(iso.flags).toBe(0xc0);
    expect(iso.channels.map((c) => c.max)).toEqual([1, 2, 3]);
    expect(iso.channels.map((c) => c.min)).toEqual([-0.25, -0.25, -0.25]);
    const equal = { ...META, gainMapMax: [2, 2, 2] as [number, number, number] };
    expect(readIso(isoOf(split(combineGainMapJpeg(await sdrJpeg(), map, equal)).gainMap)).flags).toBe(0x40);
  });
});

describe('combineGainMapJpeg: XMP', () => {
  it('describes the two images in the SDR image, with the exact gain map length', async () => {
    const { primary, gainMap } = split(combineGainMapJpeg(await sdrJpeg(), await mapJpeg(), META));
    const xmp = xmpOf(primary);
    expect(xmp).toContain('xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"');
    expect(xmp).toContain('xmlns:Container="http://ns.google.com/photos/1.0/container/"');
    expect(xmp).toContain('xmlns:Item="http://ns.google.com/photos/1.0/container/item/"');
    expect(xmp).toContain('hdrgm:Version="1.0"');
    const items = [...xmp.matchAll(/<Container:Item\s([^>]*)\/>/g)].map((m) => Object.fromEntries([...m[1]!.matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])));
    expect(items).toEqual([
      { 'Item:Semantic': 'Primary', 'Item:Mime': 'image/jpeg' },
      { 'Item:Semantic': 'GainMap', 'Item:Mime': 'image/jpeg', 'Item:Length': String(gainMap.length) },
    ]);
  });

  it.each([
    ['one channel', META, 1 as const],
    ['three channels', { ...META, gainMapMax: [1.1, 2.2, 3.3], gamma: [1, 1.5, 2.2] } as GainMapMetadata, 3 as const],
    ['tiny values', { ...META, baseOffset: 1e-6, alternateOffset: 0 }, 1 as const],
  ])('carries the same values as the ISO metadata: %s', async (_name, meta, channels) => {
    const map = await pixels(32, 24, channels).jpeg().toBuffer();
    const { gainMap } = split(combineGainMapJpeg(await sdrJpeg(), map, meta));
    const xmp = xmpOf(gainMap);
    const iso = readIso(isoOf(gainMap));
    const same = (name: string, values: number[]) => {
      const got = xmpNumbers(xmp, name);
      expect(got.length === 1 ? values.map(() => got[0]) : got, name).toEqual(values);
    };
    same('hdrgm:GainMapMin', iso.channels.map((c) => c.min));
    same('hdrgm:GainMapMax', iso.channels.map((c) => c.max));
    same('hdrgm:Gamma', iso.channels.map((c) => c.gamma));
    same('hdrgm:OffsetSDR', iso.channels.map((c) => c.baseOffset));
    same('hdrgm:OffsetHDR', iso.channels.map((c) => c.alternateOffset));
    same('hdrgm:HDRCapacityMin', [iso.baseHeadroom]);
    same('hdrgm:HDRCapacityMax', [iso.alternateHeadroom]);
    expect(xmp).toContain('hdrgm:Version="1.0"');
    expect(xmp).toContain('hdrgm:BaseRenditionIsHDR="False"');
    // XMP's Real type has no exponent form.
    expect(xmp).not.toMatch(/"[-\d.]+e[-+]?\d+"/);
  });

  it('joins an XMP packet the SDR image already has instead of adding a second one', async () => {
    const packet = buildXmpPacket(reproductionXmpProperties('{"note":"a > b"}'))!;
    const sdr = await pixels(64, 48, 3).withXmp(packet).jpeg().toBuffer();
    const { primary } = split(combineGainMapJpeg(sdr, await mapJpeg(), META));
    const xmp = xmpOf(primary); // also checks there is exactly one packet
    expect(xmp.match(/<rdf:Description/g)!.length).toBe(1);
    expect(xmp).toContain('<silverbox:Reproduction>{&quot;note&quot;:&quot;a &gt; b&quot;}</silverbox:Reproduction>');
    expect(xmp).toContain('<Container:Directory>');
    expect((await decode(primary)).equals(await decode(sdr))).toBe(true);
  });
});

describe('combineGainMapJpeg: refused input', () => {
  const combine = (over: Partial<GainMapMetadata>) => () => combineGainMapJpeg(FIXED_SDR, FIXED_MAP, { ...META, ...over });

  it.each<[string, Partial<GainMapMetadata>]>([
    ['NaN', { gainMapMax: NaN }],
    ['a value past the fraction range', { gainMapMax: 5000 }],
    ['max below min', { gainMapMin: 1, gainMapMax: 0 }],
    ['gamma 0', { gamma: 0 }],
    ['gamma that rounds to 0', { gamma: 1e-9 }],
    ['a negative offset', { baseOffset: -0.1 }],
    ['a negative base headroom', { baseHeadroom: -1 }],
    ['no headroom above the base', { alternateHeadroom: 0 }],
    ['three channels for a grey gain map', { gainMapMax: [1, 2, 3] }],
  ])('metadata: %s', (_name, over) => {
    expect(combine(over)).toThrow(/^Gain map JPEG: /);
  });

  it('files: not a JPEG, truncated, trailing bytes, already combined', () => {
    const run = (sdr: Buffer, map: Buffer = FIXED_MAP) => () => combineGainMapJpeg(sdr, map, META);
    expect(run(Buffer.from('not a jpeg'))).toThrow(/^Gain map JPEG: the SDR image is not a JPEG/);
    expect(run(FIXED_SDR, Buffer.alloc(0))).toThrow(/^Gain map JPEG: the gain map is not a JPEG/);
    for (let n = 2; n < FIXED_SDR.length; n++) expect(run(FIXED_SDR.subarray(0, n)), `${n} bytes`).toThrow(/^Gain map JPEG: the SDR image is truncated/);
    expect(run(Buffer.concat([FIXED_SDR, Buffer.from([0])]))).toThrow(/after its end/);
    const combined = combineGainMapJpeg(FIXED_SDR, FIXED_MAP, META);
    const { primary, gainMap } = split(combined);
    expect(run(combined)).toThrow(/after its end/);
    expect(run(primary)).toThrow(/already carries/);
    expect(run(FIXED_SDR, gainMap)).toThrow(/already carries/);
  });
});
