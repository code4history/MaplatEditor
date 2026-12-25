# CI のテスト実行（smoke / e2e）と除外表

`.github/workflows/test.yml`（`Tests`）が、push（master）・PR・手動実行で次を行う（#121）。

| job | 内容 |
|---|---|
| `smoke` | install → `pnpm run lint`（ESLint。対象 `src electron`）→ `pnpm run build` → `scripts/ci/run-smokes.mjs`（`smoke:*` を全数・直列）→ `scripts/ci/judge-test-results.mjs smoke` |
| `e2e (1)〜(3)` | install → `pnpm run build` → `playwright test --forbid-only --shard=N/3`（exit を `playwright-exit.txt` に記録）→ `judge-test-results.mjs e2e` |
| `smoke-linux`・`e2e-linux (1)〜(4)`（`test-linux.yml`） | 上の 2 つと同じ中身を、Linux の仮想画面（`xvfb-run`）で流す。macOS の runner の割り当てを待たずに合否を確かめるための組。macOS に固有の見え方は `test.yml` の組で確かめる |

e2e job は Playwright の前に Electron（`com.github.Electron`）の言語を `ja` に固定し（`defaults write com.github.Electron AppleLanguages -array ja`）、`scripts/ci/electron-locale-check.cjs` で `app.getLocale()` が `ja` であることを確かめる。
macOS runner の言語は en-US で、MaplatEditor は設定が無いと OS の言語で UI を起動するため、日本語の文言を待つ e2e が英語 UI で落ちるのを防ぐ。
e2e job の install は `--config.side-effects-cache=false` を付けて electron の postinstall を必ず走らせる。pnpm の side-effects cache は空ディレクトリを記録しないので、キャッシュから復元した Electron.app には `*.lproj` が無く、`app.getLocale()` が en-US になるため（追補 2。検査は `lproj=<n>` を出し、0 個なら NG）。
手元で共有 node_modules を pnpm で張り直した後は、e2e の前に言語検査の出力の `lproj=`（macOS の Electron では 55）を見ること。0 なら同じ理由で `.lproj` が消えている。

**job の合否は判定器の exit だけで決まる。** 判定器は fail-closed で、報告が無い・壊れている・数が合わない・中断された、はすべて赤。

## 除外表 `ci/test-exclusions.json`

| kind | 意味 | 判定 |
|---|---|---|
| `excluded`（smoke のみ） | 実行しない（runner に無いツール・非公開の前提・時間・試験でない保守コマンド） | 実行されたら赤（実行集合の不一致） |
| `known-failure` | 起点から赤の既知失敗 | smoke: 失敗し、出力に `expect` を含めば緑。**通ったら赤**・別の理由（`expect` 不一致）で落ちたら赤。e2e: `unexpected` なら緑・`flaky` なら緑（Summary に「間欠化」）・**1 回目で通ったら赤**・skipped なら赤 |
| `intermittent`（e2e のみ） | 間欠する失敗。**載せるのは同じ commit で合格と失敗の両方を観測したものだけ** | `unexpected`・`flaky`・`expected` のいずれも緑（Summary に毎回 `intermittent（許容）: … （結果 …）` を出す）・skipped なら赤・同じ file が実行されたのに報告に無ければ赤。`issue` 必須（直す Issue）。smoke では使えない（形式検査で赤）。**通っても落ちても緑なので、本当に壊れても見えない** → 件数を最小に保ち、Issue の修正と同じ変更で表から外す |

- 全エントリに `kind`・`reason`・`issue` が必須（空文字は不可）。smoke の `known-failure` は `expect`（失敗出力の固定部分。パスや乱数を含めない）が必須
- e2e のエントリは `file`（`tests/e2e/` からの相対）・`line`（`test(` のある行）・`title`（その `test(` の第 1 引数。describe 名は含めない）
- 表に書いていない smoke・spec は自動で実行対象になる（新しい smoke・spec を足したときに表を触る必要は無い）。例外は試験でない保守コマンドの `smoke:clean`（`.tmp-smoke` の掃除）で、これは `excluded` に載せたまま増やさない
- **失敗を集めてから最後にまとめて throw する型の smoke** を `known-failure` に載せるときは、`expect` に失敗件数を含める（例: `3 件失敗`）。固定文言だけだと、同じ smoke の中で新しく増えた失敗が既知失敗に隠れる

