# Maplat Editor のホストのためのプラグインの操作と選び元

[English](plugin-registry.md)

このページは、Maplat Editor の画面を自分の製品に載せるホストの作り手のためのものです。
**操作**（地図の編集のヘッダーのボタンと、アセットの一覧の行のメニューの項目）と
**選び元**（アセットを選ぶ画面・IIIF から取り込む画面・地図画像登録の画面に出す選び元）を、
ホストが自分のプラグインとして足すための口を説明します。プラグインは、ホストが信じたコードを
実行時に登録するもので、画面と同じ所で動きます。正確な型は `src/plugins/contract.ts` に在ります。
ここから写さず、そのファイルを見てください。

## 入口

登録の表は `window.maplatEditor.plugins` に在ります。ホストは `installEditorPluginRegistry()` を、
画面（`window` の在る所）の起動で、最初の登録より前に、同期で呼んで置きます。何度呼んでも表は 1 つで、
同じ物が返ります。`window` の無い所で呼ぶと `ReferenceError` が出ます。
`window.maplatEditor.plugins` にほかのコードが置いた値が既に在る時と、`window.maplatEditor` が
表を持てない値の時は、上書きせずに例外を投げます。入口を置かないホストでは、
画面は表が空の時と同じに動きます（何も出ず、何も呼ばれない）。入口を置く関数は
`src/plugins/install.ts` から読みます。Editor 自身の起動（`src/main.ts`）を載せている時は、
すでに最初に呼ばれているので、足すものはありません。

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
`license` の文・ホストの版（`requires.host`）と、宣言した操作・選び元ごとに実装の関数が在ることです。
id は同時に 1 つの登録しか持てません。同じ id の 2 つ目の登録は、最初の物が外れるまで止まったままです。
ホストの知らない置き場の宣言は、拒まずに読み飛ばします。`entry` も `contributes` も無い宣言は拒みます。

`list()` は、登録ごとに `key`（表が付ける符号。同じ id を登録し直すと変わります）・`id`・`manifest`・
`state` を返し、止まっている物には `block` に理由の符号を（検証器が不許可にした時はその答えも）付けます。

| `state` | 意味 |
|---|---|
| `checking` | 権利を宣言した登録が検証器の答えを待っていて、使えるかどうかがまだ決まっていない間（登録した直後・検証器が無かった所に検証器が置かれた直後・同じ id の先の登録が外れて、止まっていたこの登録が繰り上がった直後）。登録の検査そのものは同期で、この状態を経ません。決まった後の確かめ直しの間は、前の状態のままです |
| `active` | 使える |
| `blocked` | 使えない。`block.code` に理由 |

理由の符号は、検査に通らない manifest・満たされないホストの版・id の重なり・検証器が不許可にした権利・
権利の宣言に対し検証器が無い、の 5 つです。

## 操作

操作は、置き場を 1 つ以上宣言します。`mapEdit.header`（地図の編集のヘッダーのボタン）と
`assetList.row`（アセットの一覧の行のメニューの項目）です。ホストは次の順で動かします。

1. **聞く。** 画面に出ている対象をまとめて 1 回 `canRun(targets)` に聞き、答えで操作の見え方を決めます。
   対象の uid ごとの答えは 3 通りです。`true`（実行できる）・`false`（出さない）・
   `{ disabled: <文> }`（出すが押せなく、その理由を出す）。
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
取り込む画面）・`mapImage`（地図画像登録の画面）です。`list({ q?, cursor?, locale })` と
`pick(id, context)` を出します。

- `list` の聞き方は 30 秒で諦めます。聞き方が重なった時は、新しい方が勝ち、古い答えは捨てます。
  選び元を開くたびに、一覧と鍵を新しく作り直し、待っていた pick は終わります。閉じた後に届いた答えは
  捨てます。
- pick は 1 回だけです。待っている間に来た 2 つ目の pick は捨てます。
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

`entitlement` を宣言したプラグインは、検証器が置かれていない間、止まったままです。検証器を
差し替える時は、`null` を経ずに、**新しい検証器を直に**置きます。先に `null` を置くと、開いている
選び元の一覧が閉じ、待っている pick が捨てられます。権利の答えが変わった時は、検証器の
`subscribe` の知らせで伝えます。表は確かめ直しをし、選び元の一覧は閉じません。権利つきのプラグインを
登録し直すと、操作は新しい答えが届くまで出ず、選び元は確かめが済むまで外れます。その間、開いていた
一覧は閉じます。
検証器は窓に 1 つで、その窓に登録されたすべてのプラグインが共有します（後から置いた検証器が、
全部の登録に効きます）。置くのは、ホストの起動のコードの 1 か所にしてください。検証器が決めるのは
エディターが何を出すかだけで、データの読み書きの認可は、ホストのサービスの側でも行います。

## この版に無い物

- 書き出しの口（`exportHooks`）は型だけで、この版のホストは呼びません。
- 保存の口・自由に描くパネルはありません。
- 別のプロセスの中継はありません。プラグインは画面と同じ所で動きます。**信じたコードだけを登録してください。**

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
