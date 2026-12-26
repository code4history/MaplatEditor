# Maplat Editor のホストのためのプラグインの操作・選び元・パネル

[English](plugin-registry.md)

このページは、Maplat Editor の画面を自分の製品に載せるホストの作り手のためのものです。
**操作**（地図の編集のヘッダーのボタンと、アセットの一覧の行のメニューの項目）・
**選び元**（アセットを選ぶ画面・IIIF から取り込む画面・地図画像をインポートの画面に出す選び元）・
**パネル**（地図の編集画面に別オリジンの iframe で描く独自のパネル）を、
ホストが自分のプラグインとして足すための口を説明します。v1 のプラグイン（操作と選び元）は、
ホストが信じたコードを実行時に登録するもので、画面と同じ所で動き、既存の v1 プラグインはそのまま動きます。
v2 のパネルは、ホストが管理する専用の配信元から、sandbox 付きの iframe 内に本文を読み込んで動かします。

製品でパネルの配信を使うのは SaaS の内蔵ホストだけで、デスクトップ版にはプラグインの配信機能がありません。
プラグインを登録しないときは何も出ず、画面の見た目も動きも変わりません。

正確な型は `src/plugins/contract.ts` に在ります。ここから写さず、そのファイルを見てください。

## 入口

登録の表は `window.maplatEditor.plugins` に在ります。ホストは `installEditorPluginRegistry(options?)` を、
画面（`window` の在る所）の起動で、最初の登録より前に、同期で呼んで置きます。パネルを提供するホストは、
最初の成功した呼出しで `{ panels: PanelHost }` を渡します（その窓では一度固定されます）。
既に設置済みのあとで引数なし、または同じ `PanelHost` オブジェクトを渡して呼ぶと、同じ表が返ります。
別の `PanelHost` に差し替えようとすると例外を投げます。`window` の無い所で呼ぶと `ReferenceError` が出ます。
`window.maplatEditor.plugins` にほかのコードが置いた値が既に在る時と、`window.maplatEditor` が
表を持てない値の時は、上書きせずに例外を投げます（このときパネル配信の設定も残りません）。
入口を置かないホストでは、画面は表が空の時と同じに動きます（何も出ず、何も呼ばれない）。
入口を置く関数は `src/plugins/install.ts` から読みます。Editor 自身の起動（`src/main.ts`）では
最初に引数なしで呼ばれているため、デスクトップ版にはパネルの配信機能がありません。

## 4 つの関数

表は `register`・`subscribe`・`list`・`setEntitlementVerifier` の 4 つの関数を出します。

- `register(manifest, impl)` はプラグインを 1 つ登録し、その登録を外す関数を返します。
- `subscribe(listener)` は、知らせを受ける関数を外す関数を返します。同じ同期の処理の中の変化は、
  知らせ 1 回にまとまります。
- `list()` は項目の一覧を返します（次の節）。
- `setEntitlementVerifier(verifier)` は権利の検証器を置きます（後の節）。

この 4 つのほかに、表は `host` を持ちます。実行中のプラグインがホストへ知らせるための口で、今は
`window.maplatEditor.plugins.host.reportProgress(invocationId, progress)` の 1 つです（「操作」の節）。

## 登録の時の検査と状態

登録のときに、manifest を検査します。形（JSON Schema の部分集合）・manifest の版・`kind`・
`license` の文・ホストの版（`requires.host`）と、宣言した操作・選び元ごとに実装の関数が在ることです
（パネルだけのプラグインは `impl` に `{}` を渡せます）。
id は同時に 1 つの登録しか持てません。同じ id の 2 つ目の登録は、最初の物が外れるまで止まったままです。
ホストの知らない置き場の宣言は、拒まずに読み飛ばします。`entry` も `contributes` も無い宣言は拒みます。

`contributes.editor` のパネル宣言は `panelVersion` で読み方を切り替えます。

- `panelVersion` が省かれている時は `panels` を読みません（v1 と同じ扱い）。
- `panelVersion` が `1` 以外の正の整数である時は、`panels` を読み飛ばし、manifest 自体は拒みません
  （`list()` には残り、パネル非対応として扱われます）。
