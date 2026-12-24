// 対応点（GCP）の切り取り・コピー・貼り付けの、画面に依らない部分（Editor#86）。
// 地図の編集の画面（MapEdit.vue）は、ここの関数で「何を運ぶか」「消した後の対応線の番号」「貼る位置」を決める。
//
// 運ぶもの: 選んだ対応点（紙の座標・地理の座標・地理の座標の経緯度）と、選んだ点どうしを結ぶ対応線（折れ点つき）。
// 片方の端だけが選ばれている対応線は運ばない（貼り付け先に端の点が無いため）。
// 入れ物は OS のクリップボードの文字列（JSON）。別の地図・別の窓にも届き、テキスト欄の文字の貼り付けとは混ざらない。

export const GCP_CLIPBOARD_TYPE = 'maplat-editor/gcps';
export const GCP_CLIPBOARD_VERSION = 1;

type Pair = [number, number];

export interface ClipboardGcp {
  /** 紙（画像）の座標 */
  pixel: Pair;
  /** 地理の座標（コピー元の層の CRS のまま） */
  native: Pair;
  /** 地理の座標の経緯度。CRS が違う層・地図へ貼るときの変換元（変換できなかったら null） */
  lonLat: Pair | null;
}

export interface ClipboardEdge {
  /** gcps の中の番号（0 起点） */
  from: number;
  to: number;
  pixelBends: Pair[];
  nativeBends: Array<{ native: Pair; lonLat: Pair | null }>;
}

export interface GcpClipboardPayload {
  type: typeof GCP_CLIPBOARD_TYPE;
  version: typeof GCP_CLIPBOARD_VERSION;
  /** コピー元の層の CRS（無ければ undefined。貼り付け先と同じかどうかの判定に使う） */
  crs?: unknown;
  gcps: ClipboardGcp[];
  edges: ClipboardEdge[];
}

const isPair = (value: unknown): value is Pair =>
  Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]);
const toPair = (value: readonly number[]): Pair => [value[0], value[1]];

/** 選んだ番号を、範囲内・重複なし・昇順にそろえる */
export function normalizeIndices(indices: readonly number[], length: number): number[] {
  return [...new Set(indices.filter((index) => Number.isInteger(index) && index >= 0 && index < length))].sort((a, b) => a - b);
}

/**
 * 選んだ対応点から、クリップボードに入れる中身を作る。
 * 紙か地理の座標が数でない点は運ばない（壊れた点を貼り付け先へ増やさない）。
 */
export function buildGcpPayload(
  gcps: readonly any[],
  edges: readonly any[],
  indices: readonly number[],
  crs: unknown,
  toLonLat: (native: Pair) => Pair | false,
): GcpClipboardPayload {
  const selected = normalizeIndices(indices, gcps.length).filter((index) => isPair(gcps[index]?.[0]) && isPair(gcps[index]?.[1]));
  const position = new Map<number, number>(selected.map((index, order) => [index, order]));
  const lonLatOf = (native: Pair): Pair | null => {
    const lonLat = toLonLat(native);
    return lonLat === false ? null : lonLat;
  };
  const payloadEdges: ClipboardEdge[] = [];
  for (const edge of edges) {
    const from = position.get(edge?.[2]?.[0]);
    const to = position.get(edge?.[2]?.[1]);
    if (from === undefined || to === undefined) continue;
    const pixelBends = (edge[0] ?? []).filter(isPair).map(toPair);
    const nativeBends = (edge[1] ?? []).filter(isPair).map((node: number[]) => ({ native: toPair(node), lonLat: lonLatOf(toPair(node)) }));
    payloadEdges.push({ from, to, pixelBends, nativeBends });
  }
  return {
    type: GCP_CLIPBOARD_TYPE,
    version: GCP_CLIPBOARD_VERSION,
    crs: crs === undefined ? undefined : JSON.parse(JSON.stringify(crs)),
    gcps: selected.map((index) => {
      const native = toPair(gcps[index][1]);
      return { pixel: toPair(gcps[index][0]), native, lonLat: lonLatOf(native) };
    }),
    edges: payloadEdges,
  };
}

export const serializeGcpPayload = (payload: GcpClipboardPayload): string => JSON.stringify(payload);

