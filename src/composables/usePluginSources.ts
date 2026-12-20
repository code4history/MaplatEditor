import { getCurrentScope, onScopeDispose, shallowRef, type Ref } from "vue";
import { useTranslation } from "i18next-vue";
import { callPlugin, takePluginFunction } from "../plugins/callPlugin";
import type { EditorSourceDeclaration, EditorSourceItem } from "../plugins/contract";
import { activeContributions, foldPluginId, sameContribution } from "../plugins/contributions";
import { getEditorPluginHostPort, type EditorPluginHostPort } from "../plugins/hostPort";
import { PLUGIN_LIMITS, type PluginLimits } from "../plugins/limits";
import { resolveLocalized, truncateText } from "../plugins/localize";
import { checkedThumbnailUrl } from "../plugins/thumbnailUrl";
import { isAllowedDeliveryUrl } from "../utils/ipClassify";

/** 一覧の項目の型。一覧の部品が、口の型と同じ所から読む */
export type { EditorSourceItem } from "../plugins/contract";

export interface PluginSourcesCommon {
  /** 省けば getEditorPluginHostPort()。試験が自分で作った表を渡す */
  port?: EditorPluginHostPort;
  /** 省けば PLUGIN_LIMITS。値のある欄だけを渡す */
  limits?: Partial<PluginLimits>;
  /** thumbnailUrl を解決する基準。省けば、その時のページの URL（無ければ基準なし）。試験が渡す */
  pageHref?: () => string | undefined;
}

export type PluginSourcesOptions =
  | (PluginSourcesCommon & { place: "asset" | "iiifImport" })
  | (PluginSourcesCommon & {
      place: "mapImage";
      /** pick の context の mapUid。pick を呼ぶたびに読む（保存前の地図は、前もって採番した uid） */
      mapUid: () => string;
    });

/** mapImage の pick の、形を確かめた後の値。契約の欄だけを持つ新しい組 */
export interface MapImagePicked {
  delivery: { type: "iiifImage"; url: string };
  width: number;
  height: number;
  /** 今の言語の 1 つの文字列にした注意。無ければ空の配列 */
  warnings: string[];
}

export interface PluginSourceView {
  /** <小文字に畳んだプラグインの id>/<選び元の id>。登録し直しで項目の key が変わっても、同じ名前 */
  name: string;
  /** 宣言の title を今の言語で 1 つの文字列にしたもの。空白だけなら name */
  title: string;
}

/** 一覧の部品へ渡す口。答えは、形と thumbnailUrl を確かめた後の値 */
export interface SourceListPort {
  list(opts: { q?: string; cursor?: string }): Promise<{
    items: EditorSourceItem[];
    next?: string;
    truncated?: boolean;
  }>;
}

export type SourcePickOutcome<V = string> =
  /** 形を確かめた後の値。asset は uid、iiifImport は前後の空白を落とした url、mapImage は MapImagePicked */
  | { kind: "picked"; value: V }
  /** 画面に出す文（プラグインの err か、ホストの標準の文言） */
  | { kind: "failed"; message: string }
  /** 同じ選び元が表から無くなった・blocked になった。答えは捨てた */
  | { kind: "gone" }
  /** 閉じた・開き直した・選んでいる最中の 2 回目・選び元を開いていない・画面が外れた。何も書かず、何も出さない */
  | { kind: "dropped" };

/** この置き場の active な選び元 1 つ。宣言は、表が登録の時に写して凍結した値 */
interface SourceItem {
  name: string;
  /** 登録ごとに表が採番する鍵 */
  key: string;
  pluginId: string;
  version: string;
  declaration: EditorSourceDeclaration;
}

/** 選ぶ画面が読む分（タブと一覧）。pick・open・close は入れない */
export interface PluginSourceTabs {
  sources: Readonly<Ref<PluginSourceView[]>>;
  selected: Readonly<Ref<PluginSourceView | null>>;
  listPort: Readonly<Ref<SourceListPort | null>>;
  browserKey: Readonly<Ref<string>>;
  select(name: string): boolean;
}

