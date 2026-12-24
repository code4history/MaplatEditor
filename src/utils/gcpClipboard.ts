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
/** 1 回に貼れる対応点の数の上限。超えたら貼らずに知らせる（貼り付けは点の数だけ地図を作り直すので、実測 300 点で 2.5 秒・2000 点で 61 秒かかった） */
export const GCP_PASTE_MAX_POINTS = 500;

/** 対応点 1 つの位置。紙の座標と、地理の座標（地図の面の平面＝ウェブメルカトル。分からなければ null） */
export interface GcpSpot {
  pixel: Pair;
  geo: Pair | null;
}

/** 重なりの許容。紙の座標と地理の座標で単位が違うので別々に持つ */
export interface GcpOverlapTolerance {
  pixel: number;
  geo: number;
}

const isNear = (a: Pair, b: Pair, tolerance: number) => Math.abs(a[0] - b[0]) <= tolerance && Math.abs(a[1] - b[1]) <= tolerance;

/** 2 つの対応点が同じ位置か。紙の座標が重なる、または地理の座標が重なる（どちらかでも重なれば同じ位置に見える） */
export function spotsOverlap(a: GcpSpot, b: GcpSpot, tolerance: GcpOverlapTolerance): boolean {
  if (isNear(a.pixel, b.pixel, tolerance.pixel)) return true;
  return a.geo !== null && b.geo !== null && isNear(a.geo, b.geo, tolerance.geo);
}

/**
 * 貼り付け先で「同じ位置に重ならず、画像の中に収まる」ずらしの段数を決める。
 * `pastedAt(step)` は、その段にずらしたときの貼る点の位置（紙と地理を対応させて求めたもの）。求められない段は null（その段は使わない）。
 * 紙か地理のどちらかが既存の点と重なる点が 1 つでもあれば、その段は塞がっている。
 * 候補は 0（元の位置）、+1、-1、+2、-2、… の順（+ は右下、- は左上）。
 * 切り取りのあとの貼り付け（元の点が無い）は 0 段＝元の位置、コピーのあとは +1 段（右下）から。
 * 右下が画像の外に出るときは左上へ逃げる。どの段も空かなければ 0（元の位置）を返す。
 */
export function findPasteStep(
  existing: readonly GcpSpot[],
  pastedAt: (step: number) => readonly GcpSpot[] | null,
  tolerance: GcpOverlapTolerance,
  isInside: (pixel: Pair) => boolean = () => true,
): number {
  const free = (step: number) => {
    const moved = pastedAt(step);
    return moved !== null && moved.every((spot) =>
      isInside(spot.pixel) && !existing.some((other) => spotsOverlap(spot, other, tolerance)));
  };
  for (let n = 0; n <= GCP_PASTE_MAX_STEPS; n++) {
    if (free(n)) return n;
    if (n > 0 && free(-n)) return -n;
  }
  return 0;
}

/**
 * 紙の座標 2 点と、その地理の座標（メルカトル）から、「紙の上のずれ → 地理のずれ」の写しを作る（回転・拡縮・紙の上下の向きを含む）。
 * 紙は y が下向き・地理は y が上向きなので、紙の y を反転して複素数の割り算で求める。2 点が同じ位置なら null。
 * 層に変換（三角網）がまだ無いときの、貼り付けのずらしの地理側を求めるのに使う。
 */
export function similarityDelta(pixelA: Pair, pixelB: Pair, geoA: Pair, geoB: Pair): ((delta: Pair) => Pair) | null {
  const px = pixelB[0] - pixelA[0];
  const py = -(pixelB[1] - pixelA[1]);
  const gx = geoB[0] - geoA[0];
  const gy = geoB[1] - geoA[1];
  const d = px * px + py * py;
  if (!(d > 0) || !Number.isFinite(d)) return null;
  const zr = (gx * px + gy * py) / d;
  const zi = (gy * px - gx * py) / d;
  if (!Number.isFinite(zr) || !Number.isFinite(zi)) return null;
  return ([dx, dy]) => {
    const qy = -dy;
    return [zr * dx - zi * qy, zr * qy + zi * dx];
  };
}

/** 紙の座標と地理の座標（メルカトル）の対。層の変換を局所の縮尺で近似するための手がかり */
export interface GcpRefPair {
  pixel: Pair;
  geo: Pair;
}

const dist2 = (a: Pair, b: Pair) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

/**
 * 紙の座標 `at` のまわりでの「紙の上のずれ → 地理のずれ」の写しを、いちばん近い参照の対から作る。
 * 近い順に、離れた 3 点（ほぼ一直線ではない）があれば、その 3 点を通る 1 次の写像（拡縮・回転・せん断・紙の上下の向きを含む）。
 * 3 点が揃わなければ、近い 2 点から相似の写し。2 点も無ければ null。
 * 層の三角網そのものを使わないのは、三角網の外へずらした先では写像が局所の縮尺ではなく外側の補間になるため
 * （ずれの大きさが紙と地理で対応しなくなる）。紙と地理のずれは、元の点のまわりの局所の縮尺で決める。
 */
export function localDelta(refs: readonly GcpRefPair[], at: Pair): ((delta: Pair) => Pair) | null {
  const byDistance = [...refs].sort((a, b) => dist2(a.pixel, at) - dist2(b.pixel, at));
  const first = byDistance[0];
  if (!first) return null;
  const second = byDistance.find((ref) => dist2(ref.pixel, first.pixel) > 0);
  if (!second) return null;
  const v1: Pair = [second.pixel[0] - first.pixel[0], second.pixel[1] - first.pixel[1]];
  const g1: Pair = [second.geo[0] - first.geo[0], second.geo[1] - first.geo[1]];
  for (const ref of byDistance) {
    const v2: Pair = [ref.pixel[0] - first.pixel[0], ref.pixel[1] - first.pixel[1]];
    const det = v1[0] * v2[1] - v1[1] * v2[0];
    if (Math.abs(det) <= 0.05 * Math.hypot(v1[0], v1[1]) * Math.hypot(v2[0], v2[1])) continue;
    const g2: Pair = [ref.geo[0] - first.geo[0], ref.geo[1] - first.geo[1]];
    const a00 = (g1[0] * v2[1] - g2[0] * v1[1]) / det;
    const a01 = (-g1[0] * v2[0] + g2[0] * v1[0]) / det;
    const a10 = (g1[1] * v2[1] - g2[1] * v1[1]) / det;
    const a11 = (-g1[1] * v2[0] + g2[1] * v1[0]) / det;
    if (![a00, a01, a10, a11].every(Number.isFinite)) continue;
    return ([dx, dy]) => [a00 * dx + a01 * dy, a10 * dx + a11 * dy];
  }
  return similarityDelta(first.pixel, second.pixel, first.geo, second.geo);
}

/** 経緯度として妥当か（ウェブメルカトルで表せる緯度まで）。1e300 のような桁違いの値・NaN を貼り付けから外す */
export function isUsableLonLat(lonLat: readonly number[] | false): lonLat is readonly [number, number] {
  return Array.isArray(lonLat) && Number.isFinite(lonLat[0]) && Number.isFinite(lonLat[1])
    && Math.abs(lonLat[0]) <= 180 && Math.abs(lonLat[1]) <= 85.0511288;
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
