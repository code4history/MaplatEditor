// サムネイル置換を undo / redo と保存ゲートの管制下に置く（issue #83）実証。
//
// renderer の composable（useThumbnailReplace）・状態の共通規約（thumbnailEditState）・
// **実物の UndoStack**・main の IPC（pick / write）・実ファイルで確かめる。
// 履歴の積み方（1 commit = 1 段）は BaseMapEdit / MapEdit と同じ形をここに写す。
//
//   U1 置換は確定待ち: 保存するまでファイルを書かない（保存ゲート）。undo で 1 段戻る
//   U2 redo で戻り、保存の確定（commitPending）でだけファイルへ書き出される
//   U3 保存後の undo も戻る（履歴の埋め戻し = fillThumbnailEditState）
//   U4 保存せずに破棄すると置換も破棄される（ファイルが残らない・孤児画像を作らない）
//   U5 指し先（thumbnail）の移動は同じ履歴 1 段（1 commit = 1 undo）
import assert from 'node:assert/strict';
import path from 'node:path';
import { mock } from 'node:test';
import { randomUUID } from 'node:crypto';
import fs from 'fs-extra';
import { Jimp } from 'jimp';
import AppAssetService from '../../electron/services/AppAssetService';
import Settings from '../../electron/services/SettingsService';
import { registerAppAssetHandlers } from '../../electron/ipc/appassets';
import { UndoStack } from '../../src/services/editorUndoStack';
import { useThumbnailReplace } from '../../src/composables/useThumbnailReplace';
import {
  buildThumbnailEditPair,
  fillThumbnailEditState,
  type ThumbnailCommitRecord,
  type ThumbnailEditPair,
} from '../../src/composables/thumbnailEditState';
import { resolveBaseMapThumbnailWriteTarget } from '../../src/components/basemap/baseMapThumbnailTarget';
import { writeImageByExt } from '../../electron/utils/thumbnail512Codec';
import { thumb512PathFor } from '../../src/utils/thumbnailPaths';

assert.ok(process.env.MAPLAT_E2E_ROOT, 'MAPLAT_E2E_ROOT is required');
const root = String(Settings.get('saveFolder'));
const at = (rel: string) => path.join(root, rel);

registerAppAssetHandlers();
const handlers = (globalThis as any).__ipcHandlers as Record<string, (...args: any[]) => any>;
const rendererFrame = { url: 'app://bundle/index.html', parent: null };
assert.ok(handlers?.['appassets:pick-map-thumbnail-pair'], 'pick-map-thumbnail-pair handler が登録されている');
(globalThis as any).window = {
  appAssets: {
    pickMapThumbnailPair: (...args: Parameters<typeof window.appAssets.pickMapThumbnailPair>) =>
      handlers['appassets:pick-map-thumbnail-pair']({ sender: {}, senderFrame: rendererFrame }, ...args),
    writeMapThumbnailPair: (args: Parameters<typeof window.appAssets.writeMapThumbnailPair>[0]) =>
      handlers['appassets:write-map-thumbnail-pair']({ senderFrame: rendererFrame }, args),
    fileUrl: (relPath: string) => handlers['appassets:file-url']({ senderFrame: rendererFrame }, relPath),
  },
};

// 置換に使う実画像（Jimp が読める最小 PNG）
const replacementImage = path.join(String(process.env.MAPLAT_E2E_ROOT), 'replacement.png');
await new Jimp({ width: 4, height: 3, color: 0x12ab34ff }).write(replacementImage as `${string}.${string}`);
(globalThis as any).__pickImagePath = replacementImage;

const SOURCE_52 = '52-source-sentinel';
const SOURCE_512 = '512-source-sentinel';

async function seedOwnFiles(uid: string, ext: string): Promise<string> {
  await fs.emptyDir(root);
  const rel52 = `tmbs/${uid}.${ext}`;
  await fs.outputFile(at(rel52), SOURCE_52);
  await fs.outputFile(at(thumb512PathFor(rel52)!), SOURCE_512);
  return rel52;
}

// 履歴 1 段（BaseMapEdit の document / MapEdit の MapEditHistoryState と同じ役割）。
// thumbnail はベースマップだけが文書属性として持つ指し先（地図は uid 規約で常に同じ）。
interface HistoryState {
  thumbnail: string;
  thumbEdit: ThumbnailEditPair | null;
}