## 手元で判定を通す

```bash
cp ci/pnpm-workspace.ci.yaml pnpm-workspace.yaml   # 単独 clone のときだけ（親の作業場所の配下の checkout では行わない）
pnpm install --frozen-lockfile
node scripts/ci/link-upstreams.mjs   # 上流の公開前の master をつなぐ（CI と同じ。pnpm 12 でもつないだ状態が保たれる）
node_modules/.bin/eslint src electron   # = pnpm run lint（合否は rtk を通さずに見る）
pnpm run build
# runner に無いツール（bun 等）を PATH から外し、TMPDIR を使い捨ての場所に向ける
node scripts/ci/run-smokes.mjs --report smoke-report.json       # = pnpm run ci:smoke
node scripts/ci/judge-test-results.mjs smoke --report smoke-report.json   # = pnpm run ci:judge

# e2e の前に Electron の言語が ja であることを確かめる（NG なら測らない。Electron.app の .lproj が欠けても NG になる）
./node_modules/.bin/electron scripts/ci/electron-locale-check.cjs

# e2e は 3 シャードすべてを回し、シャードごとに --shard n/3 を付けて判定する
# 手元では os-trash-delete.spec.ts を外す（実際の ~/.Trash に書くため。runner では実行される）。
# --grep-invert を使うときは 3 シャードすべてに同じものを付ける（シャードの割り当てがそろい、取りこぼしが出ない）
for n in 1 2 3; do
  PLAYWRIGHT_JSON_OUTPUT_NAME=e2e-report-$n.json ./node_modules/.bin/playwright test --forbid-only --shard=$n/3 --reporter=json,list \
    --grep-invert "os-trash-delete"
  echo $? > playwright-exit-$n.txt
  node scripts/ci/judge-test-results.mjs e2e --report e2e-report-$n.json --exit-file playwright-exit-$n.txt --shard $n/3
done

# 取りこぼし（表のエントリがどのシャードにも現れない = not-observed）は 3 シャードの報告をまとめて measure-exclusions で見る
node scripts/ci/measure-exclusions.mjs --smoke-report smoke-report.json \
  --e2e-reports e2e-report-1.json,e2e-report-2.json,e2e-report-3.json --out exclusions-diff.json --fail-on-diff 1
```

- 判定器はシャード単位でしか判定しない（`--shard` を付けずに複数シャードをまとめて与える使い方は無い）。シャードをまたぐ検査は measure-exclusions が受け持つ
- 手元で e2e のファイルを外すとシャードの割り当てが runner と変わる。手元の結果は外した上での参考値で、runner の結果が正本
- `--forbid-only` を必ず付ける（`test.only` の混入で一部だけ実行した報告を緑と読まない）
- 判定を**合流の証跡**に使うときは、中断（Ctrl-C・タイムアウト）していない報告であることが判定器で確かめられる（`interrupted`・注記の無い skipped・exit 0/1 以外は赤）
- 報告ファイル（`smoke-report*.json`・`e2e-report*.json`・`playwright-exit*.txt`・`exclusions-diff.json`）は `.gitignore` 済み。commit しない

## 除外表の測り直し（`scripts/ci/measure-exclusions.mjs`）

```bash
node scripts/ci/measure-exclusions.mjs --smoke-report smoke-report.json \
  --e2e-reports e2e-report-1.json,e2e-report-2.json,e2e-report-3.json --out exclusions-diff.json
```

表は書き換えない。差分案（`unregistered-failure`・`registered-but-passed`・`expect-mismatch`・`intermittent`（known-failure が再試行で合格した）・`registered-but-skipped`・`not-observed`）を JSON で出す（kind `intermittent` のエントリは結果を問わず差分にしない）。各行の `reason`・`issue`・`expect` を人（またはエージェント）が埋めて表を直す。**新しく出た失敗を `known-failure` に載せるときは、原因がその変更の外にあることを失敗ログで示し、`issue` に既存 Issue か新 Issue を書く。原因が分からない失敗は載せずに合流を止める。**

## 合流の順序と、表を直す責任（この CI と並行の作業）

表の中身は、**この CI を合流する直前の master で測り直して確定する**。並行中の 2 つの作業（app:// の同一 origin 化の第 2 版と、旧形式の下書きの表示の修正）との順序で、次の 2 通りがある。

