# 署名付きリリースビルドの手順

この文書は現在の `Build and Release` workflow に合わせた運用手順です。Windows の署名は Azure Artifact Signing のみを使います。

## GitHub Actions の secrets

`release` environment に次の secrets を登録します。

| Secret | 用途 |
|---|---|
| `APPLE_CERT_BASE64` | Developer ID Application 証明書（.p12）の base64 |
| `APPLE_CERT_PASSWORD` | .p12 の書き出し時に設定したパスワード |
| `APPLE_ID` | Apple ID |
| `APPLE_APP_SPECIFIC_PASSWORD` | Apple のアプリ用パスワード |
| `APPLE_TEAM_ID` | Apple Developer の Team ID |
| `AZURE_CLIENT_ID` | Azure Artifact Signing の workload identity |
| `AZURE_TENANT_ID` | Azure tenant ID |
| `AZURE_SUBSCRIPTION_ID` | Azure subscription ID |

Mac の push ビルドで署名するため、`APPLE_CERT_BASE64` と `APPLE_CERT_PASSWORD` は environment `ci` にも登録します。秘密値はチャットやリポジトリに記載しないでください。

## Part D: 署名付きビルドの実行

`master` の `Build and Release` workflow を `workflow_dispatch` で実行します。

| mode | macOS | Windows | Release |
|---|---|---|---|
| `verify` | Developer ID 署名 | 署名なし | 作成しない |
| `sign-check` | Developer ID 署名。`notarize=true` なら公証も行う | Azure Artifact Signing で全 PE を署名 | 作成しない |
| `full` | Developer ID 署名と公証 | Azure Artifact Signing で全 PE を署名 | draft Release を作成 |

`platforms` で対象を `all`、`mac`、`win`、`linux` から選びます。`sign-check` と `full` は `expected_editor_sha`（40桁の commit SHA）と `expected_version`（`package.json` と同じ版）が必要です。`full` は rc 以降の版に限ります。正式版は `master` から実行してください。

`verify` は署名経路の動作確認用です。公証を行う場合は `sign-check` と `notarize=true` を指定します。`full` は常に公証します。

### DMG の署名と公証を確認する

x64・arm64 の DMG で次を確認します。`codesign` が成功し、署名者は Developer ID Application であること、公証を行った場合は staple 検証が通ることを確認します。

```bash
codesign --verify --strict --verbose=2 "<配布物>.dmg"
codesign -dv --verbose=2 "<配布物>.dmg"
xcrun stapler validate "<配布物>.dmg"
spctl -a -t open --context context:primary-signature -v "<配布物>.dmg"
```

`spctl` の `primary-signature` 検査は公証済み DMG の Gatekeeper 判定に使います。

## Part E: 仕様メモ

push では macOS の Developer ID 署名のみ行い、公証と Release 作成は行いません。Windows は `sign-check` / `full` の実行時だけ署名します。Windows の署名記録 artifact はその実行の署名対象と結果を照合するための監査記録です。

## Part F: 公証が終わらないとき

Apple の公証がキューに滞留して `In Progress` のまま返らない場合は、GitHub Actions の失敗ログと `Diagnostics from notarytool log:` を確認します。証明書や規約への対応が必要な場合は管理者が対応します。

`.app` の公証が通り、「Notarize and staple the DMGs」または「Verify the DMGs」が失敗した場合は、同じ run の失敗したジョブを再実行します。再実行は失敗したジョブに限り、`gh run rerun <run-id> -R code4history/MaplatEditor --failed` を使います。公証を含む full の署名・公証段階は合計 **2 回**までにし、失敗が続く場合はログを調べて対応します。win-artifacts の保持期間は **30 日**です。すでに draft Release があり macOS 成果物だけを差し替える場合は、再検査後に `gh release upload v<版> <成果物> -R code4history/MaplatEditor --clobber` を使います。draft への差し替えは公開前の作業で、公開は人間が行います。公証・検査に失敗した未 staple DMG をそのまま配布しません。

## Part G: 証明書の有効期限

Apple Developer ID 証明書の期限が切れた場合は、新しい証明書を発行して `APPLE_CERT_BASE64` と `APPLE_CERT_PASSWORD` を `release` と `ci` の両方で更新します。

## Windows の署名経路

`sign-check` と `full` では、ビルド段階で署名対象の PE を列挙し、署名専用ジョブが Azure Artifact Signing で署名します。後続の Windows パッケージ段階で署名済みファイルを照合して取り込み、最終インストーラー内の署名者と対象集合を検証します。署名専用ジョブだけが Azure の OIDC token を要求します。

`verify` と push ビルドでは Windows 署名を行いません。macOS の署名と公証の資格情報は引き続き Apple の経路で使います。

## 運用メモ

- Windows の署名済みファイルを保存する GitHub Release キャッシュは、現在の workflow から参照しません。この変更では既存の Release や asset を削除しません。
- Windows 署名の秘密情報は Azure の workload identity に必要な 3 項目だけです。廃止した SSL.com 用 secrets は `ES_USERNAME`、`ES_PASSWORD`、`ES_CREDENTIAL_ID`、`ES_TOTP_SECRET` です。GitHub environment からの削除は管理者が行ってください。
- `win-sign-records-*` artifact は署名済みファイルのキャッシュではなく、今回の実行で署名した対象と結果の検証記録です。
