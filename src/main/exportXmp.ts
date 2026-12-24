/**
 * XMP packets for exported files — main-process side.
 *
 * sharp writes no EXIF into a TIFF, so a TIFF export carries its camera
 * information as XMP in the `tiff:` and `exif:` namespaces instead
 * (docs/spec/features-next-2.md G8), filtered by the same all/minimal/none
 * policy as the JPEG EXIF block (imageExport.ts's buildExif). The packet is
 * attached with sharp's `withXmp`, which libvips stores in TIFF tag 700.
 *
 * The builder is deliberately generic — a list of namespaced properties in,
 * one packet out — so other producers can add their own namespace to the
 * same packet: the reproduction info (spec H, buildReproductionInfo below)
 * rides in the TIFF's packet next to the camera properties, and is the
 * whole packet of a JPEG/PNG (whose camera information is EXIF). Every
 * value is XML-escaped and stripped of characters XML 1.0 cannot carry; a
 * caller never builds XML by hand.
 */
import type { ExportExifMeta, ExportMetadataPolicy, ExportReproductionRequest, ReproductionInfo } from '../../shared/ipc';

export interface XmpNamespace {
  prefix: string;
  uri: string;
}

export const XMP_NS_TIFF: XmpNamespace = { prefix: 'tiff', uri: 'http://ns.adobe.com/tiff/1.0/' };
export const XMP_NS_EXIF: XmpNamespace = { prefix: 'exif', uri: 'http://ns.adobe.com/exif/1.0/' };
/**
 * Silverbox's own namespace for the reproduction info (spec H1;
 * docs/sidecar-spec.md "Reproduction info in exported files"). A neutral
 * URN — no host, account or path in it — versioned so a later change of
 * the JSON's meaning can take a new URI.
 */
export const XMP_NS_REPRODUCTION: XmpNamespace = { prefix: 'silverbox', uri: 'urn:silverbox:xmp:reproduction:1' };
/** The one property holding the reproduction JSON. */
export const XMP_REPRODUCTION_PROPERTY = 'Reproduction';
/** Spec H6: the JSON is at most this many UTF-8 bytes, or it is not embedded. */
export const REPRODUCTION_JSON_MAX_BYTES = 2000;

/** A simple text value, or an ordered array (`rdf:Seq`) such as exif:ISOSpeedRatings. */
export type XmpValue = string | { seq: string[] };

export interface XmpProperty {
  ns: XmpNamespace;
  /** Local name; must be an XML name (checked by buildXmpPacket). */
  name: string;
  value: XmpValue;
}

/**
 * Escape text for XML element content or attribute values, dropping the
 * characters XML 1.0 does not allow at all (C0 controls other than tab/LF/CR,
 * U+FFFE/U+FFFF, unpaired surrogates) — a camera string with a stray NUL must
 * not make the whole packet unreadable.
 */