- `panelVersion` が `1` の時は、`panels` が空でない `EditorPanelDeclaration` の配列であることを検査します
  （`panels` 内で重複しない `id`、`title`、`place`、`/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/` に合い
  `maplat-app`・`maplat-ui`・`annotation-xml`・`color-profile`・`font-face`・`font-face-src`・
  `font-face-uri`・`font-face-format`・`font-face-name`・`missing-glyph` などの予約名でない `element`、
  省略可能な `context` は `"none"` または `"point-count"`）。検証を通った空でない `panels` は宣言に数えます。
- `panelVersion` が正の整数でない時、または `panelVersion` が `1` で `panels` が不正な時は
  `invalid-manifest` で拒みます。

`kind` は `"editor"` でなければ拒みます。ホストの版は、`requires.host["maplat-editor"]`（semver の範囲）と
照らします。`requires.host` に `maplat-editor` の鍵が無ければ、条件なしです。ホストの版の先行版の印は
外して照らすので、`1.2.0` に向けて書いたプラグインは、`1.2.0-rc.1` のホストでも通ります。

`list()` は、登録ごとに `key`（表が付ける符号。同じ id を登録し直すと変わります）・`id`・`manifest`・
`state` を返し、止まっている物には `block` に理由の符号を（検証器が不許可にした時はその答えも）付けます。

| `state` | 意味 |
|---|---|
| `checking` | 権利を宣言した登録が検証器の答えを待っていて、使えるかどうかがまだ決まっていない間（登録した直後・検証器が無かった所に検証器が置かれた直後・同じ id の先の登録が外れて、止まっていたこの登録が繰り上がった直後）。登録の検査そのものは同期で、この状態を経ません。決まった後の確かめ直しの間は、前の状態のままです |
| `active` | 使える |
| `blocked` | 使えない。`block.code` に理由 |

理由の符号は、検査に通らない manifest・満たされないホストの版・id の重なり・検証器が不許可にした権利・
権利の宣言に対し検証器が無い、の 5 つです。

## 答えは JSON の値だけ

プラグインの関数（`canRun`・`run`・`list`・`pick`）の答えは、JSON の値だけで作ります。素のオブジェクト・
配列・文字列・有限の数・真偽値・`null` で、入れ子は 16 段までです。ホストは答えを写してから使い、
ほかの物が 1 つでも在ると、**その答えの全部**を捨てます。値が `undefined` の欄・`Date`・`Map`・
クラスのインスタンス・記号のキーを持つオブジェクト・`NaN`・`Infinity` です。配列は要素だけを写し、
配列そのものに足した欄は写しに入りません。捨てた答えは、失敗した呼び出しと同じに
扱います。`run` は済んでいても失敗と出て読み直しをせず、`list` は一覧を出さず、`canRun` はその回の
全部の対象で操作を出しません。無い欄は、`undefined` を入れずに、欄ごと省いてください。

## 操作

操作は、置き場を 1 つ以上宣言します。`mapEdit.header`（地図の編集のヘッダーのボタン）・
`assetList.row`（アセットの一覧の行のメニューの項目）・`mapList.row`（地図の一覧の行のメニューの項目）・
`appList.header`（アプリの一覧の上のツールバーの、新規作成の隣のボタン）です。
`targets` は `{ kind, uid }` で、`kind` は `mapEdit.header` と `mapList.row` では `"map"`、`assetList.row` では
`"asset"`、`appList.header` では `"appList"` です。`uid` はそのヘッダー・行の地図またはアセットの id です。
`appList.header` の targets は、`canRun` にも `run` にも、いつも決まった 1 件
`[{ kind: "appList", uid: "appList" }]` で、アプリの件数・検索・範囲の絞り込みに依りません。
一覧が 0 件でも、読み込みに失敗していても、ボタンは同じ所に出ます。アプリの一覧そのものに下書きは無いので、
保存していない変更を理由に押せなくなることはありません。地図の一覧では、下書き（保存していない変更）の
ある行は、アセットの一覧と同じく、出しても押せません。その置き場に登録が無いときは、ホストは何も足しません。
ホストは次の順で動かします。

1. **聞く。** 画面に出ている対象をまとめて 1 回 `canRun(targets)` に聞き、答えで操作の見え方を決めます。
   対象の uid ごとの答えは 3 通りです。`true`（実行できる）・`false`（出さない）・
   `{ disabled: <文> }`（出すが押せなく、その理由を出す）。`canRun` の聞き方は 30 秒で諦めます。
   失敗・時間切れ・形の違う答えは、その回の全部の対象で操作を出しません。
