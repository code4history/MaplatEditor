# MaplatEditor-next Future Plan

This document outlines potential future enhancements, features, and UI/UX improvements identified during the modernization of MaplatEditor to MaplatEditor-next.

## 1. Map-Specific Base Map Configuration UI
**Status**: Implemented. The MapEdit "Select Base Maps" tab lets users
toggle which base maps are visible/available for the currently edited historical map
(`setBaseMapVisibilityForMapID`), backed by the SQLite `base_maps` table rather than
manual `tmsList.[mapID].json` editing. Legacy `tmsList.*.json` files are still read for
one-time migration of pre-existing settings.
**Previous state**: Base maps were appended via `tmsList.json` and map-specific
suppression rules were defined in `tmsList.[mapID].json`, both requiring manual JSON
file editing inside the `settings` directory.

## 2. Global Base Map Management UI
**Status**: Implemented (2026-07-02). The "ベースマップ追加" (Add Base Map) header tab opens `BaseMapList.vue`, which lets users Add/Edit/Delete user-defined TMS endpoints (stored in the SQLite `base_maps` table with `scope = 'user'`) with attribution and max-zoom fields. Preview functionality remains a future enhancement.
**Previous state**: The global list of custom base maps (`tms_list.json` in project root or `tmsList.json` in settings) was managed by manual file edits.

## 3. General UI/UX Modernization
**Current state**: The UI is being ported from a legacy Bootstrap 3/jQuery design to Vue 3/Bootstrap 5.
**Proposed improvements**:
- State management: Use Pinia for complex state sharing across components instead of heavy prop drilling or global window variables.
- Componentization: Break down monolithic files like `MapEdit.vue` into smaller, reusable components (e.g., `LayerSettings.vue`, `CoordinateEditor.vue`, `MapToolbar.vue`).

## 4. TIN計算の高速化（WASM化）
**現状**: TIN計算（Delaunay三角分割）は Electron のメインプロセス（Node.js）経由で `@maplat/tin` を実行しており、2000点超の大規模データで約7秒を要する。オリジナル実装と同等の速度ではあるが、実用的にはまだ遅い。  
**提案**: `@maplat/tin` のコア計算ロジックを WASM 化、あるいは高性能な Delaunay 実装（`d3-delaunay` + WASM ラッパー等）へ差し替えることで、大幅な高速化が見込まれる。

_Note: This document should be updated continuously as more areas for improvement are discovered during the porting process._

## 5. アプリ編集: ソース設定UIの拡張候補（2026-07-03のAppEdit改善時のスコープ外）
- mapbox / maplibre / google 系ソースタイプの専用編集UI（現状は既存データをパススルー保持するのみで、新規追加UIはない）
- 非矩形 envelope の編集（現状は矩形bbox近似のみ）
- エクスポートのZIP出力オプション、および出力後の簡易ローカルサーバでの動作確認機能
- pwa-asset-generator のダークモードスプラッシュ（appleLaunchImageDarkMode）対応

## 6. 地図原本タイル化のメモリ・実行時間（大きな画像の取り込みの上限の作業ではスコープ外・実測あり）

**タイル切り出しの高速化で解消済み（2026-08-09）。**

**旧状態**: `MapUploadService.imageCutter` はタイル1枚ごとに `imageJimp.clone()` で
**原寸ビットマップ全体を複製**してから crop/resize していた。複製はタイル数ぶん繰り返され、
コストは `タイル数 × 原寸` ∝ 面積² だった（旧 Electron 版 `backend/src/mapupload.js:123` から
引き継いだ形であり、移植時の劣化ではない）。

**対処**: タイル切り出しの高速化で `cropRegionBitmap`（原寸バッファから矩形だけを行単位で取り出す純関数）へ
置き換えた。`crop` の分岐条件（`x===0 && w===width` ならバッファの view）をそのまま保つため、
**出力タイルはバイト単位で変わらない**（`pnpm smoke:tile-cut-clone-reduction` が
実 `imageCutter` の出力と旧経路の出力を全ファイル sha256 で突き合わせる）。
あわせて、デコード後に不要となる圧縮元バッファの参照を落とすようにした。

抽出ステップのみの A/B（4096×4096・341 タイル・同一プロセス／同一入力。上記 smoke が毎回再計測する）:

| 指標 | 旧（clone + crop） | 新（cropRegionBitmap） | 比 |
|---|---|---|---|
| 所要時間 | 4602 ms | 84 ms | 54.8 倍 |
| 抽出のための新規確保 累計 | 22,080.0 MiB | 256.0 MiB | 86.3 倍 |
| 抽出時のピーク live（会計値） | 144.0 MiB | 80.0 MiB | 0.556 |

**注意**: 所要時間の行は最終確認実行の値（task-state の `AC-P1` と同じ実行）であり、
**実行機と負荷に依存する観測値**である。同一実装でも 設計時 2660 → 54 ms（49.6 倍）/
実装中 2911 → 59 ms（49.3 倍）/ レビュアー実測 3085 → 65 ms / 最終確認 4602 → 84 ms（54.8 倍）
と幅が出る。∴ この行の絶対値を基準に使ってはならない。合否は smoke が毎回再計測する比
（しきい値 5 倍）で決まる。下 2 行は会計値であり実行間で決定的で、設計時実測とも完全一致する。

end-to-end のタイル化時間（`pnpm smoke:large-image-decode-limits` の観測値）:

| 原本 | 原寸 RGBA | タイル総数 | タイル化時間（大きな画像の取り込みの上限を入れた時点の記録） | タイル化時間（タイル切り出しの高速化の後の実測） |
|---|---|---|---|---|
| 8000×6000（48 MP） | 約 183 MiB | 1025 | 41 秒 | **29.7 秒** |
| 11000×10000（110 MP） | 約 420 MiB | 2314 | 155 秒 | **57.1 秒** |

**注意**: 旧側の記録は実行機・実行時期が異なる（同じ 48 MP に対し本表の 41 秒と
`scripts/large-image-decode-limits-smoke.mjs` ヘッダの約 65 秒という 1.6 倍の食い違いがある）。
∴ 上表の end-to-end 列は**観測記録**であって合否のしきい値ではない。高速化の受け入れ条件は
同一プロセス A/B の 3 指標のほうである。

**残る余地**: end-to-end の残りは resize / JPEG エンコード / タイルごとの 1 ms スリープ / IPC が
占める。抽出は面積²で効いていたため画素数が増えるほど比が大きくなるはずだが、
**470 MP の実画像での end-to-end は未実測**である（デコードだけで約 8 分かかるため smoke に載せていない）。
デコード時間そのものの短縮は とおり別問題として残る。

### 6.1 取り込みの中断（キャンセル）導線 — 自動のデコード上限の作業ではスコープ外

自動のデコード上限の作業では取り込み前に所要時間の確認プロンプトを出すようにしたが、**一度始めた取り込みを
途中で止める導線は無い**。確認文言にも「開始すると途中で取り消せません」と明記している。

進行中のタイル化を安全に止めるには、`imageCutter` のタイル生成ループへ中断点を設け、
中断時の staging dir の後始末（部分的に書かれたタイルの扱い）を決める必要がある。
フロー構造の変更を伴うため今回は扱わず、高速化と同じ機会に検討する。

### 6.2 デコード所要時間は内容依存

上表のタイル化時間は合成した平坦画像のものであり、**デコード時間のほうは内容に強く依存する**。

| 画像 | 内容 | デコード時間 | s/MP |
|---|---|---|---|
| 470 MP progressive（実測トリガの実画像） | 実写スキャン | 469 秒 | 1.00 |
| 110 MP baseline（合成・ほぼ平坦） | 合成 | 8.5 秒 | 0.077 |

**13 倍の開きがある。** ∴ 合成フィクスチャで測った係数を実写の見積もりへ持ち込んではならない。
その確認プロンプトが所要時間の**分数を表示しない**のはこのためである。

### 6.3 JPEG の原寸デコードを WASM へ替えた後の実測と、残る余地

JPEG の原寸デコードを `@jsquash/jpeg`（MozJPEG の WASM）へ替えた（`electron/utils/decodeOriginalImage.ts`）。
同じ機械・別プロセス・1 回ずつの実測（他の仕事で混んだ機械なので、絶対値ではなく比で読む）:

| 原本（実物の地図のスキャンを敷き詰めた JPEG） | デコード 前 → 後 | 最大常駐 前 → 後 |
|---|---|---|
| 12 MP | 5.3 秒 → 0.7 秒（7.5 倍） | 0.59 GB → 0.18 GB |
| 48 MP | 20.7 秒 → 3.4 秒（6.1 倍） | 2.0 GB → 0.48 GB |
| 48 MP（プログレッシブ） | 19.7 秒 → 2.7 秒（7.2 倍） | 2.0 GB → 0.75 GB |
| 110 MP | 50.8 秒 → 4.7 秒（10.8 倍） | 4.6 GB → 0.98 GB |
| 240 MP | 300.6 秒 → 14.3 秒（21 倍） | 9.7 GB → 2.0 GB |
| 470 MP | （前は測っていない） → 52.5 秒 | → 3.9 GB |