function replacerFor(doc: { uid: string; slug: string; thumbnail: string }) {
  let stack = new UndoStack<HistoryState>({ thumbnail: doc.thumbnail, thumbEdit: null });
  const savedThumbnail = doc.thumbnail;
  let lastRecord: ThumbnailCommitRecord | null = null;
  const syncFromHistory = () => {
    doc.thumbnail = stack.current().thumbnail;
    replace.restoreState(stack.current().thumbEdit ?? null);
  };
  const replace = useThumbnailReplace({
    rel52: () => doc.thumbnail || null,
    writeTarget: () => resolveBaseMapThumbnailWriteTarget({
      thumbnail: doc.thumbnail,
      ownKey: doc.uid,
      slug: doc.slug,
    }),
    disabledReason: () => 'slug required',
    forceDerive52: () => false,
    // 1 commit = 1 undo（指し先の移動と確定待ち状態を同じ段へ）
    onEdited: ({ pointer52 }) => {
      stack.push({
        thumbnail: pointer52 ?? doc.thumbnail,
        thumbEdit: replace.captureState(),
      });
      doc.thumbnail = stack.current().thumbnail;
    },
    onCommitted: (record) => {
      lastRecord = record;
      const snapshot = stack.snapshot();
      stack = UndoStack.fromSnapshot<HistoryState>({
        ...snapshot,
        history: snapshot.history.map((state) => ({
          ...state,
          thumbEdit: fillThumbnailEditState(state.thumbEdit, record),
        })),
      });
      replace.restoreState(stack.current().thumbEdit ?? null);
    },
  });
  return {
    replace,
    get lastRecord() { return lastRecord; },
    canUndo: () => stack.canUndo(),
    canRedo: () => stack.canRedo(),
    undo: () => { stack.undo(); syncFromHistory(); },
    redo: () => { stack.redo(); syncFromHistory(); },
    commit: () => replace.commitPending(),
    // 保存せずに破棄（下書き破棄・読み直し）: 保存済み文書を読み直すのと同じ。
    // 履歴ごと落とし、確定待ちも落とす（ファイルは一切書いていないため残渣も無い）
    discard: () => {
      doc.thumbnail = savedThumbnail;
      stack = new UndoStack<HistoryState>({ thumbnail: savedThumbnail, thumbEdit: null });
      replace.restoreState(null);
    },
    save: () => {
      // 保存済みの印（UndoStack#save = markHistorySaved と同じ）。
      // 確定待ちのペア自体は履歴に残る（redo と保存後の undo が要るため）
      stack.save();
    },
  };
}

const exists = (rel: string) => fs.pathExists(at(rel));

// ---- U1 / U2: 置換は確定待ち。undo / redo で 1 段戻る。保存の確定で書かれる ----
{
  const uid = randomUUID();
  const rel52 = await seedOwnFiles(uid, 'png');
  const doc = { uid, slug: `undo-${uid.slice(0, 8)}`, thumbnail: rel52 };
  const session = replacerFor(doc);
  await session.replace.refreshThumbnails();

  assert.equal(session.canUndo(), false, 'U1: 置換前は undo できない');
  await session.replace.replaceThumbnail('52');
  assert.equal(session.replace.thumbnailError.value, '', 'U1: 置換が成功する');
  assert.equal(session.canUndo(), true, 'U1: 置換で履歴が 1 段積まれ undo できる');
  assert.equal(await fs.readFile(at(rel52), 'utf8'), SOURCE_52,
    'U1: 確定待ちでは自分のファイルも書き換えない（保存ゲート）');
  assert.ok(session.replace.captureState()?.bytes52, 'U1: 確定待ちの実体が履歴状態に載っている');

  session.undo();
  assert.equal(session.replace.captureState(), null, 'U1: undo で置換が消える（プレビューも戻る）');
  assert.equal(await fs.readFile(at(rel52), 'utf8'), SOURCE_52, 'U1: undo 後もファイルは不変');

  session.redo();
  assert.ok(session.replace.captureState()?.bytes52, 'U2: redo で置換が戻る');
  await session.commit();
  assert.notEqual(await fs.readFile(at(rel52), 'utf8'), SOURCE_52, 'U2: 保存の確定でファイルが書き換わる');
  assert.equal(await fs.readFile(at(thumb512PathFor(rel52)!), 'utf8'), SOURCE_512, 'U2: 52px 単独置換は 512px を触らない');
  session.save();
  console.log('ok: U1/U2 確定待ち + undo/redo + 保存の確定');
}

