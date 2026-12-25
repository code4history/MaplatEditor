<template>
  <!-- 静的バックドロップ（Esc・外クリックで閉じない）→ 旧実装 data-backdrop="static" 相当。
       出ている間は裏の画面がキーボードにもマウスにも反応せず（useModalDialog）、フォーカスは「中断」（無ければ「OK」）にある -->
  <div data-testid="operation-progress-dialog"
    v-if="visible"
    ref="dialogRoot"
    class="modal d-block"
    tabindex="-1"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="titleId"
    style="background: rgba(0,0,0,0.5);"
  >
    <div class="modal-dialog">
      <div class="modal-content">
        <div class="modal-body">
          <!-- テキスト行 -->
          <div class="row mb-2">
            <!-- 失敗は、診断の部品（⚠ の印と赤い文字）で出す。棒は出さない -->
            <div :id="titleId" class="col-12">
              <DiagnosticFeedback v-if="failed" scope="field" data-failed="true" :items="[{ key: 'progress-failed', severity: 'danger', message: localText }]" />
              <template v-else>{{ localText }}</template>
            </div>
          </div>
          <!-- 呼び出し側が渡した文（訳し済み。文字として出す）。渡されたときだけ出す -->
          <div v-if="message" class="row mb-2">
            <div class="col-12" data-testid="operation-progress-message">{{ message }}</div>
          </div>
          <!-- プログレスバー行: 旧実装 progress-bar-info 相当。失敗したときは棒を出さない
               （端まで伸びた青い棒は成功と同じに見える。失敗は ⚠ と赤い文字だけで伝える） -->
          <div v-if="!failed" class="row mb-2">
            <div class="col-12">
              <div class="progress">
                <div
                  class="progress-bar bg-info"
                  role="progressbar"
                  :style="{ width: `${percent}%` }"
                >{{ progressText }}</div>
              </div>
            </div>
          </div>
          <!-- ボタン行: 旧実装 btn-default 相当。
               中断ボタンは cancelable のときだけ出す（進み具合のすぐ下＝操作の場所）。
               「OK」は終わってから出す（終わるまで押せないボタンを、主な操作の色で出さない） -->
          <div v-if="cancelable || enableClose" class="row text-center">
            <div>
              <button
                v-if="cancelable"
                ref="cancelButton"
                type="button"
                class="btn btn-outline-secondary me-2"
                data-testid="operation-progress-cancel"
                :disabled="!cancelEnabled"
                @click="$emit('cancel')"
              >{{ cancelLabel }}</button>
              <!-- 終わったあとに続けてする操作（例: タイルを作り終えたあとの書き出し）。あるときは、これを主な操作にする -->
              <button
                v-if="enableClose && nextLabel"
                ref="nextButton"
                type="button"
                class="btn btn-primary me-2"
                data-testid="operation-progress-next"
                @click="$emit('next')"
              >{{ nextLabel }}</button>
              <button
                v-if="enableClose"
                ref="closeButton"
                type="button"
                :class="nextLabel ? 'btn btn-outline-secondary' : 'btn btn-primary'"
                data-testid="operation-progress-close"
                @click="$emit('close')"
              >{{ closeLabel }}</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
// @ts-ignore
import { useTranslation } from 'i18next-vue';
import { useModalDialog } from '../composables/useModalDialog';
import DiagnosticFeedback from './editor-ui/DiagnosticFeedback.vue';

const { t } = useTranslation();

const titleId = `operation-progress-title-${Math.random().toString(36).slice(2, 10)}`;
const dialogRoot = ref<HTMLElement | null>(null);
const cancelButton = ref<HTMLButtonElement | null>(null);
const closeButton = ref<HTMLButtonElement | null>(null);
const nextButton = ref<HTMLButtonElement | null>(null);

interface Props {
  visible: boolean;
  /** i18nキーのみ。翻訳済み文字列を渡してはならない —
   *  ここで t(props.text) を通すため、呼び出し側が既に翻訳した文字列を渡すと二重翻訳になる */
  text: string;
  /** i18n の補間パラメータ（{{key}} に流し込む値）。
   *  数値入りの文言を出すために追加した。呼び出し側で t() を通す回避策は採らない —
   *  「キーのみを渡す」という従来の契約を壊さずに拡張するための口である
   *  (strict-export-guard-smoke.mjs が modalShow(t( / modalFinish(t( の
   *  両方をゼロ件で監視している) */
  textParams?: Record<string, unknown>;
  /** 0〜100 */
  percent: number;
  /** "(current/total)" 形式の文字列 */
  progressText: string;
  /** true になったら OK ボタンが有効化される */
  enableClose: boolean;
  /** 文の行の下に出す、訳し済みの文（text と違い、ここでは訳さない）。空なら行を出さない */
  message?: string;
  /** ボタンの字（訳し済み）。省けば OK */
  closeLabel?: string;
  /** 中断ボタンを出す（地図画像の取り込みの間だけ。エクスポートやタイル生成では出さない） */
  cancelable?: boolean;
  /** 中断ボタンの字（訳し済み）。cancelable のときだけ使う */
  cancelLabel?: string;
  /** 中断ボタンが押せる（処理が走っていて、まだ確定していない） */
  cancelEnabled?: boolean;
  /** 失敗で終わった（enableClose と一緒に立てる）。棒を消し、⚠ と赤い文字で出す */
  failed?: boolean;
  /** 終わったあとに「OK」の隣へ出す、次の操作のボタンの字（訳し済み）。空なら出さない */
  nextLabel?: string;
}

const props = withDefaults(defineProps<Props>(), {
  visible: false,
  text: '',
  textParams: undefined,
  percent: 0,
  progressText: '',
  enableClose: false,
  message: '',
  closeLabel: 'OK',
  cancelable: false,
  cancelLabel: '',
  cancelEnabled: false,
  failed: false,
  nextLabel: '',
});

defineEmits<{
  (e: 'close'): void;
  (e: 'cancel'): void;
  (e: 'next'): void;
}>();

// 窓の操作（フォーカス・Tab・裏を触れなくする）は共通の部品。終わるまで Esc では閉じない
// （中断できる処理の Esc で、間違って中断しない）。閉じるのは、終わってから「OK」を押したときだけ
const { focusInside } = useModalDialog({
  root: dialogRoot,
  open: () => props.visible,
  initialFocus: () => (props.cancelable && props.cancelEnabled ? cancelButton.value : props.enableClose ? (nextButton.value ?? closeButton.value) : null),
});
// 終わったら「OK」へフォーカスを移す（「中断」は終わると消えるので、フォーカスを失わない）
watch(() => props.enableClose, (value) => {
  if (!value || !props.visible) return;
  void nextTick(() => focusInside(nextButton.value ?? closeButton.value));
});

/**
 * 旧実装では langObj.tr(arg.text) で翻訳してから渡していた。
 * 新実装では i18n キーをそのまま渡し、ここで翻訳する。
 * 翻訳できなかった場合はそのまま表示する。
 */
const localText = computed(() => {
  if (!props.text) return '';
  const translated = t(props.text, props.textParams ?? {});
  // i18next はキーが見つからない場合キーそのものを返すが、
  // ドット区切りのキーが無い場合も同様なので、そのまま表示する
  return translated;
});
</script>