取り込み全体（デコード＋タイル切り出し）では、48 MP で 175.8 秒 → 160.6 秒（9% 減）、
12 MP では差が測定の揺れに埋もれた。**いまの取り込み時間の大半はタイル切り出し**
（タイルごとの縮小と JPEG の書き出し。どちらも純 JavaScript）である。

**残る余地**（今回は扱っていない）:

- タイル切り出しの縮小と書き出しを速くする。出力のタイルの画素が変わるので、画質の確認が要る
- 取り込み前の判定（`decodeSafety`・`jpegDecodeBudget`）は jpeg-js の記憶域の見積もりのままである。
  速い経路は記憶域が約 1/4〜1/5 で済むので、見積もりを経路ごとに分ければ、いま機械の上限で止めている
  大きさの JPEG を通せる。ただし速い経路が使えない JPEG（警告が出る・復号結果が約 5.3 億画素を超える）は
  jpeg-js へ落ちるので、その場合の扱いを決める必要がある
- PNG・TIFF は従来のまま（48 MP の PNG で 16.4 秒・TIFF で 6.1 秒）。`@jsquash/png` は最大 1.3 倍に留まった

## 7. basemap_icons_512 の読み出し実装（Google のプリセットの作業ではスコープ外）

**現状**: Google のプリセットの作業で `public/basemap_icons_512/{google_roadmap,google_satellite,google_hybrid,
google_terrain,mapbox,maplibre}.png` を新規配置したが、これを読み出す詳細プレビュー UI は
どこにも実装されていない。google/mapbox/maplibre は `builtin_base_maps.json` に登場せず
`thumbnail512` フィールド自体を持たないため、`resolveBaseMapListImage`
（`resourceImageResolver.ts:140`）にも512px分岐が無い。約2.6MBの参照されないアセットが
配置されるのみで、活用されるまで孤児化する。

**スコープの実際の大きさ（2026-08-06 実装レビューで判明）**: 上記6ファイルは氷山の一角で、
`public/basemap_icons_512/` ディレクトリ全体は **335ファイル・約117MB**（`du -sh` 実測）。
`electron/builtin_base_maps.json` の各エントリが持つ `thumbnail512` フィールド自体
（329件、`grep -c` 実測）は `src/`・`electron/` の `.ts`/`.vue` を全数 grep しても読み手が
一件も存在しない（`thumbnail512` という同名の別機能＝`MapEdit.vue`/`AppExportService.ts` の
登録地図512pxサムネイルとは無関係）。`pnpm build` の `dist/basemap_icons_512/` にもこの
117MBがそのまま同梱される。

**追加提案（人間指摘・2026-08-06）**: 512px を活かす UI の設計と併せて、画像圧縮
（PNG最適化・WebP化・遅延ロード等）を検討する。117MBは配布物サイズに直接効くため、
UI設計より前に「そもそも335ファイル全部を512pxで持つ必要があるか」を再検討する価値がある。

**提案**: 一覧行ホバー時またはクリック時の拡大プレビュー等、512px を活かす UI を後続タスクで
設計する。あわせて画像圧縮・配布サイズ削減の要否も同タスクで検討する。

## 8. smoke に残る `@duckdb` の esbuild external 指定（進捗の報告の整理で解消済み）

**解消済み（2026-09-10）。**

**旧状態**: `scripts/` 配下の **64ファイル**（`grep -rl "@duckdb" scripts/ | grep -v packaging-smoke | wc -l`
実測。依存不在 assertion を持つ `packaging-smoke.mjs` を除く）が esbuild の `external` に
`'@duckdb/node-api'` / `'@duckdb/node-bindings'` / `/^@duckdb\/node-bindings-.*/` の3要素を
列挙していた。DuckDB の撤去で依存そのものが無くなったため、これらは**不活性な no-op** だった
（存在しないモジュール名を external に挙げても esbuild は何もしない）。

**対処**: issue #94 で scripts/ 配下 64ファイルから当該3要素のみを機械置換で除去した。
`vite.config.ts:28` の同一3要素は、同配列が `pwa-asset-generator` external（#99）と共有されており、
依存の是正の作業で同時に除去するのが最も安いため、ここでは触らずその作業へ申し送った。

