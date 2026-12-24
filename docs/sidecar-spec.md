# Sidecar & project spec — the container contract

This document is the authoritative, human-and-AI-readable specification of
the **container** formats Silverbox reads and writes on disk: the project
manifest (`project.silverbox`) and the per-photo look file inside `looks/`
(historically called "the sidecar"). It exists so that anything able to
write JSON — a human in a text editor, a script, an AI coding agent — can
produce a document Silverbox will load correctly, and so that a human or AI
reading an existing document can tell what every wrapper key means and
whether it's safe to leave alone.

**Audience**: this spec is written for two readers at once — a person
reading the code for the first time, and an AI tool generating or editing a
look file by hand (the git-native / AI-loop thesis: the sidecar is the AI's
UI). Where the two would want different things, the AI reader wins, because
getting the container contract exactly right is what makes hand-authored
edits round-trip safely.

**Scope**: this is about the *container* — what wraps the graph, how a
project is laid out, what's promised to survive forever. It is deliberately
**not** a param-by-param reference for every node kind (ranges, defaults,
per-op formulas). The graph body is covered at a summary level with a
pointer to the source of truth: `src/renderer/engine/graph/graphDoc.ts` (and
the per-kind files it composes — `developNode.ts`, `maskNode.ts`,
`spotsNode.ts`, `imageNode.ts`, `externalNode.ts`, `ops.ts`). A generator
script to keep this doc in sync was considered and rejected — it would rot
silently; the verify suite (`npm run verify:sidecar-spec`, described below)
pins the one thing that must never drift: this doc's own worked example
still parses.

---

## 1. Project folder layout

A **project** is a plain, user-visible folder — something to open in
Finder, inspect, and put under git. There is exactly one storage model (no
"catalog vs. sidecar" dual mode):

```
MyProject/
  project.silverbox     ← entry point: JSON manifest + playlist
  looks/
    DSC001.ARW.json      ← one look file per photo
    DSC002.ARW.json
    DSC001-2.ARW.json    ← collision suffix (see "look-name derivation" below)
```

- `project.silverbox` is the manifest: schema version, project name, and the
  **playlist** (which photos belong to this project and which look file
  under `looks/` holds each one's develop history). Double-clicking it opens
  the app on that project (packaged builds only — see
  `docs/brief-bank/project-storage.md`).
- `looks/<name>.json` files are byte-format identical to the historical
  adjacent sidecar (§3 below), plus two project-storage additions: `photo`
  and `fingerprint` (§3.1).
- **The app never writes into photo folders.** Every write Silverbox makes
  lands inside the active project's own directory. Photos themselves are
  never copied or moved into the project — the manifest just points at them
  (relative path when the photo lives inside the project directory, absolute
  when it doesn't — an out-of-tree relative path would depend on how far the
  project folder itself later moves, so it is never written; a manifest from
  an older Silverbox with a `../`-style out-of-tree path still resolves, and
  is normalized to absolute the next time the manifest is rewritten).
- A project with no explicit home yet (opening a photo with nothing active)
  lands in the **Quick project**, a real folder at a fixed, visible,
  settings-overridable location (default `~/Silverbox/Quick/`) — never an
  app-internal cache directory. It has the exact same on-disk shape as any
  other project.

Legacy **adjacent sidecars** (`<image>.silverbox.json`, sitting right next
to the photo — the pre-project storage model) are a separate, still-valid
shape covered in §6. They are read-only from the app's point of view now;
nothing new is ever written there.

---

## 2. The project manifest (`project.silverbox`)

Source of truth: `src/renderer/engine/graph/projectDoc.ts`
(`ProjectManifest`, `serializeProjectManifest`, `parseProjectManifest`).

```jsonc
{
  "schemaVersion": 1,
  "name": "Italy 2026",
  "photos": [
    { "path": "DSC001.ARW", "look": "DSC001.ARW.json" },
    { "path": "/elsewhere/DSC900.ARW", "look": "DSC900.ARW.json" }
  ]
}
```

| Key | Type | Meaning |
|---|---|---|
| `schemaVersion` | `1` (the only value accepted today) | Manifest format version. |
| `name` | non-empty string | Project display name (title bar, "Save as project…" default). |
| `photos` | array of `{ path, look }` | The playlist: every photo this project knows about, and which `looks/` file holds its develop history. |
| `photos[].path` | string | Photo location. **Relative-to-the-project-dir when the photo lives inside it** (the common in-tree case); **absolute when it doesn't** — a photo outside the project is never stored as a `../`-relative path (see `relativizeProjectPath`'s doc comment for why: it would depend on how far the project folder itself later moves). `resolveProjectPath` still accepts an older `../`-style relative path for a photo outside the project (read-side compat only — a manifest written by this policy or later never produces one; `.`/`..` segments resolve manually, the renderer has no `node:path` — contextIsolation). |
| `photos[].look` | string | A **bare filename** inside `looks/` — never a path, never containing a `/`. |

**Unknown-field preservation promise**: any wrapper-level key the parser
doesn't recognize (currently everything except `schemaVersion`/`name`/
`photos`) is preserved verbatim across a load→save round trip. A future
Silverbox version's new manifest field, opened by today's build, survives
being re-saved by today's build untouched. This is DESIGN.md principle 9
("documents outlive versions"), applied to the manifest exactly as it
applies to the look file (§3).

**Look-name derivation** (`deriveLookName` in `projectDoc.ts`): when a photo
is newly added to a project, its look filename is `<basename>.json`
(`DSC001.ARW` → `DSC001.ARW.json`); if that name is already taken by a
*different* photo already in the project (e.g. two `DSC001.ARW` files from
different cards), the suffix `-2`, `-3`, … is appended before `.json` until
one is free. A photo already on the playlist always reuses its existing
`look` name — this derivation only runs once, the first time a photo is
added.

**Writing**: pretty-printed (`JSON.stringify(..., null, 2)`), newline-
terminated, so it diffs cleanly in git — same convention as the look file.
Written atomically (temp file in a sibling `.silverbox-save-*` dir, then
`rename()` into place) so a crash mid-save can never leave a truncated
manifest.