// ---- U3: 保存後の undo も戻る（履歴の埋め戻し）----
{
  const uid = randomUUID();
  const rel52 = await seedOwnFiles(uid, 'png');
  // 保存後 undo で復元する元画像は、厳密な画像検証を通る実画像にする。
  const originalImage = await new Jimp({ width: 7, height: 5, color: 0x2255aaff }).getBuffer('image/png');
  await fs.writeFile(at(rel52), originalImage);
  const doc = { uid, slug: `undo3-${uid.slice(0, 8)}`, thumbnail: rel52 };
  const session = replacerFor(doc);
  await session.replace.refreshThumbnails();
  await session.replace.replaceThumbnail('52');
  await session.commit();
  session.save();
  assert.notEqual(await fs.readFile(at(rel52), 'utf8'), SOURCE_52, 'U3: 確定後は新しい画像');
  assert.equal(session.replace.captureState(), null,
    'U3: 確定後は保存済みの実体が「ファイルの現物」（null）に寄る（プレビューもファイルから解決する）');

  // 保存後でも undo は置換前へ戻る（fill が「ファイルの現物」を保存前の実体へ埋め戻したため）
  session.undo();
  assert.ok(session.replace.captureState()?.bytes52, 'U3: undo の段が保存前の実体を持つ');
  await session.commit();
  assert.deepEqual(await fs.readFile(at(rel52)), originalImage,
    'U3: 保存後に undo して確定すると置換前の画像へ戻る');
  assert.ok(session.lastRecord?.replaced52, 'U3: 確定は書き換えた前の実体を返す（次の埋め戻しの入力）');
  console.log('ok: U3 保存後の undo が置換前に戻る（埋め戻し）');
}

// ---- U3b: 元ファイルなし → 保存 → undo → 保存 → redo → 保存を実ファイルで往復 ----
for (const kind of ['52', '512'] as const) {
  const uid = randomUUID();
  await fs.emptyDir(root);
  const rel52 = `tmbs/${uid}.png`;
  const rel512 = thumb512PathFor(rel52)!;
  const doc = { uid, slug: `undo3b-${uid.slice(0, 8)}`, thumbnail: rel52 };
  const session = replacerFor(doc);
  await session.replace.refreshThumbnails();
  await session.replace.replaceThumbnail(kind);
  await session.commit();
  session.save();
  const saved52 = await fs.readFile(at(rel52));
  const saved512 = kind === '512' ? await fs.readFile(at(rel512)) : null;
  session.undo();
  assert.equal(session.replace.thumbnail52Url.value, null);
  assert.equal(session.replace.thumbnail512Url.value, null);
  assert.equal(session.replace.exists52.value, false);
  await session.commit();
  session.save();
  assert.equal(await exists(rel52), false);
  assert.equal(await exists(rel512), false);
  assert.ok(session.canRedo());
  session.redo();
  assert.ok(session.replace.captureState()?.bytes52, 'redo は削除前の 52px を持つ');
  if (saved512) assert.ok(session.replace.captureState()?.bytes512, 'redo は削除前の 512px を持つ');
  await session.commit();
  session.save();
  assert.deepEqual(await fs.readFile(at(rel52)), saved52);
  if (saved512) assert.deepEqual(await fs.readFile(at(rel512)), saved512);
  else assert.equal(await exists(rel512), false);
  assert.equal(session.replace.captureState(), null, '保存した現在段に欠損を残さない');
  console.log(`ok: U3b ${kind}px 置換前ファイルなしの保存後 undo / 保存 / redo / 保存`);
}

// 片側だけが欠損なら、もう片側のファイル参照と派生可否はそのまま。
for (const missing of ['52', '512'] as const) {
  const uid = randomUUID();
  const rel52 = await seedOwnFiles(uid, 'png');
  const rel512 = thumb512PathFor(rel52)!;
  await fs.remove(at(missing === '52' ? rel52 : rel512));
  const session = replacerFor({ uid, slug: 'partial', thumbnail: rel52 });
  session.replace.derive52Model.value = false;
  await session.replace.replaceThumbnail(missing);
  await session.commit();
  session.save();
  session.undo();
  await session.replace.refreshThumbnails();
  assert.equal(session.replace.exists52.value, missing !== '52');
  assert.equal(!!session.replace.thumbnail52Url.value, missing !== '52');
  assert.equal(!!session.replace.thumbnail512Url.value, missing !== '512');
  await session.commit();
  assert.equal(await exists(rel52), missing !== '52');
  assert.equal(await exists(rel512), missing !== '512');
}