export function xmlEscape(s: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  return cleaned.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/**
 * One XMP packet holding `props` in a single rdf:Description; null when
 * `props` is empty (nothing to attach). Namespaces are declared once each,
 * in first-use order; properties keep their order. Throws on a prefix or
 * name that is not an XML name, or one prefix bound to two URIs — both are
 * programming errors, never user data.
 */
export function buildXmpPacket(props: readonly XmpProperty[]): string | null {
  if (props.length === 0) return null;
  const namespaces = new Map<string, string>();
  for (const { ns, name } of props) {
    if (!XML_NAME.test(ns.prefix) || !XML_NAME.test(name)) throw new Error(`XMP: invalid name ${ns.prefix}:${name}`);
    const bound = namespaces.get(ns.prefix);
    if (bound !== undefined && bound !== ns.uri) throw new Error(`XMP: prefix ${ns.prefix} bound to two namespaces`);
    namespaces.set(ns.prefix, ns.uri);
  }
  const decls = [...namespaces].map(([prefix, uri]) => `\n    xmlns:${prefix}="${xmlEscape(uri)}"`).join('');
  const body = props
    .map(({ ns, name, value }) => {
      const tag = `${ns.prefix}:${name}`;
      if (typeof value === 'string') return `   <${tag}>${xmlEscape(value)}</${tag}>`;
      const items = value.seq.map((v) => `     <rdf:li>${xmlEscape(v)}</rdf:li>`).join('\n');
      return `   <${tag}>\n    <rdf:Seq>\n${items}\n    </rdf:Seq>\n   </${tag}>`;
    })
    .join('\n');
  return (
    '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
    `  <rdf:Description rdf:about=""${decls}>\n` +
    `${body}\n` +
    '  </rdf:Description>\n' +
    ' </rdf:RDF>\n' +
    '</x:xmpmeta>\n' +
    '<?xpacket end="w"?>'
  );
}

/** A positive number as a rational string (`num/den`), the form EXIF and XMP both use. */
export function rational(v: number, scale = 100): string {
  return `${Math.round(v * scale)}/${scale}`;
}

/** Exposure time in seconds as a rational: `1/250` below a second, tenths above. */
export function exposureTime(seconds: number): string {
  if (seconds >= 1) return rational(seconds, 10);
  return `1/${Math.round(1 / seconds)}`;
}

/** Local capture time as an XMP date (`YYYY-MM-DDThh:mm:ss`, no zone — the same local clock the EXIF DateTime uses). */
export function xmpDateTime(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/**
 * The camera information of a TIFF export as XMP properties — the same
 * fields, under the same policy, as imageExport.ts's EXIF block for JPEG/PNG:
 *  - 'all': tiff:Software, Make, Model, DateTime, exif:DateTimeOriginal,
 *    FocalLength, ISOSpeedRatings, ExposureTime, FNumber.
 *  - 'minimal': tiff:Model, exif:ISOSpeedRatings, ExposureTime, FNumber.
 *  - 'none': nothing.
 */
export function cameraXmpProperties(meta: ExportExifMeta | undefined, policy: ExportMetadataPolicy): XmpProperty[] {
  if (policy === 'none' || !meta) return [];
  const props: XmpProperty[] = [];
  const tiff = (name: string, value: XmpValue) => props.push({ ns: XMP_NS_TIFF, name, value });
  const exif = (name: string, value: XmpValue) => props.push({ ns: XMP_NS_EXIF, name, value });
  if (policy === 'all') {
    tiff('Software', 'silverbox');
    if (meta.cameraMake) tiff('Make', meta.cameraMake);
    if (meta.cameraModel) tiff('Model', meta.cameraModel);
    const dt = meta.timestampIso ? xmpDateTime(meta.timestampIso) : null;
    if (dt) {
      tiff('DateTime', dt);
      exif('DateTimeOriginal', dt);
    }
    if (meta.focalLength && Number.isFinite(meta.focalLength) && meta.focalLength > 0) {
      exif('FocalLength', rational(meta.focalLength, 10));
    }
  } else if (meta.cameraModel) {
    tiff('Model', meta.cameraModel);
  }
  if (meta.isoSpeed && Number.isFinite(meta.isoSpeed)) exif('ISOSpeedRatings', { seq: [String(Math.round(meta.isoSpeed))] });
  if (meta.shutter && Number.isFinite(meta.shutter) && meta.shutter > 0) exif('ExposureTime', exposureTime(meta.shutter));
  if (meta.aperture && Number.isFinite(meta.aperture) && meta.aperture > 0) exif('FNumber', rational(meta.aperture, 10));
  return props;
}

/**
 * The output node ids that go into a file. The app names output nodes `out`
 * and `output-<n>`, but a look written by hand may use any string, and this
 * one ends up in every exported photo: an id that could be a path, an address
 * or a sentence, or that is long, is left out (the rest of the info stays).
 */
const OUTPUT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The reproduction info (spec H1) from the renderer's request plus the app
 * version, as the object and the exact JSON text to embed — or the reason it
 * cannot be embedded: a malformed hash or baseline (never user data — a
 * programming error upstream), or JSON over REPRODUCTION_JSON_MAX_BYTES.
 * Keys in a fixed order, no indentation.
 */
export function buildReproductionInfo(
  req: ExportReproductionRequest,
  appVersion: string
): { info: ReproductionInfo; json: string } | { error: string } {
  if (typeof req.lookHash !== 'string' || !/^[0-9a-f]{64}$/.test(req.lookHash)) return { error: 'the look hash is not a SHA-256 hex digest' };
  if (typeof req.baselineExposureEV !== 'number' || !Number.isFinite(req.baselineExposureEV)) {
    return { error: 'baselineExposureEV is not a finite number' };
  }
  const info: ReproductionInfo = {
    appVersion: String(appVersion),
    lookHash: req.lookHash,
    baselineExposureEV: req.baselineExposureEV,
    ...(typeof req.outputId === 'string' && OUTPUT_ID_PATTERN.test(req.outputId) ? { outputId: req.outputId } : {}),
  };
  const json = JSON.stringify(info);
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > REPRODUCTION_JSON_MAX_BYTES) return { error: `the JSON is ${bytes} bytes, over the ${REPRODUCTION_JSON_MAX_BYTES}-byte limit` };
  return { info, json };
}

/** The reproduction JSON as the one XMP property carrying it. */
export function reproductionXmpProperties(json: string): XmpProperty[] {
  return [{ ns: XMP_NS_REPRODUCTION, name: XMP_REPRODUCTION_PROPERTY, value: json }];
}
