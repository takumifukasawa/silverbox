/**
 * Combine a finished SDR JPEG and a gain map JPEG into one gain map JPEG
 * (docs/spec/features-next-3.md H1a; background in
 * docs/brief-bank/hdr-gainmap-export.md). Pure: Buffers in, a Buffer out.
 * Nothing calls it yet — computing the gain map and the export wiring are H1b.
 *
 * The result is the SDR JPEG followed by the gain map JPEG. A reader without
 * HDR support shows the first and ignores the rest. Both metadata families
 * are written, because readers support one or the other:
 *  - Adobe / Android XMP (`hdrgm`, plus the `Container` directory that gives
 *    the gain map's length) in an APP1 of each image;
 *  - ISO 21496-1 in an APP2 of each image: only the version in the SDR image,
 *    every value in the gain map. The byte layout follows libultrahdr's
 *    gainmapmetadata.cpp; the text of the standard was not consulted;
 *  - one MPF APP2 (CIPA DC-007) in the SDR image, locating both images.
 *
 * No image is re-encoded: segments are only added, except that an XMP packet
 * the SDR image already has (the reproduction info, exportXmp.ts) is extended
 * in place, since a JPEG holds one standard XMP packet. Input that already
 * has gain map or MPF metadata, or bytes after its end, is refused.
 */

/** One value for every channel, or one each for R, G, B. */
export type PerChannel = number | readonly [number, number, number];

/**
 * How to read the gain map. Headroom and gain are log2 (stops) relative to
 * SDR white. A stored sample g in 0..1 decodes as
 *   logGain = min + (max - min) * g^(1/gamma)
 *   hdr = (sdr + baseOffset) * 2^logGain - alternateOffset
 * in linear light with the SDR image's primaries.
 */
export interface GainMapMetadata {
  /** Display headroom up to which the SDR image is shown as it is. Default 0. */
  baseHeadroom?: number;
  /** Display headroom from which the gain map applies in full. */
  alternateHeadroom: number;
  gainMapMin: PerChannel;
  gainMapMax: PerChannel;
  gamma: PerChannel;
  baseOffset: PerChannel;
  alternateOffset: PerChannel;
}

const MARKER_SOI = 0xd8;
const MARKER_EOI = 0xd9;
const MARKER_SOS = 0xda;
const MARKER_APP0 = 0xe0;
const MARKER_APP1 = 0xe1;
const MARKER_APP2 = 0xe2;
const MARKER_APP15 = 0xef;
const MARKER_COM = 0xfe;
/** The 2-byte length field counts itself. */
const SEGMENT_MAX_PAYLOAD = 0xffff - 2;

const SIG_EXIF = Buffer.from('Exif\0', 'latin1');
const SIG_XMP = Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1');
const SIG_ISO = Buffer.from('urn:iso:std:iso:ts:21496:-1\0', 'latin1');
const SIG_MPF = Buffer.from('MPF\0', 'latin1');

const NS_HDRGM = 'http://ns.adobe.com/hdr-gain-map/1.0/';
const NS_CONTAINER = 'http://ns.google.com/photos/1.0/container/';
const NS_ITEM = 'http://ns.google.com/photos/1.0/container/item/';
const HDRGM_VERSION = '1.0';

const ISO_FLAG_MULTI_CHANNEL = 0x80;
const ISO_FLAG_USE_BASE_COLOR_SPACE = 0x40;
/** Minimum version and writer version, both 0. */
const ISO_VERSION = Buffer.alloc(4);

/**
 * Metadata values are stored as fractions of at most this denominator. A
 * power of two keeps every one exact as a double, so the ISO fraction and the
 * XMP decimal state the same number.
 */
const FRACTION_BITS = 20;
const FRACTION_DENOMINATOR = 2 ** FRACTION_BITS;

function fail(message: string): never {
  throw new Error(`Gain map JPEG: ${message}`);
}

// --- JPEG structure ---

