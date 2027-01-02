// 地図 / ベースマップ / アプリ管理の画面内 UI 微修正。
//
//   S1    defaultApp の httpSettings は現行値のまま（②読み込み時の欠落補完を動かさない）
//   S2    新既定は NEW_APP_HTTP_OVERRIDES 1 箇所に集約され、適用点は newAppDocument だけ
//   S3    AppEdit.vue の <ContextHelp タグ数 = 14（アプリの書き出しを小窓にした変更で +1）
//   S4    MapEdit.vue の merc <p> 廃止 / <ContextHelp タグ数 = 18
//   S5   BaseMapEdit.vue の <ContextHelp タグ数 = 10
//   S6   共通 7 説明の field_help.* への 1 本化（移送元 7 キーは 11 言語から消滅・値は不変）
//   S7   appedit.manifest_settings がラテン語 manifest を含まない（ja/ko/zh/zh-TW/th）
//   S8   新設 10 キーが 11 言語すべてに非空で存在する
//   S9   .preview-lang の絶対配置 CSS が残っていない
//   S10  人間検証ハーネスの案内文が凍結後 UI に合っている
//   S11  本タスクが新設する 2 ファイルに凍結属性名のリテラルが 0 件
//   S12  データスキーマ属性の増減がゼロ（httpSettings のキー集合不変 + MC7b の件数不変）
//   S13   キャッシュの PWA 従属が watch ではなく onPwaToggle 内の recordHistory 前にある
//
// 属性名について: 本ファイルは scripts/ 配下にあり、smoke の凍結カウント（MC5）が
// src / electron / scripts / tests / public を走査して属性名の絶対数を assert する。
// ∴ **凍結属性名を literal で書かない**。断片から組み立てる（下の FROZEN_RANGE_ATTRS）。
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { readViewSource } from "./lib/mapedit-bundle.mjs";

const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);
const readSrc = async (rel) => readViewSource(rel, projectRoot);
const count = (haystack, needle) => haystack.split(needle).length - 1;

// 凍結属性名（range-vocabulary-smoke の走査に引っかからないよう断片から組み立てる。上のコメント参照）
const FROZEN_RANGE_ATTRS = [
  "coverage" + "LngLats",
  "envelope" + "LngLats",
  "appCoverage" + "LngLats",
];

const APP_EDIT = "src/views/AppEdit.vue";
const MAP_EDIT = "src/views/MapEdit.vue";
const BASE_MAP_EDIT = "src/components/basemap/BaseMapEdit.vue";
const HUMAN_CHECK = "tests/e2e/app-source-human-check.spec.ts";
const SELF_SMOKE = "scripts/editor-ui-help-and-defaults-smoke.mjs";
const SELF_E2E = "tests/e2e/editor-ui-help-and-defaults.spec.ts";

const appEditVue = await readSrc(APP_EDIT);
const mapEditVue = await readSrc(MAP_EDIT);
const baseMapEditVue = await readSrc(BASE_MAP_EDIT);
const mercTileSetModalVue = await readSrc("src/components/mapedit/MercTileSetModal.vue");