/** クリップボードの文字列が対応点の中身ならそれを返す。別の文字列・壊れた中身は null（貼り付けるものが無い扱い） */
export function parseGcpPayload(text: string | null | undefined): GcpClipboardPayload | null {
  if (typeof text !== 'string' || !text.startsWith('{')) return null;
  let value: any;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || value.type !== GCP_CLIPBOARD_TYPE || value.version !== GCP_CLIPBOARD_VERSION) return null;
  if (!Array.isArray(value.gcps) || value.gcps.length === 0) return null;
  const gcps: ClipboardGcp[] = [];
  for (const item of value.gcps) {
    if (!isPair(item?.pixel) || !isPair(item?.native)) return null;
    gcps.push({ pixel: toPair(item.pixel), native: toPair(item.native), lonLat: isPair(item.lonLat) ? toPair(item.lonLat) : null });
  }
  const edges: ClipboardEdge[] = [];
  for (const item of Array.isArray(value.edges) ? value.edges : []) {
    const inRange = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < gcps.length;
    if (!inRange(item?.from) || !inRange(item?.to) || item.from === item.to) continue;
    edges.push({
      from: item.from,
      to: item.to,
      pixelBends: (Array.isArray(item.pixelBends) ? item.pixelBends : []).filter(isPair).map(toPair),
      nativeBends: (Array.isArray(item.nativeBends) ? item.nativeBends : [])
        .filter((bend: any) => isPair(bend?.native))
        .map((bend: any) => ({ native: toPair(bend.native), lonLat: isPair(bend.lonLat) ? toPair(bend.lonLat) : null })),
    });
  }
  return { type: GCP_CLIPBOARD_TYPE, version: GCP_CLIPBOARD_VERSION, crs: value.crs, gcps, edges };
}

/**
 * 対応点を消す（切り取り・削除）。その点につながる対応線も消し、残る対応線の番号を詰める。
 * gcps・edges をその場で書き換える（画面の状態がそのまま入っている配列）。消した件数を返す。
 */
export function removeGcpsAt(gcps: any[], edges: any[], indices: readonly number[]): number {
  const removing = normalizeIndices(indices, gcps.length);
  if (removing.length === 0) return 0;
  const removed = new Set(removing);
  for (let i = edges.length - 1; i >= 0; i--) {
    const [a, b] = edges[i][2];
    if (removed.has(a) || removed.has(b)) edges.splice(i, 1);
  }
  // 小さい番号から数えて、自分より前に消えた点の数だけ詰める
  const shift = (n: number) => n - removing.filter((index) => index < n).length;
  for (const edge of edges) {
    edge[2][0] = shift(edge[2][0]);
    edge[2][1] = shift(edge[2][1]);
  }
  for (let i = removing.length - 1; i >= 0; i--) gcps.splice(removing[i], 1);
  return removing.length;
}

/** 貼り付けをずらす 1 段の大きさ（画面の px）。同じ位置に重ねないための、目で見て分かる大きさ */
export const GCP_PASTE_STEP_PX = 14;
/** ずらしても空かないときにあきらめる段数 */
export const GCP_PASTE_MAX_STEPS = 60;

/**
 * 貼り付け先で「同じ位置に重ならず、画像の中に収まる」ずらしの段数を決める。
 * 紙の座標が `tolerance` 以内で重なる点が 1 つでもあれば、その段は塞がっている。
 * 候補は 0（元の位置）、+1、-1、+2、-2、… の順（+ は右下、- は左上）。
 * 切り取りのあとの貼り付け（元の点が無い）は 0 段＝元の位置、コピーのあとは +1 段（右下）から。
 * 右下が画像の外に出るときは左上へ逃げる。どの段も空かなければ 0（元の位置）を返す。
 */
export function findPasteStep(
  existing: readonly Pair[],
  pasted: readonly Pair[],
  offsetAt: (point: Pair, step: number) => Pair,
  tolerance: number,
  isInside: (point: Pair) => boolean = () => true,
): number {
  const free = (step: number) => pasted.every((point) => {
    const moved = offsetAt(point, step);
    return isInside(moved)
      && !existing.some((other) => Math.abs(other[0] - moved[0]) <= tolerance && Math.abs(other[1] - moved[1]) <= tolerance);
  });
  for (let n = 0; n <= GCP_PASTE_MAX_STEPS; n++) {
    if (free(n)) return n;
    if (n > 0 && free(-n)) return -n;
  }
  return 0;
}

/** 番号の並びを「1–3, 5」の形にする（選択中の対応点・貼り付けた結果の表示用）。昇順・重複なしの番号を渡す */
export function formatGcpNumbers(numbers: readonly number[]): string {
  const parts: string[] = [];
  let i = 0;
  while (i < numbers.length) {
    let j = i;
    while (j + 1 < numbers.length && numbers[j + 1] === numbers[j] + 1) j++;
    parts.push(j - i >= 2 ? `${numbers[i]}–${numbers[j]}` : numbers.slice(i, j + 1).join(', '));
    i = j + 1;
  }
  return parts.join(', ');
}