// 52px の準備・退避・確定で順に失敗させ、先行する 512px と両方の一時ファイルを検査する。
for (const failure of ['write', 'backup', 'install']) {
  const uid = randomUUID();
  const rel52 = await seedOwnFiles(uid, 'png');
  const rel512 = thumb512PathFor(rel52)!;
  const session = replacerFor({ uid, slug: 'rollback', thumbnail: rel52 });
  await session.replace.replaceThumbnail('512');
  const { writeFile, rename } = fs;
  const dest = at(rel52);
  let injected = false;
  const fail = () => { injected = true; throw new Error(`injected ${failure} failure`); };
  try {
    mock.method(fs, 'writeFile', async (file: string, bytes: Buffer, options: { flag: string }) => {
      await writeFile(file, bytes, options);
      // 書きかけのファイルが残った場合も回収する。
      if (failure === 'write' && file.startsWith(dest + '.thumbnail-')) fail();
    });
    mock.method(fs, 'rename', async (from: string, to: string) => {
      if (failure === 'backup' && from === dest) fail();
      if (failure === 'install' && to === dest && from.endsWith('.tmp')) fail();
      await rename(from, to);
    });
    await assert.rejects(session.commit(), /WriteFailed/);
  } finally {
    mock.restoreAll();
  }
  assert.ok(injected);
  assert.equal(await fs.readFile(at(rel512), 'utf8'), SOURCE_512);
  assert.equal(await fs.readFile(dest, 'utf8'), SOURCE_52);
  assert.deepEqual((await fs.readdir(at('tmbs'))).sort(), [path.basename(rel52), path.basename(rel512)].sort());
  console.log(`ok: ${failure} 失敗後も両方の原本だけが残る`);
}

// 保存後の退避ファイルの削除失敗は、保存結果を変えずに警告する。
{
  const uid = randomUUID();
  const rel52 = await seedOwnFiles(uid, 'png');
  const session = replacerFor({ uid, slug: 'backup-cleanup', thumbnail: rel52 });
  await session.replace.replaceThumbnail('52');
  const remove = fs.remove.bind(fs);
  const failure = new Error('injected cleanup failure');
  try {
    const warn = mock.method(console, 'warn', () => {});
    mock.method(fs, 'remove', async (file: string) => {
      if (file.endsWith('.bak')) throw failure;
      await remove(file);
    });
    await session.commit();
    assert.ok(warn.mock.calls.some(({ arguments: args }) => args.includes(failure)));
    assert.notEqual(await fs.readFile(at(rel52), 'utf8'), SOURCE_52);
  } finally {
    mock.restoreAll();
  }
  console.log('ok: 退避ファイルの削除失敗を警告し、保存は確定する');
}

// 片方だけ原本がある状態でも、保存の拒否で新規作成分は消し、削除分は復元する。
{
  await fs.emptyDir(root);
  const uid = randomUUID();
  const target52 = `tmbs/${uid}.png`;
  const rel512 = thumb512PathFor(target52)!;
  await fs.outputFile(at(rel512), SOURCE_512);
  const session = replacerFor({ uid, slug: 'rejected', thumbnail: target52 });
  await session.replace.replaceThumbnail('52');
  const write = session.replace.prepareCommit()!;
  const result = await AppAssetService.writeMapThumbnailPair({ ...write.args, delete512: true }, async () => false);
  assert.equal(result.err, 'SaveRejected');
  assert.equal(await fs.readFile(at(rel512), 'utf8'), SOURCE_512);
  assert.deepEqual(await fs.readdir(at('tmbs')), [path.basename(rel512)]);
  console.log('ok: 文書保存の拒否で新規作成と削除を両方取り消す');
}