---

## 3. The look file (the "sidecar")

Source of truth: `src/renderer/engine/graph/graphDoc.ts`
(`SidecarDoc`, `serializeGraphDoc`, `parseGraphDoc`).

A look file is one JSON document per photo: a wrapper of metadata around a
`graph` body. Current schema version: **4**.

```jsonc
{
  "schemaVersion": 4,
  "source": {
    "fileName": "DSC001.ARW",
    "cameraModel": "ILCE-7RM4",
    "kind": "raw"
  },
  "createdAt": "2026-07-11T09:14:02.000Z",
  "updatedAt": "2026-07-16T18:30:47.512Z",
  "rating": 4,
  "photo": "DSC001.ARW",
  "fingerprint": "9f2c7a1e4b3d5f60...(64 hex chars)...",
  "graph": {
    "nodes": [ /* … see §4 … */ ],
    "edges": [ /* … see §4 … */ ]
  }
}
```

### 3.1 Wrapper keys

| Key | Type | Required? | Meaning |
|---|---|---|---|
| `schemaVersion` | `2 \| 3 \| 4` | always written; `2`/`3` still parse (§5) | Format version. |
| `source` | `{ fileName, cameraModel?, kind: 'raw'\|'jpg' }` | optional | Provenance: what file/camera this look was created against. Informational — never affects rendering. |
| `createdAt` | ISO-8601 string | optional | When the look was first created; preserved across every subsequent save. |
| `updatedAt` | ISO-8601 string | written on every save | Last-write timestamp; not read back into any typed field (round-trips as part of the wrapper). |
| `rating` | integer 0–5 | optional, **omitted entirely at 0** | Star rating of the *photo*, not the look — lives on the wrapper, not inside `graph`, so rating a photo never touches develop history. Malformed/out-of-range values sanitize quietly to `0` rather than rejecting the whole document. |
| `flag` | `"pick"` \| `"reject"` | optional, **omitted entirely when absent (unflagged)** | Pick/reject flag of the *photo* (reject-flag pack) — an axis independent of `rating`: rejecting a photo never clears its stars, and vice versa. Same wrapper-level, never-touches-`graph` placement as `rating`. Any other value sanitizes quietly to absent rather than rejecting the whole document. Reject is metadata only — the app never offers a "delete rejected" workflow (catalog-slope guard, DESIGN.md). |
| `photo` | string | optional | The photo's path, **relative to the project directory** (absolute if out-of-tree) — added by the project-storage migration so a look file knows which photo it belongs to (it no longer lives next to it). Absent on legacy adjacent sidecars and on preset/`captureLook` output (a preset is a look, not a per-photo document). |
| `fingerprint` | 64-char lowercase hex string | optional | Cheap content hash of the photo file — see §7 for the exact recipe. Used by Relink to verify a candidate replacement is (probably) the same photo. Absent on every look saved before this field existed, and on presets. |
| `graph` | `{ nodes: [...], edges: [...] }` | required | The node graph — see §4. |
| `snapshots` | array of `{ name, createdAt, graph }` | optional, **omitted entirely when empty** | Named copies of the photo's whole graph — see §3.4. Never affects rendering. |
| *(anything else)* | any | — | **Unknown-field passthrough**: any wrapper key not in the table above is preserved verbatim across a load→save round trip (surfaced on the parsed `SidecarDoc.unknown`, re-spread on serialize with known keys winning on conflict). |

Node- and edge-level objects follow the identical convention: any key not in
`graphDoc.ts`'s `KNOWN_NODE_KEYS`/`KNOWN_EDGE_KEYS` rides along untouched.

### 3.2 What writes `photo` and `fingerprint`

- `photo` is written on every save made while a project is active (the
  autosave path, `⌘S`, "Import sidecars from folder…", Relink). A
  `legacySidecarOnly` session (no project — should not occur post-migration,
  but the code path exists defensively) writes the exact same bytes as
  before this field existed: no `photo` key at all.
- `fingerprint` is computed once per photo path per app session and written
  alongside `photo`; it is recomputed if it's still absent, or if the look's
  recorded `photo` no longer matches what's about to be written (the one way
  that happens mid-session is a Relink repointing this same look at a
  different photo).
- Both fields are **omitted from the JSON entirely** when not applicable —
  never written as `null` or `""`. This keeps a preset's `captureLook`
  round-trip (which never has a project or a `photo` to hash) byte-identical
  to how it looked before either field existed.

### 3.3 Identity-omission convention

Every optional block on a node (`mask`, `spots`, `image`, `external`,
`shader`, `export`, `name`, `disabled`) is omitted from the written JSON
when it's at its identity/default value, and the corresponding pass is not
emitted at render time — an untouched node is a bit-exact pass-through, and
its absence in the JSON is not merely cosmetic, it's load-bearing for diffs:
touching one slider should produce a small, readable git diff, not a
rewrite of every node's block.

### 3.4 Snapshots

Source of truth: `src/renderer/engine/graph/snapshots.ts`.

```jsonc
"snapshots": [
  {
    "name": "Warm crop",
    "createdAt": "2026-12-24T09:14:02.000Z",
    "graph": { "nodes": [ /* … see §4 … */ ], "edges": [ /* … */ ] }
  }
]
```

- `graph` has the exact form of the wrapper's own `graph` at
  `schemaVersion` 4, whatever version the wrapper itself says (saving a
  v2/v3 look rewrites the wrapper, not a snapshot). It holds everything the
  graph holds: geometry, lens, every node and `link`. A future version that
  changes how a graph is read must convert the snapshots along with it.
- Order is the order of saving. Names are not unique; the app addresses a
  snapshot by its position.
- **At most 32.** The app refuses to save another one; it never drops an old
  one. A hand-written longer list loads and stays as it is.