/** 走っている pick 1 つの打ち切りの口。result は、打ち切られた時にだけ入る */
interface PickAbort {
  result: { kind: "dropped" } | { kind: "gone" } | null;
  readonly whenAborted: Promise<null>;
  readonly settle: () => void;
  /** 無応答の印を立てるタイマー（closableWhenSilent の置き場だけ）。外す・印を下ろすのは打ち切る側と、終わらせる側 */
  timer: ReturnType<typeof setTimeout> | null;
}

type ListAnswer = Awaited<ReturnType<SourceListPort["list"]>>;

/** 答えを読む時に、置き場が使う道具（今の言語の文にする・ホストの標準の文言） */
interface ReadTools {
  /** プラグインから来た文言を今の言語の 1 つの文字列にする。読めない・空白だけなら fallback */
  textOf(value: unknown, fallback: string): string;
  /** ホストの標準の文言 */
  t(key: string): string;
}

/**
 * 置き場ごとに違う所: pick へ渡す値と、答えから取り出す値（形が違えば null）。
 * 置き場を足す時に書き足すのは、ここ 1 か所。
 */
const PLACES: Record<
  PluginSourcesOptions["place"],
  {
    /** mapUid は、mapImage の時だけ意味を持つ（pick() の頭で、プラグインの関数を取り出す前に読んだ値） */
    context(locale: string, mapUid: string): Record<string, unknown>;
    read(answer: Record<string, unknown>, tools: ReadTools): unknown;
    /** 答えが無いまま時間が過ぎたら、画面に「閉じる」を出す印を立てるか（進み具合の画面を出す置き場だけ） */
    closableWhenSilent: boolean;
  }
> = {
  asset: {
    context: (locale) => ({ locale }),
    read: (answer) => (typeof answer.uid === "string" && answer.uid !== "" ? answer.uid : null),
    closableWhenSilent: false,
  },
  iiifImport: {
    context: (locale) => ({ locale }),
    read: (answer) => (typeof answer.url === "string" && answer.url.trim() !== "" ? answer.url.trim() : null),
    closableWhenSilent: false,
  },
  mapImage: {
    context: (locale, mapUid) => ({ mapUid, locale }),
    read: (answer, tools) => readMapImageAnswer(answer, tools),
    closableWhenSilent: true,
  },
};

/** mapImage の pick の答えを読む。形が 1 つでも違えば null。渡す値は、契約の欄だけを持つ新しい組 */
function readMapImageAnswer(answer: Record<string, unknown>, tools: ReadTools): MapImagePicked | null {
  const delivery = answer.delivery;
  if (!isRecord(delivery)) return null;
  if (delivery.type !== "iiifImage") return null;
  if (typeof delivery.url !== "string" || !isAllowedDeliveryUrl(delivery.url)) return null;
  const { width, height } = answer;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0) return null;
  if (typeof height !== "number" || !Number.isFinite(height) || height <= 0) return null;
  const warnings: string[] = [];
  if (Object.hasOwn(answer, "warnings")) {
    if (!Array.isArray(answer.warnings)) return null;
    const fallback = tools.t("mapedit.picker.thumbnail_unavailable");
    for (const entry of answer.warnings as unknown[]) {
      const text = tools.textOf(entry, fallback);
      if (!warnings.includes(text)) warnings.push(text);
    }
  }
  return { delivery: { type: "iiifImage", url: delivery.url }, width, height, warnings };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const identityOf = (item: SourceItem) => ({
  pluginId: item.pluginId,
  version: item.version,
  declaration: item.declaration,
});

/** ページの URL（ページの無い所では、基準なし） */
function currentPageHref(): string | undefined {
  return typeof location === "undefined" ? undefined : location.href;
}

/**
 * list の答え（JSON の値として写したもの）を読む。形が 1 つでも違えば null（その回の全部を出さない）。
 * thumbnailUrl だけは別で、出してはいけない値は、その項目を「画像なし」（null）にして一覧には出す。
 * 渡す項目は、契約の 6 つの欄だけを持つ新しい組（契約に無い欄は捨てる）。
 */
