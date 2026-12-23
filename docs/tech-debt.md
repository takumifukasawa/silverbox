# tech-debt — 既知の負債

<!-- 負債は高金利のローン。溜めて一括返済するより、小さく継続的に返す。
     `harness gc` はここに載っている項目の放置日数を報告する。返済したら行を消さず「返済済 (コミット)」にする。 -->

| # | 内容 | 影響範囲 | 起票日 | 状態 |
|---|---|---|---|---|
| 1 | Basic スライダー（highlights/shadows/whites）の応答曲線と auto-tone v2 は、A7C2 ベースカーブがトーン段の直後にある前提で LR に合わせて調整されている（2026-09-02）。既定がベーストーンなし（決定 0002）になり、選ぶベーストーンごとに効き方が変わる。auto-tone の解（`neutralLumaSample` → solve）もベーストーンの段を見ていない（最終レビューで 2 体が独立に指摘） | `developNode.ts` TONE_WGSL / cpuDevelopTone の帯域定数、`autoTone.ts` | 2026-10-07 | auto-tone 側は返済済（solveAutoTone がベーストーン越しの輝度で判断。'none' は従来と同一）。スライダー側は「スライダーはトーン段で効き、ベーストーンはその後の表示変換」という 0001 の設計どおりで、再調整しない方針（ユーザー 2026-10-07: 効き方そのものは変わらない）。手触り確認で違和感が出たら再開 |
| 2 | 言語が `system` のとき、main は `app.getLocale()`、画面は `navigator.language` で OS の言語を見る。2 つの値が違う環境では、画面とファイル選択の窓の言語が分かれる（そういう環境が実際にあるかは未確認。言語のレビューの指摘 7） | `src/main/texts.ts` の `mainText`、`src/renderer/i18n/language.ts` の `resolve` | 2026-12-24 | 未対応。報告があれば、main を `app.getPreferredSystemLanguages()[0]` に変える |
| 3 | 起動の直後は、`settings.json` を読み終わるまで画面が OS の言語で出る。OS と違う言語を選んでいると一瞬だけ切り替わって見え、その間に store が作った通知と undo の名前は OS の言語のまま残る（同じレビューの指摘 8） | `src/renderer/i18n/language.ts`、`appStore.ts` 末尾の `settingsGet()` | 2026-12-24 | 未対応。目につくようなら preload で `language` を同期で渡す |