2. **確かめる。** 宣言に `confirm` が在れば、実行の前にその `message` を出します
   （`destructive: true` は警告の形にします）。`confirm` が無ければ何も聞きません。
   確かめの間に登録し直しが在った時、ホストは対象 1 件で `canRun` を聞き直します。
   その答えが、より新しい聞き方に置き換わった時は、操作は実行されません（利用者が押し直します）。
3. **実行する。** 実行の番号・対象・言語を渡して `run` を呼びます。`requireClean` が `false` でない時
   （既定）は、保存していない変更がある対象には、出しますが押せず、先に保存するよう理由を出します。
   確定して着地を待っているタイルの URL が在る間も、同じ扱いです。
   `requireClean: false` は、実行後に読み直さない操作だけが使えます。`{ ok: true }` だけが成功で、
   ほかの答えは失敗として出します。実行の直前に、出ている答えをもう一度読み、対象が表示から外れて
   答えが無くなっていれば、実行しません。
4. **進み具合。** 実行の間、プラグインが
   `window.maplatEditor.plugins.host.reportProgress(invocationId, { message, percent })` を呼ぶと、
   ホストはその `message` を出します（`percent` は省けます）。知らない番号・終わった実行の番号での
   呼び出しは、黙って捨てます。進み具合も答えも 120 秒届かないままだと、進み具合の画面に**閉じる**が
   出ます。押すと結果は分からないまま終わり、後から届いた答えは捨てます。
5. **読み直す。** 成功した実行の後、`refreshAfter` が `"none"` でなければ、画面を 1 回読み直します
   （`refreshAfter` に書けるのは `"none"` だけです。省けば置き場が決めます）。失敗した実行の後は
   読み直しません。答えが届かない実行で**閉じる**を押した時も、同じ読み直しをします。
   アプリの一覧は、読み込み済みのアプリを、検索の語と範囲の絞り込みを残したまま読み直し、取り込まれた
   新しいアプリがすぐ見えるようにします。一覧は作成順でなく slug 順なので、新しいアプリが先頭に来るとは
   限りません。送り量は保ち、読み込み済みの範囲に新しいアプリがあれば、その最初の 1 件が見えるよう送ります。
   読み直しに失敗した時は、失敗として知らせます。
   地図の編集の画面は、**成功した実行の後に**読み直す時、次を見直します。
   - その地図に編集中の物が在れば、保存版を読み込まずに、編集中の状態を残します。編集中の物とは、
     保存していない変更（待つ間の「元に戻す」で生じた物も含む）・欄を出るまで確定しない欄に打っている字・
     置きかけの対応点や対応線・マーカーを掴んで動かしている最中・対応線や枠を変形している最中・
     進んでいる途中の保存や履歴の復帰です。
   - その時は、操作は済んだが表示を読み直していない事を知らせます。置きかけの点・線だけが残っている時は、
     知らせの 2 行目に、どのタブに何が残っているかと次の手を書きます。利用者が後で保存する時に、
     保存版が変わっていれば、どちらを残すかを尋ねます。その確かめは、どちらを選ぶと何が失われるかを
     書いた文で出します（そこで上書きを選ぶと、操作が保存版に書いた物は消えます）。
   - アセットの一覧の行の操作は、確かめと知らせに、そのアセットの題を出します（確かめの文
     `confirm.message` には、対象の名前を書かなくてよい）。読み直した後、一覧は送り量を戻し、
     押した行が見える範囲に無ければ見える所へ送ります。
   - 答えが届かない実行で**閉じる**を押した後も同じ見直しをしますが、出る知らせは、結果を確かめられなかった
     事だけです。

## 選び元

選び元は、置き場を 1 つだけ宣言します。`asset`（アセットを選ぶ画面）・`iiifImport`（IIIF から
取り込む画面）・`mapImage`（地図画像をインポートの画面）です。`list({ q?, cursor?, locale })` と
`pick(id, context)` を出します。

