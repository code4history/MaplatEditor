# POI のピンの動き（iconAnimation）の編集

POI 1 件と POI ソース（レイヤ）に、鍵 `iconAnimation` を 1 つ書けます。値の読み方・上限・動き・フレームの切り出しは
`@maplat/core/common` の定義が正本で、Editor はそれを読むだけです（`normalizeIconAnimation`・`iconAnimationPose`・
`iconSpriteFits`・`iconSpriteRect`・`IconAnimationClock`・`ICON_ANIMATION`）。この文書は欄の振る舞いを定めます。

English summary: a pin-animation field edits `iconAnimation` for one POI and for a POI source (layer). The value format and the
motion are defined by `@maplat/core/common`; the editor reuses it.

## 欄

| 場所 | 部品 | 選択肢 |
|---|---|---|
| POI 1 件（`icon`・`selectedIcon` の下） | `IconAnimationField`（`mode="feature"`） | レイヤの設定に従う（いまは〇〇）・動かさない・脈打つ・輪が広がる・跳ねる・フレーム送りの画像 |
| POI ソースのレイヤ メタデータ | 同じ部品（`mode="layer"`） | 動かさない・脈打つ・輪が広がる・跳ねる・フレーム送りの画像（「従う」は出さない） |

- 選択肢には、それぞれ小さな動く見本が付く。見本の動きは Core の `iconAnimationPose` を、時計は `IconAnimationClock` を使う。
  「動きを減らす」設定（`prefers-reduced-motion: reduce`）のときは、止まった姿を出す。
- 詳しい欄は、その種類を選んだときだけ出る: いつ動かすか（いつも／選んだときだけ）・輪の色（`ripple`）・
  フレームの幅／高さ／数／1 行の数／速さ（`sprite`）。
- レイヤの欄は、最初は閉じて、いまの値を 1 行で見せる（地図の高さを取りすぎないため）。

## 書く値

- 既定のままなら最も短い形で書く（`"pulse"`・`{ type: "ripple", color: "#c0392b" }`）。`when` が `"always"` のときは書かない。
  輪の色が既定色と同じなら書かない。`columns` が `frames` と同じなら書かない。
- POI の欄で「レイヤの設定に従う」を選ぶと、鍵ごと消す。「動かさない」は `false`（レイヤの動きを打ち消す値）。
- レイヤの欄で「動かさない」を選ぶと、鍵ごと消す（`false` と同じ意味）。
- 1 回の選択・入力の確定が、1 つの変更（元に戻す 1 回で 1 つ戻る）。

## 編集できない値

知らない `type`・余計なキー・範囲外の数・`when` の誤りなど、欄が書き戻せない値は「このエディタで編集できない値」として
JSON のまま出す。触らなければ、そのまま保存する。上の種類を選ぶと置き換わる。

## フレーム送り（`sprite`）

- フレーム送りを選べるのは、動かす画像（POI の `icon`。無ければレイヤの `icon`）があり、大きさが分かるときだけ。無いときは理由を書く。
- 初めて選んだときは、画像の大きさからフレームの数・並べ方・大きさの初めの値を出す（横 1 列・縦 1 列の帯なら数も割り出す）。
  フレームの数・1 行の数を変えると、幅・高さを自分で直していなければ画像から割り直す。
- 画像の大きさが並べ方と合わないとき（`iconSpriteFits` が偽）は、その欄に「画像は W × H px だが、C 列 × R 行には … px が要る」と、
  合うフレームの大きさ（割り切れるとき）を出す。値は書き、Core は合わない画像を 1 枚の画像として描く。
- 編集画面の地図と、`icon` 欄のサムネは、合うときだけ 1 つ目のフレームを出す（画像の全体を 1 本のピンとして出さない）。

## 書き出し

| 出し先 | 振る舞い |
|---|---|
| 保存・GeoJSON・パッケージ・アプリ／地図の書き出し・プレビュー | 値はそのまま届く（POI は `properties.iconAnimation`、レイヤは FC のレイヤ メタデータ） |
| 地図・アプリの参照要素の上書き | `{ poiUid, iconAnimation }` の `iconAnimation` が、解決後の FC にも、外部ファイル化したときの参照側（`{ layer, iconAnimation }`）にも届く（`false` も値）。上書きの欄は無く、手で書いた値を保つ |
| CSV | 表に入らないので、書き出しの「落ちる項目」に数える（POI の `iconAnimation` の件数） |
| KML | 取り込みだけ（書き出しは無い） |

## 画面の表記

日本語の画面では、用語集の `canvas`（IIIF の「コマ」）と区別するため、フレーム送りの「フレーム」を使う
（「コマ」は用語集で IIIF の canvas に割り当てているため、locale へは書かない）。
