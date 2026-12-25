// 動きの見本が使う共通の時計。いつ回すか（ページが見えている・「動きを減らす」設定でない）は
// Core の IconAnimationClock が決める。見本が 1 つも無いときは時計を回さない。
import { onBeforeUnmount, ref, type Ref } from "vue";
import { IconAnimationClock } from "@maplat/core/common";

const step = ref(0);
const still = ref(false);
let clock: IconAnimationClock | null = null;
let subscribers = 0;

function acquire(): void {
  subscribers += 1;
  if (!clock) {
    clock = new IconAnimationClock({
      active: () => subscribers > 0,
      render: () => {
        step.value = clock?.step ?? 0;
        still.value = clock?.still ?? false;
      },
    });
    still.value = clock.still;
  }
  clock.refresh();
}

function release(): void {
  subscribers = Math.max(0, subscribers - 1);
  if (subscribers === 0 && clock) {
    clock.dispose();
    clock = null;
  }
}

/** 「動きを減らす」設定か。見本（useIconAnimationStep）が 1 つでも出ている間だけ最新。これだけを読む側は時計を回さない */
export const iconAnimationStill: Readonly<Ref<boolean>> = still;

/** いまの段（1 秒 20 段）と、「動きを減らす」設定かどうか。使う側が外れたら自動で数から抜ける。 */
export function useIconAnimationStep(): { step: Ref<number>; still: Ref<boolean> } {
  acquire();
  onBeforeUnmount(release);
  return { step, still };
}
