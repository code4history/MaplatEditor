// プラグインの口に掛ける上限と時間の定数。
// 試験から短くするときは、表を作る関数や文言の関数に引数で渡す（外から書き換えられる変数は置かない）。

export interface PluginLimits {
  /** プラグインと検証器の答えを待つ時間（ミリ秒） */
  answerTimeoutMs: number;
  /** 実行の途中で、進み具合も答えも届かないと見なすまでの時間（ミリ秒） */
  unresponsiveMs: number;
  /** プラグインが出す文言の長さの上限（符号位置の数） */
  textMaxLength: number;
  /** manifest の大きさの上限（JSON にした UTF-8 のバイト数） */
  manifestMaxBytes: number;
  /** manifest の入れ子の深さの上限 */
  manifestMaxDepth: number;
}

export const PLUGIN_LIMITS: Readonly<PluginLimits> = Object.freeze({
  answerTimeoutMs: 30000,
  unresponsiveMs: 120000,
  textMaxLength: 500,
  manifestMaxBytes: 262144,
  manifestMaxDepth: 32,
});
