// 読み直しの「入れてよいか」で、欄を出るまで確定しない欄に打っている字を見る道具。
//
// 確定（欄を出る・Enter）前の字は DOM にだけ在り、地図の文書にも履歴にも映らない。
// そのため、保存版を画面に入れると消える。ここでは、焦点の在る欄に付いた印と、欄に出ている字を
// 結びついた値の表と見比べるだけにして、確定も書き込みも起こさない（見るだけ）。

/** 欄に付ける印の名前。値は、結びついた値の表の鍵と同じにする */
export const PENDING_ENTRY_ATTRIBUTE = 'data-pending-entry';

/** 欄から読む物。読むのは getAttribute と value だけ（document.activeElement も渡せる） */
export type PendingFieldEntrySource = {
  getAttribute(name: string): string | null;
  value?: string;
} | null;

/**
 * 数として結んだ欄に出ている字を、今、確定したら、結びついた数のままか。
 * 欄は、確定した字（"35.0" など）をそのまま出し続けることがある（結びついた値は数の 35）。
 * 字の読み方は、欄の確定（v-model.number）と同じ parseFloat。数に読めない字（空の字など）は「違う」。
 */
function showsNumber(shown: string, bound: number): boolean {
  const read = Number.parseFloat(shown);
  return !Number.isNaN(read) && read === bound;
}

/**
 * 焦点の在る欄に、まだ確定していない字が残っているか。
 *
 * - 要素が無い・印が無い（属性が null か空の字）→ 偽
 * - 印の名前が、結びついた値の表の鍵に無い → 真（分からない時は、残す側に倒す）
 * - 表が字を返す欄: 欄に出ている字が、その字と違う → 真。同じ → 偽
 * - 表が数を返す欄（数として結んだ欄）: 欄に出ている字を確定すると、その数でなくなる → 真
 */
export function hasPendingFieldEntry(
  active: PendingFieldEntrySource,
  committed: Record<string, () => string | number>,
): boolean {
  if (!active) return false;
  const name = active.getAttribute(PENDING_ENTRY_ATTRIBUTE);
  if (!name) return false;
  if (!Object.hasOwn(committed, name)) return true;
  const shown = String(active.value ?? '');
  const bound = committed[name]();
  if (shown === String(bound)) return false;
  return typeof bound !== 'number' || !showsNumber(shown, bound);
}