- `list` の聞き方は 30 秒で諦めます。聞き方が重なった時は、新しい方が勝ち、古い答えは捨てます。
  選び元を開くたびに、一覧と鍵を新しく作り直し、待っていた pick は終わります。閉じた後に届いた答えは
  捨てます。
- pick は 1 回だけです。待っている間に来た 2 つ目の pick は捨てます。
- `asset`・`iiifImport` の選び元の `pick` には、時間切れも「閉じる」もありません。プラグインが答えるか、
  選び元の画面を閉じるか開き直すか、選び元が外れるまで、待ったままです。プラグインは必ず答えるか、
  失敗を返してください。（`mapImage` は「地図画像の選び元の pick の答え」の節。）
- **一覧の答えの件数と大きさに、ホストは上限を掛けません。** プラグインが控えるようにしてください。
- 一覧の項目には `id`（空でない文字列）・`title`・`width`・`height`・`publishable` が要ります。
  項目の `title` は文字列 1 つだけで、言語ごとの組は渡せません（言語は `list` に渡る `locale` で
  選びます）。どれかの項目で欄が欠けたり型が違ったりすると、その回の答えは全部捨てられ、一覧は
  出ません。
- 題は短くしてください。500 字まではそのまま通り、それより長い物は「…」で切られます。長い題は、
  出すタブを崩します。

## サムネイルの URL

一覧の項目の `thumbnailUrl` は、ページの URL を基準に解決した後、次の物だけが絵として出ます。

- `https:` の URL
- ページと同じスキーム・同じホスト（ポートを含む）の URL（ページが `http:` か `https:` の時だけ）
- ラスターの画像の `data:` URL（png・jpeg・gif・webp）

SVG の `data:` URL・デスクトップ版のページでの相対パス（基準になる http(s) の元が無い）・
そのほかは、画像なしになります。

## 地図画像の選び元の pick の答え

`mapImage` の選び元の `pick` は、失敗（`err` に文）か、`delivery`・`width`・`height` と、省ける
`warnings` を持つ答えを返します。答えは使われる前に形を確かめます。`delivery` のうち地図に書くのは
`type` と `url` だけです（`url` は許される `https:` の住所である必要があります）。`width` と
`height` は画像の大きさとして使います。`warnings` は人が読める文です。ホストは 1 つずつ今の言語の
文字列にし、同じ文は 1 つにまとめ、答えの並びのまま、1 つ目を知らせの文、残りをその詳細として
出します（件数の上限は無いので、短く・少なくしてください）。
`pick` に進み具合の知らせの口はありません。答えが届かないままだと 120 秒で**閉じる**が出て、押すと答えは
捨てられます。答えを待っている間に選び元が外れると、pick は取りやめになります。

## プラグインの文

プラグインの文（題・理由・確かめの文・注意・失敗の文）は、文字列 1 つか、言語ごとの文字列の組で
渡します。一覧の項目の題だけは例外で、文字列 1 つです（「選び元」の節）。ホストは今の言語の 1 つの
文字列にして、**文字として**出します（HTML として解釈しません）。500 字を超える文は「…」で切られます。

## 権利の検証器

`entitlement` を宣言したプラグインは、検証器が置かれていない間、止まったままです。検証器の
`verify` の答えは 30 秒待ちます。その間に答えが無ければ、ホストが読めない答えと同じく、理由の符号
`unavailable` の不許可として扱います。検証器を
差し替える時は、`null` を経ずに、**新しい検証器を直に**置きます。先に `null` を置くと、開いている
選び元の一覧が閉じ、待っている pick が捨てられます。権利の答えが変わった時は、検証器の
`subscribe` の知らせで伝えます。表は確かめ直しをし、選び元の一覧は閉じません。権利つきのプラグインを
登録し直すと、操作は新しい答えが届くまで出ず、選び元は確かめが済むまで外れます。その間、開いていた
一覧は閉じます。
検証器は窓に 1 つで、その窓に登録されたすべてのプラグインが共有します（後から置いた検証器が、
全部の登録に効きます）。置くのは、ホストの起動のコードの 1 か所にしてください。検証器が決めるのは
エディターが何を出すかだけで、データの読み書きの認可は、ホストのサービスの側でも行います。

## パネル（v2）

パネルは、ホストが管理する枠の中で地図の編集画面に開く独自の表示領域です。
本文は Editor 自身とは別のオリジンから sandbox 付きの `<iframe>` に読み込んで動かし、
Editor の DOM・登録の表・ホストの IPC には触れられません。

