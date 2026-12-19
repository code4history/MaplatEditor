# 用語集の語を入れるときに、後の locale の PR で足す・直す訳

> **注意: この一覧の訳は、まだ人間が確認していません（未レビュー）。** 言語ごとの翻訳者の提案を、用語集（`editor-glossary.json`）の代表語に合わせてそろえたものです。日本語と英語は、設計書（`2026-11-25-jan27-crs-global-model-design.md` の 2.y）の決定をそのまま書いています。ここに載っていることは、訳文の承認を意味しません。

正本（`docs/i18n/editor-glossary.json`）と locale は同じ PR で変えられません（AGENTS.md の「UI Wording & Glossary」）。
そのため、この PR（正本だけ）では locale を変えず、画面の文言の新しい訳をここに残します。次の locale の PR で入れてください。

## 1. 取り下げ: `mapedit.context_marker_on_line` は折れ点の操作ではなかった（2026-12-11）

以前はこの節に「`mapedit.context_marker_on_line`（対応線上にマーカー追加）を、折れ点（bend point）の語に直す」訳を載せていました。
しかしこの右クリックの項目は、対応線の上の点に **GCP を足して対応線を 2 本に分ける** 操作です（`src/views/MapEdit.vue` の `addMarkerOnEdge`、
e2e の `tests/e2e/edge-split.spec.ts`「GCP 追加・edge 二分割」）。折れ点は、対応線をドラッグして打ちます（対応線の `Modify` と `edgeModifyEnd`）。
折れ点の語に直すと、GCP を足す操作を折れ点と言い間違えることになるので、訳は取り下げました。

- `bend-point` の根拠キーは、地図の凡例の `mapedit.legend_bend_point`（先行登録）へ付け替え、`context_marker_on_line` の `pendingKeys` と `pendingTexts` を消しました。
- 「マーカー」が GCP の印と紛れる問題は残っています。直すなら「対応線上に GCP を追加」のような GCP の語で、別の PR で決めます。

## 2. 先行登録した新しいキー（画面にまだ出ない概念）

次の概念は、画面にまだ出ないため、根拠キーを `pendingKeys` に先行登録しました。画面を作る PR は、このキー名で 11 言語すべてに足してください
（キー名を変えるときは、先に正本だけの PR で `rootKey` と `pendingKeys` を直します）。各言語の代表語は `editor-glossary.md` の表のとおりです。

画面に出す持ち主は、J6 設計書（`2026-11-26-jan27-j6-editor-crs-estimation-task-design.md`）の §4.7 で決めました。

| 概念 | 根拠キー（先行登録） | 日本語の代表語 | 英語の代表語 | 画面に出す持ち主 |
|---|---|---|---|---|
| transform-setup-legacy | `mapedit.crs_setup_legacy` | 従来型 | legacy | J6-T5a |
| proportional-point | `mapedit.tin_proportional_point` | 内分点 | proportional point | MaplatEditor#321 |
| supplement-point | `mapedit.tin_supplement_point` | 補完点 | supplement point | MaplatEditor#321 |
| extrapolation-quadrilateral | `mapedit.tin_extrapolation_quadrilateral` | 外挿四辺形 | extrapolation quadrilateral | MaplatEditor#321 |
| auxiliary-vertex | `mapedit.tin_auxiliary_vertex` | 補助頂点 | auxiliary vertex | MaplatEditor#321 |

このほか、変換の形（`transform-setup-a`・`-b`・`-c`）の根拠キー `mapedit.crs_setup_a`・`_b`・`_c` の文言は、記号の付かない代表語
（CRS／三角網＋大域外挿／三角網＋扇形外挿。英語は CRS only／TIN + global extrapolation／TIN + fan extrapolation）にします。画面には A〜C の記号を出しません。

## 3. 根拠キーを付け替えた概念

変換の形の画面の文言から world file・大域モデルの語が消えるため、次の 2 概念の根拠キーを、その語が出るはずのキーへ付け替えました（どちらも先行登録のまま）。
画面を作る PR は、この 2 キーの文言に、それぞれの概念の語を入れてください。

| 概念 | 付け替え前 | 付け替え後（先行登録） | 文言に入れる語 |
|---|---|---|---|
| world-file | `mapedit.crs_setup_a` | `mapedit.crs_gcp_edited_after_adopt` | ワールドファイル／world file など（`editor-glossary.md` の表） |
| global-model | `mapedit.crs_setup_b` | `mapedit.crs_setup_fallback_notice` | 大域モデル／global model など（`editor-glossary.md` の表） |
