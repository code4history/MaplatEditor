# 試験の道具

## 方角と縮尺を比べる（`tests/e2e/helpers/bearingScale.ts`）

地図の方角（北がどちらを向くか）と縮尺（1 px あたりの地上距離）を、e2e から取り出して期待値と比べる道具。
使い方の見本は `tests/e2e/mapedit-bearing-scale.spec.ts`。

### 言葉

- **方角** = 地理の向き − 紙の向き（度）。紙の上が真北なら 0、東を向くなら +90。紙の向きは紙の上を 0 として時計回り、地理の向きは北を 0 として時計回り。
- **縮尺**は 2 つ。紙の 1 px あたりの地上距離（`groundPerPaperPx`、メートル）と、画面の 1 px あたりの地上距離（`mercGroundPerScreenPx`、メートル）。Web メルカトルの長さは cos(緯度) を掛けて地上の長さにしてある。
- **画面の上の方位**（`mercScreenUpBearingDeg`）= 地理の面の画面の上が、北から時計回りに何度の向きか。方角と同じ向きの量で、OpenLayers の view の回転と符号が逆。

### 取り出す口

| 関数 | 取り出すもの |
| --- | --- |
| `measurePaperToGeo(page, 紙の点 A, 紙の点 B)` | 2 点を主図の三角網（`testDebug.tinObjects[0]`）に通した方角（`rotationDeg`）と紙 1 px の地上距離（`groundPerPaperPx`）。変換が一様でない地図では 2 点間の平均。世界ファイルの層は未対応 |
| `readDisplay(page)` | いま画面に出ている地理の面・紙の面の、画面の上の方位、画面 1 px の地上距離、紙の面の画面 1 px あたりの紙の px 数 |

画面から読む口は `window.testDebug`（e2e のときだけ置かれる口。製品では出ない）の `mercMapInfo`・`illstMapInfo`・`tinObjects` だけで、本体のコードには何も足していない。

### 比べる

誤差は引数で渡す。角度は度、縮尺は比（0.01 = 1 %）。

```ts
import { assertAngle, assertScale, groundPerMercUnit, measurePaperToGeo } from './helpers/bearingScale';

const m = await measurePaperToGeo(page, [200, 200], [200, 100]); // 紙の上へ向かう 2 点
assertAngle('紙の上', m.rotationDeg, 30, 0.05);                  // 方角 30° ±0.05°
assertScale('紙の上', m.groundPerPaperPx, 30 * groundPerMercUnit(mercY), 0.001); // ±0.1 %
```

`assertAngle` / `assertScale` は許しの外なら、実測・期待・許しを書いた Error を投げる。真偽だけ欲しいときは `angleWithin` / `scaleWithin`。
純粋な計算（`paperBearingDeg`・`mercBearingDeg`・`rotationAndScale` ほか）は画面を使わないので、単体の試験でも使える（`pnpm run` を使わず `node scripts/bearing-scale-smoke.mjs`）。

### 気をつけること

- 視点の変換モードは `constant` / `grid`（地図 JSON の `viewpointMode`）。TIN の `strictMode`（strict / loose）とは別。ホーム位置へ移す `testDebug.showHomePosition()` の表示は、モードで変わる。
- 地図を開き直すと `testDebug` が前の地図のまま残る瞬間がある。1 つの試験で開く地図は 1 つにして、起動し直す。
- 見本の地図は架空の対応点（紙を北から 30° 回して置いた、縮尺が一様な地図）。実データを使わない。