interface JpegSegment {
  marker: number;
  /** Offsets of the segment's 0xFF and of the byte after the segment. */
  start: number;
  end: number;
  payload: Buffer;
}

interface JpegLayout {
  /** The segments between SOI and the first SOS. */
  segments: JpegSegment[];
  /** Component count from the frame header. */
  components: number;
}

const isFrameHeader = (marker: number) => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
const isRestart = (marker: number) => marker >= 0xd0 && marker <= 0xd7;

/** Walk one JPEG from SOI to EOI (all scans of a progressive file); `what` names it in errors. */
function parseJpeg(b: Buffer, what: string): JpegLayout {
  if (b.length < 2 || b[0] !== 0xff || b[1] !== MARKER_SOI) fail(`${what} is not a JPEG`);
  const segments: JpegSegment[] = [];
  let components = 0;
  let inScans = false;
  let p = 2;
  for (;;) {
    if (inScans) {
      // Entropy-coded data: skip to the next marker that is not a stuffed 0xFF or a restart.
      while (p + 1 < b.length && (b[p] !== 0xff || b[p + 1] === 0 || b[p + 1] === 0xff || isRestart(b[p + 1]!))) p++;
    }
    const start = p;
    // 0xFF fill bytes may precede a marker.
    while (b[p] === 0xff && b[p + 1] === 0xff) p++;
    if (p + 1 >= b.length) fail(`${what} is truncated`);
    if (b[p] !== 0xff) fail(`${what} is malformed (no marker at byte ${p})`);
    const marker = b[p + 1]!;
    p += 2;
    if (marker === MARKER_EOI) break;
    if (p + 2 > b.length) fail(`${what} is truncated`);
    const end = p + b.readUInt16BE(p);
    if (end < p + 2) fail(`${what} is malformed (bad segment length at byte ${p})`);
    if (end > b.length) fail(`${what} is truncated`);
    const payload = b.subarray(p + 2, end);
    if (isFrameHeader(marker) && payload.length >= 6) components = payload[5]!;
    if (marker === MARKER_SOS) inScans = true;
    if (!inScans) segments.push({ marker, start, end, payload });
    p = end;
  }
  if (!inScans || components === 0) fail(`${what} has no image data`);
  // MPF describes the file as exactly two images, so nothing may sit between or after them.
  if (p !== b.length) fail(`${what} has ${b.length - p} bytes after its end`);
  return { segments, components };
}

const has = (s: JpegSegment, marker: number, signature: Buffer) =>
  s.marker === marker && s.payload.subarray(0, signature.length).equals(signature);

function refuseExistingMetadata(layout: JpegLayout, what: string): void {
  if (layout.segments.some((s) => has(s, MARKER_APP2, SIG_ISO) || has(s, MARKER_APP2, SIG_MPF))) {
    fail(`${what} already carries gain map or MPF metadata`);
  }
}

function segment(marker: number, ...payload: Buffer[]): Buffer {
  const length = payload.reduce((n, b) => n + b.length, 0);
  if (length > SEGMENT_MAX_PAYLOAD) fail(`a metadata segment of ${length} bytes is over the ${SEGMENT_MAX_PAYLOAD}-byte limit`);
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(length + 2, 2);
  return Buffer.concat([head, ...payload]);
}

// --- Metadata values ---

interface Fraction {
  n: number;
  d: number;
}

/** The nearest multiple of 1/FRACTION_DENOMINATOR, reduced. */
function toFraction(v: number, name: string): Fraction {
  let n = Math.round(v * FRACTION_DENOMINATOR);
  // ISO stores some numerators as signed 32-bit integers; one limit for all.
  if (!Number.isFinite(v) || Math.abs(n) > 0x7fffffff) fail(`${name} ${v} is out of range`);
  let d = FRACTION_DENOMINATOR;
  while (d > 1 && n % 2 === 0) {
    n /= 2;
    d /= 2;
  }
  return { n: n || 0, d }; // `|| 0` turns -0 into 0
}

const value = (f: Fraction) => f.n / f.d;

