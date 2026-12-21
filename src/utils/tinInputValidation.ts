/**
 * 対応点（GCP）と必須エッジを三角網の計算（`@maplat/tin`）へ渡す前の検査（MaplatEditor#375）。
 *
 * 取り込み・読み込み・三角網を作る入口（`tinWorkerSession` の `buildTin`、`ipc/mapedit` の
 * `createTinFromGcpsAsync`、`MapEditService` の `createCompiledFromGcps`）が、この 1 つの検査を
 * 使う。上限は Tin が公開する `MAX_ABS_COORDINATE`・`MAX_EDGE_BENDS`（MaplatTin#113・#121）と同じ値。
 *
 * 合わない物は `TinInputIssue` で「どの層のどの対応点・どの必須エッジか」を返す。画面に出す文の
 * 鍵と引数は `tinInputIssueMessage` が作る（文の本体は全言語の locale に持つ）。
 */
import { MAX_ABS_COORDINATE, MAX_EDGE_BENDS } from '@maplat/tin';

/** 対応点・必須エッジが合わない理由。対応点の NaN・Infinity・文字列・上限超えは同じ `gcp` */
export type TinInputProblem =
  /** 対応点の組が揃わない、座標が有限の数の組でない、絶対値が上限を超える */
  | 'gcp'
  /** 必須エッジの両端が対応点の添字（0 以上・対応点の数未満の整数）でない */
  | 'edgeEndpoint'
  /** 折れ点の座標が有限の数の組でない、絶対値が上限を超える */
  | 'edgeBend'
  /** 必須エッジ 1 本の片側の折れ点の数が上限を超える */
  | 'edgeBendCount';

/** 合わない 1 件。`index`・`bendIndex` は 0 始まり（画面の番号は `tinInputIssueMessage` が 1 始まりにする） */
export interface TinInputIssue {
  /** 層の番号。0 が主層、1 以降が副層 */
  layerIndex: number;
  target: 'gcp' | 'edge';
  /** 対応点・必須エッジの添字（0 始まり） */
  index: number;
  problem: TinInputProblem;
  /** 折れ点の問題のとき、その添字（0 始まり） */
  bendIndex?: number;
  /** 折れ点の数が上限を超えたとき、その数 */
  count?: number;
}

/** 検査に渡す 1 層分の入力。`tinEnabled: false`（ワールドファイルだけの層）は確かめない */
export interface TinInputLayer {
  layerIndex: number;
  gcps: unknown;
  edges: unknown;
  tinEnabled?: boolean;
}

/** 座標が [有限の数, 有限の数] の形で、絶対値が上限以内か（Tin の `isAcceptablePosition` と同じ判定） */
function isAcceptablePosition(position: unknown): boolean {
  if (!Array.isArray(position)) return false;
  const [x, y] = position as unknown[];
  return typeof x === 'number' && typeof y === 'number' &&
    Number.isFinite(x) && Number.isFinite(y) &&
    Math.abs(x) <= MAX_ABS_COORDINATE && Math.abs(y) <= MAX_ABS_COORDINATE;
}

/** 必須エッジの両端が対応点の添字か（Tin の `assertEdgeIndices` と同じ判定） */
function isGcpIndex(value: unknown, pointCount: number): boolean {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) < pointCount;
}

/**
 * 対応点・必須エッジが三角網の計算に渡せる形かを確かめる。合わない物を全部返す。合えば空配列。
 *
 * 対応点は `[紙の面, 地理面]`（3 要素目の層の番号が付いていても 2 つの面だけを確かめる）。
 * 必須エッジは `[紙の面の折れ点, 地理面の折れ点, [始点, 終点]]`。旧形
 * （`{illstNodes, mercNodes, startEnd}`）も受け付ける。
 */