function readListAnswer(value: unknown, pageHref: string | undefined): ListAnswer | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.items)) return null;
  const items: EditorSourceItem[] = [];
  for (const entry of value.items as unknown[]) {
    if (!isRecord(entry)) return null;
    if (typeof entry.id !== "string" || entry.id === "") return null;
    if (typeof entry.title !== "string") return null;
    if (typeof entry.width !== "number" || !Number.isFinite(entry.width)) return null;
    if (typeof entry.height !== "number" || !Number.isFinite(entry.height)) return null;
    if (typeof entry.publishable !== "boolean") return null;
    items.push({
      id: entry.id,
      // 題は短く切って出す（上限は PLUGIN_LIMITS.textMaxLength）
      title: truncateText(entry.title),
      thumbnailUrl: checkedThumbnailUrl(entry.thumbnailUrl, pageHref),
      width: entry.width,
      height: entry.height,
      publishable: entry.publishable,
    });
  }
  const answer: ListAnswer = { items };
  if (Object.hasOwn(value, "next")) {
    if (typeof value.next !== "string") return null;
    answer.next = value.next;
  }
  if (Object.hasOwn(value, "truncated")) {
    if (typeof value.truncated !== "boolean") return null;
    answer.truncated = value.truncated;
  }
  return answer;
}

/**
 * 登録の表の、ある置き場の選び元を、アセットを選ぶ画面と IIIF から取り込む画面で共通に扱う。
 * 選ぶ側の番人（どの選び元にも同じに掛ける順）を、ここ 1 か所に持つ。
 *
 * - 選び元の一覧は、表の知らせ（subscribe）と open() で読み直す。
 * - 開いている選び元は 1 つ。開く・切り替えるたびに、一覧の部品へ渡す口（listPort）を作り直す。
 *   閉じた・開き直した・切り替えた・選び元が無くなった・新しい聞き方が出た後に届いた list の答えは、渡さない。
 * - 選ぶのは 1 回だけ。pick の直前に表を読み直し、同じ選び元の、その時点の実装を呼ぶ。
 * - 「同じ選び元」は、登録ごとの鍵でなく、プラグインの id・version・宣言で見分ける（同じ宣言での登録し直しでは、
 *   一覧を閉じず、答えも捨てない）。数えるのは active な項目だけで、確かめを待っている項目は選び元に数えない。
 * - 同じ選び元が表から無くなったら、その時点で一覧を閉じ、待っている pick を終わらせる（答えを待たない）。
 * - プラグインの実装の関数は callPlugin.ts の包みだけを通して呼ぶ。持ち物は、呼ぶ前に書き終える。
 *   await の後は、必ず自分の持ち物に照らして見直してから書く。
 * - 表が空のホスト（デスクトップ版）では、選び元の一覧は空のままで、何も呼ばず、何も出ない。
 */
export interface PluginSources<V> {
  /** この置き場の active な選び元（表の知らせと open() で読み直す） */
  sources: Readonly<Ref<PluginSourceView[]>>;
  /** 開いている選び元（無ければ null） */
  selected: Readonly<Ref<PluginSourceView | null>>;
  /** selected の list の口。selected が書かれない間は、同じ物（同じ選び元への select・登録し直しでは替わらない） */
  listPort: Readonly<Ref<SourceListPort | null>>;
  /** 一覧の部品の :key。「<口の番号>:<選び元の名前>」。listPort が別の物になれば必ず変わる。listPort が null の間は空の文字列 */
  browserKey: Readonly<Ref<string>>;
  /** pick を待っている間 */
  picking: Readonly<Ref<boolean>>;
  /** pick が、決まった時間を過ぎても答えない（mapImage の pick の間だけ立つ。asset・iiifImport ではいつも false）。「閉じる」を出す印 */
  unresponsive: Readonly<Ref<boolean>>;
  /** 選ぶ画面を開いた。name を渡せば、その選び元を開く（開けたら true）。省いた時は、選び元が 1 つ以上あれば true */
  open(name?: string): boolean;
  /**
   * 選び元を開く・切り替える。表を同期に読み直す。選んでいる最中・その名前の選び元が無い時は何もせず false。
   * 開いている選び元と同じ選び元なら、何も書かずに true
   */
  select(name: string): boolean;
  /** 選ぶ画面を閉じた。走っている list と pick の答えを捨てる */
  close(): void;
  pick(id: string): Promise<SourcePickOutcome<V>>;
}

