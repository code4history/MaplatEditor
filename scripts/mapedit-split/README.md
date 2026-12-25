# mapedit-split

`src/views/MapEdit.vue` から、仕事ごとのまとまり（役）を `src/views/mapedit/` へ「行のまま」切り出すときに使う道具。どれも作業場所を変えない（`git show` で読む）。

## 束

ソースの文字列を読む smoke は、`scripts/lib/mapedit-bundle.mjs` の `readMapEditBundle()` で、MapEdit.vue と `src/views/mapedit/` の全ファイルをつないだ文字列（束）を読む。`src/views/mapedit/` が空の間、束の `text` は MapEdit.vue と 1 バイトも違わない。

- `text`: MapEdit.vue（先頭）と `mapedit/` の全ファイル（`.vue`・`.ts`。道の辞書順）をつないだ文字列
- `template`: 各 `.vue` の `<template>` の塊だけをつないだ文字列
- `script`: 各 `.vue` の `<script>` の中身と `.ts` だけをつないだ文字列
- `readViewSource(相対の道)`: `readFileSync` の代わり。`src/views/MapEdit.vue` を頼まれたら束の `text` を返す

## 見張り

`pnpm smoke:mapedit-split-guard` が、画面の外から見える物が変わらないことを確かめる。

- 試験用の口（`window.testDebug`）の鍵の集合
- template の `data-testid`（出現の数つき）
- MapEdit.vue の行数の上限（役を切り出すたびに下げる）
- 履歴の入口の数（`documentEdited`・`commitHistorySnapshot`・履歴の抑止の区間）

鍵・`data-testid`・入口を意図して変えるときは、同じ変更で表も直す。

## 移した行の確かめ

```sh
node scripts/mapedit-split/check-moved-lines.mjs --base <動かす前の commit> --to src/views/mapedit/useXxx.ts [--list]
```

MapEdit.vue から消えた行が、新しいファイルに同じ順で現れることを、字下げと空行を除いて確かめる。import の行は道が変わるので比べず、糊として数える。糊（MapEdit.vue に足した行と、新しいファイルに足した行の計）は 60 行まで。

## 役の割り当てと解析

- `roles.MapEdit.json`: MapEdit.vue の最上位の宣言を、宣言の開始行の範囲で役に割り当てる。行の範囲は切り出す前の版のもの。切り出したら引き直す
- `analyze-sfc.mjs`: 最上位の宣言・宣言どうしの依存・template からの参照を出す
- `role-stats.mjs`: 役ごとの行数・宣言の数・役をまたぐ依存（`--matrix`・`--detail <役>`）
- `role-lines.mjs`: 役ごとの「動かす行数」と塊の数
- `cross-writes.mjs`: 役の外から書かれる状態
- `watch-order.mjs`: 監視と寿命のフックの登録の順（塊をまとめると順が入れ替わる組）
- `template-deps.mjs`: template の塊が使う script の名前
- `who-uses.mjs`: 名前を使っている宣言

```sh
node scripts/mapedit-split/analyze-sfc.mjs --repo . --ref HEAD --file src/views/MapEdit.vue --out <出力先>
node scripts/mapedit-split/role-stats.mjs <出力先>/MapEdit.analysis.json scripts/mapedit-split/roles.MapEdit.json --detail meta
```
