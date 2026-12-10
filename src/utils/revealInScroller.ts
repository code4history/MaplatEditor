// 要素が、それを入れている「送れる入れ物」の見える範囲から外れている時に、その入れ物だけを、
// 要素が見える所まで最小限だけ送る道具。見えていれば何もしない。
//
// Element.scrollIntoView は使わない。overflow: hidden の祖先まで送ってしまい、画面の中身が
// ヘッダーの下へ潜ることがある（地図の一覧で、戻った時の位置を直す所と同じ理由）。

/** 送った後に、要素と入れ物の端の間に残す空き（px） */
const REVEAL_MARGIN = 8;

export function revealInScroller(target: Element | null): void {
  if (!target) return;
  let box = target.parentElement;
  while (box) {
    const overflowY = getComputedStyle(box).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && box.scrollHeight > box.clientHeight) break;
    box = box.parentElement;
  }
  if (!box) return;
  const item = target.getBoundingClientRect();
  const frame = box.getBoundingClientRect();
  const viewTop = frame.top + box.clientTop;
  const viewBottom = viewTop + box.clientHeight;
  if (item.bottom > viewBottom) {
    // 下へはみ出している。上の端が隠れない範囲で送る
    box.scrollTop += Math.min(item.bottom - viewBottom + REVEAL_MARGIN, item.top - viewTop);
  } else if (item.top < viewTop) {
    box.scrollTop -= viewTop - item.top + REVEAL_MARGIN;
  }
}