| 状況 | 表を確定する時点 | 後から合流する側の手順 |
|---|---|---|
| **並行の 2 つの作業が先に master へ合流済み**（予定: 09-23 まで） | 両者の合流後の master にこの CI を載せた tree で測る | —（両者の結果は測り直しで表に取り込まれる） |
| **この CI が先に合流する**（並行の 2 つの作業が 09-23 までに合流しない場合） | その時点の master で測ってこの CI を合流 | **並行の 2 つの作業は合流前に手元で `ci:smoke` → `ci:judge`（同一 origin 化は e2e とその判定も）を通し、表を直した状態で合流する**。旧形式の下書きの修正は直した smoke のエントリを表から外す（`expect` が変わるものは直す） |

この CI の合流後に入るすべての変更（#117 の是正・CSP など）も同じ:

- 既知失敗を直した → **同じ変更で表から外す**（外さないと「通ったのに表に残っている」で赤）
- 新しい失敗が出た → 直すか、上の根拠を付けて表に載せる
- MaplatEditor は master へ直接 push するため、手元で確かめずに合流すると赤は合流後の master で出る。**その場合は赤にした合流の担当が直す**

## 実行器の打ち切りについて

- 1 本 600 秒（`--timeout-sec`）で打ち切り、`signal`・`timedOut` を報告に残す（判定は赤）
- 打ち切りはプロセスグループごとの SIGKILL に加え、打ち切り時点の子孫（別のプロセスグループへ移ったものも含む）を `ps` の親子関係で辿って SIGKILL する。本体の exit 後もパイプを握る子孫がいれば 5 秒で切り離して次へ進む
- 届かないのは「打ち切りより前に親が終了し、pid 1 に付け替えられた別グループの孫」だけ。runner は使い捨てなので実害は無いが、手元では孤児が残りうる（既存の smoke・spec に `detached`・`setsid`・`nohup` は無い）

## CI の上流 package link

上流の npm 公開（RC）より前でも、下流の CI の試験を開発中の上流で流すための仕組みです。`upstream-links.json` に宣言した公開上流を、CI の install の後に作業場所の外（`$RUNNER_TEMP/upstreams/<repo>`）へ clone し、build してから、下流の `node_modules` をその clone への symlink に差し替えます。CI でだけ呼ぶので、outer workspace の手元の pnpm link には影響しません。

### 宣言の書き方と制約

```json
[
  { "package": "@maplat/transform", "repository": "code4history/MaplatTransform", "ref": "master" },
  { "package": "@c4h/weiwudi", "source": "npm" }
]
```

- **clone できるのは `code4history/*` の公開 repo の `master` と、`train/YYYY-MM` の形の枝だけ。** それ以外の repository・ref（ほかの枝・tag・SHA・fork・非公開の組織の repo）は、script が失敗して拒みます。
- `train/YYYY-MM` を指すのは、上流の `master` にまだ無い変更を、同じ名前の枝の上で先に使うときです。その枝が `master` に入ったら、`ref` を `master` に戻します。
- `{ "package": ..., "source": "npm" }` は「上流が依存しているが、意図して npm の版を使う」宣言です（clone しません）。
- **link した上流が `dependencies`・`optionalDependencies`・`peerDependencies` に持つ `@maplat/*`・`@c4h/*` は、すべて宣言が要ります**（`master` か `train/YYYY-MM` で link するか、`source: "npm"` か）。宣言が無いと失敗します。黙って npm の版で上流を build させないためです。
- 上流同士の依存（例: Core → Transform）は、同じ clone を指す symlink でつなぎます。

### 上流の側の条件

link する上流の repo は、次を満たす必要があります。満たさなければ script が失敗します。

- `ci/pnpm-workspace.ci.yaml` があること（clone の直下へ `pnpm-workspace.yaml` として写し、`pnpm install --frozen-lockfile --ignore-scripts` する）
- `package.json` の `name` が宣言の `package` と一致すること
- `package.json` に `build` script があること。script は `bash -e -c` で、`node_modules/.bin` を PATH の先頭に置いて実行します。`build` の中の `pnpm run <名前>` は、その script の中身に展開します（pnpm の自動 install を起こさないため）。`pnpm run` に option を付けた形（`pnpm run -r build` など）は展開できず失敗します

