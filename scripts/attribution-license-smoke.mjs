// スモーク: 帰属・ライセンスの 2×2 と自由記述（表示まで）。フォールバックは含まない。
//
// case 1  BaseMapEditDocument / BaseMapSavePayload.tms が帰属・ライセンスの 5 フィールドを持ち、
//      fromBaseMapCatalogItem → toBaseMapSavePayload の往復で保たれる。
// case 2  newBaseMapDocument の license / dataLicense が空文字（All right reserved を既定にしない）。
// case 3  MAP_LANG_ATTRS が12件で licenseNote / dataLicenseNote を含み、url を含まない。
// case 4  BASE_MAP_LANG_ATTRS が5件（label を含まない）で、composeViewerSource がそれを回して解決する。
//      解決結果が空のキーは出力されない。
// case 7  語彙が licenseVocabulary.ts 単一の正本から供給され、image 11件 / data 10件で PD は data に無い。
//      ソーステキスト assert: MapEdit / BaseMapEdit に <option のべた書きが残っていない。
// case 8  帰属表記が要るのに無い地図・ベースマップ・アプリのソースを見分ける（attributionRequirement）。
//      Viewer は帰属表記を既定値で埋めないので、エディタが見つけて止める。Google の地図は対象外。
//      組み込みのベースマップはすべて帰属表記を持つ（勝手に埋めないが、欠けたら気づけるように見張る）。
// case 9  validateBaseMapDocument の attr-required は「どれかの言語に空でない文があれば足りる」基準。
//      既定言語だけを見ない（MapEdit.vue・バックエンド・一覧バッジと同じ lacksRequiredAttribution）。
//
// master-detail-smoke と同じ harness（vite SSR ビルド + import）。
import assert from "node:assert/strict";
import { rm, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { build } from "vite";
import { makeSmokeScratch } from './smoke-scratch.mjs';
import { readViewSource } from './lib/mapedit-bundle.mjs';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(new URL("..", import.meta.url).pathname);
const scratchRoot = path.join(projectRoot, ".tmp-smoke");
await mkdir(scratchRoot, { recursive: true });
const workDir = await makeSmokeScratch("attribution-license-");
const entryFile = path.join(workDir, "attribution-license-smoke.ts");
const outDir = path.join(workDir, "dist");
const bundledFile = path.join(outDir, "attribution-license-smoke.mjs");

const modulePath = (relativePath) => JSON.stringify(path.join(projectRoot, relativePath));

try {
  await writeFile(
    entryFile,
    [
      `import assert from "node:assert/strict";`,
      `export * from ${modulePath("src/utils/baseMapEditorDocument.ts")};`,
      `export * from ${modulePath("src/utils/appSourceModel.ts")};`,
      `export * from ${modulePath("src/utils/langResource.ts")};`,
      `export * from ${modulePath("src/utils/licenseVocabulary.ts")};`,
      `export * from ${modulePath("src/utils/attributionRequirement.ts")};`,
    ].join("\n"),
    "utf8",
  );

  await build({
    root: projectRoot,
    logLevel: "error",
    configFile: false,
    build: {
      outDir,
      emptyOutDir: true,
      ssr: entryFile,
      target: "node22",
      rollupOptions: {
        output: { entryFileNames: "attribution-license-smoke.mjs", format: "es" },
      },
    },
  });

  const {
    BASE_MAP_LANG_ATTRS,
    MAP_LANG_ATTRS,
    LICENSE_VOCABULARY,
    IMAGE_LICENSE_OPTIONS,
    DATA_LICENSE_OPTIONS,
    LICENSE_WITHOUT_ICON,
    fromBaseMapCatalogItem,
    newBaseMapDocument,
    toBaseMapSavePayload,
    composeViewerSource,
    composeBaseMapSettingFile,
    createBaseMapMasterLookup,
    createAppSourceFromBaseMap,
    validateBaseMapDocument,
    hasAttributionText,
    lacksRequiredAttribution,
    findSourcesWithoutAttribution,
  } = await import(pathToFileURL(bundledFile).href);
  // 単独実行を可能にするため bundledFile の import を相対解決させる
  // (rollup ssr は相対 import を同ディレクトリへまとめる。既存 smoke と同じ手順)。

  const uid = "11111111-1111-4111-8111-111111111111";

  // --- case 2: newBaseMapDocument の license / dataLicense は空文字 ---
  const fresh = newBaseMapDocument(uid, "fr");
  assert.equal(fresh.license, "", "case 2: newBaseMapDocument.license は空文字のはず");
  assert.equal(fresh.dataLicense, "", "case 2: newBaseMapDocument.dataLicense は空文字のはず");
  assert.deepEqual(fresh.licenseNote, {}, "case 2: licenseNote は空オブジェクトのはず");
  assert.deepEqual(fresh.dataLicenseNote, {}, "case 2: dataLicenseNote は空オブジェクトのはず");
  assert.deepEqual(fresh.dataAttr, {}, "case 2: dataAttr は空オブジェクトのはず");

  // --- (レビュー差し戻し): attr (地図画像帰属) を必須化 ---
  // kind: "tms" は 種別の軸の導入で加わった必須チェックへの適応（validateBaseMapDocument は kind-required を持つ）
  const attrMissing = { ...fresh, kind: "tms", slug: "custom", title: { fr: "Titre" }, url: "https://x/{z}/{x}/{y}.png" };
  const attrMissingValidation = validateBaseMapDocument(attrMissing);
  assert.ok(
    !attrMissingValidation.valid && attrMissingValidation.errors.includes("attr-required"),
    "attr 未設定のベースマップは invalid で attr-required を含むはず。実際: " + JSON.stringify(attrMissingValidation.errors),
  );
  const attrPresent = { ...attrMissing, attr: { fr: "© Exemple" } };
  assert.ok(
    validateBaseMapDocument(attrPresent).valid,
    "attr を既定言語で設定すれば valid のはず",
  );
  console.log("ok: attr (地図画像帰属) is required in validateBaseMapDocument");
  console.log("ok: case 2 newBaseMapDocument defaults (license/dataLicense = empty string)");

  // --- case 1: fromBaseMapCatalogItem → toBaseMapSavePayload の往復で5フィールドが保たれる ---
  const base = fromBaseMapCatalogItem({
    uid,
    mapID: "custom",
    scope: "user",
    revision: 3,
    data: {
      lang: "ja",
      title: "タイトル",
      attr: { ja: "帰属" },
      dataAttr: { ja: "データ帰属" },
      license: "CC BY",
      dataLicense: "ODbL",
      licenseNote: { ja: "補足" },
      dataLicenseNote: "データ補足",
    },
  });
  assert.deepEqual(base.licenseNote, { ja: "補足" }, "case 1: licenseNote は内部形へ正規化されるはず");
  assert.deepEqual(base.dataLicenseNote, { ja: "データ補足" }, "case 1: dataLicenseNote は内部形へ正規化されるはず");
  assert.deepEqual(base.dataAttr, { ja: "データ帰属" }, "case 1: dataAttr は内部形へ正規化されるはず");
  assert.equal(base.license, "CC BY", "case 1: license は文字列のまま");
  assert.equal(base.dataLicense, "ODbL", "case 1: dataLicense は文字列のまま");

  const payload = toBaseMapSavePayload(base, 3);
  assert.equal(payload.tms.license, "CC BY", "case 1: 往復で license が保たれる");
  assert.equal(payload.tms.dataLicense, "ODbL", "case 1: 往復で dataLicense が保たれる");
  assert.deepEqual(payload.tms.licenseNote, { ja: "補足" }, "case 1: 往復で licenseNote が保たれる");
  assert.deepEqual(payload.tms.dataLicenseNote, { ja: "データ補足" }, "case 1: 往復で dataLicenseNote が保たれる");
  assert.deepEqual(payload.tms.dataAttr, { ja: "データ帰属" }, "case 1: 往復で dataAttr が保たれる");
  console.log("ok: case 1 fromBaseMapCatalogItem -> toBaseMapSavePayload roundtrip keeps 5 fields");

  // --- case 3: MAP_LANG_ATTRS が12件で licenseNote/dataLicenseNote を含み url を含まない ---
  assert.equal(MAP_LANG_ATTRS.length, 12, "case 3: MAP_LANG_ATTRS は12件のはず。実際: " + MAP_LANG_ATTRS.length);
  assert.ok(MAP_LANG_ATTRS.includes("licenseNote"), "case 3: MAP_LANG_ATTRS に licenseNote を含むはず");
  assert.ok(MAP_LANG_ATTRS.includes("dataLicenseNote"), "case 3: MAP_LANG_ATTRS に dataLicenseNote を含むはず");
  assert.ok(!MAP_LANG_ATTRS.includes("url"), "case 3: MAP_LANG_ATTRS に url を含まないはず");
  console.log("ok: case 3 MAP_LANG_ATTRS = 12 with licenseNote/dataLicenseNote, no url");

  // --- case 4: BASE_MAP_LANG_ATTRS が5件（label を含まない）で composeViewerSource が解決する ---
  assert.equal(BASE_MAP_LANG_ATTRS.length, 5, "case 4: BASE_MAP_LANG_ATTRS は5件のはず。実際: " + BASE_MAP_LANG_ATTRS.length);
  assert.ok(!BASE_MAP_LANG_ATTRS.includes("label"), "case 4: BASE_MAP_LANG_ATTRS に label を含まないはず");
  assert.deepEqual(
    [...BASE_MAP_LANG_ATTRS].sort(),
    ["title", "attr", "dataAttr", "licenseNote", "dataLicenseNote"].sort(),
    "case 4: BASE_MAP_LANG_ATTRS の要素が想定どおり",
  );

  // 5フィールドの運び先はアプリ JSON から**設定ファイル**へ移った。
  // また 多言語の値は内部では常に言語別のオブジェクトで持ち、書き出しでは既定言語だけなら文字列に畳む決まりの交換形（既定言語のみは平文へ畳む）を保ち、言語の解決は viewer 側
  // （ui.translate）が行う。∴ 検査対象を composeBaseMapSettingFile へ移し、
  // 「5件が運ばれる／空のキーは落ちる」という case 4 の趣旨はそのまま維持する。
  const masterForSetting = {
    uid,
    mapID: "custom",
    data: {
      mapID: "custom",
      lang: "ja",
      title: "タイトル",
      attr: { ja: "帰属" },
      dataAttr: { ja: "データ帰属" },
      license: "CC BY",
      dataLicense: "ODbL",
      licenseNote: { ja: "補足" },
      dataLicenseNote: "データ補足",
      url: "https://example.test/{z}/{x}/{y}.png",
    },
  };
  const settingFile = composeBaseMapSettingFile(masterForSetting, "base");
  assert.equal(settingFile.title, "タイトル", "case 4: 設定ファイルが title を運ぶはず");
  assert.equal(settingFile.attr, "帰属", "case 4: 設定ファイルが attr を運ぶはず");
  assert.equal(settingFile.dataAttr, "データ帰属", "case 4: 設定ファイルが dataAttr を運ぶはず");
  assert.equal(settingFile.licenseNote, "補足", "case 4: 設定ファイルが licenseNote を運ぶはず");
  assert.equal(settingFile.dataLicenseNote, "データ補足", "case 4: 設定ファイルが dataLicenseNote を運ぶはず");
  assert.equal(settingFile.license, "CC BY", "case 4: license は単一文字列のまま運ばれる");
  assert.equal(settingFile.dataLicense, "ODbL", "case 4: dataLicense は単一文字列のまま運ばれる");
  // アプリ JSON 側にはマスタ由来値を出さない（上書きが無いため参照だけになる）
  const lookup = createBaseMapMasterLookup([masterForSetting]);
  const appElement = composeViewerSource(createAppSourceFromBaseMap(masterForSetting, "ja"), { lang: "ja", lookup });
  for (const key of ["title", "attr", "dataAttr", "licenseNote", "dataLicenseNote", "license", "dataLicense"]) {
    assert.ok(!(key in appElement), `case 4: 未上書きの ${key} はアプリ JSON に出ない（設定ファイル側が持つ）`);
  }

  // 空へ解決したキーは出力されない（case 4: 解決結果が空のキーは出力されない）
  const masterNoNote = {
    uid,
    mapID: "custom2",
    data: { mapID: "custom2", lang: "ja", title: "T", attr: { ja: "A" }, url: "https://example.test/{z}/{x}/{y}.png" },
  };
  const settingNoNote = composeBaseMapSettingFile(masterNoNote, "base");
  assert.ok(!("licenseNote" in settingNoNote), "case 4: 空の licenseNote は出力されないはず");
  assert.ok(!("dataLicenseNote" in settingNoNote), "case 4: 空の dataLicenseNote は出力されないはず");
  assert.ok(!("dataAttr" in settingNoNote), "case 4: 空の dataAttr は出力されないはず");
  console.log("ok: case 4 BASE_MAP_LANG_ATTRS が設定ファイルへ運ばれ、空のキーは落ちる");

  // --- case 7: 語彙が licenseVocabulary.ts 単一の正本で image 11 / data 10、PD は data に無い ---
  assert.equal(IMAGE_LICENSE_OPTIONS.length, 11, "case 7: image は11件のはず。実際: " + IMAGE_LICENSE_OPTIONS.length);
  assert.equal(DATA_LICENSE_OPTIONS.length, 10, "case 7: data は10件のはず。実際: " + DATA_LICENSE_OPTIONS.length);
  assert.ok(
    DATA_LICENSE_OPTIONS.every((o) => o.value !== "PD"),
    "case 7: data 選択肢に PD が無いはず（既存の非対称を温存）",
  );
  assert.ok(IMAGE_LICENSE_OPTIONS.some((o) => o.value === "PD"), "case 7: image 選択肢には PD があるはず");
  assert.ok(
    LICENSE_VOCABULARY.some((o) => o.value === "ODbL") && LICENSE_VOCABULARY.some((o) => o.value === "Custom"),
    "case 7: 語彙に ODbL と Custom があるはず",
  );
  assert.equal(LICENSE_WITHOUT_ICON, "Custom", "case 7: LICENSE_WITHOUT_ICON は Custom のはず");
  console.log("ok: case 7 vocabulary (image 11 / data 10, PD asymmetry, ODbL/Custom)");

  // --- case 7-ソースassert: MapEdit / BaseMapEdit にライセンス語彙の <option value="..."> べた書きが残っていない ---
  // (MapEdit.vue には strictMode/defaultLang など他の正当な <option> があるため、
  //   ライセンス語彙の保存値が option value として直接書かれていないことだけを見張る)
  for (const vueFile of ["src/views/MapEdit.vue", "src/components/basemap/BaseMapEdit.vue"]) {
    const text = readViewSource(vueFile, projectRoot);
    for (const option of LICENSE_VOCABULARY) {
      assert.ok(
        !text.includes(`<option value="${option.value}"`),
        `case 7: ${vueFile} に語彙 ${option.value} の <option べた書きが残ってはいけない（LicenseSelect を使うはず）`,
      );
    }
  }
  console.log("ok: case 7 MapEdit/BaseMapEdit no literal license <option> (LicenseSelect used)");

  // --- case 8: 帰属表記が要るのに無いものを見分ける ---
  assert.equal(hasAttributionText("© Example"), true);
  assert.equal(hasAttributionText("  "), false, "case 8: 空白だけは無いとみなす（Viewer と同じ）");
  assert.equal(hasAttributionText({ ja: "", en: "© Example" }), true, "case 8: どれかの言語にあればよい");
  assert.equal(hasAttributionText({ ja: " " }), false);
  assert.equal(hasAttributionText(undefined), false);
  assert.equal(lacksRequiredAttribution({ kind: "tms", attr: {} }), true, "case 8: tms の空の attr は欠落");
  assert.equal(lacksRequiredAttribution({ kind: "merc" }), true, "case 8: merc の attr 無しは欠落");
  assert.equal(lacksRequiredAttribution({ kind: "mapbox", attr: { ja: "© Mapbox" } }), false);
  assert.equal(lacksRequiredAttribution({ kind: "google", maptype: "google_roadmap", attr: {} }), false, "case 8: Google は対象外");
  assert.equal(lacksRequiredAttribution({ maptype: "google_satellite" }), false, "case 8: 旧保存形の Google も対象外");
  assert.equal(lacksRequiredAttribution({ title: { ja: "地図" }, attr: "" }), true, "case 8: Maplat の地図の空の attr は欠落");
  assert.equal(lacksRequiredAttribution(null), false, "case 8: 引けなかったものは判定しない");

  const attrLookup = createBaseMapMasterLookup([
    { uid: "uid-ok", mapID: "tms-ok", data: { mapID: "tms-ok", kind: "tms", attr: { ja: "© OK" } } },
    { uid: "uid-none", mapID: "tms-none", data: { mapID: "tms-none", kind: "tms", attr: {} } },
    { uid: "uid-google", mapID: "g-road", data: { mapID: "g-road", kind: "google", maptype: "google_roadmap" } },
  ]);
  const attrSources = [
    { sourceType: "maplat", mapUid: "map-ok", role: "maplat" },
    { sourceType: "maplat", mapUid: "map-none", role: "maplat", mapSlug: "map-none-slug" },
    { sourceType: "maplat", mapUid: "map-unknown", role: "maplat" },
    { sourceType: "tms", mapUid: "tms-ok", baseMapUid: "uid-ok", role: "base" },
    { sourceType: "tms", mapUid: "tms-none", baseMapUid: "uid-none", role: "overlay" },
    { sourceType: "tms", mapUid: "g-road", baseMapUid: "uid-google", role: "base" },
    { sourceType: "tms", mapUid: "gone", baseMapUid: "uid-gone", role: "base" },
  ];
  const mapDocs = { "map-ok": { mapID: "map-ok", attr: { ja: "© 地図" } }, "map-none": { attr: {} } };
  const missing = findSourcesWithoutAttribution(attrSources, attrLookup, (uid) => mapDocs[uid]);
  assert.deepEqual(
    missing.map((m) => [m.sourceType, m.name]),
    [["maplat", "map-none-slug"], ["tms", "tms-none"]],
    "case 8: 欠落は Maplat の地図 1 件と重ね地図 1 件。Google・引けない地図・マスタ欠落は数えない",
  );

  const builtins = JSON.parse(await readFile(path.join(projectRoot, "electron/builtin_base_maps.json"), "utf8"));
  const builtinsWithoutAttr = builtins.filter((item) => lacksRequiredAttribution(item)).map((item) => item.mapID);
  assert.deepEqual(builtinsWithoutAttr, [], "case 8: 組み込みのベースマップはすべて帰属表記を持つ");
  const konjakuMaps = builtins.filter((item) => item.attr?.ja?.includes("今昔マップ on the web"));
  assert.equal(konjakuMaps.length, 318, "case 8: 今昔マップ318件の帰属表記がある");
  assert.ok(konjakuMaps.every((item) => item.attr.en?.includes("今昔マップ on the web")), "case 8: 今昔マップの英語表記にも指定名がある");
  const gsiMaps = builtins.filter((item) => item.mapID.startsWith("gsi"));
  assert.equal(gsiMaps.length, 8, "case 8: 地理院タイル8件がある");
  assert.ok(
    gsiMaps.every((item) => Object.values(item.attr ?? {}).some((value) => value.includes('<a href="https://maps.gsi.go.jp/development/ichiran.html"'))),
    "case 8: 地理院タイル8件の出典に一覧ページへのリンクがある",
  );
  const attributionRenderer = await readFile(path.join(projectRoot, "src/utils/mapOverlayTools.ts"), "utf8");
  assert.match(attributionRenderer, /import\s*\{\s*sanitizeHtml\s*\}\s*from\s*["']@maplat\/core\/common["']/);
  assert.match(attributionRenderer, /return\s+text\s*\?\s*\[sanitizeHtml\(text,\s*\{\s*profile:\s*["']iiif["']\s*\}\)\]/);
  console.log("ok: case 8 attribution requirement (maps, base maps, app sources, built-ins)");

  // --- case 9: validateBaseMapDocument の attr-required は多言語のどれか 1 言語で足りる ---
  // 既定言語だけを見る判定だと、旧データの英語のみ入力や既定言語だけ消す更新が保存できなくなる
  const multiBase = {
    ...fresh,
    defaultLang: "ja",
    kind: "tms",
    slug: "custom",
    title: { ja: "タイトル" },
    attr: {},
    url: "https://x/{z}/{x}/{y}.png",
  };
  // (1) 旧データ（defaultLang: 'ja'・attr: {}）に英語だけ出典を足した文書は保存できる
  const enOnlyAdded = { ...multiBase, attr: { en: "© Added EN Only" } };
  const enOnlyAddedValidation = validateBaseMapDocument(enOnlyAdded);
  assert.ok(
    enOnlyAddedValidation.valid && !enOnlyAddedValidation.errors.includes("attr-required"),
    "case 9-1: 既定言語が空でも英語に文があれば valid のはず。実際: " + JSON.stringify(enOnlyAddedValidation.errors),
  );
  // (2) 保存済みが英語だけ（{ en: ... }・defaultLang: 'ja'）の文書は開いた直後から保存できる
  const enOnlySaved = { ...multiBase, attr: { en: "© Legacy BM EN" } };
  const enOnlySavedValidation = validateBaseMapDocument(enOnlySaved);
  assert.ok(
    enOnlySavedValidation.valid && !enOnlySavedValidation.errors.includes("attr-required"),
    "case 9-2: 英語のみの attr の文書に attr-required は付かないはず。実際: " + JSON.stringify(enOnlySavedValidation.errors),
  );
  // (3) { ja, en } から ja（既定言語）だけ空にしても en が残っていれば保存できる
  const jaCleared = { ...multiBase, attr: { ja: "", en: "© BM EN" } };
  const jaClearedValidation = validateBaseMapDocument(jaCleared);
  assert.ok(
    jaClearedValidation.valid && !jaClearedValidation.errors.includes("attr-required"),
    "case 9-3: 既定言語だけ空でも他言語が残っていれば valid のはず。実際: " + JSON.stringify(jaClearedValidation.errors),
  );
  // (4) 全言語を空にする更新は拒否のまま
  const allEmpty = { ...multiBase, attr: { ja: "", en: "  " } };
  const allEmptyValidation = validateBaseMapDocument(allEmpty);
  assert.ok(
    !allEmptyValidation.valid && allEmptyValidation.errors.includes("attr-required"),
    "case 9-4: 全言語が空なら attr-required のまま。実際: " + JSON.stringify(allEmptyValidation.errors),
  );
  // 画面の判定（validateBaseMapDocument）と main・一覧の判定（lacksRequiredAttribution）が一致する
  for (const [name, doc] of [["9-1", enOnlyAdded], ["9-2", enOnlySaved], ["9-3", jaCleared], ["9-4", allEmpty]]) {
    assert.equal(
      validateBaseMapDocument(doc).errors.includes("attr-required"),
      lacksRequiredAttribution(doc),
      `case ${name}: validateBaseMapDocument と lacksRequiredAttribution の判定が一致するはず`,
    );
  }
  // Google の地図は他言語が空でも対象外のまま
  const googleNoAttr = { ...multiBase, kind: "google", maptype: "google_roadmap", attr: {} };
  assert.ok(
    validateBaseMapDocument(googleNoAttr).errors.every((code) => code !== "attr-required"),
    "case 9-5: Google の地図は attr-required が付かないはず",
  );
  console.log("ok: case 9 attr-required accepts any non-empty language (aligned with lacksRequiredAttribution)");

  console.log("attribution-license smoke passed");
  process.exit(0);
} finally {
  await rm(workDir, { recursive: true, force: true });
}