/** Exact decimal text without an exponent, which XMP's Real type does not allow. */
const decimal = (f: Fraction) => (f.d === 1 ? String(f.n) : value(f).toFixed(FRACTION_BITS).replace(/0+$/, ''));

interface Channel {
  min: Fraction;
  max: Fraction;
  gamma: Fraction;
  baseOffset: Fraction;
  alternateOffset: Fraction;
}

interface StoredMetadata {
  baseHeadroom: Fraction;
  alternateHeadroom: Fraction;
  /** One entry when all channels are equal, else three (R, G, B). */
  channels: Channel[];
}

/** Round every value to what is stored, then validate the rounded values. */
function toStored(meta: GainMapMetadata): StoredMetadata {
  const baseHeadroom = toFraction(meta.baseHeadroom ?? 0, 'baseHeadroom');
  const alternateHeadroom = toFraction(meta.alternateHeadroom, 'alternateHeadroom');
  if (baseHeadroom.n < 0) fail('baseHeadroom is negative');
  if (value(alternateHeadroom) <= value(baseHeadroom)) fail('alternateHeadroom is not above baseHeadroom');

  const at = (name: 'gainMapMin' | 'gainMapMax' | 'gamma' | 'baseOffset' | 'alternateOffset', c: number) => {
    const v = meta[name];
    return toFraction(typeof v === 'number' ? v : v[c]!, name);
  };
  const channels = [0, 1, 2].map((c): Channel => {
    const ch = {
      min: at('gainMapMin', c),
      max: at('gainMapMax', c),
      gamma: at('gamma', c),
      baseOffset: at('baseOffset', c),
      alternateOffset: at('alternateOffset', c),
    };
    if (value(ch.max) < value(ch.min)) fail('gainMapMax is below gainMapMin');
    if (ch.gamma.n <= 0) fail('gamma is not positive');
    if (ch.baseOffset.n < 0 || ch.alternateOffset.n < 0) fail('an offset is negative');
    return ch;
  });
  const same = channels.every((ch) => JSON.stringify(ch) === JSON.stringify(channels[0]));
  return { baseHeadroom, alternateHeadroom, channels: same ? channels.slice(0, 1) : channels };
}

// --- ISO 21496-1 ---

function isoMetadata(meta: StoredMetadata): Buffer {
  const flags = ISO_FLAG_USE_BASE_COLOR_SPACE | (meta.channels.length === 3 ? ISO_FLAG_MULTI_CHANNEL : 0);
  const fractions = [
    meta.baseHeadroom,
    meta.alternateHeadroom,
    ...meta.channels.flatMap((c) => [c.min, c.max, c.gamma, c.baseOffset, c.alternateOffset]),
  ];
  const body = Buffer.alloc(fractions.length * 8);
  fractions.forEach((f, i) => {
    // Unsigned fields are validated as non-negative, so the signed write gives the same bytes.
    body.writeInt32BE(f.n, i * 8);
    body.writeUInt32BE(f.d, i * 8 + 4);
  });
  return Buffer.concat([ISO_VERSION, Buffer.from([flags]), body]);
}

// --- XMP ---

const EMPTY_XMP =
  '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
  '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
  ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
  '  <rdf:Description rdf:about="">\n' +
  '  </rdf:Description>\n' +
  ' </rdf:RDF>\n' +
  '</x:xmpmeta>\n' +
  '<?xpacket end="w"?>';