## 9. merc の実行時タイル URL 導出が2実装で並立している（メルカトルの実行時 URL の作業ではスコープ外）

**現状**: merc ベースマップの実行時タイル URL（`{saveFolder}/merc/{uid}/{z}/{x}/{y}.png`）を
組み立てる実装が **2箇所**ある。

| # | 実装 | 宛先 | percent-encoding |
|---|---|---|---|
| a | `electron/utils/mercBaseMapTileUrl.ts` の `deriveMercBaseMapTileUrl`（メルカトルの実行時 URL の作業で新設） | IPC の item レベル `url_` → `MapEdit.vue` / `PoiEditMap.vue` の `mapSourceFactory` | **あり**（`file-url` を通す） |
| b | `src/components/basemap/BaseMapEdit.vue:1031-1039` の `overlayTms` | `EnvelopeEditorModal.vue:131` の `new XYZ({ url: props.overlayTms.url })`（`mapSourceFactory` を経ない）と `BaseMapEdit.vue:1194` の `window.appAssets.generateTmsThumbnail(...)` | **なし**（`` `file://${dataFolderPath.value}/merc/${document.value.uid}/{z}/{x}/{y}.png` `` の文字列連結） |

宛先レイアウトは a と b で**完全に同一**である。差分は percent-encoding の有無のみで、
b は保存フォルダのパスに空白や非 ASCII を含む環境で a と別の URL を作る
（URL の導出の統一で地図側から排したのと同型の劣化。**実害は未検証・未報告**）。

**なぜメルカトルの実行時 URL の作業で統合しなかったか**: a の純関数は `node:path` と `file-url` に依存し、
renderer バンドルへは載せられない。∴ 統合するには次のいずれかが要る。

- (i) 新規 IPC チャネルを設けて renderer から a を呼べるようにする
- (ii) `BaseMapEdit` が自分の item を IPC カタログ（`basemaps:list` の `url_`）から引いて使う
- (iii) 純関数を renderer 互換へ書き直し、main / renderer の双方から import する

いずれも FOSS4G 会期直前に新しい面を足す変更であり、その作業の症状（GCP 編集画面での merc 無表示）
とは**別経路**で症状の解消には不要である。またその作業で新設する側は `file-url` を通すため、
本タスクによって既存の状態が悪化することはない（並立が残るだけである）。

**提案**: 会期後に (i)〜(iii) のいずれかで統合し、あわせて b の percent-encoding 未適用を解消する。
恒久指示「同一扱いの処理は共通実装へ寄せる」に対する**放棄ではなく延期**である
（人間ゲート G-7）。

## 10. 同梱リソースの解決が outDir 名 `dist` に偶然依存している（メルカトルの実行時 URL の作業ではスコープ外）

**現状**: `electron/utils/resourceAssets.ts:8` は
`appRoot = process.env.APP_ROOT || path.resolve(__dirname, '..', '..')` とし、
`:10-15` の `resourceRoots` を `[appRoot/public, appRoot/dist, __dirname/../public, __dirname/../dist]`
の順で探す。smoke が vite の ssr build で作ったバンドルから読む場合、`APP_ROOT` は未設定であり
`__dirname` は **outDir** を指す。∴ `resourceRoots[3]`（`__dirname/../dist`）が命中するのは
**outDir の名前が literally `dist` のときだけ**である。

vite の ssr build は outDir 名にかかわらず `publicDir` を複製する（outDir を `dist` と `dist-ipc` の
2通りで空ビルドし、いずれにも `basemap_icons/` が複製されることを実測）。
∴ 依存しているのは**複製の有無ではなく outDir の名前**である。

**現に乗っている既存 smoke**: 少なくとも `scripts/search-thumbnails-smoke.mjs:27` が
outDir を `workDir/'dist'` にしており、この偶然に乗って `thumbnailUrl` の解決が成立している。
outDir 名を変えた瞬間に解決が `null` へ落ちて赤くなる。

**メルカトルの実行時 URL の smoke がどう回避したか**: 同 smoke は harness を2種類同居させる都合で outDir が
2つある（`dist-ipc` / `dist-lib`）∴ 名前の偶然に乗れない。そこで `APP_ROOT` を明示的に設定している。
実際に当該行をコメントアウトすると S8 が
「thumbnailUrl の添付が維持されること: null」で赤くなることを実測済みである。

