/**
 * importWorkFolder.ts
 *
 * 地図画像の取り込み（タイル化）の作業フォルダと、置き場への差し替え（確定）。
 *
 * 置き場 `<親>/<名前>` に対して、同じ親の中に 2 つの名前だけを使う:
 *   - 作業フォルダ `.<名前>.importwork`          … 生成の途中の置き場
 *   - 退避フォルダ `.<名前>.importwork.retired`  … 確定のあいだだけ、取り込み前の置き場を退けておく先
 *
 * 確定は「取り込み前の置き場を退避フォルダへ改名 → 作業フォルダを置き場へ改名 → 退避フォルダを消す」
 * の順に行う。取り込み前の置き場は、新しい置き場が据わるまで消さない。
 *   - 最初の改名が失敗した（置き場が使用中・権限が無い）ときは、何も変わっていない。
 *   - 2 つ目の改名が失敗したときは、退避フォルダを置き場へ戻す。
 *   - 2 つの改名のあいだで落ちたときは、置き場が無く退避フォルダが残る。
 *     起動時の回収（`recoverRetiredFolder`）が退避フォルダを置き場へ戻す。
 * ∴ どこで失敗しても、取り込み前のタイルは失われない。
 */
import path from 'node:path';
import fs from 'fs-extra';

const WORK_SUFFIX = '.importwork';
const RETIRED_SUFFIX = `${WORK_SUFFIX}.retired`;
/** 共通のパス検査（resolveDraftTileDir）が 1 階層の名前に許す長さの上限 */
const MAX_SEGMENT_LENGTH = 256;

/** 差し替えに使う fs の操作（試験で失敗を差し込めるように受け取る） */
export interface CommitOps {
    pathExists(target: string): Promise<boolean>;
    rename(from: string, to: string): Promise<void>;
    move(from: string, to: string): Promise<void>;
    remove(target: string): Promise<void>;
}

const defaultOps: CommitOps = {
    pathExists: (target) => fs.pathExists(target),
    rename: (from, to) => fs.rename(from, to),
    move: (from, to) => fs.move(from, to),
    // 削除プリミティブは fs.remove（symlink 非追従。契約 — fs.emptyDir 等
    // リンク先へ降りるプリミティブは使わない）
    remove: (target) => fs.remove(target),
};

/**
 * 置き場の隣の名前を組み立てる。組み立てられないとき（名前が上限を超える・
 * 親そのものを指す）は null。作業フォルダと退避フォルダは必ず両方作れるか、
 * 両方作れないかのどちらかにする（長い方の接尾辞で長さを測る）。
 */
function siblingOf(outFolder: string, suffix: string): string | null {
    const base = path.basename(outFolder);
    if (!base || base === '.' || base === '..') return null;
    if (1 + base.length + RETIRED_SUFFIX.length > MAX_SEGMENT_LENGTH) return null;
    return path.join(path.dirname(outFolder), `.${base}${suffix}`);
}

/**
 * 生成の置き場（作業フォルダ）を決める。
 *
 * - `explicit` があればそれを使う（呼び出し側が共通のパス検査で解決済みの前提）。
 * - 無ければ `outFolder` の**隣**にだけ作る。`outFolder` は呼び出し側が検証済みの
 *   絶対パスであり、ここから親へは絶対に出ない。名前も `outFolder` の基の名前から
 *   組み立てるだけで、uid 等の外部から来た値は入らない。
 * - 同じ `outFolder` からの取り込みは常に同じ名前になるので、途中で落ちた前の
 *   作業フォルダは次の取り込みが始まるときに消える（残骸が増えない）。
 * - 名前が共通のパス検査の上限を超えるような `outFolder` には組み立てられない
 *   （起動時の回収が解決できず残置になるため）。その限界の場合は作業フォルダを作らず、
 *   従来どおり `outFolder` 自身を置き場にする（このとき取り込み前の中身は残らない）。
 */
