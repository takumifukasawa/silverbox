import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { XMP_NS_EXIF, XMP_NS_TIFF, buildXmpPacket, cameraXmpProperties, xmlEscape, xmpDateTime } from './exportXmp';
import type { ExportExifMeta } from '../../shared/ipc';

const META: ExportExifMeta = {
  cameraMake: 'SONY',
  cameraModel: 'ILCE-7RM5',
  isoSpeed: 400,
  shutter: 1 / 250,
  aperture: 2.8,
  focalLength: 35,
  timestampIso: new Date(2024, 4, 6, 7, 8, 9).toISOString(),
};

const names = (meta: ExportExifMeta | undefined, policy: 'all' | 'minimal' | 'none') =>
  cameraXmpProperties(meta, policy).map((p) => `${p.ns.prefix}:${p.name}`);

describe('xmlEscape', () => {
  it('escapes markup characters and drops characters XML 1.0 cannot carry', () => {
    expect(xmlEscape(`a<b>&"c'`)).toBe('a&lt;b&gt;&amp;&quot;c&apos;');
    expect(xmlEscape('x\u0000y\u0007z\tq\n')).toBe('xyz\tq\n');
    expect(xmlEscape('lone \uD800 high, lone \uDC00 low, pair \uD83D\uDCF7')).toBe('lone  high, lone  low, pair \uD83D\uDCF7');
    expect(xmlEscape('日本語')).toBe('日本語');
  });
});

describe('cameraXmpProperties', () => {
  it("'all' carries the same fields as the JPEG EXIF block", () => {
    expect(names(META, 'all')).toEqual([
      'tiff:Software',
      'tiff:Make',
      'tiff:Model',
      'tiff:DateTime',
      'exif:DateTimeOriginal',
      'exif:FocalLength',
      'exif:ISOSpeedRatings',
      'exif:ExposureTime',
      'exif:FNumber',
    ]);
    const byName = Object.fromEntries(cameraXmpProperties(META, 'all').map((p) => [p.name, p.value]));
    expect(byName.DateTime).toBe('2024-05-06T07:08:09');
    expect(byName.FocalLength).toBe('350/10');
    expect(byName.ISOSpeedRatings).toEqual({ seq: ['400'] });
    expect(byName.ExposureTime).toBe('1/250');
    expect(byName.FNumber).toBe('28/10');
  });

  it("'minimal' keeps only the model and the exposure basics", () => {
    expect(names(META, 'minimal')).toEqual(['tiff:Model', 'exif:ISOSpeedRatings', 'exif:ExposureTime', 'exif:FNumber']);
  });

  it("'none' and missing metadata give nothing", () => {
    expect(names(META, 'none')).toEqual([]);
    expect(names(undefined, 'all')).toEqual([]);
    expect(names({}, 'all')).toEqual(['tiff:Software']);
  });

  it('skips non-finite and non-positive numbers', () => {
    expect(names({ isoSpeed: NaN, shutter: 0, aperture: -1, focalLength: Infinity, timestampIso: 'nope' }, 'all')).toEqual(['tiff:Software']);
    expect(xmpDateTime('nope')).toBeNull();
  });
});

describe('buildXmpPacket', () => {
  it('returns null for no properties', () => {
    expect(buildXmpPacket([])).toBeNull();
  });

  it('declares each namespace once and escapes values', () => {
    const xmp = buildXmpPacket([
      { ns: XMP_NS_TIFF, name: 'Model', value: 'A & <B>' },
      { ns: XMP_NS_EXIF, name: 'ISOSpeedRatings', value: { seq: ['100'] } },
      { ns: XMP_NS_TIFF, name: 'Make', value: 'M' },
    ])!;
    expect(xmp.match(/xmlns:tiff=/g)).toHaveLength(1);
    expect(xmp.match(/xmlns:exif=/g)).toHaveLength(1);
    expect(xmp).toContain('<tiff:Model>A &amp; &lt;B&gt;</tiff:Model>');
    expect(xmp).toMatch(/<exif:ISOSpeedRatings>\s*<rdf:Seq>\s*<rdf:li>100<\/rdf:li>\s*<\/rdf:Seq>\s*<\/exif:ISOSpeedRatings>/);
    expect(xmp.startsWith('<?xpacket begin="\uFEFF"')).toBe(true);
    expect(xmp.endsWith('<?xpacket end="w"?>')).toBe(true);
  });

  it('refuses invalid names and a prefix bound twice', () => {
    expect(() => buildXmpPacket([{ ns: XMP_NS_TIFF, name: 'a b', value: 'x' }])).toThrow(/invalid name/);
    expect(() =>
      buildXmpPacket([
        { ns: XMP_NS_TIFF, name: 'A', value: 'x' },
        { ns: { prefix: 'tiff', uri: 'urn:other' }, name: 'B', value: 'y' },
      ])
    ).toThrow(/two namespaces/);
  });

  it('survives a TIFF round trip through sharp byte for byte', async () => {
    const xmp = buildXmpPacket(cameraXmpProperties({ ...META, cameraModel: 'Ω <model> & "co"' }, 'all'))!;
    const tif = await sharp(new Uint16Array(4 * 3), { raw: { width: 2, height: 2, channels: 3 } })
      .toColourspace('rgb16')
      .withXmp(xmp)
      .tiff({ compression: 'deflate', predictor: 'horizontal' })
      .toBuffer();
    const back = (await sharp(tif).metadata()).xmp!.toString('utf8');
    expect(back).toBe(xmp);
    expect(back).toContain('<tiff:Model>Ω &lt;model&gt; &amp; &quot;co&quot;</tiff:Model>');
  });
});