export function usePluginSources<O extends PluginSourcesOptions>(
  input: O,
): PluginSources<O extends { place: "mapImage" } ? MapImagePicked : string> {
  // 置き場ごとに違う物を読むのは、型を絞れる普通の名前で行う
  const options: PluginSourcesOptions = input;
  const { t, i18next } = useTranslation();
  const port = options.port ?? getEditorPluginHostPort();
  const limits: PluginLimits = { ...PLUGIN_LIMITS, ...options.limits };
  const pageHref = options.pageHref ?? currentPageHref;
  const place = PLACES[options.place];

  // 持ち物は 7 つ: 選び元の一覧・口の番号・開いている選び元・picking・走っている pick の打ち切りの口・世代・
  // 無応答のタイマーと印（タイマーは打ち切りの口が持つ）。
  // 書くのは、下の 4 つの関数（writeSources・writeSelected・abortPick・pick() の中の beginPick／endPick）だけにする
  const sources = shallowRef<PluginSourceView[]>([]);
  let portSeq = 0;
  let opened: SourceItem | null = null;
  const selected = shallowRef<PluginSourceView | null>(null);
  const listPort = shallowRef<SourceListPort | null>(null);
  const browserKey = shallowRef("");
  const picking = shallowRef(false);
  const unresponsive = shallowRef(false);
  let runningPick: PickAbort | null = null;
  /** selected を書く時にだけ進む数。古い口・古い pick は、この数が進んでいれば何も書かない */
  let generation = 0;
  /** 呼び出し側の画面が外れた（scope が止まった） */
  let disposed = false;

  const lang = (): string => i18next.language;

  /** プラグインから来た文言を、今の言語の文字列にする。空白だけの文は、無いものとして fallback にする */
  function textOf(value: unknown, fallback: string): string {
    const text = resolveLocalized(value, lang(), fallback);
    return text.trim() ? text : fallback;
  }

  const viewOf = (item: SourceItem): PluginSourceView => ({
    name: item.name,
    title: textOf(item.declaration.title, item.name),
  });

  function readItems(): SourceItem[] {
    return activeContributions(port.list(), "sources", options.place).map((found) => ({
      name: `${foldPluginId(found.pluginId)}/${found.declaration.id}`,
      key: found.key,
      pluginId: found.pluginId,
      version: found.version,
      declaration: found.declaration,
    }));
  }

  /** 同じ選び元（id・version・宣言が同じ active な項目）を探す */
  const findSame = (list: readonly SourceItem[], source: SourceItem): SourceItem | undefined =>
    list.find((item) => sameContribution(identityOf(item), identityOf(source)));

  const isActiveKey = (key: string): boolean => port.list().some((entry) => entry.key === key && entry.state === "active");

  function writeSources(next: readonly SourceItem[]): void {
    sources.value = next.map(viewOf);
  }

  /** 開いている選び元を書く。世代・口・口の番号・一覧の部品の key は、ここだけで書く */
  function writeSelected(item: SourceItem | null): void {
    generation += 1;
    opened = item;
    if (!item) {
      selected.value = null;
      listPort.value = null;
      browserKey.value = "";
      return;
    }
    portSeq += 1;
    selected.value = viewOf(item);
    listPort.value = makeListPort(generation, item);
    browserKey.value = `${portSeq}:${item.name}`;
  }

  /**
   * 走っている pick を打ち切る。口を空にする・結果を書く・picking を下ろす・待っている側を起こす、を
   * 間に何も挟まずに行う（待っている側の続きは、同期には走らない）
   */
  function abortPick(result: { kind: "dropped" } | { kind: "gone" }): void {
    const running = runningPick;
    if (!running) return;
    runningPick = null;
    running.result = result;
    picking.value = false;
    // タイマーを外す・印を下ろすのも、picking を下ろすのと同じ同期の区間
    stopSilenceTimer(running);
    unresponsive.value = false;
    running.settle();
  }

  // --- list の口 --------------------------------------------------------------

  /**
   * 一覧の部品へ渡す口を作る。口 1 つは、作られた時の世代と選び元を持ち、世代が進んだ後は、
   * 呼ばれてもプラグインを呼ばずに拒否で終わる。聞き方の番号も口ごとに持つ。
   */
  function makeListPort(madeIn: number, source: SourceItem): SourceListPort {
    let askSeq = 0;
    const refused = (): Error => new Error("the source list is no longer wanted or could not be read");
    return {
      async list(opts) {
        if (disposed || generation !== madeIn) throw refused();
        // 聞き方の番号は、プラグインのコードが走りうる所（取り出し・呼び出し）より前に書く
        const asked = ++askSeq;
        const entry = findSame(readItems(), source);
        if (!entry) throw refused();
        const taken = takePluginFunction(port.implOf(entry.key), "sources", source.declaration.id, "list");
        // 取り出しの間に、画面が閉じられた・新しい聞き方が出た・その項目が外された、なら呼ばない
        if (disposed || generation !== madeIn || askSeq !== asked || !isActiveKey(entry.key)) throw refused();
        if (!taken) throw refused();
        const args: Record<string, unknown> = { locale: lang() };
        if (opts.q !== undefined) args.q = opts.q;
        if (opts.cursor !== undefined) args.cursor = opts.cursor;
        // 呼んでから答えが届くまでの間は、何も書かない
        const outcome = await callPlugin(taken, [args], { timeoutMs: limits.answerTimeoutMs, what: "list" });
        if (disposed || generation !== madeIn || askSeq !== asked || !findSame(readItems(), source)) throw refused();
        if (outcome.kind !== "answer") throw refused();
        const answer = readListAnswer(outcome.value, pageHref());
        if (!answer) throw refused();
        return answer;
      },
    };
  }

  // --- 開く・切り替える・閉じる -------------------------------------------------

  function open(name?: string): boolean {
    if (disposed) return false;
    abortPick({ kind: "dropped" });
    const next = readItems();
    writeSources(next);
    const item = name === undefined ? undefined : next.find((candidate) => candidate.name === name);
    writeSelected(item ?? null);
    return name === undefined ? next.length > 0 : item !== undefined;
  }

  function select(name: string): boolean {
    if (disposed || picking.value) return false;
    const next = readItems();
    const item = next.find((candidate) => candidate.name === name);
    if (!item) return false;
    // 開いている選び元と同じ選び元なら、何も書かない（待っている list の答えを捨てない）
    if (opened && sameContribution(identityOf(opened), identityOf(item))) return true;
    writeSources(next);
    writeSelected(item);
    return true;
  }

  function close(): void {
    if (disposed) return;
    abortPick({ kind: "dropped" });
    writeSelected(null);
  }

  /** 表の知らせ。一覧を読み直し、開いている選び元と同じ選び元が無くなっていたら、閉じて pick を終わらせる */
  function onTableChanged(): void {
    if (disposed) return;
    const next = readItems();
    writeSources(next);
    if (!opened || findSame(next, opened)) return;
    abortPick({ kind: "gone" });
    writeSelected(null);
  }

  // --- 選ぶ --------------------------------------------------------------------

  const failed = (): SourcePickOutcome => ({ kind: "failed", message: t("plugin_source.pick_failed") });

  function stopSilenceTimer(running: PickAbort): void {
    if (running.timer === null) return;
    clearTimeout(running.timer);
    running.timer = null;
  }

  function beginPick(): PickAbort {
    let settle: () => void = () => {};
    const whenAborted = new Promise<null>((resolve) => {
      settle = () => resolve(null);
    });
    const mine: PickAbort = { result: null, whenAborted, settle, timer: null };
    runningPick = mine;
    picking.value = true;
    unresponsive.value = false;
    // 答えが無いまま時間が過ぎたら印を立てる。受け口が見るのは、掛けた時につかんだ自分の口が今も走っているか
    // （共有の欄でなく、口を比べる。前の pick のタイマーが、次の pick の印を立てない）
    if (place.closableWhenSilent) {
      mine.timer = setTimeout(() => {
        mine.timer = null;
        if (runningPick === mine) unresponsive.value = true;
      }, limits.unresponsiveMs);
    }
    return mine;
  }

  function endPick(): void {
    const running = runningPick;
    runningPick = null;
    picking.value = false;
    if (running) stopSilenceTimer(running);
    unresponsive.value = false;
  }

  /** pick の答え（JSON の値として写したもの）を、形を確かめてから結果にする。err があれば、先に失敗にする */
  function readPickAnswer(value: unknown): SourcePickOutcome<unknown> {
    if (!isRecord(value)) return failed();
    if (Object.hasOwn(value, "err")) {
      return { kind: "failed", message: textOf(value.err, t("plugin_source.pick_failed")) };
    }
    const picked = place.read(value, { textOf, t: (key) => t(key) });
    return picked === null ? failed() : { kind: "picked", value: picked };
  }

  async function pick(id: string): Promise<SourcePickOutcome<unknown>> {
    if (disposed || picking.value || !opened) return { kind: "dropped" };
    // 世代は、プラグインのコードが走りうる所（取り出し）より前に取る
    const startedIn = generation;
    const source = opened;
    // 置き場ごとの値（mapImage の地図の uid）は、ホストの画面の関数で、投げうる。持ち物を書く前・
    // プラグインの関数を取り出す前に、1 回だけ読む。投げた・空・文字列でない時は、プラグインを呼ばずに失敗
    let mapUid = "";
    if (options.place === "mapImage") {
      try {
        const read: unknown = options.mapUid();
        if (typeof read !== "string" || read === "") return failed();
        mapUid = read;
      } catch {
        return failed();
      }
      // 読む間に、画面が閉じられた・開き直された・別の pick が始まった、なら何も書かずに終わる
      if (disposed || generation !== startedIn || picking.value) return { kind: "dropped" };
    }
    const entry = findSame(readItems(), source);
    if (!entry) return failed();
    const taken = takePluginFunction(port.implOf(entry.key), "sources", source.declaration.id, "pick");
    // 取り出しの間に、画面が閉じられた・開き直された・別の pick が始まった、なら何も書かずに終わる
    if (disposed || generation !== startedIn || picking.value) return { kind: "dropped" };
    // 取り出しの間にその項目が外された（同じ宣言で登録し直された時も）なら、呼ばない
    if (!isActiveKey(entry.key)) return failed();
    if (!taken) return failed();
    // 持ち物（打ち切りの口・picking）は、呼ぶ前に書き終える。呼んでから答えが届くまでの間は、何も書かない
    const mine = beginPick();
    const outcome = await Promise.race([
      callPlugin(taken, [id, place.context(lang(), mapUid)], { what: "pick" }),
      mine.whenAborted,
    ]);
    // 打ち切られていたら、何も書かずに返す（picking と打ち切りの口は、もう次の pick の物かもしれない）
    if (mine.result) return mine.result;
    endPick();
    return readPickAnswer(outcome?.kind === "answer" ? outcome.value : undefined);
  }

  writeSources(readItems());
  const unsubscribe = port.subscribe(onTableChanged);

  if (getCurrentScope()) {
    onScopeDispose(() => {
      unsubscribe();
      abortPick({ kind: "dropped" });
      writeSelected(null);
      disposed = true;
    });
  }

  // pick の値の型は置き場で決まる（呼び出し側には、置き場に合う型の返り値として見せる）
  return { sources, selected, listPort, browserKey, picking, unresponsive, open, select, close, pick } as unknown as PluginSources<
    O extends { place: "mapImage" } ? MapImagePicked : string
  >;
}