### ホストの初期設置と台帳（`PanelHost`）

パネルを提供するホストは、最初の登録より前に `installEditorPluginRegistry({ panels })` を呼びます
（`PanelHost`・`PanelRef`・`PanelAsset` の型は `src/plugins/contract.ts` に在ります）。

- `lookup(ref)`: `ref`（`{ pluginId, version, panelId }`。`pluginId` は `foldPluginId` で小文字化した値）に
  対し、凍結した `PanelAsset`（`{ origin, buildId, element, allowPointCount }`）を同期で返します。
  台帳に無ければ `null` を返します。
- `issue(ref, buildId)`: 検証済みの固定ビルドに対する一回用の URL と `lease` を発行します。
- `revoke(lease)`: パネルを閉じる時や、発行された URL が検査に通らなかった時に `lease` を失効させます。
- `subscribe(onChange)`: 台帳や接続が変わった時に同期で知らせます。接続を切り替える時は、
  一度空の台帳として通知して開いているパネルを閉じてから再設定します。

### 専用オリジン・隔離・通信

- **オリジンの規則**: 配信元 `origin` は、正規化した値が Editor のページと異なっている必要があります。
  `https:` の Editor ページ（SaaS）では `https:` の配信元だけを許します。`issue` が返した URL は
  台帳の正規化済み `origin` と一致する絶対 URL で、資格情報も `#` フラグメントも含まないことが求められます。
  不適合な URL は読み込まず、`revoke(lease)` を呼びます。
- **iframe の隔離**: Editor は `sandbox="allow-scripts"` と `referrerPolicy="no-referrer"` で iframe を作り、
  `src` を設定する直前に 128 bit の使い捨て乱数 `nonce`（小文字 16 進 32 桁）を `#` フラグメントとして
  付けます。本文 HTML は厳しい CSP（`default-src 'none'`、ハッシュ指定の script/style、許可した単一の親
  origin を指定した `frame-ancestors` など）で配信し、3xx や `Location` 付きの転送応答を拒否してください。
- **本文の作り方**: Editor は内蔵の本文を持たず、本文はプラグインごとに配信元が配ります。ホストが実装する
  `PanelHost`・`PanelRef`・`PanelAsset` の型は、`installEditorPluginRegistry` と同じ `src/plugins/install.ts` から
  読み込めます。本文は `src/plugins/panelBody.ts` の `startPanelBody` を呼びます（Editor と同じ値の検査が
  組み込まれています）。最小の見本は `tests/fixtures/editor-panel/body.ts` と `pointGuide.ts` です。

  ```ts
  import { startPanelBody } from "<Editor>/src/plugins/panelBody";
  startPanelBody({
    parentOrigin: "https://editor.example.com", // 配信の時に埋め込む、許可した親の origin 1 つ
    element: "sample-point-guide",              // 宣言の element と同じ名前
    elementFactory: () => class extends HTMLElement {}, // start まで定義しない
  });
  ```
- **port のやり取りと上限**: 本文側は `startPanelSdk`（`src/plugins/panelSdk.ts`）を使い、フラグメントの
  `nonce` を読んで `MessageChannel` を作り、固定の `parentOrigin` へ `{ type: "hello", v: 1, nonce }` と
  1 つの `MessagePort` を渡します。初回の `load`（2 回目の `load` は失敗扱い）と `hello` の照合
  （`event.source`・sandbox の `"null"` origin・`nonce` 一致・port 1 つ）が揃うと、以降は `MessagePort` 上で
  UTF-16 で **4096** 文字以下かつ UTF-8 で **4096** バイト以下の JSON 文字列だけを送受信します。
  - Editor → 本文: `start { element }`、`init { locale, theme, revision, context }`、
    `update { locale, theme, revision, context }`
  - 本文 → Editor: `ready`、`mounted`、`close`（`Escape` など）、
    `error { code: "definition" | "render" | "protocol" }`