### build の順序と記録

- **dist を Git で追跡している上流（Transform・Core・Tin・Atlas）も、必ず clone で build します。** 追跡している dist は src だけの commit で古くなりうるので、そのままは使いません。
- build は上流の上流から順に行います（例: Transform → Core → Tin → …）。Core の dist は Transform を同梱するので、先に build した Transform の clone を Core の clone へ link してから Core を build します。こうして、下流が実行時に使う Transform が、記録した Transform の SHA と一致します。
- 上流の clone は install 時の lifecycle script を保留し、依存の symlink を張る**前に** `pnpm rebuild --pending` で回します。pnpm 12 の `pnpm rebuild` は（`--pending` でも名前指定でも）node_modules の symlink を lock どおりに張り直すので、link の後に回すと差し替えた link が npm の版へ戻るためです。rebuild は上流自身の `prepare` も流し、link の前だと npm の版に対して build して落ちるので、rebuild の間だけ上流の package.json から `prepare` を外して戻します（build はこの後で必ず明示して流します）。下流で install の script を止めている場合（MaplatTin は `--ignore-scripts`。prepare = build が未公開の上流 API を型検査で使うため）も、link の script が下流の根で link より先に `pnpm rebuild --pending` を回し、そのときも下流自身の `prepare` を外します。宣言が空でも回します。
- 最後に、各 clone の HEAD が clone した時の SHA のままであること、下流と上流の clone の symlink が宣言どおりの clone を指すことを確かめます。
- 結果は Actions のログと Step summary の表（Package・Source・SHA・Build）に出ます。追跡している dist が commit と違っていた件数も Build の欄に出ます（0 でないなら、上流の master の dist が src に追いついていません）。

### どの workflow で link するか

| repo | link する workflow | link しない workflow |
|---|---|---|
| MaplatTin | `ci.yml`（試験）・`deploy.yml`（Pages のデモ） | `publish.yml`（npm 公開） |
| MaplatCore | `test.yml`（試験）・`deploy.yml`（Pages のデモ） | `publish.yml`（npm 公開） |
| Maplat | `ci.yml`（試験と gh-pages のデモ配備） | `publish.yml`（npm 公開） |
| MaplatEditor | `test.yml`（smoke・e2e） | `build.yml`（Build and Release）・`test-windows.yml` |
| MaplatCorePro | `test.yml`（試験・e2e） | — |

- **デモ（Pages）は master の姿を見せるものなので、試験と同じく上流 master をつなぎます。** 公開の秘密（npm の token・署名の鍵）を参照する job には入れません。上流の build script を実行するためです。
- **MaplatEditor の `build.yml`（Build and Release）は署名の秘密を持つので link を入れません。そのため、上流の未公開 API を使う変更が master に入ると、`build.yml` は RC（上流の npm 公開と依存の引き上げ）まで赤のままです。** これは想定どおりで、試験の合否は `test.yml` で見ます。
- npm への公開の workflow は、npm の版の依存で build します（公開物に clone の中身が混ざらないようにするため）。

### 戻し方

- **上流ごとに 1 行ずつ外せます。** その上流の npm の版が公開され、`package.json` と lock をその版へ引き上げたら、その上流の行を消します。ただし、まだ link している別の上流がその上流に依存している場合（例: Core を link したまま Transform を外す）は、行を消す代わりに `{ "package": "@maplat/transform", "source": "npm" }` に書き換えます。
- **全部外す（`[]` にする）と、通常の npm の版に戻ります。** clone も symlink もしません（`pnpm rebuild --pending` だけ回します）。
- **次のリリースで足し直すとき**は、開発中の上流の行を `{ "package": ..., "repository": "code4history/<Repo>", "ref": "master" }` で足し、その上流が依存する `@maplat/*`・`@c4h/*` の宣言（master か npm）も足します。宣言の漏れは CI が失敗で教えます。足したら、CI の Step summary で SHA と build の順序を確かめます。

### script の同期

`scripts/ci/link-upstreams.mjs` は 5 つの下流 repo（MaplatTin・MaplatCore・Maplat・MaplatEditor・MaplatCorePro）に**同一内容**で置きます。直すときは 5 本を同じ中身にそろえてください（`md5sum` が一致すること）。