export function validateTinInputs(layers: readonly TinInputLayer[]): TinInputIssue[] {
  const issues: TinInputIssue[] = [];
  for (const layer of layers) {
    if (layer.tinEnabled === false) continue;
    const layerIndex = layer.layerIndex;
    const gcps = layer.gcps;
    const edges = layer.edges;

    if (gcps != null && !Array.isArray(gcps)) {
      issues.push({ layerIndex, target: 'gcp', index: 0, problem: 'gcp' });
    } else if (Array.isArray(gcps)) {
      for (let i = 0; i < gcps.length; i++) {
        const gcp = gcps[i];
        if (!Array.isArray(gcp) || !isAcceptablePosition(gcp[0]) || !isAcceptablePosition(gcp[1])) {
          issues.push({ layerIndex, target: 'gcp', index: i, problem: 'gcp' });
        }
      }
    }

    const pointCount = Array.isArray(gcps) ? gcps.length : 0;
    if (edges != null && !Array.isArray(edges)) {
      issues.push({ layerIndex, target: 'edge', index: 0, problem: 'edgeEndpoint' });
      continue;
    }
    if (!Array.isArray(edges)) continue;
    for (let i = 0; i < edges.length; i++) {
      const raw = edges[i];
      let forwNodes: unknown;
      let bakwNodes: unknown;
      let startEnd: unknown;
      if (Array.isArray(raw)) {
        [forwNodes, bakwNodes, startEnd] = raw as unknown[];
      } else if (raw !== null && typeof raw === 'object') {
        forwNodes = (raw as Record<string, unknown>).illstNodes;
        bakwNodes = (raw as Record<string, unknown>).mercNodes;
        startEnd = (raw as Record<string, unknown>).startEnd;
      } else {
        issues.push({ layerIndex, target: 'edge', index: i, problem: 'edgeEndpoint' });
        continue;
      }
      if (!Array.isArray(startEnd) || !isGcpIndex((startEnd as unknown[])[0], pointCount) ||
        !isGcpIndex((startEnd as unknown[])[1], pointCount)) {
        issues.push({ layerIndex, target: 'edge', index: i, problem: 'edgeEndpoint' });
      }
      for (const nodes of [forwNodes, bakwNodes]) {
        if (!Array.isArray(nodes)) {
          issues.push({ layerIndex, target: 'edge', index: i, problem: 'edgeBend', bendIndex: 0 });
          continue;
        }
        if (nodes.length > MAX_EDGE_BENDS) {
          issues.push({ layerIndex, target: 'edge', index: i, problem: 'edgeBendCount', count: nodes.length });
        }
        for (let b = 0; b < nodes.length; b++) {
          if (!isAcceptablePosition(nodes[b])) {
            issues.push({ layerIndex, target: 'edge', index: i, problem: 'edgeBend', bendIndex: b });
            break;
          }
        }
      }
    }
  }
  return issues;
}

/** 画面に出す文の鍵と、i18n の補間の引数（`layer` は呼び出し側で局所化した層の名前） */
export interface TinInputIssueMessage {
  key: string;
  params: Record<string, string | number>;
}

/**
 * 層の番号（0 が主層）から、画面に出す層の名前を作る（呼び出し側の `t` で局所化する）。
 * `tinInputIssueMessage` の層名に、地図編集・アプリ編集の 2 画面で同じ作り方を使う（MaplatEditor#375）。
 */
export function tinInputLayerLabel(translate: (key: string) => string, layerIndex: number): string {
  return layerIndex === 0 ? translate('mapedit.map_mainlayer') : `${translate('mapedit.map_sublayer')}${layerIndex}`;
}

/** 合わない 1 件を、画面に出す文の鍵と引数にする。対応点・折れ点の番号は画面と同じ 1 始まり */
export function tinInputIssueMessage(issue: TinInputIssue, layerName: string): TinInputIssueMessage {
  const index = issue.index + 1;
  switch (issue.problem) {
    case 'gcp':
      return { key: 'mapedit.tin_input_gcp', params: { layer: layerName, index } };
    case 'edgeEndpoint':
      return { key: 'mapedit.tin_input_edge_endpoint', params: { layer: layerName, index } };
    case 'edgeBend':
      return { key: 'mapedit.tin_input_edge_bend', params: { layer: layerName, index, bend: (issue.bendIndex ?? 0) + 1 } };
    case 'edgeBendCount':
      return { key: 'mapedit.tin_input_edge_bend_count', params: { layer: layerName, index, count: issue.count ?? 0, limit: MAX_EDGE_BENDS } };
  }
}

const TIN_INPUT_MARK = 'tinInput:';
const TIN_INPUT_MARK_END = ':tinInput';

/**
 * 合わない入力を伝える例外。メッセージは、別の場所（主プロセス → 画面など）へ届いても
 * 中身を取り出せるよう、印で囲んだ `TinInputIssue` の JSON だけを入れる。
 */
export class TinInputError extends Error {
  readonly issues: TinInputIssue[];
  constructor(issues: TinInputIssue[]) {
    super(`${TIN_INPUT_MARK}${JSON.stringify(issues)}${TIN_INPUT_MARK_END}`);
    this.name = 'TinInputError';
    this.issues = issues;
  }
}

/** 例外から、合わない入力の一覧を取り出す。別の原因の例外なら null */
export function tinInputIssuesFromError(err: unknown): TinInputIssue[] | null {
  if (err instanceof TinInputError) return err.issues;
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const match = message.match(/tinInput:(\[.*\]):tinInput/s);
  if (!match) return null;
  try {
    const issues = JSON.parse(match[1]);
    return Array.isArray(issues) ? issues as TinInputIssue[] : null;
  } catch {
    return null;
  }
}