const localesDir = path.join(projectRoot, "public/locales");
const langs = (await readdir(localesDir, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
assert.equal(langs.length, 11, `expected 11 locale directories, found ${langs.length}: ${langs.join(",")}`);
const locales = Object.fromEntries(
  await Promise.all(langs.map(async (l) => [l, JSON.parse(await readSrc(`public/locales/${l}/translation.json`))])),
);

// ---------------------------------------------------------------------------
// S1 : defaultApp() の httpSettings は現行値のまま
//   ②（読み込み時の欠落キー補完 AppEdit.vue:718 以降）を兼ねているため、ここを動かすと
//   既存アプリ・取り込みアプリの解釈が変わる（tests/e2e/editor-shell.spec.ts が依存）
// ---------------------------------------------------------------------------
/**
 * defaultApp() の httpSettings の既定のブロックを取り出す。
 * 既定と読み込みの規則は src/utils/appHttpSettings.ts の defaultAppHttpSettings() へ移した（画面の読み方を
 * Vue の外で試せるようにするため）。defaultApp() がそれをそのまま使うことと、その返り値のブロックを見る
 */
function extractDefaultAppHttpSettings(source, utilSource) {
  const fnStart = source.indexOf("const defaultApp = (): AppDocument => ({");
  assert.notEqual(fnStart, -1, "AppEdit.vue must keep `const defaultApp = (): AppDocument => ({`");
  const fnEnd = source.indexOf("\n});", fnStart);
  assert.ok(
    source.slice(fnStart, fnEnd).includes("httpSettings: defaultAppHttpSettings(),"),
    "defaultApp() must take httpSettings from defaultAppHttpSettings()",
  );
  const utilStart = utilSource.indexOf("export function defaultAppHttpSettings(): AppHttpSettings {");
  assert.notEqual(utilStart, -1, "src/utils/appHttpSettings.ts must keep defaultAppHttpSettings()");
  const httpStart = utilSource.indexOf("return {", utilStart);
  assert.notEqual(httpStart, -1, "defaultAppHttpSettings() must return an object literal");
  const bodyStart = utilSource.indexOf("{", httpStart);
  let depth = 0;
  for (let i = bodyStart; i < utilSource.length; i++) {
    if (utilSource[i] === "{") depth++;
    else if (utilSource[i] === "}") {
      depth--;
      if (depth === 0) return utilSource.slice(bodyStart + 1, i);
    }
  }
  throw new Error("defaultAppHttpSettings() block is unbalanced");
}

const DEFAULT_HTTP_SETTINGS = {
  previewPort: "41781",
  pwaManifest: "true",
  overlay: "true",
  enableHideMarker: "true",
  enableMarkerList: "false",
  enableBorder: "true",
  enableCache: "true",
  stateUrl: "true",
  enableShare: "true",
  mapboxToken: '""',
  googleApiKey: '""',
};

const defaultHttpBlock = extractDefaultAppHttpSettings(appEditVue, await readSrc("src/utils/appHttpSettings.ts"));
{
  for (const [key, value] of Object.entries(DEFAULT_HTTP_SETTINGS)) {
    const m = defaultHttpBlock.match(new RegExp(`(^|\\n)\\s*${key}\\s*:\\s*([^,\\n]+)`));
    assert.ok(m, `S1/defaultApp().httpSettings must keep the key ${key}`);
    assert.equal(
      m[2].trim(),
      value,
      `S1/defaultApp().httpSettings.${key} must stay ${value} (② 読み込み時の欠落補完を動かさない)`,
    );
  }
  console.log("  [S1] defaultApp().httpSettings が現行値のまま（11 キー）: PASS");
}

// ---------------------------------------------------------------------------
// S2 : 新既定は 1 箇所に集約、適用点は newAppDocument() だけ
// ---------------------------------------------------------------------------
{
  assert.equal(
    count(appEditVue, "const NEW_APP_HTTP_OVERRIDES"),
    1,
    "S2/NEW_APP_HTTP_OVERRIDES must be declared exactly once",
  );
  assert.equal(
    count(appEditVue, "const newAppDocument"),
    1,
    "S2/newAppDocument() must be declared exactly once",
  );
  assert.equal(
    count(appEditVue, "ref<AppDocument>(newAppDocument())"),
    2,
    "S2/newAppDocument() must be the initializer of both appData and originalAppData",
  );
  assert.equal(
    count(appEditVue, "ref<AppDocument>(defaultApp())"),
    0,
    "S2/no ref<AppDocument>(defaultApp()) may remain (新既定の適用点は newAppDocument() だけ)",
  );
  // 新既定の 3 値（要望 B: PWA/キャッシュ 既定オフ・要望 C: マーカー一覧 既定オン）
  const ovStart = appEditVue.indexOf("const NEW_APP_HTTP_OVERRIDES");
  const ovEnd = appEditVue.indexOf("}", ovStart);
  const ovBlock = appEditVue.slice(ovStart, ovEnd);
  for (const [key, value] of [["pwaManifest", "false"], ["enableCache", "false"], ["enableMarkerList", "true"]]) {
    assert.match(
      ovBlock,
      new RegExp(`${key}\\s*:\\s*${value}\\b`),
      `S2/NEW_APP_HTTP_OVERRIDES.${key} must be ${value}`,
    );
  }
  console.log("  [S2] 新既定 3 値が NEW_APP_HTTP_OVERRIDES 1 箇所へ集約 / 適用点は newAppDocument() のみ: PASS");
}

// ---------------------------------------------------------------------------
// S3 / S4 / S5 : <ContextHelp タグ数
//   変更前: MapEdit 17 / AppEdit 3 / BaseMapEdit 3（MC1）
//   変更後: MapEdit 18 (+1 merc) / AppEdit 13 (+2 説明・他情報 +8 HTTP トグル) / BaseMapEdit 10 (+7)
//   MapEdit 19（エクスポートする中身の「タイル」の説明 +1）
//   アプリの「MapLibre GL JS の版」の説明 +1 ∴ AppEdit 15
//   UI 文法（docs/ui-grammar.md §7）: MapEdit +3（オリジナル画像・押せない理由・写し直しの失敗）∴ 22、
//   BaseMapEdit +1（MapLibre の style）∴ 11
//   BaseMapEdit +1（Google の地図の帰属表記を入力できない理由）∴ 12
//   MapEdit +3（IIIF から配信する地図の大きさの決まり方・画像の登録とタイルの URL を使えない理由）∴ 25
//   BaseMapEdit +1（Google の地図のデータの帰属表記を入力できない理由）∴ 13
//   MapEdit +1（CRS を推定できない理由・J6-T5a）∴ 26
//   MapEdit +1（視点の変換モードの説明・#335）∴ 27
//   MapEdit +1（ホストが差し出す「外の置き場へ移す」ボタンを押せない理由。口が無いホストでは出ない）∴ 28
//   MapEdit +1（補完点で代わりがきく対応点の検査の説明・#322）∴ 29
//   MapEdit +1（CSV から対応点をインポートする形式の説明・#78）∴ 30
//   MapEdit +1（エクスポートの形式 MBTiles の説明）∴ 31
// ---------------------------------------------------------------------------
{
  const cases = [
    [APP_EDIT, appEditVue, 15, "S3"],
    [MAP_EDIT, mapEditVue, 31, "S4"],
    [BASE_MAP_EDIT, baseMapEditVue, 13, "S5"],
  ];
  for (const [rel, source, expected, label] of cases) {
    const actual = count(source, "<ContextHelp");
    assert.equal(actual, expected, `${label}: ${rel} must have ${expected} <ContextHelp> tags (got ${actual})`);
  }
  // src 全体 34 → 52（設定画面の更新確認の説明で +1 ∴ 53）
  // エクスポートする中身の「タイル」の説明で +1 ∴ 54
  // アプリの書き出しの小窓の「タイル」の説明で +1 ∴ 55
  // アプリの「MapLibre GL JS の版」の説明で +1 ∴ 56
  // UI 文法（docs/ui-grammar.md §7）で説明の直書きを ContextHelp へ移した +17 ∴ 73
  //   （PoiEdit 4・MapEdit 3・PoiAttributeForm 2・PoiMergeImportDialog 2・IiifBindingPanel 2・
  //     BaseMapEdit 1・Settings 1・MercTileSetModal 1・ResourceMasterRow 1）
  // #85: ソースの欄の「オフライン表示から外す」の説明で +1 ∴ 74（AppSourceEditor）
  // Google の地図の帰属表記を入力できない理由で +1 ∴ 75（BaseMapEdit）
  // IIIF から配信する地図の欄の説明・使えない理由で +4 ∴ 79（MapEdit 3・AppSourceEditor 1）
  // Google の地図のデータの帰属表記を入力できない理由で +1 ∴ 80（BaseMapEdit）
  // 三角網の差分更新（MaplatTin#100）の設定の説明で +1 ∴ 81（Settings）
  // J6-T5a: CRS 推定パネル 6 + MapEdit の推定ボタン無効理由 1 で +7 ∴ 88
  // CRS 推定パネルの数値の意味で +8 ∴ 96
  // 視点の変換モードの説明で +1 ∴ 97（MapEdit）
  // CRS 推定パネルの borderline 案内・採用不可理由を操作帯へ集約し、重複した ContextHelp を 1 件削減 ∴ 96
  // CRS 推定パネルの結論の行に、推定の内訳（件数の流れ・単位・y の向きなど）の i を足した ∴ 97
  // 補完点で代わりがきく対応点の検査の説明で +1 ∴ 98（MapEdit・#322）
  // CSV から対応点をインポートする形式の説明で +1 ∴ 99（MapEdit・#78）
  // プラグインのパネルの選択欄の、押せない行の理由で +1 ∴ 100（PluginPanelChooser）
  // アプリの ZIP のインポートの確認で +1 ∴ 101（AppImportDialog）
  // エクスポートの形式 MBTiles の説明で +1 ∴ 102（MapEdit・#95）
  // 利用範囲の小窓の、頂点を足せない・消せない理由（ボタン・表の行・右クリックのメニュー）で +3 ∴ 105（EnvelopeEditorModal）
  // アプリのソースの「存在範囲からコピー」が押せない理由で +1 ∴ 106（AppSourceEditor）
  // CSV の確認の画面の「その他（EPSG の番号か PROJ 文字列）」の、使える番号の ⓘ で +1 ∴ 107（GcpCsvImportDialog）
  // ピンの動きの欄（IconAnimationField）の説明で +1 ∴ 108
  // アプリの一覧の、プラグインの操作を押せない理由で +1 ∴ 109（AppList）
  // アプリの「この地図について」（全体・本文・案内のリンク）で +3 ∴ 112（AppAboutEditor）
  // 参考情報のパネル（全体・吸着・足せない理由）で +3、足す小窓（読み込めない理由・GeoJSON）で +2 ∴ 117（ReferenceDataPanel・ReferenceDataDialog）
  // CRS 推定・数値説明・視点モード・地図画像選択・外部移行・一覧の説明を含む
  let total = 0;
  const walk = async (dir) => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.name.endsWith(".vue")) total += count(await readFile(p, "utf8"), "<ContextHelp");
    }
  };
  await walk(path.join(projectRoot, "src"));
  assert.equal(total, 117, `S3-S5: src 全体の <ContextHelp タグ数は 117 であること（参考情報 5 件・「この地図について」3 件・ピンの動きの欄 1 件・アプリの一覧のプラグインの操作の理由 1 件・CRS・三角網更新・視点モード・地図画像選択・外部移行・一覧・プラグインのパネル・アプリの ZIP のインポートの確認 1 件・エクスポートの形式 MBTiles の説明 1 件・利用範囲の小窓の頂点の理由 3 件・存在範囲からコピーが押せない理由 1 件・CSV の座標系の使える番号 1 件を含む） (got ${total})`);
  console.log("  [S3-S5] ContextHelp タグ数 AppEdit 15 / MapEdit 31 / BaseMapEdit 13 / src 計 117: PASS");
}

