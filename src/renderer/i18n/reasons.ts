/**
 * Sentences the engine, main and the store's rules put together themselves, in English: they know
 * no language, and the same sentences go to the console and the CLI. Each row turns one of them
 * into Japanese (store/reasonText.ts); one without a row is shown as it came. What a command, the
 * OS or a library reported inside such a sentence stays as it is. reasons.test.ts fails when no
 * source file writes a row's sentence any more.
 */
const LUT_PARTS_JA: Record<string, string> = {
  grain: '粒子',
  vignette: '周辺光量補正',
  'Detail (sharpen / noise reduction)': 'ディテール（シャープ / ノイズ軽減）',
  'Effects (clarity / texture)': '効果（明瞭度 / テクスチャ）',
};
const lutParts = (list: string) => list.split(', ').map((p) => LUT_PARTS_JA[p] ?? p).join('、');

export const REASONS_JA: readonly (readonly [pattern: RegExp, translated: (...groups: string[]) => string])[] = [
  [/^unknown error$/, () => '原因不明のエラー'],
  // a graph that cannot be rendered (buildPlan, parseGraphDoc)
  [/^graph contains a cycle$/, () => 'ノードのつながりが循環しています'],
  [/^(?:graph has no output node|document has no output nodes)$/, () => '出力のノードがありません'],
  [/^graph has no input node$/, () => '入力のノードがありません'],
  [/^node (\S+) needs exactly one input \(has (\d+)\)$/, (id, n) => `ノード ${id} の入力は 1 つだけ必要です（現在 ${n} つ）`],
  [/^blend (\S+) needs exactly inputs a and b$/, (id) => `合成のノード ${id} には入力 a と b の両方が必要です`],
  [/^edge references missing node (\S+)$/, (id) => `接続先のノード ${id} がありません`],
  [/^unsupported sidecar schemaVersion (.+)$/, (v) => `このバージョンのアプリでは読めないサイドカーです（schemaVersion ${v}）`],
  [/^unsupported project schemaVersion (.+)$/, (v) => `このバージョンのアプリでは読めないプロジェクトです（schemaVersion ${v}）`],
  [/^(?:unknown|unexpected) node kind (.+)$/, (kind) => `このバージョンのアプリにない種類のノードがあります（${kind}）`],
  // a sidecar or a project whose content is not what this app writes (parseGraphDoc, parseProjectDoc)
  [/^graph doc needs nodes and edges$/, () => 'ノードか接続の一覧がありません'],
  [/^node (\S+) has a non-numeric param$/, (id) => `ノード ${id} に数値でないパラメータがあります`],
  [/^node (\S+) shader params must be an array$/, (id) => `ノード ${id} のシェーダーのパラメータが一覧の形ではありません`],
  [/^node (\S+) has an invalid shader param name$/, (id) => `ノード ${id} に、使えない名前のシェーダーのパラメータがあります`],
  [/^node (\S+) shader param (\S+) has a non-numeric field$/, (id, name) => `ノード ${id} のシェーダーのパラメータ「${name}」に数値でない値があります`],
  [/^edges need string id\/source\/target$/, () => '接続の id、source、target が文字列ではありません'],
  [/^edge (\S+) has an invalid targetHandle$/, (id) => `接続 ${id} の接続先の端子が正しくありません`],
  [/^develop toneCurve\.(\S+) is invalid$/, (channel) => `トーンカーブ（${channel}）の点が正しくありません`],
  [/^project manifest needs a non-empty name$/, () => 'プロジェクトの名前がありません'],
  [/^project manifest needs a photos array$/, () => '写真の一覧がありません'],
  [/^(?:graph doc|project manifest) must be an object$/, () => 'ファイルの中身が JSON のオブジェクトではありません'],
  [/^node id must be a string$/, () => 'ノードの id が文字列ではありません'],
  // …and one value of it, named by its path
  [/^(?:geometry |lens |develop param )?(\S+) must be a finite number$/, (path) => `${path} が数値ではありません`],
  [/^(\S+) must be null or a positive finite number$/, (path) => `${path} が正の数でも null でもありません`],
  [/^(\S+) must be an object$/, (path) => `${path} がオブジェクトではありません`],
  [/^(\S+) must be a boolean$/, (path) => `${path} が true でも false でもありません`],
  [/^(\S+) must be a string$/, (path) => `${path} が文字列ではありません`],
  [/^(\S+) must be a non-empty string$/, (path) => `${path} が空か、文字列ではありません`],
  [
    /^(\S+) must be (\w+(?:\|\w+)+|\d(?:, \d)+, or \d|'\w+'(?:, '\w+')+, or '\w+')$/,
    (path, values) => `${path} は ${values.replaceAll("'", '').replace(/, or |, |\|/g, '、')} のどれかである必要があります`,
  ],
  // snapshots
  [/^a snapshot needs a name$/, () => 'スナップショットの名前を入力してください'],
  [/^that snapshot does not exist$/, () => 'そのスナップショットは見つかりません'],
  [
    /^the look file holds a "snapshots" value this version cannot read$/,
    () => 'この写真のサイドカーに、このバージョンのアプリでは読めないスナップショットがあります',
  ],
  [
    /^a photo can hold (\d+) snapshots — delete one first$/,
    (n) => `スナップショットは 1 枚の写真に ${n} 個までです。先に 1 つ削除してください`,
  ],
  [/^the snapshot could not be read: (.*)$/s, (detail) => `スナップショットを読み込めません: ${reasonJa(detail) ?? detail}`],
  // reading a photo
  [/^libraw: no metadata(?: \(cropped pass\))?$/, () => 'RAW ファイルの情報を読み取れません'],
  [/^libraw: no image data$/, () => 'RAW ファイルから画像を取り出せません'],
  [/^libraw: expected 3 color channels, got (\d+)$/, (n) => `色のチャンネルが ${n} つの RAW ファイルには対応していません（3 つだけに対応）`],
  [/^libraw: expected 16-bit output$/, () => 'RAW ファイルを 16 ビットで読み込めませんでした'],
  [/^decode worker crashed$/, () => '画像を読み込む処理が途中で止まりました'],
  // the GPU
  [/^(?:no WebGPU adapter found|WebGPU: no adapter available)$/, () => 'WebGPU で使える GPU が見つかりません'],
  [/^WebGPU is not available(?: in this environment)?$/, () => 'この環境では WebGPU を使えません'],
  // a DCP file
  [/^file(.*) is not a DCP: (.+)$/s, (where, why) => `DCP ファイルではありません${where}: ${why}`],
  [/^file(.*) is too small to be a DCP \((\d+) bytes\)$/, (where, n) => `DCP ファイルとしては小さすぎます${where}（${n} バイト）`],
  // main: the external command
  [/^empty command$/, () => 'コマンドが空です'],
  [/^external tool timed out after (\d+)s$/, (sec) => `外部コマンドが ${sec} 秒以内に終わりませんでした`],
  [/^external tool failed: (.*)$/s, (detail) => `外部コマンドが失敗しました: ${detail}`],
  [/^external tool produced no readable output: (.*)$/s, (detail) => `外部コマンドの出力を読み込めません: ${detail}`],
  [
    /^external tool changed the image dimensions \((.+), expected (.+)\)/,
    (got, want) => `外部コマンドが画像の大きさを変えました（${got}、必要な大きさは ${want}）。同じ解像度で出力してください`,
  ],
  [
    /^external tool wrote a (\S+) TIFF/,
    (depth) => `外部コマンドが ${depth} の TIFF を出力しました。読み込めるのは 8 ビットだけです。8 ビットで出力してください（gmic: -o {out},uint8）`,
  ],
  // main: the denoise model
  [/^denoise model download failed: (.*)$/s, (detail) => `ノイズ除去のモデルをダウンロードできませんでした: ${detail}`],
  [
    /^downloaded denoise model failed hash verification/,
    () => 'ダウンロードしたノイズ除去のモデルが正しいファイルではないため、使いません',
  ],
  [
    /^denoise model not downloaded/,
    () => 'ノイズ除去のモデルをダウンロードしていません。インスペクターからダウンロードしてください',
  ],
  // main: writing a file
  [/^the window is closing — batch export stopped$/, () => 'ウィンドウを閉じるため、一括書き出しを止めました'],
  [/^could not find a free file name for (.+)$/, (path) => `${path} に使えるファイル名が見つかりません`],
  [/^reproduction info was not embedded: (.*)$/s, (detail) => `再現用の情報を埋め込めませんでした: ${detail}`],
  // why a batch export did not start, or wrote nothing for a photo (store/batchExport.ts)
  [/^a batch export is already running$/, () => '一括書き出しを実行中です。'],
  [/^select 2 or more photos to export them together$/, () => 'まとめて書き出すには、写真を 2 枚以上選んでください。'],
  [/^a photo is still opening$/, () => '写真を開いている途中です。'],
  [/^another export is running$/, () => 'ほかの書き出しを実行中です。'],
  [/^the renderer is not ready$/, () => '描画の準備ができていません。'],
  [/^no output named "(.*)"$/, (name) => `「${name}」という名前の出力がありません`],

  // what a LUT leaves out (engine/color/lutExport.ts)
  [/^(.+?): Effects \((.+)\) — position-dependent, not representable in a LUT$/, (id, parts) => `${id}: 効果（${lutParts(parts!)}）— 画素の位置で変わる処理`],
  [/^(.+?): ((?:Detail|Effects) \([^)]*\)(?:, (?:Detail|Effects) \([^)]*\))*)$/, (id, parts) => `${id}: ${lutParts(parts!)}`],
  [/^(.+?): custom shader node \(no CPU reference\)$/, (id) => `${id}: カスタムシェーダーのノード`],
  [/^(.+?): spot removal \(position-dependent clone sampling, not representable in a LUT\)$/, (id) => `${id}: スポット修正 — 画素の位置で変わる処理`],
  [/^(.+?): external tool node \(runs an out-of-process command, no CPU reference\) — not representable in a LUT$/, (id) => `${id}: 外部コマンドのノード`],
  [/^(.+?): masked local adjustment \(position-dependent mask, skipped\)$/, (id) => `${id}: マスクを使う部分補正`],
  [/^(.+?): image node \(reads pixels from another file, no CPU reference\) — not representable in a LUT$/, (id) => `${id}: 画像のノード`],
  [/^(.+?): composited with an unrepresentable source on its 'b' input — not representable in a LUT$/, (id) => `${id}: 入力 b が LUT に含められないノード`],
  [/^(.+?): fed directly by an unrepresentable node — not representable in a LUT$/, (id) => `${id}: 入力が LUT に含められないノード`],
  [/^(.+?): its base \('a'\) input is itself unrepresentable — not representable in a LUT$/, (id) => `${id}: 入力 a が LUT に含められないノード`],
];

/** The Japanese of one of these sentences; null for anything else. */
export function reasonJa(sentence: string): string | null {
  for (const [pattern, translated] of REASONS_JA) {
    const match = pattern.exec(sentence);
    if (match) return translated(...match.slice(1));
  }
  return null;
}
