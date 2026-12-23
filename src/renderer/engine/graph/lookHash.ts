/**
 * Look hash (docs/spec/features-next-2.md H2; procedure in
 * docs/sidecar-spec.md "Look hash"): the SHA-256 of a document's graph as
 * the look file stores it, so an exported file can name the look it was
 * made from. ONE function (`lookHash`) serves every producer — the app's
 * exports, the batch export, the CLI render and `silverbox-render
 * --look-hash` — so the value can never drift between them.
 *
 * Procedure: run the document through serializeGraphDoc (the look file's
 * own writer) and back through parseGraphDoc (its reader), write it once
 * more, keep only `{ schemaVersion, graph }` from the result —
 * dropping timestamps, rating, flag, photo, fingerprint and unknown wrapper
 * keys, none of which change the render — and hash `JSON.stringify` of that
 * (no indentation, keys in the order serializeGraphDoc writes them) as
 * UTF-8. Going through serializeGraphDoc is what makes a file on disk and
 * the in-memory document agree: key order, defaults filled in by
 * parseGraphDoc and older schema versions all come out the way the writer
 * puts them.
 */
import { DEVELOP_KIND, parseGraphDoc, serializeGraphDoc, type GraphDoc } from './graphDoc';

/**
 * The exact text that is hashed (exported for tests and for anyone
 * re-deriving a hash by hand). The document first makes one round trip
 * through the look file — written by serializeGraphDoc, read back by
 * parseGraphDoc — so an in-memory document hashes the same as the file it
 * saves to even where the reader normalizes what the writer wrote (an
 * output name emptied in the Inspector is written as `"name": ""` and
 * read back as no name). The writer's output is at the current schema
 * version, so the read needs no photo dimensions.
 */
export function lookHashPayload(doc: GraphDoc): string {
  const written = serializeGraphDoc(doc, null, null);
  let normalized: GraphDoc;
  try {
    normalized = parseGraphDoc(written).graph;
  } catch {
    // A document its own file could not be read back as has no file to
    // agree with; hash it as written rather than fail the export over it.
    normalized = doc;
  }
  const wrapper = JSON.parse(normalized === doc ? written : serializeGraphDoc(normalized, null, null)) as { schemaVersion: unknown; graph: unknown };
  return JSON.stringify({ schemaVersion: wrapper.schemaVersion, graph: wrapper.graph });
}

/** Lowercase hex SHA-256 of `lookHashPayload(doc)`. */
export async function lookHash(doc: GraphDoc): Promise<string> {
  const bytes = new TextEncoder().encode(lookHashPayload(doc));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Two frames of different aspect ratio: a pre-v4 look whose mask/spot
 * coordinates are migrated through its own non-identity geometry parses
 * differently for each (parseGraphDoc's `srcDims`), which is how
 * lookHashOfFile tells that the photo's dimensions are needed.
 */
const PROBE_DIMS_A = { width: 3000, height: 2000 };
const PROBE_DIMS_B = { width: 2000, height: 3000 };

/**
 * `silverbox-render --look-hash <look.json>`: the hash an export from this
 * look carries, computed from the file alone — or an error saying why the
 * file alone cannot determine it, instead of printing a value no export
 * would carry:
 *  - a pre-v4 look whose mask/spot coordinates the app migrates using the
 *    photo's dimensions (parseGraphDoc's `srcDims`);
 *  - a white balance left at the as-shot placeholder (temp 0 on a Develop
 *    or whitebalance node), which the app replaces with the photo's own
 *    as-shot Kelvin/tint when it opens the photo (seedDefaultLook).
 * A look file whose JSON or schema is unreadable is an error too
 * (parseGraphDoc's message).
 */
export async function lookHashOfFile(text: string): Promise<{ hash: string } | { error: string }> {
  let a: GraphDoc;
  let b: GraphDoc;
  try {
    a = parseGraphDoc(text, PROBE_DIMS_A).graph;
    b = parseGraphDoc(text, PROBE_DIMS_B).graph;
  } catch (err) {
    return { error: `could not read the look: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (lookHashPayload(a) !== lookHashPayload(b)) {
    return {
      error:
        'this look predates schemaVersion 4 and its mask/spot positions are converted using the photo\'s dimensions when it is opened, so its hash depends on the photo — open the photo in the app and save the look, then hash the saved file',
    };
  }
  const asShot = a.nodes.some(
    (n) =>
      (n.kind === DEVELOP_KIND && n.develop !== undefined && n.develop.basic.temp === 0) ||
      (n.kind === 'whitebalance' && (n.params?.temp ?? 0) === 0)
  );
  if (asShot) {
    return {
      error:
        "this look leaves white balance at the as-shot placeholder (temp 0), which the app replaces with the photo's own as-shot value when it opens the photo, so its hash depends on the photo — set a white balance and save the look, then hash the saved file",
    };
  }
  return { hash: await lookHash(a) };
}
