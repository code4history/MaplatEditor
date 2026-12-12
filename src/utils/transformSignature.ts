// 採用の知らせ・GCP 編集の案内の判定に使う、署名の比較（MaplatEditor#365）
/**
 * 署名（roundedSignature の文字列）どうしを、数値の許容差つきで比べる。
 * 相対の許容差 1e-11（再採用の丸めの差は実測で相対 4.4e-13 以下。3857 の 1.5e7 m でも 0.15 mm）に、
 * 絶対の下限 1e-9 を付ける。有効数字で丸める比べ方は、北が上の図の
 * world file の回転の項（0 に近い値）で丸めの差を拾ってしまう（横断レビューの実測）。
 */
export function sameSignature(a: string | null | undefined, b: string | null | undefined): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    const near = (x: unknown, y: unknown): boolean => {
        if (typeof x === 'number' && typeof y === 'number') {
            return Math.abs(x - y) <= Math.max(1e-9, 1e-11 * Math.max(Math.abs(x), Math.abs(y)));
        }
        if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((v, k) => near(v, y[k]));
        if (x && y && typeof x === 'object' && typeof y === 'object') {
            const kx = Object.keys(x as object).sort();
            const ky = Object.keys(y as object).sort();
            return kx.length === ky.length && kx.every((k, n) => k === ky[n]
                && near((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k]));
        }
        return x === y;
    };
    try {
        return near(JSON.parse(a), JSON.parse(b));
    } catch {
        return false;
    }
}