// ---- U4: 保存せずに破棄すると置換も破棄される（ファイルが残らない・孤児画像を作らない）----
{
  const uid = randomUUID();
  // 指し先がプリセット（K2）: 置換は自分の uid 名の新規ファイルを作る想定
  await fs.emptyDir(root);
  const doc = { uid, slug: `undo4-${uid.slice(0, 8)}`, thumbnail: 'basemap_icons/maplibre.png' };
  const session = replacerFor(doc);
  await session.replace.refreshThumbnails();
  await session.replace.replaceThumbnail('512');
  assert.equal(doc.thumbnail, `tmbs/${uid}.png`, 'U4: 指し先が自分の uid 名へ動く（1 commit）');
  // 破棄: 確定しないまま履歴ごと落とす
  session.discard();
  assert.equal(session.replace.captureState(), null, 'U4: 破棄で確定待ちが消える');
  assert.equal(doc.thumbnail, 'basemap_icons/maplibre.png', 'U4: 指し先も元へ戻る');
  await session.commit();
  assert.equal(await exists(`tmbs/${uid}.png`), false, 'U4: 破棄後は自分の 52px が残らない');
  assert.equal(await exists(`tmbs/${uid}_512.webp`), false, 'U4: 破棄後は自分の 512px が残らない（孤児画像を作らない）');
  const files = (await fs.readdir(at('tmbs')).catch(() => [] as string[])).sort();
  assert.deepEqual(files, [], `tmbs/ に何も残らない（実測: ${JSON.stringify(files)}）`);
  console.log('ok: U4 保存せずに破棄すると置換も破棄される');
}

// ---- U5: 指し先の移動と置換結果は同じ履歴 1 段（1 commit = 1 undo）----
{
  const uid = randomUUID();
  await fs.emptyDir(root);
  const doc = { uid, slug: `undo5-${uid.slice(0, 8)}`, thumbnail: 'basemap_icons/maplibre.png' };
  const session = replacerFor(doc);
  await session.replace.refreshThumbnails();
  await session.replace.replaceThumbnail('52');
  assert.equal(doc.thumbnail, `tmbs/${uid}.png`, 'U5: 指し先が動く');
  session.undo();
  assert.equal(doc.thumbnail, 'basemap_icons/maplibre.png', 'U5: undo 1 段で指し先も戻る');
  assert.equal(session.replace.captureState(), null, 'U5: 同じ段に置換結果も載っている');
  session.redo();
  assert.equal(doc.thumbnail, `tmbs/${uid}.png`, 'U5: redo 1 段で両方戻る');
  console.log('ok: U5 指し先の移動は同じ履歴 1 段');
}

// 複製直後の 52px 単独置換。今回作った 512px だけを undo の保存で回収する。
for (const own512Exists of [false, true]) {
  const source = await seedOwnFiles(randomUUID(), 'png');
  const source512 = thumb512PathFor(source)!;
  await writeImageByExt(new Jimp({ width: 12, height: 6, color: 0xab1234ff }), at(source512));
  const image = await fs.readFile(at(source512));
  const uid = randomUUID();
  const rel52 = `tmbs/${uid}.png`;
  const rel512 = thumb512PathFor(rel52)!;
  if (own512Exists) await fs.outputFile(at(rel512), SOURCE_512);
  const session = replacerFor({ uid, slug: 'duplicate', thumbnail: source });
  await session.replace.replaceThumbnail('52');
  const inherited = own512Exists ? null : `data:image/webp;base64,${image.toString('base64')}`;
  assert.equal(session.replace.captureState()?.bytes512, inherited, '複製先にない場合だけ置換した段に実体を載せる');
  if (inherited) assert.equal(session.replace.thumbnail512Url.value, inherited, '保存前にも 512px を表示する');
  await session.commit();
  session.save();
  assert.equal(session.replace.captureState(), null);
  const saved52 = await fs.readFile(at(rel52));
  const saved512 = own512Exists ? Buffer.from(SOURCE_512) : image;
  assert.deepEqual(await fs.readFile(at(rel512)), saved512);
  session.undo();
  await session.commit();
  session.save();
  assert.equal(await exists(rel52), false);
  assert.equal(await exists(rel512), own512Exists);
  if (own512Exists) assert.deepEqual(await fs.readFile(at(rel512)), saved512);
  session.redo();
  await session.commit();
  assert.deepEqual(await fs.readFile(at(rel52)), saved52);
  assert.deepEqual(await fs.readFile(at(rel512)), saved512);
  assert.equal(await fs.readFile(at(source), 'utf8'), SOURCE_52);
  assert.deepEqual(await fs.readFile(at(source512)), image);
  console.log(`ok: 複製後の 52px 置換と undo / redo（既存 512px: ${own512Exists}）`);
}