**なぜメルカトルの実行時 URL の作業で直さなかったか**: 既存 smoke は現に緑であり、本タスクの責務外である。
会期直前に無関係な面（56本規模の smoke 群の harness）を増やさない判断を採った。

**提案**: 会期後に (a) `resourceAssets.ts` の探索を outDir 名に依存しない形へ改める、または
(b) 既存 smoke 群が `APP_ROOT` を明示するよう揃える、のいずれかで偶然依存を解消する。
放置しても現状は壊れないが、outDir 名の変更という**無関係な変更**が遠くの smoke を赤くする。

## 11. PWA 画像生成の旧依存（pwa-asset-generator 系）を 12 月に撤去する

**現状**: #174 で PWA の画像（アイコン 8・スプラッシュ 46）は **Electron 自身の Chromium**
（`electron/utils/pwaChromiumRenderer.ts` の非表示 offscreen ウィンドウ）で描くようになった。
`pwa-asset-generator`（および `puppeteer-core`・`chrome-launcher`）は **コードからは呼ばない** が、
`package.json` には残っている。理由は、lockfile・`vite.config.ts:27` の external・
`scripts/` 24 本の smoke の `external` 配列・`ci/pnpm-workspace.ci.yaml` の override 注記が連動し、
RC（11 月）の回帰面を増やさないためである。

**12 月の作業**: `pwa-asset-generator` を `dependencies` から外し、上記の連動箇所を掃除する。
`pwa-asset-generator` の純関数に依存しているのは **smoke だけ**（`scripts/pwa-assets-smoke.mjs`
が基準ファイルとライブラリ生出力を突き合わせるブロックと、の端末寸法表の同一性検査）。撤去時に
その 2 ブロックを消せば、基準ファイル `scripts/fixtures/pwa-baseline.json` は
そのまま期待値として使える。端末寸法表の再生成器 `scripts/generate-pwa-splash-devices.mjs` も同時に撤去する。

**速度（実測 2026-10-21・この開発機）**: 54 枚で 512px 元画像 4.2 秒 / 4000px 写真 4.7 秒
（従来の Chrome 経路は約 4 秒 / 約 16 秒）。2560px 級の写真で旧経路の 16 秒が効いていたので、
その面は改善した。512px の小さい元画像では同程度で、`capturePage` の往復が支配的である。
さらに縮めたければ 1 ウィンドウ内で複数サイズを同時に描いて 1 回で撮る（タイル状に並べる）等が考えられるが、
本 RC では行わない。

## 12. 「存在範囲から生成」（generateIcon）も置換と同じ保存ゲートと undo に載せる（サムネイル置換の作業ではスコープ外）

**現状**: サムネイル**置換**は他の編集と同じ下書き編集（保存でだけ `tmbs/` へ書き出し、undo /
redo で戻る）になったが、同じカードの「**存在範囲から生成**」（`generateIcon`）は従来どおり
**即時にファイルへ書き**、undo できない（`rebaseThumbnailPointer` が履歴の全段へ指し先を焼き、
確定待ちの置換があれば生成結果で上書きした扱いにして落とす）。生成は issue の対象
（`useThumbnailReplace.ts` の置換）の外にあるため、この作業では触れていない。

**提案**: `generateTmsThumbnail` を描画（data URL 返し）と保存時の確定に分け、置換と同じ
`ThumbnailEditPair` 経路へ載せる。そうすれば 1 カード内の意味論が揃い、
`rebaseThumbnailPointer`（undo 対象外の全段焼き）を撤去できる。

## 13. 対応点をキーボードだけで足す・消す入口

**現状**: 地図上で対応点を追加するには右クリックの「マーカー追加」が要る
（`src/views/MapEdit.vue` の `addNewMarker`）。削除も地図上の点を選ぶ操作から始まる。
このため、キーボードだけで両地図の位置を指定して対応点を追加し、対象を選んで削除できる
操作がなく、キーボード操作の受け入れ確認では例外として扱っている。今回のプラグインの
パネルの受け入れからはこの経路を外し、未登録版の見た目と Tab 順を変えないため、入口の
新設は将来課題に分けた。

**提案**: パネルの登録の有無にかかわらず使える、キーボードだけの追加・削除の操作を作る。
狭い画面（パネルの枠で操作帯が縮まっている間も含む）での焦点の移り方と Tab 順を検証し、
キーボード操作だけで追加と削除を完結できるようにする。未登録時の見た目と動きを変えない
事を条件に、対応点の行（副機能「地図レイヤ編集」の操作帯）に足すか、地図の道具に足すかは
作る時に決める。