export function resolveWorkFolder(outFolder: string, explicit?: string): string {
    if (typeof explicit === 'string' && explicit.length > 0) {
        const given = path.resolve(explicit);
        if (given !== path.resolve(outFolder)) return given;
    }
    return siblingOf(outFolder, WORK_SUFFIX) ?? outFolder;
}

/** 中断・失敗の後始末: 作業フォルダを丸ごと消す。消せなくても起動時の回収が拾う */
export async function removeWorkFolder(workFolder: string, outFolder: string): Promise<void> {
    if (path.resolve(workFolder) === path.resolve(outFolder)) return;
    try {
        await fs.remove(workFolder);
    } catch {
        // 消せなくても残骸は次の取り込みか起動時の回収が片付ける
    }
}

/**
 * 確定: 作業フォルダを置き場へ差し替える。失敗したら例外を投げ、
 * 置き場は取り込み前の中身のまま残す（このファイルの冒頭の手順）。
 */
export async function commitWorkFolder(
    workFolder: string,
    outFolder: string,
    ops: CommitOps = defaultOps,
): Promise<void> {
    const work = path.resolve(workFolder);
    const out = path.resolve(outFolder);
    if (work === out) return;
    const retired = siblingOf(out, RETIRED_SUFFIX);
    if (retired === null) {
        // 隣に名前を作れない置き場（作業フォルダを明示で渡されたとき）。退避できないので入れ替える
        await ops.remove(out);
        await ops.move(work, out);
        return;
    }

    let retiredNow = false;
    if (await ops.pathExists(out)) {
        // 前の取り込みが残した退避フォルダは、置き場が健在ならもう要らない
        await ops.remove(retired);
        // ここで失敗したら何も変わっていない（置き場が使用中・権限が無い）
        await ops.rename(out, retired);
        retiredNow = true;
    }
    try {
        // 同じ親の中なら改名 1 回。作業フォルダが別のボリュームにあるときだけ写しになる
        await ops.move(work, out);
    } catch (err) {
        try {
            // 写しの途中で止まった分を消してから、取り込み前の置き場を戻す
            await ops.remove(out);
            if (retiredNow) await ops.rename(retired, out);
        } catch {
            // 戻せなかったときは退避フォルダが残る。起動時の回収が置き場へ戻す
        }
        throw err;
    }
    if (retiredNow) {
        try {
            await ops.remove(retired);
        } catch {
            // 消せなくても次の取り込みか起動時の回収が片付ける
        }
    }
}

/** 退避フォルダの名前から、置き場の名前を取り出す。退避フォルダの名前でなければ null */
export function retiredOwnerOf(entry: string): string | null {
    if (!entry.startsWith('.') || !entry.endsWith(RETIRED_SUFFIX)) return null;
    const owner = entry.slice(1, entry.length - RETIRED_SUFFIX.length);
    return owner.length > 0 ? owner : null;
}

/**
 * 起動時の回収: 確定の途中で落ちて残った退避フォルダを、置き場へ戻す。
 *
 * 戻すのは「置き場が無く、その置き場を使う下書きが生きている」ときだけ。
 * 戻したら true（呼び出し側はこの名前を消さない）。それ以外は false を返し、
 * 呼び出し側が残骸として消す（置き場が健在なら、退避フォルダは古い中身である）。
 *
 * @param resolve  共通のパス検査（`resolveDraftTileDir`）。解決できない名前には触れない
 * @param hasDraft 置き場の名前を使う下書きが生きているか
 */
export async function recoverRetiredFolder(
    rootDir: string,
    entry: string,
    resolve: (rootDir: string, segment: unknown) => string | null,
    hasDraft: (owner: string) => boolean,
): Promise<boolean> {
    const owner = retiredOwnerOf(entry);
    if (owner === null) return false;
    const retiredDir = resolve(rootDir, entry);
    const ownerDir = resolve(rootDir, owner);
    if (!retiredDir || !ownerDir) return false;
    if (!hasDraft(owner)) return false;
    if (await fs.pathExists(ownerDir)) return false;
    await fs.rename(retiredDir, ownerDir);
    return true;
}
