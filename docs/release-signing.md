# 署名付きリリースビルドの手順書

**この文書の読者**: Apple Developer と Azure Artifact Signing を使った署名付きビルドを運用する人。

**全体像**: 署名付きビルドは GitHub Actions の `Build and Release` ワークフローを手動実行（release チェック ON）して作る。Apple の資格情報を取得し、GitHub の environment `release` に登録する。以後のリリースは Part D の実行だけで済む。

| # | secret 名 | 何か | 取得先 |
|---|---|---|---|
| 1 | `APPLE_CERT_BASE64` | Developer ID Application 証明書（.p12）の base64 | Part A |
| 2 | `APPLE_CERT_PASSWORD` | .p12 書き出し時に付けたパスワード | Part A |
| 3 | `APPLE_ID` | Apple ID のメールアドレス | Part A |
| 4 | `APPLE_APP_SPECIFIC_PASSWORD` | アプリ用パスワード（Apple ID の設定で発行） | Part A |
| 5 | `APPLE_TEAM_ID` | 10桁の Team ID | Part A |

> ⚠️ 資格情報をチャットやリポジトリに貼らないこと。登録先は Part C の environment secrets のみ。

---

## Part A: Apple の資格情報5点

### A-1. CSR（証明書署名要求）を作る — Mac のキーチェーンアクセス

1. Mac で **キーチェーンアクセス** を開く（Spotlight で「キーチェーン」と検索）
2. メニューバー → **キーチェーンアクセス → 証明書アシスタント → 認証局に証明書を要求...**
3. 「ユーザのメールアドレス」= Apple ID のメール、「通称」= 任意（例: Maplat Developer ID）
4. **「ディスクに保存」を選択**し、「鍵ペア情報を指定」にチェック → 続ける
5. 鍵のサイズ 2048ビット / RSA のまま → 続ける → `CertificateSigningRequest.certSigningRequest` が保存される

### A-2. Developer ID Application 証明書を発行する