- An entry without a string `name` or an object `graph` is not listed, but it
  stays in the file (and counts toward the 32). A `graph` this build cannot
  read is refused when it is applied, not when the look is loaded, so a bad
  snapshot never makes the look unreadable.
- **Only the photo's own look file carries them.** Rendering, the CLI, the
  look hash (§11.1), the look diff, presets and shared looks ignore them.
- Additive, with no schema version bump: a build that predates snapshots
  keeps the list through the unknown-field passthrough above. The current
  build uses that same passthrough, so batch writes to closed photos (rating,
  preset, shared-look publish) keep it too.
- **Linked looks (§4.5):** applying a snapshot restores `link` as it was
  saved, `follows` and `materializedFrom` included, and is then treated like
  an external edit of the file: if the shared look has changed since, the
  drift check at the next open re-materializes the families the restored
  `link` follows. Publishing or re-materializing a shared look never touches
  a snapshot.

---

## 4. The graph body

`graph.nodes` and `graph.edges` are the node-graph itself — the executable
document. **This spec does not duplicate the per-node-kind param schema**;
that lives in `graphDoc.ts` and the files it composes, and changes often
enough that a second copy here would drift. What follows is the summary
every reader needs to orient themselves.

### 4.1 Node kinds

| `type` | One-line summary | Detail lives in |
|---|---|---|
| `input` | The decoded source image; carries non-destructive `geometry` (crop/straighten/orientation), `perspective` (manual vertical/horizontal keystone, below) and `lens` (manual distortion/CA/vignette + Sony embedded-profile toggle). | `graphDoc.ts` (`GeometryParams`, `LensParams`), `perspective.ts` |
| `output` | A named render target (`name`, default `'main'`); may carry per-output `export` overrides (quality/maxDim/metadata/colorSpace/sharpen, below). | `graphDoc.ts` (`ExportOverrides`) |
| `Develop` | The sectioned "basic develop" node (exposure, white balance, tone curve, color, HSL, B&W conversion, grading, detail, grain, profile…) — most everyday edits live here. | `developNode.ts` |
| `exposure`, `whitebalance`, `contrast`, `tonecurve`, `saturation`, `vibrance`, `brightness` | Single-purpose op nodes — the node-editor's building blocks, each a matched WGSL+CPU pair. | `ops.ts` |
| `custom` | User-authored WGSL fragment shader with a typed GUI param list. | `customShaderNode.ts` |
| `blend` | Two-input compositor (`a`/`b` ports) with an optional `mask` port; `amount` mixes a→b, optionally through a `blendMode` (below). | `ops.ts` (`BLEND_KIND`), `blendModes.ts` |
| `mask` | Analytic mask shapes (radial/linear), coordinates stored in **anchor space** (§4.3). | `maskNode.ts` |
| `spots` | Non-destructive clone-circle list (spot removal), also anchor-space. | `spotsNode.ts` |
| `image` | Reference to another image file on disk (composite/mask-by-file). | `imageNode.ts` |
| `external` | External-tool hook: a `{in}`/`{out}` command template run as a subprocess round trip (e.g. an external denoiser). | `externalNode.ts` |
| `reroute` | A wiring point with no payload and no effect: renders exactly as if its input edge went straight to every node it feeds (image or `mask` port). Never bypassed, never previewed. | `rerouteNode.ts` |

**Develop's `profile` field** (docs/brief-bank/dcp-profile.md — DCP camera-
profile loading, stage 1): `{ amount, source?, dcpPath? }`. `source` is
`'builtin'` (default, omittable) or `'dcp'`; `amount` (0–100) blends identity
→ whichever transform `source` selects, same "amount slider" shape either
way. `'builtin'` resolves the fitted per-camera lattice (`profileFit.ts`) at
render time from the photo's own camera model — never serialized itself,
same as before this addition. `'dcp'` instead executes the DNG spec's own
camera-profile pipeline (`engine/color/dcp/`) against a user-supplied `.dcp`
file named by `dcpPath` — an **absolute path** (never relative — same
reasoning as an out-of-tree photo path, §1) to a file that lives OUTSIDE the
project, on the user's own machine (their Lightroom/ACR install, typically);
Silverbox never copies, embeds, or bundles its bytes into the sidecar or the
project — a look file naming a `dcpPath` that has since moved or been
deleted simply fails to load that profile (reported to the user; the
Development section's Amount slider becomes a no-op until it's relinked to a
valid file, exactly like a broken `image`-node reference). `dcpPath` absent,
empty, or unloadable with `source: 'dcp'` renders as IDENTITY (zero
residual) rather than falling back to `'builtin'`'s fitted lattice — a
missing/broken reference must never silently substitute a DIFFERENT look.
Both new keys are additive with no schema version bump —
an older Silverbox build round-trips them verbatim without acting on `'dcp'`
mode (forward-compat, same posture as `disabled`).

**`profile.baseTone`** (docs/decisions/0001 + 0002): the named display
transform that maps the neutral decode into display range — one of `'none'`
(default, omittable), `'reinhard'`, `'sigmoid'`, `'agx'`, `'agx_punchy'`,
`'aces'`. It is
independent of `amount`/`source` and applies later in the Develop chain
(after the Basic tone stage, before the tone curve; `engine/color/baseTone.ts`).
Absent or unrecognized values sanitize to `'none'` (rule 7), so docs written
before this field render exactly as before — their default look lives in
their stored `toneCurve` points instead. Each id's math is frozen forever; a
changed formula ships under a new id. Additive, no schema version bump —
but NOT round-trip-safe through an older build: its Develop sanitize only
keeps keys it knows, so it renders the photo without the base tone and drops
the key if it saves.

**Develop's `effects.grainRoughness`** (0–100, default 50; absent reads as
50) has the same limit: an older build drops it when it saves, so the
document comes back at 50.