/** The first rdf:Description start tag, up to but not including its `>`. Quoted attribute values may contain `>`. */
const DESCRIPTION_TAG = /<rdf:Description(?=[\s>])(?:[^<>"']|"[^"]*"|'[^']*')*(?=>)/;

/**
 * Add attributes and child elements to a packet's first rdf:Description.
 * One Description rather than a second one, because simple gain map readers
 * look only at the first.
 */
function extendXmp(packet: string, attributes: readonly string[], children: string): string {
  const tag = DESCRIPTION_TAG.exec(packet);
  if (!tag || tag[0].endsWith('/')) fail('the SDR image has an XMP packet this module cannot extend');
  if ([NS_HDRGM, NS_CONTAINER, NS_ITEM].some((uri) => packet.includes(uri))) fail('the SDR image already carries gain map XMP');
  const at = tag.index + tag[0].length;
  return `${packet.slice(0, at)}${attributes.map((a) => `\n    ${a}`).join('')}>${children && `\n${children}`}${packet.slice(at + 1)}`;
}

function primaryXmp(packet: string, gainMapLength: number): string {
  return extendXmp(
    packet,
    [`xmlns:hdrgm="${NS_HDRGM}"`, `xmlns:Container="${NS_CONTAINER}"`, `xmlns:Item="${NS_ITEM}"`, `hdrgm:Version="${HDRGM_VERSION}"`],
    '   <Container:Directory>\n' +
      '    <rdf:Seq>\n' +
      '     <rdf:li rdf:parseType="Resource">\n' +
      '      <Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/>\n' +
      '     </rdf:li>\n' +
      '     <rdf:li rdf:parseType="Resource">\n' +
      `      <Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="${gainMapLength}"/>\n` +
      '     </rdf:li>\n' +
      '    </rdf:Seq>\n' +
      '   </Container:Directory>'
  );
}

function gainMapXmp(meta: StoredMetadata): string {
  const attributes = [`xmlns:hdrgm="${NS_HDRGM}"`, `hdrgm:Version="${HDRGM_VERSION}"`];
  const elements: string[] = [];
  const put = (name: string, values: Fraction[]) => {
    const text = values.map(decimal);
    if (text.every((t) => t === text[0])) attributes.push(`hdrgm:${name}="${text[0]}"`);
    else elements.push(`   <hdrgm:${name}><rdf:Seq>${text.map((t) => `<rdf:li>${t}</rdf:li>`).join('')}</rdf:Seq></hdrgm:${name}>`);
  };
  put('GainMapMin', meta.channels.map((c) => c.min));
  put('GainMapMax', meta.channels.map((c) => c.max));
  put('Gamma', meta.channels.map((c) => c.gamma));
  put('OffsetSDR', meta.channels.map((c) => c.baseOffset));
  put('OffsetHDR', meta.channels.map((c) => c.alternateOffset));
  put('HDRCapacityMin', [meta.baseHeadroom]);
  put('HDRCapacityMax', [meta.alternateHeadroom]);
  attributes.push('hdrgm:BaseRenditionIsHDR="False"');
  return extendXmp(EMPTY_XMP, attributes, elements.join('\n'));
}

const xmpSegment = (packet: string) => segment(MARKER_APP1, SIG_XMP, Buffer.from(packet, 'utf8'));

// --- MPF ---

const MPF_ENTRY_COUNT = 3;
const MPF_IFD_OFFSET = 8;
const MPF_TABLE_OFFSET = MPF_IFD_OFFSET + 2 + MPF_ENTRY_COUNT * 12 + 4;
/** Marker, length, signature, then the header + index IFD + two 16-byte MP entries. */
const MPF_HEADER_AT = 4 + SIG_MPF.length;
const MPF_SEGMENT_LENGTH = MPF_HEADER_AT + MPF_TABLE_OFFSET + 2 * 16;

/** The MPF segment for a file whose first image is `primaryLength` bytes and holds this segment at `segmentAt`. */
function mpfSegment(segmentAt: number, primaryLength: number, gainMapLength: number): Buffer {
  const b = Buffer.alloc(MPF_TABLE_OFFSET + 2 * 16);
  b.write('MM\0*', 0, 'latin1'); // big-endian TIFF header
  b.writeUInt32BE(MPF_IFD_OFFSET, 4);
  let p = b.writeUInt16BE(MPF_ENTRY_COUNT, MPF_IFD_OFFSET);
  const entry = (tag: number, type: number, count: number) => {
    p = b.writeUInt16BE(tag, p);
    p = b.writeUInt16BE(type, p);
    p = b.writeUInt32BE(count, p);
  };
  entry(0xb000, 7, 4); // MPFVersion, UNDEFINED
  p += b.write('0100', p, 'latin1');
  entry(0xb001, 4, 1); // NumberOfImages, LONG
  p = b.writeUInt32BE(2, p);
  entry(0xb002, 7, 2 * 16); // MPEntry, UNDEFINED
  p = b.writeUInt32BE(MPF_TABLE_OFFSET, p);
  p = b.writeUInt32BE(0, p); // no next IFD
  // MP entries: attributes, size, offset, two dependent-image numbers (0).
  b.writeUInt32BE(0x030000, p); // baseline primary image, JPEG
  b.writeUInt32BE(primaryLength, p + 4);
  b.writeUInt32BE(gainMapLength, p + 20);
  // Offsets count from the TIFF header above; the first image's is 0 by definition.
  b.writeUInt32BE(primaryLength - (segmentAt + MPF_HEADER_AT), p + 24);
  return segment(MARKER_APP2, SIG_MPF, b);
}

// --- Combining ---

/**
 * One gain map JPEG from an SDR JPEG, a gain map JPEG (grey or RGB, any
 * size with the same framing) and the values to decode it with. The same
 * input always gives the same bytes. Throws an Error starting with
 * "Gain map JPEG:" on input it cannot combine.
 */
export function combineGainMapJpeg(sdr: Buffer, gainMap: Buffer, metadata: GainMapMetadata): Buffer {
  const base = parseJpeg(sdr, 'the SDR image');
  const map = parseJpeg(gainMap, 'the gain map');
  refuseExistingMetadata(base, 'the SDR image');
  refuseExistingMetadata(map, 'the gain map');
  if (map.segments.some((s) => has(s, MARKER_APP1, SIG_XMP))) fail('the gain map already carries XMP');
  if (map.components !== 1 && map.components !== 3) fail(`the gain map has ${map.components} components, not 1 or 3`);
  const stored = toStored(metadata);
  if (stored.channels.length > map.components) fail('the metadata has three channels but the gain map is grey');

  // The gain map image first: its final length goes into the SDR image's XMP and MPF.
  const second = Buffer.concat([
    gainMap.subarray(0, 2),
    xmpSegment(gainMapXmp(stored)),
    segment(MARKER_APP2, SIG_ISO, isoMetadata(stored)),
    gainMap.subarray(2),
  ]);

  const packets = base.segments.filter((s) => has(s, MARKER_APP1, SIG_XMP));
  if (packets.length > 1) fail('the SDR image has more than one XMP packet');
  const existing = packets[0];
  const packet = existing ? existing.payload.subarray(SIG_XMP.length).toString('utf8') : EMPTY_XMP;
  const xmp = xmpSegment(primaryXmp(packet, second.length));

  // JFIF and EXIF must stay first, so a new packet goes right behind them.
  // The ISO and MPF segments go behind the last leading APPn/COM segment.
  let xmpAt = 2;
  let appEnd = 2;
  for (const s of base.segments) {
    if (!(s.marker >= MARKER_APP0 && s.marker <= MARKER_APP15) && s.marker !== MARKER_COM) break;
    appEnd = s.end;
    if (s.marker === MARKER_APP0 || has(s, MARKER_APP1, SIG_EXIF)) xmpAt = s.end;
  }
  if (existing && existing.end > appEnd) fail('the SDR image has its XMP packet after the image tables');

  const head = Buffer.concat([
    sdr.subarray(0, existing ? existing.start : xmpAt),
    xmp,
    sdr.subarray(existing ? existing.end : xmpAt, appEnd),
    segment(MARKER_APP2, SIG_ISO, ISO_VERSION),
  ]);
  const rest = sdr.subarray(appEnd);
  const primaryLength = head.length + MPF_SEGMENT_LENGTH + rest.length;
  return Buffer.concat([head, mpfSegment(head.length, primaryLength, second.length), rest, second]);
}
