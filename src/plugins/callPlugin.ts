// プラグインの実装の関数を呼ぶ、ただ 1 つの包み。
// 実装の組はホストの外のコードが渡した値なので、欄の読み・呼び出し・返り値の取り込みのどこでも
// 外のコードが走りうる。ここで、欄を 1 回だけ読んで取り出す・例外を握る・返り値を JSON の値として
// 写す・時間切れを持つ、までを済ませ、呼び手へは「答え・失敗・時間切れ」だけを返す。
// 「古い答えを捨てる」の見直しは持たない（await の後で、呼び手が自分の持ち物に照らして見直す）。
import { copyJsonValue } from "./registrationChecks";

/** 取り出した関数の札。中身（関数と this）はこのモジュールの外から読めない */
export type TakenPluginFunction = { readonly __takenPluginFunction: true };

export type PluginCallOutcome =
  | { kind: "answer"; value: unknown } // 返り値を JSON の値として写したもの
  | { kind: "failed" } // 同期の例外・拒否・取り込みの途中の例外・JSON の値でない返り値
  | { kind: "timeout" };

/** 返り値の入れ子の深さの上限 */
const RESULT_MAX_DEPTH = 16;

const takenFunctions = new WeakMap<TakenPluginFunction, { fn: (...args: unknown[]) => unknown; self: object }>();

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

/**
 * impl の group[id][name] を、欄を 1 回ずつ読んで取り出す。
 * 読む途中の例外・途中の値が組でない・関数でない、のどれでも null（例外を出さない）。
 */
export function takePluginFunction(
  impl: unknown,
  group: "actions" | "sources",
  id: string,
  name: string,
): TakenPluginFunction | null {
  try {
    if (!isObject(impl)) return null;
    const members: unknown = impl[group];
    if (!isObject(members)) return null;
    const self: unknown = members[id];
    if (!isObject(self)) return null;
    const fn: unknown = self[name];
    if (typeof fn !== "function") return null;
    const taken: TakenPluginFunction = Object.freeze({ __takenPluginFunction: true });
    takenFunctions.set(taken, { fn: fn as (...args: unknown[]) => unknown, self });
    return taken;
  } catch {
    // 読む途中の例外（投げる getter・Proxy）は「取り出せなかった」
    return null;
  }
}

/**
 * 取り出した関数を、取り出した時の組を this にして呼ぶ。返す Promise は拒否で終わらない。
 * timeoutMs を渡したときだけ時間切れを持つ。args の組と配列は、呼び手が呼ぶたびに新しく作る。
 */
export function callPlugin(
  taken: TakenPluginFunction,
  args: readonly unknown[],
  options: { timeoutMs?: number; what?: string } = {},
): Promise<PluginCallOutcome> {
  const target = takenFunctions.get(taken);
  const what = options.what ?? "call";
  return new Promise<PluginCallOutcome>((settle) => {
    let decided = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const decide = (outcome: PluginCallOutcome): void => {
      if (decided) return;
      decided = true;
      if (timer !== null) clearTimeout(timer);
      // 記録には決まった文字列だけを渡す。投げられた値・拒否の理由・返り値は、読まず、文字にもしない
      // （値を記録へ渡すと、記録の側がその値の欄を読み、外のコードが走る）
      if (outcome.kind !== "answer") console.error(`[plugins] a plugin function gave no usable answer (${what}: ${outcome.kind})`);
      settle(outcome);
    };
    if (!target) {
      decide({ kind: "failed" });
      return;
    }
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => decide({ kind: "timeout" }), options.timeoutMs);
    }
    // 呼び出しと取り込みは 1 つの形にする。関数の同期の例外も、返り値の then の欄を読む途中の例外も、
    // この Promise の拒否になる
    new Promise<unknown>((resolve) => {
      resolve(Reflect.apply(target.fn, target.self, args as unknown[]));
    }).then(
      (value) => {
        // 時間切れが先に決まっていれば、届いた答えは写さずに捨てる
        if (decided) return;
        let copy: unknown;
        try {
          copy = copyJsonValue(value, RESULT_MAX_DEPTH);
        } catch {
          decide({ kind: "failed" });
          return;
        }
        decide({ kind: "answer", value: copy });
      },
      () => decide({ kind: "failed" }),
    );
  });
}
