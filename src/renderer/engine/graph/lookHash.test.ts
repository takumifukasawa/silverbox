/**
 * Look hash (docs/spec/features-next-2.md H2, docs/sidecar-spec.md "Look
 * hash"): one literal test vector, then every way a look file on disk can
 * differ from the in-memory document an export hashes.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { defaultGraphDoc, parseGraphDoc, serializeGraphDoc, type GraphDoc } from './graphDoc';
import { lookHash, lookHashOfFile, lookHashPayload } from './lookHash';
import { MASK_KIND } from './maskNode';

/** A hand-written look: input → exposure → output, nothing else. */
const VECTOR_LOOK = JSON.stringify({
  schemaVersion: 4,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  graph: {
    nodes: [
      { id: 'in', type: 'input', position: { x: 0, y: 0 } },
      { id: 'ev', type: 'exposure', position: { x: 200, y: 0 }, params: { ev: 0.5 } },
      { id: 'out', type: 'output', position: { x: 400, y: 0 }, name: 'Web' },
    ],
    edges: [
      { id: 'e0', from: 'in', to: 'ev' },
      { id: 'e1', from: 'ev', to: 'out' },
    ],
  },
});

const VECTOR_PAYLOAD =
  '{"schemaVersion":4,"graph":{"nodes":[{"id":"in","type":"input","position":{"x":0,"y":0},"geometry":{"crop":{"x":0,"y":0,"w":1,"h":1},"angle":0,"orientation":{"quarterTurns":0,"flipH":false}},"lens":{"distortion":0,"caRed":0,"caBlue":0,"vignette":0,"profile":{"enabled":false}}},{"id":"ev","type":"exposure","position":{"x":200,"y":0},"params":{"ev":0.5}},{"id":"out","type":"output","position":{"x":400,"y":0},"name":"Web"}],"edges":[{"id":"e0","from":"in","to":"ev"},{"id":"e1","from":"ev","to":"out"}]}}';
const VECTOR_HASH = 'b11ddcc45f7a5a99e13ba016fcb1c0c4b169decd3ac06b094fd72cee57fdafd9';

/** The default chain with an explicit white balance (no as-shot placeholder) and the given exposure. */
function lookDoc(exposure = 0): GraphDoc {
  const doc = defaultGraphDoc();
  const dev = doc.nodes.find((n) => n.id === 'dev')!;
  dev.develop = { ...dev.develop!, basic: { ...dev.develop!.basic, temp: 5200, tint: 4, ev: exposure } };
  return doc;
}

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

async function hashOfFile(text: string): Promise<string> {
  const r = await lookHashOfFile(text);
  if ('error' in r) throw new Error(r.error);
  return r.hash;
}