// S4 続き: 旧 <p class="text-muted small"> の merc.tab_description が残っていない
{
  assert.match(
    mercTileSetModalVue,
    /mode\.value\s*=\s*props\.existingEntries\.length\s*===\s*0\s*\?\s*['"]new['"]\s*:\s*['"]select['"]?/,
    "空の既存セット一覧では初期表示を新規作成フォームにする",
  );
  assert.ok(
    !/<p class="text-muted small">\{\{\s*t\("merc\.tab_description"\)\s*\}\}<\/p>/.test(mapEditVue),
    'S4/MapEdit.vue must not render merc.tab_description as a plain <p class="text-muted small">',
  );
  assert.match(
    mapEditVue,
    /<ContextHelp :title="t\('merc\.tab_title'\)" :text="t\('merc\.tab_description'\)"/,
    "S4/merc カードヘッダに merc.tab_description の ContextHelp があること",
  );
  console.log("  [S4] merc タブ: <p> 廃止 → カードヘッダの ContextHelp へ移設: PASS");
}

// ---------------------------------------------------------------------------
// S6 : 共通 7 説明の field_help.* 1 本化
// ---------------------------------------------------------------------------
const FIELD_HELP_TRANSFER = [
  // [新キー, 移送元（削除する mapedit.* キー）, ja 値（不変）]
  ["display_label", "map_display_label_desc", "ビューアの地図切替に表示する短い名称です。"],
  ["image_attribution", "map_copyright_desc", "地図画像の帰属表記を入力してください。"],
  ["image_license", "map_image_license_desc", "地図のライセンスを選択してください。"],
  ["image_license_note", "map_image_license_note_desc", "地図画像のライセンスの補足説明を入力します。"],
  ["data_attribution", "map_gcp_copyright_desc", "データの帰属表記を入力してください。"],
  ["data_license", "map_gcp_license_desc", "データのライセンスを選択してください。"],
  ["data_license_note", "map_gcp_license_note_desc", "データのライセンスの補足説明を入力します。"],
];

{
  for (const lang of langs) {
    const j = locales[lang];
    assert.ok(j.field_help, `S6/${lang} must have a top-level "field_help" section`);
    for (const [newKey, oldKey] of FIELD_HELP_TRANSFER) {
      const v = j.field_help[newKey];
      assert.ok(
        typeof v === "string" && v.trim() !== "",
        `S6/${lang}.field_help.${newKey} must be a non-empty string`,
      );
      assert.equal(
        j.mapedit?.[oldKey],
        undefined,
        `S6/${lang}.mapedit.${oldKey} must be removed (移送元は残さない)`,
      );
    }
  }
  // 値は 1 文字も変えない（ja で照合）
  for (const [newKey, , jaValue] of FIELD_HELP_TRANSFER) {
    assert.equal(
      locales.ja.field_help[newKey],
      jaValue,
      `S6/ja.field_help.${newKey} must be transferred verbatim`,
    );
  }
  // 参照側: MapEdit.vue の 7 箇所が field_help.* を見ており、mapedit.map_*_desc の 7 キーは 0 参照。
  //   image_license は image_license_note の接頭辞なので、閉じ引用符まで含めて数える
  //   （素の部分一致で数えると 4 件になり、検査が接頭辞キーを二重計上する）
  for (const [newKey, oldKey] of FIELD_HELP_TRANSFER) {
    assert.equal(
      count(mapEditVue, `mapedit.${oldKey}'`),
      0,
      `S6/MapEdit.vue must not reference mapedit.${oldKey} anymore`,
    );
    assert.equal(
      count(mapEditVue, `field_help.${newKey}'`),
      2,
      `S6/MapEdit.vue must reference field_help.${newKey} twice (:text と :ariaLabel)`,
    );
    assert.equal(
      count(baseMapEditVue, `field_help.${newKey}'`),
      2,
      `S6/BaseMapEdit.vue must reference field_help.${newKey} twice (:text と :ariaLabel)`,
    );
  }
  console.log("  [S6] field_help.* 7 キー 1 本化（11 言語・値不変・両画面が同一キーを参照）: PASS");
}

// ---------------------------------------------------------------------------
// S7 : manifest_settings のラテン語 manifest 残存（非ラテン 5 言語）
// ---------------------------------------------------------------------------
{
  for (const lang of ["ja", "ko", "zh", "zh-TW", "th"]) {
    const v = locales[lang].appedit.manifest_settings;
    assert.ok(
      !/manifest/i.test(v),
      `S7/${lang}.appedit.manifest_settings must not contain the latin word "manifest" (got ${JSON.stringify(v)})`,
    );
  }
  // ラテン文字圏 6 言語は変更しない
  for (const lang of ["de", "en", "es", "fr", "id", "vi"]) {
    assert.match(
      locales[lang].appedit.manifest_settings,
      /manifest/i,
      `S7/${lang}.appedit.manifest_settings は変更しない（借用語として機能している）`,
    );
  }
  // Web App Manifest のフィールド名そのものは原語のまま
  for (const lang of langs) {
    for (const k of ["manifest_display", "manifest_start_url", "manifest_scope"]) {
      assert.ok(locales[lang].appedit[k] !== undefined, `S7/${lang}.appedit.${k} は残すこと`);
    }
  }
  console.log("  [S7] manifest_settings: 非ラテン 5 言語からラテン語 manifest が消滅 / 6 言語は不変: PASS");
}

// ---------------------------------------------------------------------------
// S8 : 新設 10 キー × 11 言語
// ---------------------------------------------------------------------------
const NEW_APPEDIT_NOTE_KEYS = [
  "description_note",
  "extra_info_note",
  "pwa_manifest_note",
  "overlay_ui_note",
  "hide_marker_ui_note",
  "marker_list_ui_note",
  "border_ui_note",
  "cache_ui_note",
  "state_url_note",
  "share_ui_note",
];

{
  for (const lang of langs) {
    for (const key of NEW_APPEDIT_NOTE_KEYS) {
      const v = locales[lang].appedit[key];
      assert.ok(
        typeof v === "string" && v.trim() !== "",
        `S8/${lang}.appedit.${key} must be a non-empty string`,
      );
    }
  }
  // 参照側: 10 キーすべてが AppEdit.vue から参照されている
  for (const key of NEW_APPEDIT_NOTE_KEYS) {
    assert.equal(
      count(appEditVue, `appedit.${key}`),
      2,
      `S8/AppEdit.vue must reference appedit.${key} twice (:text と :ariaLabel)`,
    );
  }
  console.log(`  [S8] 新設 ${NEW_APPEDIT_NOTE_KEYS.length} キー × ${langs.length} 言語が非空 / 全キー参照済み: PASS`);
}

// ---------------------------------------------------------------------------
// S9 : .preview-lang の絶対配置 CSS が残っていない
// ---------------------------------------------------------------------------
{
  assert.ok(
    !/\.preview-lang\s*\{/.test(appEditVue),
    "S9/AppEdit.vue must not keep the .preview-lang CSS rule (絶対配置を廃止)",
  );
  assert.equal(
    count(appEditVue, 'class="preview-lang'),
    0,
    "S9/AppEdit.vue must not keep the .preview-lang wrapper",
  );
  assert.match(
    appEditVue,
    /data-testid="app-preview-toolbar"/,
    "S9/タブ直下の 1 行メニューバー（app-preview-toolbar）があること",
  );
  assert.equal(
    count(appEditVue, 'id="previewLang"'),
    1,
    "S9/#previewLang は 1 箇所で維持すること（preview-restart.spec.ts が依存）",
  );
  console.log("  [S9] 言語切替の移設: .preview-lang 絶対配置の廃止 / #previewLang 生存: PASS");
}

// ---------------------------------------------------------------------------
// S10 : 人間検証ハーネスの案内文が凍結後 UI に合っている
// ---------------------------------------------------------------------------
{
  const humanCheck = await readSrc(HUMAN_CHECK);
  const guide = humanCheck.slice(0, humanCheck.indexOf("import {"));
  for (const stale of ["帰属・ライセンス系5欄", "サムネイル"]) {
    assert.equal(
      count(guide, stale),
      0,
      `S10/${HUMAN_CHECK} の案内文に凍結前 UI の記述「${stale}」が残っている`,
    );
  }
  assert.match(guide, /【追加】ベースマップ編集の帰属・ライセンス・表示ラベル 7 欄/, "S10/案内文に追加分の見てほしい項目があること");
  // seed 部分（masterDoc / ソース選択導線）は変更しない
  assert.match(humanCheck, /const masterDoc = \(suffix: string\) => \(\{/, "S10/masterDoc は変更しない");
  assert.match(humanCheck, /human-check-tms/, "S10/seed 導線は変更しない");
  console.log("  [S10] 人間検証ハーネスの案内文が凍結後 UI に追随: PASS");
}

// ---------------------------------------------------------------------------
// S11 : 本タスクが新設する 2 ファイルに凍結属性名のリテラルが 0 件
//   （検査対象を新設 2 ファイルへ限定する理由は。変更対象ファイルには
//     本タスクと無関係な既存リテラルが計 23 件あり、全ファイル検査は成立しない）
// ---------------------------------------------------------------------------
{
  for (const rel of [SELF_SMOKE, SELF_E2E]) {
    const source = await readSrc(rel);
    for (const attr of FROZEN_RANGE_ATTRS) {
      assert.equal(
        count(source, attr),
        0,
        `S11/${rel} must not spell the frozen attribute name as a literal (断片結合を使うこと)`,
      );
    }
  }
  console.log("  [S11] 新設 2 ファイルに凍結属性名リテラル 0 件: PASS");
}

// ---------------------------------------------------------------------------
// S12 : データスキーマ属性の増減がゼロ
//   (a) defaultApp().httpSettings のキー集合が 11 キーのまま
//   (b) NEW_APP_HTTP_OVERRIDES が既存キーしか上書きしない（新属性を持ち込まない）
//   (c) MC7b: 変更対象 4 ファイルの凍結属性名リテラル数が baseline のまま
// ---------------------------------------------------------------------------
{
  const declaredKeys = [...defaultHttpBlock.matchAll(/(^|\n)\s*([A-Za-z][A-Za-z0-9_]*)\s*:/g)].map((m) => m[2]);
  assert.deepEqual(
    declaredKeys.sort(),
    Object.keys(DEFAULT_HTTP_SETTINGS).sort(),
    "S12 (a): defaultApp().httpSettings のキー集合は 11 キーのまま（属性の増減ゼロ）",
  );

  const ovStart = appEditVue.indexOf("const NEW_APP_HTTP_OVERRIDES");
  const ovBlock = appEditVue.slice(ovStart, appEditVue.indexOf("}", ovStart));
  const ovKeys = [...ovBlock.matchAll(/(^|\n)\s*([A-Za-z][A-Za-z0-9_]*)\s*:/g)].map((m) => m[2]);
  assert.ok(ovKeys.length > 0, "S12 (b): NEW_APP_HTTP_OVERRIDES のキーを読み取れること");
  for (const k of ovKeys) {
    assert.ok(
      k in DEFAULT_HTTP_SETTINGS,
      `S12 (b): NEW_APP_HTTP_OVERRIDES.${k} は httpSettings の既存キーでなければならない（新属性を持ち込まない）`,
    );
  }

  // (c) MC7b: 実測 baseline。
  //   **単位に注意**: が載せた 11 / 3 / 8 / 1 は `grep -c`（= 語を含む「行数」）である。
  //   一方 smoke の凍結カウント（baseline 473）は **出現回数**を数えている
  //   （scripts/range-vocabulary-smoke.mjs の MC5。1 行に 2 回現れれば 2 と数える）。
  //   ∴ baseline を守る側の単位は「出現回数」であり、こちらが 13 / 3 / 12 / 1 である。
  //   両方を固定して、どちらの単位で数えても本タスクが件数を動かさないことを示す。
  const mc7b = [
    [APP_EDIT, appEditVue, 13, 11],
    [MAP_EDIT, mapEditVue, 3, 3],
    [BASE_MAP_EDIT, baseMapEditVue, 12, 8],
    [HUMAN_CHECK, await readSrc(HUMAN_CHECK), 1, 1],
  ];
  for (const [rel, source, expectedOccurrences, expectedLines] of mc7b) {
    const actual = count(source, FROZEN_RANGE_ATTRS[0]);
    assert.equal(
      actual,
      expectedOccurrences,
      `S12 (c): ${rel} の凍結属性名の出現回数は ${expectedOccurrences} のまま（range-vocabulary-smoke の baseline を動かさない。got ${actual}）`,
    );
    const lines = source.split("\n").filter((l) => l.includes(FROZEN_RANGE_ATTRS[0])).length;
    assert.equal(
      lines,
      expectedLines,
      `S12 (c): ${rel} の凍結属性名を含む行数は ${expectedLines} のまま（grep -c 実測値。got ${lines}）`,
    );
  }
  // locales には凍結属性名が 1 件も無い（i18n 移送が baseline に影響し得ないことの直接確認）
  for (const lang of langs) {
    const raw = await readSrc(`public/locales/${lang}/translation.json`);
    for (const attr of FROZEN_RANGE_ATTRS) {
      assert.equal(count(raw, attr), 0, `S12 (c): public/locales/${lang}/translation.json に ${attr} は無いこと`);
    }
  }
  console.log("  [S12] スキーマ属性の増減ゼロ（httpSettings 11 キー不変 / 上書きは既存キーのみ / MC7b 11-3-8-1）: PASS");
}

// ---------------------------------------------------------------------------
// S13 : キャッシュの PWA 従属は watch ではなく onPwaToggle 内で 1 履歴レコードへ畳む
//   watch にすると履歴が 2 レコードに割れて E3（Undo 1 回で両方復帰）が RED になり、
//   performRedo の redo スタックも壊れる
// ---------------------------------------------------------------------------
{
  // 「watch を使っていないこと」はコード上の事実であって、コメントで watch に言及すること
  // （onPwaToggle の直前に「なぜ watch を採らないか」を書いている）は禁止対象ではない。
  // ∴ 行コメント・ブロックコメント・HTML コメントを落としてから数える
  const codeOnly = appEditVue
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|\s)\/\/[^\n]*/g, "$1");
  assert.equal(
    count(codeOnly, "watch(pwaEnabled"),
    0,
    "S13/watch(pwaEnabled) を使ってはならない（4 点）",
  );
  assert.match(
    codeOnly,
    /v-model="appData\.httpSettings\.pwaManifest"[^>]*@change="onPwaToggle"/,
    "S13/PWA チェックボックスの @change は onPwaToggle であること",
  );
  assert.equal(
    count(codeOnly, '@change="onPwaToggle"'),
    1,
    "S13/onPwaToggle は PWA チェックボックス 1 箇所だけに結線すること",
  );

  const fnStart = codeOnly.indexOf("function onPwaToggle()");
  assert.notEqual(fnStart, -1, "S13/function onPwaToggle() が存在すること");
  const fnEnd = codeOnly.indexOf("\n}", fnStart);
  const body = codeOnly.slice(fnStart, fnEnd);
  const coerceAt = body.search(/enableCache\s*=\s*false/);
  const recordAt = body.indexOf("recordHistory()");
  assert.ok(coerceAt !== -1, "S13/onPwaToggle 内で enableCache = false を行うこと");
  assert.ok(recordAt !== -1, "S13/onPwaToggle 内で recordHistory() を呼ぶこと");
  assert.ok(
    coerceAt < recordAt,
    "S13/enableCache = false は recordHistory() より前に書くこと（2 つの変化を 1 レコードへ畳む）",
  );
  assert.equal(
    count(body, "recordHistory()"),
    1,
    "S13/onPwaToggle は recordHistory() を 1 回だけ呼ぶこと",
  );

  // 表示従属（v-if / :disabled）は pwaEnabled computed に集約する
  assert.match(
    codeOnly,
    /const pwaEnabled = computed\(\(\) => appData\.value\.httpSettings\.pwaManifest\)/,
    "S13/PWA 従属 UI の唯一の判定点 pwaEnabled computed があること",
  );
  assert.match(
    codeOnly,
    /<section v-if="pwaEnabled"/,
    "S13/マニフェスト設定欄の v-if は pwaEnabled を見ること",
  );
  assert.match(
    codeOnly,
    /v-model="appData\.httpSettings\.enableCache"[^>]*:disabled="translationMode \|\| !pwaEnabled"/,
    "S13/キャッシュのチェックボックスは PWA オフ時に disabled になること",
  );
  // テンプレート形（appData.httpSettings.pwaManifest）の直接参照は v-model の 1 箇所だけ。
  //   旧実装は v-if でも同じ式を書いていた（:1486）。それを pwaEnabled 経由へ寄せたので
  //   「PWA 従属の判定点は 1 つ」が構造的に保たれる（script 側の computed 定義は
  //   appData.value.httpSettings.pwaManifest なので、この needle には当たらない）
  assert.equal(
    count(codeOnly, "appData.httpSettings.pwaManifest"),
    1,
    "S13/pwaManifest のテンプレート直接参照は v-model の 1 箇所だけ（v-if は pwaEnabled 経由）",
  );
  console.log("  [S13] キャッシュの PWA 従属: onPwaToggle 1 レコード化 / 判定点は pwaEnabled 1 つ: PASS");
}

// ContextHelp の Popover はフェードを使わない。フェード中に部品が外れると、Bootstrap の完了処理が
// dispose 済みのインスタンスで走り、ページに "Cannot convert undefined or null to object" が出る
{
  const source = await readSrc("src/components/editor-ui/ContextHelp.vue");
  assert.match(
    source,
    /new Popover\(el, \{[\s\S]*?\banimation: false,[\s\S]*?\}/,
    "ContextHelp: Popover は animation: false で作ること（フェード中の dispose で例外が出るため）",
  );
  console.log("  [ContextHelp] Popover はフェードなし（animation: false）: PASS");
}

console.log("editor UI help & defaults smoke: PASS (S1-S13)");