// 52px だけを置換した段に戻ると、保存した 52px を残して 512px だけが元に戻る。
{
  const source = await seedOwnFiles(randomUUID(), 'png');
  const source512 = thumb512PathFor(source)!;
  await writeImageByExt(new Jimp({ width: 12, height: 6, color: 0xab1234ff }), at(source512));
  const inherited = await fs.readFile(at(source512));
  const uid = randomUUID();
  const small = `tmbs/${uid}.png`;
  const large = thumb512PathFor(small)!;
  const session = replacerFor({ uid, slug: 'two-edits', thumbnail: source });
  await session.replace.replaceThumbnail('52');
  session.replace.derive52Model.value = false;
  await session.replace.replaceThumbnail('512');
  await session.commit();
  session.save();
  const saved52 = await fs.readFile(at(small));
  assert.notDeepEqual(await fs.readFile(at(large)), inherited);
  session.undo();
  await session.commit();
  session.save();
  assert.deepEqual(await fs.readFile(at(small)), saved52);
  assert.deepEqual(await fs.readFile(at(large)), inherited);
  assert.deepEqual(await fs.readFile(at(source512)), inherited);
  // 旧下書きの余分なフィールドが届いても保存時には新たに複製しない。
  const extra = { copy512From: source };
  const target52 = `tmbs/${randomUUID()}.png`;
  const result = await window.appAssets.writeMapThumbnailPair({
    ...extra, target52, dataUrl52: `data:image/png;base64,${saved52.toString('base64')}`,
  });
  assert.equal(result.err, undefined);
  assert.equal(await exists(thumb512PathFor(target52)!), false, '保存時の複製経路が残っていない');
  console.log('ok: 52px → 512px の単独置換と保存後の undo、保存時に複製しない');
}

// ---- 純関数の規約（共通実装）----
{
  // 52px を置換した後に 512px だけを置換しても、52px の実効値は先の置換のまま（引き継ぎ）
  const first = buildThumbnailEditPair(null, {
    target52: 'tmbs/a.png', bytes52: 'data:image/png;base64,NTI=', bytes512: null,
  });
  const second = buildThumbnailEditPair(first, {
    target52: 'tmbs/a.png', bytes52: null, bytes512: 'data:image/webp;base64,NTEy',
  });
  assert.equal(second.bytes52, 'data:image/png;base64,NTI=', '引き継ぎ: 52px は先の置換の実体');
  assert.equal(second.bytes512, 'data:image/webp;base64,NTEy', '引き継ぎ: 512px は今回の実体');
  // 宛先が違う段は引き継がない
  const third = buildThumbnailEditPair(first, {
    target52: 'tmbs/b.png', bytes52: null, bytes512: 'data:image/webp;base64,NTEy',
  });
  assert.equal(third.bytes52, null, '別宛先では 52px を引き継がない');
  // 埋め戻し: 「ファイルの現物」だけを捕まえた実体で埋め、既に実体がある側は触らない
  const record: ThumbnailCommitRecord = {
    target52: 'tmbs/a.png', replaced52: 'data:image/png;base64,UFJF', replaced512: null,
  };
  const filled = fillThumbnailEditState({ target52: 'tmbs/a.png', bytes52: null, bytes512: 'data:image/webp;base64,NTEy' }, record);
  assert.equal(filled?.bytes52, 'data:image/png;base64,UFJF', '埋め戻し: 52px の null を実体で埋める');
  assert.equal(filled?.bytes512, 'data:image/webp;base64,NTEy', '埋め戻し: 実体がある側は不変');
  assert.equal(fillThumbnailEditState(null, record)?.bytes52, 'data:image/png;base64,UFJF',
    '埋め戻し: 段が無ければ捕まえた実体だけの段を作る');
  assert.equal(fillThumbnailEditState(null, { target52: 'tmbs/a.png', replaced52: null, replaced512: null }), null,
    '埋め戻し: どちらも書き換えていなければ段を作らない');
  // 正規化: 保存した実体と一致する段は「ファイルの現物」（null）へ寄せる
  const normalized = fillThumbnailEditState(
    { target52: 'tmbs/a.png', bytes52: 'data:image/png;base64,UFJF', bytes512: null },
    { target52: 'tmbs/a.png', replaced52: 'data:image/png;base64,UFJF', replaced512: null, committed52: 'data:image/png;base64,UFJF' },
  );
  assert.equal(normalized, null, '正規化: 保存済みの実体はファイルの現物（null）へ寄る');
  console.log('ok: 純関数（引き継ぎ・埋め戻し・正規化）の規約');
}

console.log('thumbnail-replace-undo ALL PASS');