1. [https://developer.apple.com/account](https://developer.apple.com/account) にサインイン
2. **Certificates, Identifiers & Profiles → Certificates** → 青い「＋」ボタン
3. 一覧の下の方にある **「Developer ID Application」** を選ぶ（似た名前に注意 — App Store 用の「Apple Distribution」では**ない**。「Developer ID Installer」でも**ない**）
   - ⚠️ この項目は **Account Holder（アカウント保持者）権限**でしか作れない。表示されない場合は権限を確認
4. Profile Type を聞かれたら既定（G2 Sub-CA）のまま → A-1 の CSR ファイルをアップロード → Continue
5. 発行された証明書（.cer）を **Download** する

### A-3. .p12 に書き出して base64 化する（secrets 1・2）

1. ダウンロードした .cer をダブルクリック → キーチェーンアクセスの「ログイン」キーチェーンに入る
2. キーチェーンアクセスで **「証明書」カテゴリ**を開き、`Developer ID Application: <名前> (<TeamID>)` を探す
3. その証明書を**右クリック → 書き出す**。フォーマットは **.p12** を選び、保存
4. パスワードを求められるので**新しく決めて入力**（これが `APPLE_CERT_PASSWORD`）
5. ターミナルで base64 化してクリップボードへ:
   ```bash
   base64 -i ~/Desktop/certificate.p12 | pbcopy
   ```
   貼り付けた内容が `APPLE_CERT_BASE64`
6. 済んだら .p12 ファイルは安全な場所（パスワードマネージャ等）に保管し、デスクトップから片付ける

### A-4. アプリ用パスワードを発行する（secrets 3・4）

公証（notarization）は Apple ID 本体のパスワードではなく**アプリ用パスワード**を使う。

1. [https://account.apple.com](https://account.apple.com) にサインイン
2. **サインインとセキュリティ → アプリ用パスワード** → 「＋」または「アプリ用パスワードを生成」
3. 名前は任意（例: `maplat-notarize`）→ 生成された `xxxx-xxxx-xxxx-xxxx` 形式を控える（**この画面を閉じると二度と見られない**）
4. `APPLE_ID` = Apple ID のメールアドレス / `APPLE_APP_SPECIFIC_PASSWORD` = 生成された値

### A-5. Team ID を確認する（secret 5）

1. [https://developer.apple.com/account](https://developer.apple.com/account) → 下へスクロールして **Membership details**
2. **Team ID**（10桁の英数字）をコピー → `APPLE_TEAM_ID`

---

## Part C: GitHub に environment `release` を作って secrets を登録する

1. [https://github.com/code4history/MaplatEditor/settings/environments](https://github.com/code4history/MaplatEditor/settings/environments) を開く（Settings → Environments）
2. **New environment** → 名前は正確に **`release`** → Configure environment
3. **Deployment protection rules** で **Required reviewers** にチェック → 自分（kochizufan）を追加 → Save protection rules
   - これで release ビルドは**実行のたびに承認ボタンを押す**流れになる（誤爆と署名回数の浪費を防ぐ）
4. 同じ画面の **Environment secrets** → **Add environment secret** で、冒頭の表の5点を1つずつ登録する
   - ⚠️ **repo 全体の secrets（Settings → Secrets and variables → Actions）には置かない**こと。Apple の公証用資格情報は `release` のみに置く。Mac 証明書2点（表の1・2）は push ビルドでも署名するため `ci` にも置く（下記 C-2。2026-08-21 から）

### C-2. environment `ci` に Mac 証明書2点を登録する（push ビルドの署名用・2026-08-21）

push（master / glm52 / foss4g-hiroshima）ビルドでも Mac の Developer ID 署名を行う（公証はしない）ため、`ci` にも証明書2点を置く。

1. Part A の .p12 ファイル原本とそのパスワードを用意する（見つからない場合は Part A の手順でキーチェーンから書き出し直す — 証明書自体はキーチェーンにある）
2. ターミナルで `base64 -i <p12ファイル> | pbcopy`（クリップボードへ base64 文字列が入る）
3. Settings → Environments → **ci** → **Environment secrets** → **Add environment secret**
   - Name: `APPLE_CERT_BASE64` / Value: 手順2の貼り付け
   - Name: `APPLE_CERT_PASSWORD` / Value: .p12 のパスワード
4. ⚠️ **不変条件: `ci` に置いてよい secret はこの2点のみ。それ以外 — 特に `APPLE_ID` — は絶対に置かない。** glm52 ブランチの build.yml は公証環境変数ステップの条件に glm52 を含むため、`ci` に `APPLE_ID` が入ると glm52 への push のたびに公証が発火し（「署名のみ」の方針に反する）、かつ glm52 世代の electron-builder 設定には `notarize: false` が無いためビルドがクラッシュしうる

補足:
- environment `ci` は push ビルドが現に使う environment である。deployment branch policy で master / glm52 / foss4g-hiroshima の3ブランチに限定してある（他の ref のビルドから証明書を読めなくするため）
- environment を使う関係で、push ビルドにも「deployment」記録が残る。GitHub の仕様で、動作への影響はない

---

## Part D: 署名付きビルドの実行

実行は **`mode`（署名レベル）** と **`platforms`（対象）** の2軸で指定し、Windows の署名者は Azure Artifact Signing（`win_signer=artifact-signing`）を使う。

| mode | Mac | Win | draft Release | 課金 | 使えるバージョン |
|---|---|---|---|---|---|
| **`verify`**（既定・動作確認用） | 署名のみ（公証なし） | **署名なし** | 作らない | **ゼロ** | **全部**（alpha / beta も可）。ただし **master の祖先の commit だけ**（`expected_editor_sha` を省いたときは dispatch した ref の先端で確かめる） |
| **`sign-check`**（署名の確認） | 署名のみ（既定 `notarize=false`）／ **署名 + 公証**（`notarize=true`） | **Artifact Signing で全 PE 署名** | 作らない | **定額**（月 5,000 署名の枠の中） | 全部。ただし `expected_editor_sha`・`expected_version` が必須で、**master の祖先の SHA だけ** |
| **`full`**（完全） | 署名 + 公証 | Azure Artifact Signing で全 PE 署名 | 作る | 定額（月 5,000 署名の枠の中） | **rc 以降**（下記） |

**`notarize`**: `false`（既定）/ `true`（`mode=sign-check` のとき macOS の公証・staple・`latest-mac.yml` 再生成・`--expect notarized` 検証まで実行する。`mode=full` はこの入力に関わらず常に公証し、`mode=verify` で `true` を渡すと `prepare` の `Guard build mode` が拒否する）

**`platforms`**: `all`（既定）/ `mac` / `win` / `linux`

**`win_signer`**（Windows の署名者・Part I）:

| win_signer | 署名 | 使える mode |
|---|---|---|
| **`artifact-signing`**（既定） | Azure Artifact Signing（`nayutasigning`・プロファイル `maplateditor`）。依存を入れない署名専用ジョブ 3 つが署名する | `full`・`sign-check` |

`mode=full`・`sign-check` は、`expected_editor_sha` が **origin/master の祖先**でなければ prepare の最初の step で止まる（#140）。
`mode=verify` も同じく止まる（Mac の署名を行うため）。`expected_editor_sha` を省いた verify は dispatch した ref の先端を確かめるので、
**dispatch では**、master に入っていない作業ブランチの署名つきビルドは CI では作れない（加えて environment `release` のブランチの制限が
master 以外の ref からの dispatch を拒む）。push（master・glm52・foss4g-hiroshima）のビルドは祖先を確かめない（push は Mac の
Developer ID 署名だけで、Windows は署名しない）。merge の前の確かめは手元の `electron-builder --dir`（署名なし）で行う。

`mode=full` が使えるバージョン:

- `1.0.0-rc1` / `2.0.0-rc.3` のように **prerelease 識別子が `rc` 始まり** → 任意のブランチで可
- `1.0.0` のような **正式版** → **master ブランチ限定**
- `1.0.0-alpha1` / `-beta2` → **拒否**（`mode=verify` を使うこと）

### 実行手順

1. [Actions → Build and Release](https://github.com/code4history/MaplatEditor/actions/workflows/build.yml) を開く
2. 右上の **Run workflow** → ブランチを選ぶ → **mode** と **platforms** を選んで Run workflow
3. build-mac / build-win が **承認待ち（Review deployments）**になる → 黄色の表示をクリックし、`release` にチェックして **Approve and deploy**
   - dispatch 実行では mode に関わらず environment `release` を使う（Mac 署名に証明書が要るため）
   - `win_signer=artifact-signing` では、続いて署名専用ジョブ 3 つ（`sign-win-payload`・`sign-win-uninstaller`・`sign-win-installer`）が
     **1 つずつ承認待ちになる**（1 回の実行で承認は最大 4 回）。承認の前に run の表示名（`dispatch mode=… signer=… sha=… ver=…`）が
     自分の起動と一致することを確かめる（親の作業場所の承認スクリプトは表示名を照合してから承認する）
   - `run-name`（`dispatch mode={0} signer={1} sha={2} ver={3}`）には `notarize` を含めない（承認スクリプトの完全一致照合を維持するため）。したがって、**同じ SHA で `notarize=false` と `notarize=true` の `mode=sign-check` を同時に未完了で走らせないこと**（一致する未完了の run が 2 本以上あると承認スクリプトは安全のため停止する）
4. 完了後の確認:
   - **Artifacts**: mac-artifacts（.dmg / .dmg.blockmap / .zip / .zip.blockmap / latest-mac.yml。zip は自動更新〔Squirrel.Mac〕用・Part J）、win-artifacts（Setup.exe / .exe.blockmap / latest.yml）、linux-artifacts（.AppImage / latest-linux.yml〔x64〕/ latest-linux-arm64.yml〔arm64・#222〕）。latest-mac.yml には macOS 13 の下限 `minimumSystemVersion: 22.0.0`（Darwin の版。#348）が入る
   - 包装の後に、3 OS とも実行ファイルの fuse を読み `electronFuses` と照らす（`scripts/release/read-electron-fuses.mjs`）。prepare は同梱の Electron が同じメジャーの最新か確かめ、`mode=full` で古ければ止まる（`scripts/release/check-electron-latest.mjs`。止まったら package.json と lock を上げ、その commit で full をやり直す）
   - `mode=full` かつ `platforms=all` のときだけ **Releases に draft** ができる → 内容を確認して人間が Publish する（自動公開はしない）
5. 署名の確認（任意・初回推奨）:
   - Mac: `codesign -dv --verbose=2 MaplatEditor.app` / 公証まで見るなら `spctl -a -vv MaplatEditor.app`（`accepted` / `Notarized Developer ID`）
   - Windows: Setup.exe を右クリック → プロパティ → **デジタル署名**タブ

DMG は x64・arm64 の両方で次を確かめる。署名ありなら `codesign` が成功し、表示の先頭の
`Authority=` は `Developer ID Application:` になる。`full` では staple と Gatekeeper の判定も必要になる。

```bash
codesign --verify --strict --verbose=2 "<配布物>.dmg"
codesign -dv --verbose=2 "<配布物>.dmg"
xcrun stapler validate "<配布物>.dmg"
spctl -a -t open --context context:primary-signature -v "<配布物>.dmg"
```

`stapler validate` は `The validate action worked!`、`spctl` は `accepted` と
`source=Notarized Developer ID` が成功条件。CI の「Verify the DMGs」はこれらの終了コードも確認する。
`full` では、staple 後に DMG の blockmap と `latest-mac.yml` の sha512・size を再生成してから照合し、
自動更新用 zip 2 本を展開した `MaplatEditor.app` にも `stapler validate` を実行する。
手元で同じ一式を照合するには `node scripts/notarize/verify-dmg.mjs <配布物のディレクトリ> --expect notarized`、
署名だけなら `--expect signed` を使う。公証スクリプトの実行環境は Node.js 22.12 以上が必要。

### よくある使い分け

| やりたいこと | mode | platforms |
|---|---|---|
| 配布物を一式作る | `full` | `all` |
| 動作確認だけ（課金ゼロ） | `verify` | `all` |
| Apple の公証が復旧したので **Mac だけ焼き直す** | `full` | `mac` |
| Mac の署名だけ試す | `verify` | `mac` |
| Win の署名だけやり直す | `full` | `win` |
| Win のビルドが通るかだけ見る | `verify` | `win` |
| Linux だけ | どちらでも | `linux` |
| Windows の Artifact Signing の経路だけを本番の前に確かめる（SAC の確認用の Setup.exe を作る） | `sign-check`（`notarize=false`） | `all` |
| RC 前に Mac の公証・staple まで確かめる（または Windows の Artifact Signing と同じ run で確かめる） | `sign-check`（`notarize=true`） | `mac`（または `all`） |

**`platforms` を絞れることの意味**: Apple の公証待ちが発生したときは `mac` + `full` で Mac だけ作り直し、Windows は前回の Artifacts を流用すればよい。

## Part E: 仕様メモ（運用者向け）

- **push（master / glm52 / foss4g-hiroshima）は Mac のみ Developer ID 署名（公証なし）・Win / Linux は無署名**。最初の署名の導入時の「push は全プラットフォーム無署名」は 2026-08-21 に部分差し戻しした（Mac 証明書2点を `ci` にも配置 — Part C-2）。glm52 のみ Hardened Runtime なしの署名プロファイルになる（設計で受容済みの差。公証経路の無いテストビルドのため利用上の差はない）
- Windows の署名は electron-builder のフックで行うため、latest.yml と .exe.blockmap は**署名済みのバイナリから**作られる（electron-builder はインストーラーを署名してから blockmap と latest.yml を計算する）。`scripts/` の下の `resign-update-metadata.mjs` による再計算は冪等な安全網として残している
- Linux（AppImage）は署名なし（現行方針）
- 証明書の期限が切れたら: Apple → Part A をやり直して secrets 1・2 を **`release` と `ci` の両方**で更新する（push ビルドでも Mac を署名するために2箇所へ置いた運用コスト）
- `ci` 側の誤登録・期限切れ後の未更新は **push ビルド（build-mac）を毎回失敗させる（意図された fail-fast — 無署名で黙って続行しない）**。復旧 = Part A で .p12 を書き出し直し → `ci` と `release` の両方へ再登録 → 失敗した run を `gh run rerun`

## Part F: 公証が終わらないとき（2026-08-07 に実際に遭遇）

Apple の公証は通常15分以内に終わるが、キューに滞留して何時間も `In Progress` のまま返らないことがある
（初回の Developer ID 提出で 7 時間超を実測）。**署名・アップロードが成功していれば、こちらの設定の問題ではない。**

失敗時は作業者（エージェント）が `gh run view <run-id> -R code4history/MaplatEditor --log-failed` で確認する。
`@electron/notarize` 3.x が返すエラーは省略せず記録され、`Invalid` の診断は
`Diagnostics from notarytool log:` の節から読める。コード・entitlements・署名順序の問題は修正し、
Apple Developer の規約への同意や証明書の期限・失効への対処が必要な場合は人間に戻す。

**待てないとき**は `mode=verify` で署名済み・未公証の DMG を作り、動作確認を進められる。
`full` の `build-mac` は最大 120 分で終了する。公証は x64・arm64 の `.app` と DMG の計 4 回で、
実行時間が 80 分を超えた場合は上限を見直す。

### DMG の公証・検査が失敗した場合の焼き直し

1. `.app` の公証が通り、「Notarize and staple the DMGs」または「Verify the DMGs」が失敗した場合、
   作業者（エージェント）が同じ run の失敗したジョブを再実行する。

   ```bash
   gh run rerun <run-id> -R code4history/MaplatEditor --failed
   ```

   `build-mac` とその後続の `release` が走り直す。Windows の署名専用ジョブは走り直さない。
   人間の environment 承認は `platforms=all` で build-mac と release の **2 回**、
   `platforms=mac` で build-mac の **1 回**になる。

2. Apple の受付が滞っていて再実行しても終わらない場合、復旧を待つ。
   同じ run の Windows・Linux 成果物が残る間（full の win-artifacts は **30 日**保持）は 1 の再実行で
   既存成果物を使って draft Release を作る。成果物が消えていたら新しい `mode=full platforms=all` を実行する。
   すでに draft Release があり Mac の分だけを替える場合は `mode=full platforms=mac` で焼き直す。
   この run は Release を作らないため、作業者（エージェント）が DMG・zip・blockmap・latest-mac.yml の一式を
   draft の同名 asset と差し替える。

   ```bash
   gh release upload v<版> <DMG・zip・blockmap・latest-mac.yml> -R code4history/MaplatEditor --clobber
   ```

   公開前の draft への差し替えであり、公開の承認は人間が行う。Mac だけの焼き直しでは build-mac の承認が 1 回必要。

DMG の公証 step が失敗すると「Upload macOS artifacts」は走らず、build-mac が失敗した run では
release も走らない。未 staple の DMG を手元で処理して差し替える手順は使わず、上記の再実行を使う。

## Part H: Windows の全 PE 署名（2026-10-03）

### なぜ

v1.0.0 は Setup.exe しか署名していなかったため、Windows 11 の**スマート アプリ コントロール（SAC）**が
インストール後の `MaplatEditor.exe` を「発行元を確認できない」として止めた。SAC は exe だけでなく **DLL も止める**。
∴ 配布物に入る Windows PE をすべて署名する（Microsoft 署名済みの `d3dcompiler_47.dll`・`dxil.dll` は再署名しない）。

### 署名されるもの（1 アーキテクチャあたり）

| 種類 | ファイル | 署名 |
|---|---|---|
| アプリ本体 | `MaplatEditor.exe` | 毎回（中身が毎リリース変わる） |
| Electron の DLL | `ffmpeg.dll`・`libEGL.dll`・`libGLESv2.dll`・`vk_swiftshader.dll`・`vulkan-1.dll`・`dxcompiler.dll` | 毎回（全 PE を署名する） |
| 昇格ヘルパー | `resources/elevate.exe`（x64/arm64 で同じファイル） | 毎回（全 PE を署名する） |
| ネイティブモジュール | `resources/app.asar.unpacked/node_modules/extract-zip/index.win32-<arch>-msvc.node`（その CPU 向けだけを同梱） | 毎回（全 PE を署名する） |
| NSIS プラグイン | `StdUtils.dll`・`System.dll`・`UAC.dll`・`WinShell.dll`・`nsDialogs.dll`・`nsExec.dll`・`nsis7z.dll`（x64/arm64 で共通） | 毎回（全 PE を署名する） |
| アンインストーラー | `Uninstall MaplatEditor.exe` | 毎回 |
| インストーラー | `MaplatEditor-Windows-<版>-<arch>-Setup.exe` | 毎回 |

### 仕組み

- `electron-builder.config.cjs` が `win.signtoolOptions.sign` に `scripts/win-sign/win-sign.cjs` の関数を渡す。
  electron-builder はファイルごとにこれを呼ぶ（`signExts: ['.dll', '.node']`・`signingHashAlgorithms: ['sha256']` で 1 ファイル 1 回）。署名ジョブが各 PE に署名する
- NSIS プラグインは makensis が埋め込むためフックを通らない。`beforePack` で NSIS ツールセットを複写し、
  使うプラグインを用意してから `ELECTRON_BUILDER_NSIS_DIR` / `ELECTRON_BUILDER_NSIS_RESOURCES_DIR` で使わせ、署名ジョブへ渡す
- 環境変数 `WIN_SIGN_MODE`: `off`（既定・何もしない）/ `collect`（署名せず記録し、署名対象を `<SHA-256>.pe` として複写）
- build.yml は全経路でまず `collect` でビルドし、コーデック検査と**署名の網羅検査**
  （`scripts/win-sign/verify-win-sign-coverage.mjs`。インストーラーを入れ子まで展開し、全 PE がフックに渡ったかを照合）を通す。
  署名対象は Azure Artifact Signing の専用ジョブへ渡し、後続の pack ジョブが署名済みファイルへ差し替えて成果物を組み立てる

### 手元での確かめ方

```bash
WIN_SIGN_MODE=collect WIN_SIGN_RECORD_FILE=$PWD/release/win-sign-record.jsonl WIN_SIGN_COLLECT_DIR=$PWD/release/win-sign-collect pnpm run dist:win
node scripts/win-sign/verify-win-sign-coverage.mjs --record release/win-sign-record.jsonl \
  release/<版>/MaplatEditor-Windows-<版>-x64-Setup.exe release/<版>/MaplatEditor-Windows-<版>-arm64-Setup.exe
```

Apple Silicon の Mac で Rosetta が無い場合、既定の NSIS（3.0.4.1）の makensis が x86_64 専用のため起動しない。
その場合は `pnpm run dist:win -c.toolsets.nsis=1.2.1`（NSIS 3.12・arm64 ネイティブ）で代用できる
（同梱される PE の顔ぶれは同じ。CI の Windows ランナーは既定の NSIS で作る）

## Part I: Azure Artifact Signing の署名専用ジョブ（2026-10）

### 何が変わったか

- Windows の署名は **Azure Artifact Signing** を使う（`win_signer=artifact-signing`）。
  定額（Basic・**月 5,000 署名**）で、署名ごとの課金が無い。アカウント `nayutasigning`（Japan East・エンドポイント
  `https://jpe.codesigning.azure.net`）・証明書プロファイル `maplateditor`。証明書の Subject は
  `CN="Nayuta, Inc.", O="Nayuta, Inc.", L=Osaka-shi, S=Osaka-fu, C=JP`（2026-10 の確認の実行・run 38271126518）
- 葉の証明書は **3 日ごとに替わる**（有効期間 3 日）。タイムスタンプ（`http://timestamp.acs.microsoft.com`）があるので、
  期限が切れても署名は有効なまま。∴ 署名者の照合は葉の thumbprint ではなく、DN の属性と上位（PCA・ルート）の thumbprint で行う

### 署名専用ジョブの構成

OIDC の要求口（`id-token: write`）はジョブの間ずっと開いている。依存（electron-builder とその依存）を入れたジョブに持たせると、
依存のどこかが乗っ取られたときに署名トークンを取られる。∴ **署名は依存を入れないジョブだけが行う**。

| 段 | ジョブ | id-token | 中身 |
|---|---|---|---|
| 0 | `prepare` | なし | 祖先の確認・`win_sign_path` の算出・ガード |
| 1 | `build-win` | なし | `WIN_SIGN_MODE=collect` で作り、検査（コーデック・網羅）を通し、payload（unpacked の PE・NSIS プラグイン・`elevate.exe`）を `<SHA-256>.pe` で並べる |
| 2 | `sign-win-payload` | **あり** | 署名専用（上限 26 本。実測 22 本＋余裕 4。下の「件数の上限の実測」） |
| 3 | `pack-win-1` | なし | 署名済みを照合して書き戻し、`prepare-nsis-toolset.mjs` → `--prepackaged` で作り直し、アンインストーラーを並べる。payload の署名の記録を `win-signing-records-payload` に積み直す |
| 4 | `sign-win-uninstaller` | **あり** | 署名専用（上限 2 本） |
| 5 | `pack-win-2` | なし | 署名済みのアンインストーラーに差し替えて作り直し、インストーラーを並べる。記録を `win-signing-records-uninstaller` に積み直す |
| 6 | `sign-win-installer` | **あり** | 署名専用（上限 2 本） |
| 7 | `finalize-win` | なし | 署名済みの Setup.exe・`latest.yml`・blockmap、網羅検査（`--authenticode --signer artifact-signing`）、`win-artifacts`。記録を `win-signing-records-installer` に積み直す |
| 8 | `verify-win-install (x64)`・`(arm64)` | なし | 自分のアーキテクチャの Setup.exe を入れて全 PE の署名を確かめ、起動して 10 秒生きていることを確かめ、消す（2 脚の matrix・`fail-fast: false`）。x64 の脚はさらに署名した集合と配布物の突き合わせを行う（下の節） |

- 署名専用ジョブ 3 つは step の列が完全に同じ（違いは `IN_ARTIFACT`・`OUT_ARTIFACT`・`MAX_FILES` だけ）。checkout・pnpm・
  setup-node を持たず、リポジトリのコードを実行しない。入力は「直下の `<SHA-256>.pe` だけ・件数の上限・中身の SHA-256 が名前と一致・
  先頭が MZ・ディレクトリとリンクが無い」を確かめてから署名し、実行しない。規則の正本は `scripts/win-sign/signing-job-rules.mjs`
- `--prepackaged` では electron-builder の `beforePack` が呼ばれないので、NSIS ツールセット（署名済みのプラグイン）の用意は
  electron-builder の前の step（`scripts/win-sign/prepare-nsis-toolset.mjs`）が行う。用意が無いまま NSIS の出力を署名しようとすると
  `win-sign.cjs` が落ちる（fail-closed）
- 署名済みを戻すときは「署名と TimeDateStamp を除いた中身が署名前と一致」「Authenticode が Valid」「署名者が
  `scripts/win-sign/signer-identity.json` の `artifact-signing`」を確かめる。Artifact Signing の署名結果は各ジョブの artifact で引き継ぐ
- 承認の回数: 1 回の実行で最大 4 回（開始時の build-mac＋build-win・署名専用 3 つ）
- 受け渡しの artifact の保持は 1 日。`win-artifacts`（Setup.exe・blockmap・`latest.yml`）と署名の記録の積み直し
  `win-signing-records-{payload,uninstaller,installer}`（中身は `signing-record.json` 1 つ）は `sign-check` で 3 日・`full` で 30 日
- 署名回数（1 回の実行）: 上限は 30 本（26＋2＋2）。実績は 26 本（22＋2＋2。下の「件数の上限の実測」の run）

### 署名した集合と配布物の突き合わせ（`verify-win-install (x64)`）

署名専用ジョブが署名した PE がすべて配布物（Setup.exe 2 本）の中にあること、配布物の中の PE で Microsoft 以外が署名したものが
すべて署名専用ジョブの記録にあることを、依存を入れないジョブで機械的に確かめる（`scripts/win-sign/verify-win-sign-set.mjs`。
Node の組み込みとランナーの画像の 7-Zip だけを使う）。

- **S**（署名した集合）= 3 つの `win-signing-records-*` の `signing-record.json` の `out`（署名後の SHA-256）の和集合。全件 `status: Valid`・
  `in`・`out` が 64 桁の hex・uninstaller と installer の記録はちょうど 2 件
- **D**（配布物の集合）= Setup.exe そのものの SHA-256 と、Setup.exe を 7-Zip で展開し、中の `*.7z`（アプリの書庫）をさらに展開して得た
  全 PE（拡張子でなく中身で判定）の SHA-256
- **判定 A**: `S \ D` が空。1 件でもあれば赤（署名したのに配布物に無い ＝ 配布物の外で使える署名済みの PE が作られた）
- **判定 B**: D の PE のうち、Authenticode の署名者が Microsoft でないものはすべて S にある（逆向きの網羅）
- **「署名した集合と配布物の差が 0」はこの A・B の両方が緑であること**。Microsoft 署名の PE（`d3dcompiler_47.dll`・`dxil.dll`。
  アーキテクチャごとに 2 本）は S に入らないので、素の `D \ S` は 0 にならない
- 出力（`|S|`・`|D|`・`|S∩D|`・`S \ D` の一覧・判定 B の外れの一覧・7-Zip の版）は JSON で標準出力と job summary に出る。赤なら exit 1
- 記録の読み元は保持 1 日の `win-signed-*` ではなく、pack-win-1・pack-win-2・finalize-win（どれも id-token を持たない）が download の直後に
  積み直した `win-signing-records-*`。承認が夜をまたいで 24 時間を超えても x64 の脚の download が落ちない（release は
  `verify-win-install` の success を要るので、ここが落ちると draft Release が作られない）
- 手元で確かめるとき（Mac・`pwsh` なし）は `--sevenzip /opt/homebrew/bin/7zz --no-authenticode` で判定 A だけを行う。
  `--no-authenticode` は CI の step では使わない（smoke `win-sign-set-match` が断言する）

### 件数の上限の実測

- `sign-win-payload` の `MAX_FILES` は **実測 N ＋ 余裕 4**。N は master の `sign-check` の `sign-win-payload` のログ `入力: N 本`。
  余裕 4 は、アーキテクチャごとにネイティブの `.node` が 1〜2 本増える依存の追加で RC が止まらないための幅
- 2026-11-06 の実測: https://github.com/code4history/MaplatEditor/actions/runs/42221372217（`4e2e9e90`・Electron 43.8.6・1.2.0）で
  **N = 22**（`入力: 22 本`・`署名 22 本: すべて Valid`。1.2.0 の full と同じ）∴ `MAX_FILES = 26`
- 上限は「1 回の承認で署名される本数」の天井であって、本当の歯止めは上の判定 A（集合の差）
- **Electron の大きい版上げ（45 以降）の後は PE の集合が変わる**（ANGLE の DLL が消えるなど）ので、その直後の `sign-check` で N を測り直し、
  `MAX_FILES` と smoke の `SIGN_JOBS` を N ＋ 4 に直す。N が 30 を超えたら、増えた PE を `signing-record.json` の `in` と build-win の記録で
  特定してから決める（理由が分からないまま緩めない）

### `sign-check` の使い方

`mode=sign-check`・`platforms=all`・`win_signer=artifact-signing`・`expected_editor_sha`（master の祖先）・`expected_version` で起動する。
Mac は署名のみ（公証なし）・Windows は本番と同じ経路で全 PE を署名・draft Release は作らない。できた `win-artifacts` の Setup.exe で
SAC（スマート アプリ コントロール）の確認を行う（保持 3 日）。

### 身元確認の期限

Artifact Signing の法人の身元確認には期限があり、切れると証明書の更新と署名が止まる（**60 日前から通知**。Microsoft Learn の FAQ）。
期限の日付と通知の宛先は Azure ポータル（アカウント `nayutasigning` → Objects → Identity validations）で確かめる
（本書の作成時点では未確認。確かめたらここに書く）。

### アンインストーラーの再現性（同じ入力から 2 回作って同じ中身になるか）の判定

署名済みのアンインストーラーへの差し替え（段 5）は、段 3 と段 5 で作ったアンインストーラーが「署名と TimeDateStamp を除いて同じ」
ことを前提にする。決定的にする手当て: NSIS ツールセットの複写で mtime を保つ・比較で TimeDateStamp を除く。
**判定は Windows の runner での測定（一時の workflow で測る）待ち**。不成立なら段 3〜5 を 1 つのジョブにまとめる縮退
（署名専用ジョブに依存を入れない構成の例外。残るリスクをここに書く）へ進む。なお pack-win-2 が「差し替えられなかったアンインストーラー」を赤にするので、
不成立のまま署名済みでない成果物が出ることは無い。

**実測（2026-10-30・1.2.0-rc.2 の run 40789858962・40945342825）: 手当てが足りず不成立だった。** pack-win-2 が 2 回とも
「前の phase（uninstaller）の would-sign が残っている」で止まった（1 回目は x64・arm64 とも、2 回目は arm64 だけ）。
両 run の pack-win-1 のアンインストーラーを展開すると、解凍後の NSIS ヘッダーは大きさも文字列の集合も同じで、**言語の並びだけ**が違った。
app-builder-lib（26.17.0。26.18.1 でも同じ）は LangString のファイル `messages.yml`・`assistedMessages.yml` を並行に書き出して
**書き終えた順に** `!include` する。makensis は先に現れた LangString の言語の並びで言語表を作り、2 つの yml は言語の並びが違うため、
どちらが先に書き終わるかでアンインストーラーのバイト列が変わる（x64 / arm64 の別ではなく、ビルドごとの当たり外れ）。
手当て: `scripts/win-sign/nsis-message-order.cjs` が取り込みを呼んだ順（messages → assistedMessages）に直列にする
（`electron-builder.config.cjs` が Windows 署名の有効なビルドで入れる。上流の形が変わったら落ちる）。
検査: `node scripts/win-sign-nsis-message-order-smoke.mjs`（実物の NsisTarget でスクリプトの順を確かめる。makensis は動かさない）。

### 署名履歴の確かめ方

**(i) GitHub の側**: Artifact Signing の経路の各 run で、署名専用ジョブ 3 つ（`sign-win-payload`・`sign-win-uninstaller`・
`sign-win-installer`）の **job summary に署名の記録の表**（`in`＝署名前の SHA-256・`out`＝署名後の SHA-256・`status`）が出る。
受け渡しの artifact（`signing-record.json` を含む）は 1 日で消えるが、job summary と run のログはリポジトリの保持期間の間残る。
配布物の PE の SHA-256 を `out` の列と照らせば、その PE をどの run が署名したかが分かる。

```zsh
gh run view <run の ID> -R code4history/MaplatEditor --json jobs --jq '.jobs[] | select(.name | startswith("sign-win-")) | {name, conclusion, url}'
# 各ジョブの URL の Summary に表がある（gh は job summary を取り出せないのでブラウザで見る）
```

**(ii) Azure の側**: アカウント `nayutasigning` の**診断設定**（Diagnostic settings）で、ログの分類 **Sign Transactions** を
送り先（ストレージ アカウント・Event Hubs・パートナーのソリューション）へ送ると、署名の 1 回ごとの記録が残る。
手順: Microsoft Learn「[Access signed transactions in Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-sign-history)」
（2026-10-17 に確認。ストレージ アカウントの例では、設定から 10〜15 分後にコンテナー `insights-logs-signtransactions` に入る）。
ストレージは Artifact Signing と別に課金される。**設定するかは人間の判断**（外部アカウントの操作。本書では手順だけを示し、設定は求めない）。

### 残るリスク（セキュリティレビューの入力）

- **アンインストーラーの再現性が成り立たないときの縮退（段 3〜5 を 1 つのジョブ `pack-sign-win` にまとめる）を選んだ場合**、そのジョブは electron-builder の依存を入れたまま
  `id-token: write` を持つ ＝ 依存が乗っ取られると署名トークンを取られうる。2026-10-17 の時点では縮退していない（`build.yml` に
  `pack-sign-win` は無い）
- 署名専用ジョブの拒否語（`signing-job-rules.mjs`）は完全にはできない（文字列の連結・別名で組み立てた呼び出し等）。shell を pwsh に絞り、
  `&` の対象と GITHUB_ENV へ書ける名前を許可リストにしたうえでの残り。step の列の SHA-256 固定は今後の課題として残す

## Part J: 自動更新（electron-updater）の基盤（#141）

- アプリは `electron-updater` を持つ（`electron/services/UpdateService.ts`）。確認の起動・知らせる UI・設定の項目は別の作業で足す
- 更新元は GitHub の `code4history/MaplatEditor` の Releases だけ（`electron-builder.config.cjs` の `publish`。ビルドは
  `--publish never` のままで、この設定は electron-builder が `resources/app-update.yml` を書くために要る）。
  `allowPrerelease: false` なので「最新のリリース」（prerelease を含まない）だけを見る。
  `allowDowngrade: false` なので古い版へは戻さない。製品では更新元を環境変数・設定・引数で替えられない
- mac: Squirrel.Mac は zip を要るので、`mac.target` に zip（x64・arm64）を足した。`latest-mac.yml` は両 arch の zip を指す
- Windows: `latest.yml` に x64 と arm64 の Setup.exe が名前に arch を含んで載り、electron-updater が `process.arch` で選ぶ
- Windows の署名者の照合: `app-update.yml` の `publisherName` は `scripts/win-sign/signer-identity.json` の
  `artifact-signing.publisherSubject`（`Get-AuthenticodeSignature` の Subject の文字列そのもの）。electron-updater はキー名を
  正規化せずに全キーの値を比べるので、**文字列を加工しない**（`S` を `ST` にしただけで Windows の全更新が拒まれる）。
  `verify-win-install` が、入った `app-update.yml` の `publisherName` と、インストールに使った Setup.exe の生の Subject
  （electron-updater と同じ `powershell.exe` のコマンドで取る）を文字列で比べ、job summary に並べて出す
- **署名者の名義を変えるとき**: 配布済みのアプリの `publisherName` は古いまま ∴ 新しい名義で署名した版への更新は旧版で拒まれる。
  名義を変える前に、旧名義と新名義の両方を `publisherName` の配列に入れた版を 1 つ出す