**Develop's `parametricCurve`** (docs/spec/features-next-3.md W6):
`{ highlights, lights, darks, shadows, shadowSplit, midtoneSplit,
highlightSplit }` on the Develop node itself, a sibling of `develop`, **not**
inside it (an older build would drop it from inside `develop`; as an unknown
node key it survives an older build's save). Sliders -100–100 (default 0),
splits in percent (defaults 25 / 50 / 75), kept in order at least 10 apart.
Written only when a value differs from its default. A missing key means the
default, out-of-range values are clamped, a non-number or a non-object
rejects the document. Inside `develop.toneCurve` it is ignored. It runs
before the point curves. Additive, no schema version bump; an older build
keeps the key but renders without it, and its Reset Develop, presets and
shared looks do not touch it.

**Blend's `blendMode`** (docs/spec/features-next-2.md §E): a string on a
`blend` node — one of `'normal'` (default, never written), `'multiply'`,
`'screen'`, `'overlay'`, `'soft-light'`, `'hard-light'`, `'darken'`,
`'lighten'`, `'color'`, `'luminosity'` (`blendModes.ts`). `a` is the
backdrop, `b` the source. `normal` is the plain linear `mix(a, b, t)`; every
other mode clamps both inputs to 0–1 in the working space, sRGB-encodes
them, applies the W3C Compositing and Blending Level 1 formula (`color` and
`luminosity` with the pipeline's own luma weights), decodes back to linear
and mixes `mix(a, result, t)` (`t` = `amount`, or mask × `amount`). An
unrecognized string, a non-string value, or the key on a non-`blend` node
renders as `normal` and is written back unchanged on save; only `'normal'`
and `''` are dropped. Additive, no schema version
bump: an older build round-trips the key verbatim (unknown-field
passthrough) but renders the blend as `normal`.

**Input's `perspective`** (docs/spec/perspective.md): `{ vertical, horizontal }`,
each −100–100, on the `input` node itself — a sibling of `geometry`, **not**
inside it (inside `geometry` an older build's sanitizer would drop it; as an
unknown node key it survives an older build's save). Written only when at
least one value is non-zero, so a document without keystone correction has
exactly the bytes it had before this key existed. Absent means 0, a missing
axis means 0, out-of-range values are clamped, a non-number (or a
`perspective` that is not an object, an array included) rejects the document like a bad
`geometry` number. A `perspective` found inside `geometry` is ignored; on any
node other than `input` the key is unknown and round-trips verbatim.
Negative `vertical` widens the top, negative `horizontal` widens the left; the
image centre neither moves nor zooms. It is applied after orientation and
straighten, before the crop (the crop is normalized against the corrected
frame). Mask and spot coordinates stay in anchor space (§4.3) and do not
change when the values do. Additive, no schema version bump; the pre-v4
coordinate migration (§5) ignores it. An older build keeps the key but renders
without the correction.

**Output's `export.sharpen`** (docs/spec/features-next-2.md §F): output
sharpening for that output's exports — one of `'none'`, `'low'`,
`'standard'`, `'high'`. Absent means inherit (the export dialog's or the
CLI's `--sharpen` value, else `'none'`); an explicit `'none'` is a real
override. `'none'` exports are byte-identical to a build without the
feature. Any other value is a parse error, like an invalid `metadata` or
`colorSpace`. Additive, no schema version bump. Keys inside `export` that a
build does not know are kept verbatim and written back on save, but never
used for the export. **Builds before output sharpening dropped every unknown
`export` key, `sharpen` included:** a look opened and saved in such a build
loses its per-output sharpening (it then exports unsharpened unless the
dialog or CLI asks for it).

**Output's `export.colorSpaceExt`** (docs/spec/features-next-3.md §A1): the
stored form of the `adobergb` color space override ("Adobe RGB (1998)
compatible"). `colorSpace` itself is written only for `'srgb'` and `'p3'`,
because a build before this feature refuses to open a look with any other
value there; it keeps `colorSpaceExt`, ignores it, and exports with the
dialog's or CLI's color space. When both keys are present `colorSpace` wins
(an older build set it later) and `colorSpaceExt: 'adobergb'` is dropped on
the next save. A hand-written `colorSpace: 'adobergb'` is accepted and saved
as `colorSpaceExt`; an unknown `colorSpaceExt` value round-trips verbatim and
has no effect. Additive, no schema version bump.

**`reroute`** (docs/spec/features-next.md D5/D6): `{ id, type: "reroute",
position }` and nothing else. It takes one input and may feed any number of
inputs, including a blend's `mask` port; a chain of reroutes is as
transparent as one. A `disabled` key on it is ignored. Additive kind, no
schema version bump: only a document that contains a reroute fails to open
in a build that predates it ("unknown node kind"), the same as `lut`,
`denoise` and `localtone` documents.

### 4.2 Edges and ports

An edge is `{ id, from, to, port? }` (serialized field names — internally
`source`/`target`/`targetHandle`). `port` selects which input of a
multi-input node the edge feeds: `'a'`/`'b'` for a blend's base/overlay,
`'mask'` for a blend's optional mask input; absent means the target's
single primary input. `port` was named `targetHandle` directly in
schema v2; v3 formalized the same concept under the `port` key (see §5).

### 4.3 Anchor-space coordinates

Mask shapes and spot centers/radii are stored normalized against the
**oriented, pre-crop, pre-rotation** frame ("anchor space"), not the final
output frame — so cropping or straightening never re-points a mask at
different image content. The full coordinate-conversion math (anchor↔output)
is documented in `src/renderer/engine/graph/anchorSpace.ts`. A hand-authored
look with identity geometry (the common case) never needs to think about
this: anchor space and output space coincide exactly when crop is full,
angle is 0 and `perspective` is absent (or both values are 0).

**Known limitation (round-11 decode-frame fix):** anchor space is normalized
against the *decoded* frame's own dimensions, which changed for Sony ARWs
when the decoder started applying the camera's embedded `raw_inset_crops`
recommendation instead of libraw's own (too-large, off-origin) default frame
— see `src/renderer/engine/decoder/librawDecoder.ts`'s `computeCropbox` doc
comment for the full story. A spot/mask authored against the OLD decoded
frame (any look saved before this fix, on a Sony ARW) is anchored to a
normalized fraction of a frame whose origin has since shifted by a real,
per-shot amount (tens of pixels, not a fixed constant) — reopening that look
will show the spot/mask offset from where it was placed. The sidecar has no
field recording which decode frame a look was authored against, and the
shift is per-shot (depends on that file's own `raw_inset_crops`), so there is
no safe automatic migration: `SIDECAR_SCHEMA_VERSION` was **not** bumped for
this, and no compensation is applied on load. Affected looks need their
spots/masks manually nudged back into place after reopening once. The
clamped-shot decode frame changed dimensions again in the round-12
center-preserving-clamp follow-up (`computeCropbox`'s doc comment) — same
no-silent-migration policy, no new field, no version bump.

### 4.4 Bypass

Any node except `input`/`output`/`image` may carry `"disabled": true`
(omitted, i.e. absent, means active — the default). A disabled node
resolves to its own upstream input, same as an identity-valued node. This
key is additive to schema v4 with no version bump: an older build that
doesn't know about it round-trips the key verbatim but renders every node
active (forward-compat, not data loss).

### 4.5 Linked look (`link`)

(docs/brief-bank/linked-looks-stage-b.md, parent spec §4.) A `Develop` node
may carry an optional `link`:

```json
"link": {
  "look": "sunset-warm",
  "follows": ["basic-tone", "wb"],
  "materializedFrom": "<sha256 hex>"
}
```

- `look` — the slug of a shared-look file at
  `<projectDir>/shared-looks/<look>.json` (the SAME name+includes+graph
  shape as a preset file — `presetDoc.ts`).
- `follows` — which develop families (`presetFamilies.ts`'s `PresetFamilyId`,
  develop-group only — structural families are never offered by a shared
  look) are currently FOLLOWING that look; editing any param inside a
  followed family removes it from this list (fork-on-touch) the moment the
  edit happens.
- `materializedFrom` — the sha256 of the shared-look file's own serialized
  bytes at the last time this node's values were written from it (a future
  stage's drift detection reads it; this stage only writes/maintains it).

**The photo's own values are ALWAYS fully materialized regardless of
`link`** — a look file naming a `link` renders identically whether or not
the field is present or even understood: an old reader/the CLI ignores it
entirely and still renders correctly (deleting the shared look, or opening
the doc in a build that predates this field, both leave the render
unchanged — only `link` itself is absent/stripped). Additive with no schema
version bump, same posture as `disabled`/the DCP profile fields above — an
older Silverbox round-trips `link` verbatim via ordinary unknown-field
passthrough without acting on it.

#### Publish and `materializedFrom` maintenance (docs/brief-bank/linked-looks-stage-c.md)

**Publish** ("この写真の調整を共通ルックに反映") writes checked develop
families from a photo's OWN linked Develop node — the active chain's linked
node only; an added local tweak Develop's values never leak into the
shared look, per §4's node-graph rule — into the shared-look FILE, then
re-materializes every follower found across the project: for each
follower, the (follower's own `follows` ∩ the published families)' values
are rewritten from the new look body. A family checked during publish that
the look didn't previously offer is ADDED to the look's own `includes` (the
look grows); an already-offered family left unchecked is simply omitted
from that one publish, never dropped from the look. Only the PUBLISHER
itself re-follows every published family (those values equal the look's
own by construction, so the fork-on-touch state those families may have
carried is cleared); every OTHER follower's own `follows` list is left
exactly as it was — publish never makes a follower start following a
family it wasn't already following.

**`materializedFrom` updates on EVERY follower of the look, including one
whose followed∩published intersection is empty.** This is the maintenance
contract this field exists for: a follower whose own values happen not to
change in this particular publish (nothing it follows was touched) still
gets its `materializedFrom` bumped to the new look file's hash, because the
shared-look FILE's bytes changed regardless of which families moved — a
stale `materializedFrom` on such a follower would otherwise misread as
drift once a hot-reload/drift-detection stage compares it against the
look's current body. Concretely: publishing changes N+1 files on disk (the
look + every follower, per parent spec §4.1's "a publish diff touches N+1
files" observation) even when some of those N followers' own rendered
pixels don't move at all.

#### Hot-reload & drift (docs/brief-bank/linked-looks-stage-d.md)

An external change to a shared-look FILE — an AI editing it directly, a
`git pull`/checkout, a manual edit — is treated as equivalent to an app-side
publish: it re-materializes every follower automatically, through the exact
same fan-out `materializedFrom` maintenance section above describes (rewrite
`follows ∩` the look's current `includes`, bump `materializedFrom` on every
follower unconditionally), with a notice and one undoable entry. ONE
mechanism covers three triggers:

- **Watch** — the app watches the active project's `shared-looks/`
  directory; a debounced push tells the renderer to re-check every shared
  look it already holds a baseline for. A look it has never read this
  session is a new baseline, not a change to react to.
- **Drift-at-open** — on project open (and, redundantly, on each photo
  open), every shared look's current hash is compared against its
  followers' `materializedFrom`. A mismatch re-materializes the whole look;
  a look whose followers already match (the ordinary case — a publish
  commit pulled from another machine already brought matching followers
  with it) is a no-op.
- **App-side publish** (previous section) is itself the THIRD trigger of
  the same underlying mechanism, from the writer's side.

**Self-write suppression**: the app keeps a per-slug cache of the last text
it has seen/written for each shared look. A write it just made (publish,
this hot-reload machinery's own re-materialization, undo/redo of either)
updates that cache immediately, so the watch's own echo of that write reads
as "unchanged" and never double-fans-out.

**Clean/dirty guard**: if the currently open photo follows the changed look
AND the session has unsaved edits, the fan-out is deferred behind a notice
with a reflect action instead of running automatically — the exact posture
the sidecar hot-reload rule (§4.4 above) already established for a single
photo's own file, extended to a look-wide fan-out. A clean session applies
immediately, no notice needed beyond the completion message.

**Value-drift-implies-fork** (parent spec §9-6): a FOLLOWER's own file can
also be changed externally. If a followed group's values in that file no
longer match the look body it claims to follow, WHILE its `materializedFrom`
still equals that look body's hash (i.e. nothing has re-materialized this
follower since — the mismatch can only be an independent hand-edit of the
follower itself), that group is unlisted from `follows` (individual
adjustment) rather than clobbered at the next re-materialization. The
documented contract for external editors: editing a followed group means
also unlisting it from `follows`; this rule is exactly the sanitizer
forgiving that omission, in this one direction. Checked whenever a photo's
own look is loaded/hot-reloaded, and again per-follower inside the fan-out
itself (before overwriting) so an un-reopened follower isn't missed either.

**Missing look file**: a `link` naming a slug with no backing file at load
(a `git checkout` of a commit predating the look, an external delete) keeps
the link's metadata untouched — never auto-stripped, since a later pull may
restore the file — with one non-error notice naming the look. Rendering
already degrades quietly regardless (§4.5 above: `link` simply doesn't
affect the photo's own materialized values). This is distinct from an
app-side shared-look DELETE (stage B), which explicitly strips `link` from
every follower it finds — an intentional local-ization, not a "the file
might come back" posture.

---

## 5. Versioning & migration promises

`SIDECAR_SCHEMA_VERSION` is currently `4`. `parseGraphDoc` accepts `2`, `3`,
and `4` — **every previous version loads correctly, forever** (DESIGN.md
principle 9). What changed at each bump:

- **v2** (historical baseline): edges carry `targetHandle` directly; no
  `mask` node kind; no output `name`. Loads byte-semantically identically to
  how it always did.
- **v3**: edges formalize the same port concept under the key `port` instead
  of `targetHandle` (parser reads whichever key matches the doc's own
  version). No other change to loading semantics.
- **v4**: mask/spot coordinates are stored in **anchor space** (§4.3)
  instead of the old post-geometry output frame. A v2/v3 doc's coordinates
  are migrated automatically on load (`migrateCoordsToAnchor`) using the
  doc's own input-node geometry; a doc with identity geometry — the
  overwhelming majority — is unaffected (the migration is a no-op).

Every look written by the app today is stamped `schemaVersion: 4`. A
hand-authored or AI-generated look should also write `4` unless there's a
specific reason to target an older parser's exact behavior.

**Pre-`photo`-field looks** (anything saved before the project-storage
migration, or a legacy adjacent sidecar — see §6) simply lack the `photo`
and `fingerprint` keys; they parse exactly as before, with those two fields
absent on the returned `SidecarDoc`. There is no version bump associated
with either field — they were added additively, the same way `rating` and
`disabled` were.

---

## 6. Legacy adjacent sidecars

Before the project-storage migration, every look lived at
`<image>.silverbox.json`, right next to the photo (e.g.
`DSC001.ARW.silverbox.json` beside `DSC001.ARW`). That placement is
**retired as a write target** — the app will never create one again — but:

- **They remain readable forever.** `readSidecar` accepts either shape: a
  legacy adjacent sidecar (matched by the `.silverbox.json` suffix) or a
  project look file (matched by living inside a `looks/` directory).
  Byte-format is otherwise identical to §3 — same wrapper, same `graph`
  body — they simply predate (and therefore lack) `photo`/`fingerprint`.
- **`writeSidecar` refuses to write one.** Writes are only accepted for a
  path structurally inside some project's `looks/` directory — a caller
  cannot write an adjacent sidecar even by mistake, which is how the "the
  app never writes into a photo folder" etiquette rule is enforced rather
  than merely conventional.
- **"Import sidecars from folder…"** copies a legacy sidecar's parsed
  content into the active project's `looks/` (adding fresh `photo`/
  `fingerprint` fields) and appends the photo to the playlist — the
  original adjacent file is left untouched.
- Opening a photo that has an adjacent sidecar but no look yet in the active
  project offers a one-click import of exactly this kind (never a silent
  read as live state).

An AI tool that finds a `<image>.silverbox.json` file should treat it as
read-only reference material, not a place to write a new edit — write into
the active project's `looks/<name>.json` instead (or hand the human a look
file to import).

---

## 7. The fingerprint recipe (stability contract)

Source of truth: `computeFingerprint` in `src/main/index.ts`. This recipe
**must never change** once shipped — a look's stored `fingerprint` is
compared against a *fresh* computation of this same function on a relink
candidate; changing the recipe would silently break every fingerprint ever
written.

Given a file at `path`:

1. `size` = the file's size in bytes.
2. `head` = the file's first `min(65536, size)` bytes.
3. `tail` = the file's last `min(65536, size)` bytes.
4. Hash `SHA-256(sizeLE64 ++ head ++ tail)`, where `sizeLE64` is `size`
   encoded as an 8-byte **little-endian** unsigned integer.
5. The fingerprint is the digest rendered as **lowercase hex** (64
   characters).

For a file smaller than 128 KiB, `head` and `tail` overlap (or are
identical) — this is fine; the recipe is still fully deterministic given the
file's bytes. Reading only head+tail (never the whole file) keeps this cheap
even for a 60 MB+ RAW.

A hand-authored look may omit `fingerprint` entirely (relink then falls back
to unverified basename matching) but must never write a value computed by
any other recipe — a fingerprint that doesn't match this algorithm is
strictly worse than none, since it will silently fail every future
comparison.

---

## 8. What the CLI accepts

`silverbox-render` (see `src/main/cliArgs.ts`'s `CLI_USAGE`, or
`npm run render -- --help`) takes plain image paths (`.arw`/`.jpg`/…, each
rendered with its own sidecar-or-default look), look-file paths ending in
`.json` (rendered as-is, geometry included, resolving that look's `photo`
field relative to its own project directory — a look with no `photo` field
is a clear error naming the fix), and `--project <dir>` (accepts either the
project directory or a path to its own `project.silverbox`; a relative
`.json` argument then resolves against that directory instead of the
launch `cwd`, and a photo not on the project's playlist renders with the
default look plus a stderr warning rather than being silently added). Full
flag reference — presets, per-output export overrides, golden renders
(`--check`/`--update`), the sidecar visual diff (`--diff`) and the look
hash (`--look-hash`, §11) — lives in `CLI_USAGE`; do not duplicate it here.

---

## 9. Rules for writers (read this before hand-authoring a look)

A generator — human or AI — producing a look file or project manifest by
hand should respect:

1. **Always stamp `schemaVersion`.** Write `4` for a look file, `1` for a
   project manifest, unless you have a specific reason to target an older
   parser.
2. **Omission means identity, not "value unknown."** Leave optional node
   blocks (`mask`, `spots`, `shader`, `export`, …) and wrapper fields
   (`rating`, `photo`, `fingerprint`, `source`, `createdAt`) out entirely
   rather than writing an empty object/`null`/`0` — the parser fills
   identity defaults for anything absent, and this is what keeps diffs
   small and intentional.
3. **Unknown fields are safe to add, and safe to leave alone.** Both
   parsers preserve wrapper-level (and node/edge-level, for the graph)
   keys they don't recognize across a round trip. You may stage a future
   field this way; you should never assume an unrecognized field will be
   silently dropped.
4. **Write atomically.** The app's own writers (`writeSidecar`,
   `writeProjectManifest`) write to a sibling temp file and `rename()` into
   place, specifically so the hot-reload file watcher (which relies on
   losing/regaining the file's identity across a rename) and any concurrent
   reader never observe a half-written file. An external tool editing a
   look in place for the hot-reload loop should do the same — write-then-
   rename, not an in-place truncate+write.
5. **Never invent a `fingerprint`.** Either compute it with the exact
   recipe in §7, or omit the key.
6. **`photos[].look` is a bare filename**, never a path — no `/`, no `..`.
7. **A malformed *value* (bad `rating`, bad `fingerprint` type) sanitizes
   quietly**; a malformed *shape* (not an object, missing `id`, an
   unresolvable DAG, a non-finite param number) throws and rejects the
   whole document. When in doubt, prefer omitting a field over guessing at
   a value that might reject the file outright.
8. **Every output must resolve.** `parseGraphDoc` runs `buildPlan` against
   every output node as part of validation — a graph with a cycle, a
   dangling edge, or zero output nodes is rejected at parse time, not at
   render time.

---

## 10. Full worked example

A project with one photo that's been rated, exposure-adjusted, and given a
radial vignette mask.

**`MyProject/project.silverbox`**

<!-- spec-example: manifest -->
```json
{
  "schemaVersion": 1,
  "name": "MyProject",
  "photos": [
    { "path": "DSC001.ARW", "look": "DSC001.ARW.json" }
  ]
}
```

**`MyProject/looks/DSC001.ARW.json`**

<!-- spec-example: look -->
```json
{
  "schemaVersion": 4,
  "source": {
    "fileName": "DSC001.ARW",
    "cameraModel": "ILCE-7RM4",
    "kind": "raw"
  },
  "createdAt": "2026-07-11T09:14:02.000Z",
  "updatedAt": "2026-07-16T18:30:47.512Z",
  "rating": 4,
  "photo": "DSC001.ARW",
  "fingerprint": "9f2c7a1e4b3d5f607c2a8e91d0b4f3168a5c7e2d1b9f6a4c8e3d0217b5a9c6f4",
  "graph": {
    "nodes": [
      {
        "id": "in",
        "type": "input",
        "position": { "x": 20, "y": 60 },
        "geometry": {
          "crop": { "x": 0, "y": 0, "w": 1, "h": 1 },
          "angle": 0,
          "orientation": { "quarterTurns": 0, "flipH": false }
        },
        "perspective": { "vertical": -12, "horizontal": 0 },
        "lens": { "distortion": 0, "caRed": 0, "caBlue": 0, "vignette": 0, "profile": { "enabled": true } }
      },
      {
        "id": "exp-1",
        "type": "exposure",
        "position": { "x": 220, "y": 60 },
        "params": { "ev": 0.3 }
      },
      {
        "id": "mask-1",
        "type": "mask",
        "position": { "x": 420, "y": 20 },
        "mask": {
          "shapes": [
            { "type": "radial", "mode": "add", "cx": 0.5, "cy": 0.5, "radius": 0.6, "feather": 0.3, "invert": true }
          ]
        }
      },
      {
        "id": "blend-1",
        "type": "blend",
        "position": { "x": 620, "y": 60 },
        "params": { "amount": 0.4 }
      },
      { "id": "out", "type": "output", "position": { "x": 820, "y": 60 } }
    ],
    "edges": [
      { "id": "e0", "from": "in", "to": "exp-1" },
      { "id": "e1", "from": "exp-1", "to": "blend-1", "port": "a" },
      { "id": "e2", "from": "exp-1", "to": "blend-1", "port": "b" },
      { "id": "e3", "from": "mask-1", "to": "blend-1", "port": "mask" },
      { "id": "e4", "from": "blend-1", "to": "out" },
      { "id": "e5", "from": "in", "to": "mask-1" }
    ]
  }
}
```

This example is meant to be kept honest by machine, not by hand:
`npm run verify:sidecar-spec` (`scripts/verify-sidecar-spec.mjs`) extracts
this document's two fenced JSON blocks under §10 (tagged with
`<!-- spec-example: manifest -->` / `<!-- spec-example: look -->` HTML
comments immediately above each fence) and round-trips them —
`parseProjectManifest` on the manifest, `parseGraphDoc` on the look file —
asserting both parse without throwing, that the look's
`photo`/`fingerprint`/`rating` come back exactly as written, that an unknown
field injected into either example survives a round trip, that this doc's
stated `schemaVersion` values (`1` for the manifest, `4` for the look) match
`PROJECT_SCHEMA_VERSION`/`SIDECAR_SCHEMA_VERSION` in the source, and that the
fingerprint recipe in §7 matches a reference implementation on a fixed byte
buffer.

---

## 11. Look hash and reproduction info in exported files

Source of truth: `lookHash` / `lookHashPayload` / `lookHashOfFile` in
`src/renderer/engine/graph/lookHash.ts` (docs/spec/features-next-2.md H).
Every export path — the single export, the batch export, the CLI render —
and `silverbox-render --look-hash` call the same function.

### 11.1 The look hash

Given a look document (in memory, or a look file read with `parseGraphDoc`):

1. Write it with `serializeGraphDoc` — the look file's own writer — read
   that back with `parseGraphDoc` and write it once more. For a file the
   app saved itself this changes nothing in the graph; for a hand-written
   or older file it fills in the defaults the reader adds, migrates schema
   versions 2 and 3, and puts the keys in the writer's order. The read-back
   is what makes an in-memory document agree with the file it saves to
   where the reader normalizes what the writer wrote: an output whose name
   was cleared is written as `"name": ""` and read back without a name, so
   it hashes as an unnamed output. The written text is at the current
   schema version, so the read-back needs no photo dimensions.
2. From the result keep only `schemaVersion` and `graph`, as the object
   `{ "schemaVersion": …, "graph": … }` in that order. Timestamps, `rating`,
   `flag`, `photo`, `fingerprint`, `source` and unknown wrapper keys are
   dropped; unknown keys on nodes and edges stay (they are part of the
   graph the file keeps).
3. `JSON.stringify` it with no indentation (JavaScript's rules: non-ASCII
   characters are written as they are, not as `\u` escapes).
4. SHA-256 of the UTF-8 bytes, as 64 lowercase hex characters.

The document hashed is the one the export starts from: for a single export
the open document at that moment; for the batch export and the CLI the
document right after the photo is opened and its look (or `--preset`) is
applied — before the DCP/Adobe Color refresh's one-time tone-curve swap,
which those runs never save — and in every case before external and denoise
nodes are replaced by their results. For a look file the app saved, the hash
of the in-memory document and of the file are the same (step 1).

Two cases where the same look file and the same pixels carry different
hashes, kept on purpose:

- **The DCP / Adobe Color tone-curve swap before it is saved.** Opening a
  photo whose profile is a DCP with its own tone curve (or Adobe Color)
  flattens or swaps the Develop node's master curve as one undoable edit.
  The batch export and the CLI hash the document from before that swap (they
  never save it). A single export hashes the open document, which after the
  swap differs from the look file until the swap is saved (at once with
  autosave on; with autosave off, at the next save). After the save the
  file, `--look-hash`, a single export and a batch export agree again.
- **A CLI render of a look file left at the as-shot white balance
  (`temp: 0`).** The CLI renders such a file as it is written and hashes
  that, while the app fills in the photo's as-shot value when it opens the
  photo, and `--look-hash` refuses the file (below).

The §10 example's look hash is:

<!-- spec-example: look-hash -->
`014dcfa5b0c40b82a75357b0ef576132dfac3fcac907c3a55e167519767c5f37`

(`npm run verify:sidecar-spec` recomputes it both with `lookHash.ts` and with
the four steps above written out with `node:crypto`.)

**What the hash does not cover.** It is a hash of the look file's graph, not
of everything that shapes the pixels:

- the contents of a DCP profile (only its path is in the graph);
- the contents of files the look refers to (image nodes, LUT nodes);
- the results of external commands (`external` nodes; only the command is
  in the graph);
- the denoise model (only the node's settings are in the graph);
- the photo itself, the app version and `baselineExposureEV` — the last two
  are recorded next to the hash (§11.2).

**When the file alone does not determine it.** `--look-hash` reports an
error instead of a hash for a look whose in-app document depends on the
photo:

- a look older than schemaVersion 4 whose mask/spot positions are converted
  through its own non-identity geometry, which needs the photo's dimensions
  (§4.3);
- a look whose white balance is left at the as-shot placeholder (`temp: 0`
  on a `Develop` node or a `whitebalance` node), which the app replaces with
  the photo's own as-shot value when it opens the photo. (A CLI render of
  such a look file directly keeps the placeholder, so its export carries the
  hash of the file as written — see the second case above.)

A linked look (§4.5) whose shared look changed since the file was written is
forked or re-materialized when the photo opens; the export then carries the
hash of the document after that, which matches the file once the app has
saved it.

### 11.2 Reproduction info in exported files

Under metadata `all` (the default), every exported JPEG, PNG and TIFF
carries one XMP property:

- namespace URI `urn:silverbox:xmp:reproduction:1`, prefix `silverbox`;
- property `silverbox:Reproduction`, whose text is one JSON object, at most
  2,000 bytes of UTF-8, keys in this order:
  `{"appVersion":"0.0.1","lookHash":"<64 hex>","baselineExposureEV":0.5,"outputId":"out"}`.

`outputId` is the `id` of the output node (§4) the file was rendered from,
in the look `lookHash` is the hash of; the hash is the same for every output
of a look. The key is optional: files written before it was added do not have
it, and it is left out when the id is not 1–64 ASCII letters, digits, `-` and
`_` (the app's own ids are `out` and `output-<n>`; a look written by hand may
hold any string, which must not end up in every exported photo).

It never carries file paths, photo names, user names or output names. A
JPEG or PNG gets it as its own XMP packet (its camera information stays in
EXIF, unchanged); a TIFF gets it in the same packet as the camera
information in the `tiff:`/`exif:` namespaces. Under `minimal` and `none`
nothing is added — those files are byte-for-byte what they were before. If
the info cannot be embedded (over the size limit, or the encoder throws),
the file is written without it but with the camera metadata, and the export
reports a warning (the CLI's `warnings`, the batch export's per-photo
warnings; the app's single export has no place to show warnings yet and
only logs it). The CLI's `--json` result carries the same object as
`reproduction` whenever the file does.

To check which look made a file: read the property (for example
`exiftool -XMP-silverbox:all file.jpg`, or `sharp(file).metadata()`'s
`xmp`), then run `silverbox-render --look-hash <look.json>` and compare.