- **表示値**: `theme` は `"light"` 固定です（SDK が `--panel-background`・`--panel-foreground`・
  `--panel-accent`・`--panel-muted` をカスタム要素へ設定します）。`revision` は世代内で単調増加し、
  古い値は無視されます。`context` は通常 `null` で、宣言が `context: "point-count"` かつ台帳が
  `allowPointCount: true` の時だけ `{ pointCount }`（編集中の層で確定済みの対応点の組の数）になります。
  要素は `applyPanelDisplay({ lang, pointCount })` を実装します。

### 選択欄・配置・寿命

- **入口の表示**: `MapEdit.vue` は、表示可能な行が 1 件以上ある時だけ地図編集ヘッダーの末尾に
  選択ボタンを出します（台帳が空の時は入口自体を出しません）。`state === "checking"`、
  `state === "blocked"`（権利不許可を含む）、未知の `panelVersion` や未知の `place`、`PanelHost` なし、
  `lookup` が `null` の行は非表示です。
- **無効な行と理由**: 台帳にある `active` の行でも、`element` や `origin` が不適合な場合は `invalid_asset`、
  `context: "point-count"` に対して `allowPointCount` が `false` の場合は `point_count_denied` の理由を
  `ContextHelp` に添えて無効な行として出します。
- **配置**: `.mapedit-body` の `clientWidth` が **808px 以上**なら右側に幅 320px で配置します
  （地図側の列に 480px 以上と 8px の余白を残します）。808px 未満なら下に配置し、高さは容器高の
  **45%** 以下（最小 160px）とし、対応点タブでは各地図に 160px 以上を残します。
- **寿命と失敗の写し**: 選択から `mounted` までの制限時間は **30 秒**です。同じ宣言の同期的な登録し直しでは
  開いたパネルを保ち、地図文書の読み直しや下書きの復元では閉じます。CRS 推定パネルを開くと独自パネルは閉じ、
  CRS 表示中は入口を隠します。失敗の符号は固定の枠文言に写します（例外の自由文は出しません）。

| 失敗の符号 | 枠の文言キー（`plugin_panel.*`） |
|---|---|
| `timeout` | `timeout` |
| `protocol`、`definition` | `protocol_error` |
| `issue`、`delivery`、`random`、`document`、`hello`、`render` | `failed` |

## この版に無い物

- 書き出しの口（`exportHooks`）は型だけで、この版のホストは呼びません。
- 保存の口はありません。
- v1 の操作と選び元には別のプロセスの中継はありません。画面と同じ所で動きます。**信じたコードだけを登録してください。**
- デスクトップ版にはパネルの配信機能がありません。パネルは SaaS の内蔵ホスト向けです。

## 最小の例

動いている Editor の画面の、Web インスペクタのコンソールに貼り付けます。操作 1 つと選び元 1 つ
（置き場は `asset`）を登録し、外す関数を `window.examplePluginUnregister` に置きます。

```js
window.examplePluginUnregister = window.maplatEditor.plugins.register(
  {
    manifestVersion: 1,
    id: "@example/host-guide",
    version: "1.0.0",
    name: "Host guide example",
    kind: "editor",
    license: "MIT",
    contributes: {
      editor: {
        actions: [{ id: "hello", title: "Hello", places: ["mapEdit.header"] }],
        sources: [{ id: "shelf", title: "Shelf", place: "asset" }],
      },
    },
  },
  {
    actions: {
      hello: {
        // Answer per target uid: true runs, false hides, { disabled: text } disables with a reason.
        canRun: async (targets) => Object.fromEntries(targets.map((target) => [target.uid, true])),
        run: async () => ({ ok: true }),
      },
    },
    sources: {
      shelf: {
        // Two items: a raster data URL thumbnail, and a relative path thumbnail.
        list: async () => ({
          items: [
            { id: "png", title: "PNG thumbnail", thumbnailUrl: "data:image/png;base64,iVBORw0KGgo=", width: 100, height: 100, publishable: true },
            { id: "path", title: "Path thumbnail", thumbnailUrl: "thumb/1.png", width: 100, height: 100, publishable: true },
          ],
        }),
        // A real source resolves the picked item to the uid of an existing asset.
        pick: async (id) => ({ uid: id }),
      },
    },
  },
);
```

`window.maplatEditor.plugins.list()` に `@example/host-guide` が `active` で載ります。外す時は、

```js
// Remove the plugin.
window.examplePluginUnregister();
```

を呼びます。`list()` に載らなくなります。