describe('lookHash', () => {
  it('matches the literal test vector', async () => {
    const doc = parseGraphDoc(VECTOR_LOOK).graph;
    expect(lookHashPayload(doc)).toBe(VECTOR_PAYLOAD);
    expect(sha256(VECTOR_PAYLOAD)).toBe(VECTOR_HASH);
    expect(await lookHash(doc)).toBe(VECTOR_HASH);
    expect(await hashOfFile(VECTOR_LOOK)).toBe(VECTOR_HASH);
  });

  it('is the SHA-256 of the UTF-8 payload, non-ASCII included', async () => {
    const doc = lookDoc();
    doc.nodes.find((n) => n.id === 'out')!.name = '印刷用 – Web';
    const payload = lookHashPayload(doc);
    expect(payload).toContain('印刷用 – Web');
    expect(await lookHash(doc)).toBe(sha256(payload));
  });

  it('a file and the in-memory document it was saved from agree', async () => {
    const doc = lookDoc(0.7);
    doc.nodes.find((n) => n.id === 'out')!.name = 'ポートレート';
    const text = serializeGraphDoc(doc, { fileName: 'a.ARW', kind: 'raw' }, '2026-01-01T00:00:00.000Z', { tool: 'x' }, 3, 'photos/a.ARW', 'fp', 'pick');
    expect(await hashOfFile(text)).toBe(await lookHash(doc));
    // and the document the app gets by opening that file (dims passed, as openImageByPath does)
    expect(await lookHash(parseGraphDoc(text, { width: 4552, height: 3028 }).graph)).toBe(await lookHash(doc));
  });

  it('an emptied output name: the in-memory document and the file it saves agree (review finding 4)', async () => {
    const doc = lookDoc(0.4);
    doc.nodes.find((n) => n.id === 'out')!.name = ''; // the Inspector's name field cleared by the user
    const text = serializeGraphDoc(doc, null, '2026-01-01T00:00:00.000Z');
    expect(await lookHash(doc)).toBe(await hashOfFile(text));
    expect(await lookHash(doc)).toBe(await lookHash(parseGraphDoc(text, { width: 4552, height: 3028 }).graph));
    // and the same as never having named it
    const unnamed = lookDoc(0.4);
    delete unnamed.nodes.find((n) => n.id === 'out')!.name;
    expect(await lookHash(doc)).toBe(await lookHash(unnamed));
  });

  it('a v4 document needs no photo dimensions: the normalization pass is the same with and without them', () => {
    const doc = lookDoc(0.2);
    const text = serializeGraphDoc(doc, null, null);
    expect(lookHashPayload(parseGraphDoc(text).graph)).toBe(lookHashPayload(parseGraphDoc(text, { width: 3000, height: 2000 }).graph));
    expect(lookHashPayload(parseGraphDoc(text, { width: 2000, height: 3000 }).graph)).toBe(lookHashPayload(doc));
  });

  it('ignores the wrapper: timestamps, rating, flag, photo, fingerprint, source and unknown wrapper keys', async () => {
    const doc = lookDoc();
    const a = serializeGraphDoc(doc, null, null);
    const b = serializeGraphDoc(doc, { fileName: 'b.ARW', kind: 'raw' }, '2020-01-01T00:00:00.000Z', { extra: [1, 2] }, 5, 'x.ARW', 'f', 'reject');
    expect(await hashOfFile(a)).toBe(await hashOfFile(b));
  });

  it('ignores key order and whitespace in the file', async () => {
    const wrapper = JSON.parse(VECTOR_LOOK) as { graph: { nodes: Record<string, unknown>[] } };
    const reordered = {
      graph: {
        edges: (wrapper.graph as unknown as { edges: unknown[] }).edges,
        nodes: wrapper.graph.nodes.map((n) => Object.fromEntries(Object.entries(n).reverse())),
      },
      updatedAt: 'z',
      schemaVersion: 4,
    };
    expect(await hashOfFile(JSON.stringify(reordered, null, 4))).toBe(VECTOR_HASH);
  });

  it('counts defaults the reader fills in the same as written-out defaults', async () => {
    const full = JSON.parse(VECTOR_LOOK);
    full.graph.nodes[0].geometry = { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 0, orientation: { quarterTurns: 0, flipH: false } };
    full.graph.nodes[0].lens = { distortion: 0, caRed: 0, caBlue: 0, vignette: 0, profile: { enabled: false } };
    expect(await hashOfFile(JSON.stringify(full))).toBe(VECTOR_HASH);
  });

  it('migrates older schema versions the way the app does', async () => {
    const v3 = JSON.parse(VECTOR_LOOK);
    v3.schemaVersion = 3;
    expect(await hashOfFile(JSON.stringify(v3))).toBe(VECTOR_HASH);
    const v2 = JSON.parse(VECTOR_LOOK);
    v2.schemaVersion = 2;
    expect(await hashOfFile(JSON.stringify(v2))).toBe(VECTOR_HASH);
  });

  it('keeps unknown node keys in the hash, as the file keeps them', async () => {
    const withExtra = JSON.parse(VECTOR_LOOK);
    withExtra.graph.nodes[1].note = 'kept';
    const h = await hashOfFile(JSON.stringify(withExtra));
    expect(h).not.toBe(VECTOR_HASH);
    expect(await lookHash(parseGraphDoc(JSON.stringify(withExtra)).graph)).toBe(h);
  });

  it('a linked look (develop `link`) hashes the same from the file and in memory; the link is part of the hash', async () => {
    const doc = lookDoc(0.2);
    const dev = doc.nodes.find((n) => n.id === 'dev')!;
    dev.link = { look: 'shared-look', follows: ['basic-tone', 'wb'], materializedFrom: 'f'.repeat(64) };
    const text = serializeGraphDoc(doc, null, null);
    expect(await hashOfFile(text)).toBe(await lookHash(doc));
    expect(await lookHash(doc)).not.toBe(await lookHash(lookDoc(0.2)));
  });

  it('one slider changes the hash', async () => {
    expect(await lookHash(lookDoc(0.5))).not.toBe(await lookHash(lookDoc(0.6)));
  });

  it('refuses a pre-v4 look whose mask migration needs the photo dimensions', async () => {
    const look = (version: number) =>
      JSON.stringify({
        schemaVersion: version,
        graph: {
          nodes: [
            { id: 'in', type: 'input', position: { x: 0, y: 0 }, geometry: { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 10 } },
            {
              id: 'm',
              type: MASK_KIND,
              position: { x: 1, y: 0 },
              mask: { shapes: [{ type: 'radial', mode: 'add', cx: 0.3, cy: 0.6, radius: 0.2, feather: 0.5, invert: false }] },
            },
            { id: 'out', type: 'output', position: { x: 2, y: 0 } },
          ],
          edges: [
            { id: 'e0', from: 'in', to: 'm' },
            { id: 'e1', from: 'm', to: 'out' },
          ],
        },
      });
    const v3 = await lookHashOfFile(look(3));
    expect('error' in v3 && v3.error).toMatch(/photo's dimensions/);
    expect('hash' in (await lookHashOfFile(look(4)))).toBe(true);
  });

  it('accepts a pre-v4 look whose migration does not depend on the photo', async () => {
    const v3 = JSON.parse(VECTOR_LOOK);
    v3.schemaVersion = 3;
    v3.graph.nodes[0].geometry = { crop: { x: 0, y: 0, w: 1, h: 1 }, angle: 10 };
    expect('hash' in (await lookHashOfFile(JSON.stringify(v3)))).toBe(true);
  });

  it('refuses a look left at the as-shot white balance placeholder', async () => {
    const placeholder = serializeGraphDoc(defaultGraphDoc(), null, null);
    const r = await lookHashOfFile(placeholder);
    expect('error' in r && r.error).toMatch(/as-shot placeholder/);
    const wbOp = JSON.parse(VECTOR_LOOK);
    wbOp.graph.nodes[1] = { id: 'ev', type: 'whitebalance', position: { x: 200, y: 0 }, params: { temp: 0, tint: 0 } };
    expect('error' in (await lookHashOfFile(JSON.stringify(wbOp)))).toBe(true);
    wbOp.graph.nodes[1].params.temp = 5000;
    expect('hash' in (await lookHashOfFile(JSON.stringify(wbOp)))).toBe(true);
  });

  it('reports an unreadable look instead of throwing', async () => {
    expect('error' in (await lookHashOfFile('{'))).toBe(true);
    expect('error' in (await lookHashOfFile(JSON.stringify({ schemaVersion: 9, graph: { nodes: [], edges: [] } })))).toBe(true);
  });
});
