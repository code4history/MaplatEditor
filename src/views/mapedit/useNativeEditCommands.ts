import { onBeforeUnmount, onMounted } from 'vue';
import { editCommandOfNativeEvent, leavesToNative, type EditCommand } from '../../utils/editCommands';
import { isEditableElement } from '../../utils/nativeTextUndo';

export interface NativeEditCommandsDeps {
    /** 命令を受けない間（編集できない・窓を開いている） */
    blocked: () => boolean;
    /** この画面が編集メニューの命令を受けられるか */
    claimed: () => boolean;
    run: (command: EditCommand) => void;
}

const EDIT_EVENTS = ['cut', 'copy', 'paste', 'selectstart'];
const POINTER_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;

/**
 * 編集メニューの「切り取り」「コピー」「貼り付け」「すべて選択」を、対応点に効かせる。
 * 項目は Electron の役割（role）なので、押すと、画面へは cut・copy・paste・selectstart のイベントとして届く。
 * キー（Cmd/Ctrl+X/C/V/A）は、画面の keydown の受け口が既定の動きを止めるので、ここへは来ない。
 */
export function useNativeEditCommands({ blocked, claimed, run }: NativeEditCommandsDeps): void {
    let pointerDown = false;
    // 押したまま窓の外で離したときなど、pointerup が届かなくても、次に動いたときに buttons で分かる
    const onPointer = (event: PointerEvent) => { pointerDown = event.buttons !== 0; };
    const onEdit = (event: Event) => {
        if (blocked() || isEditableElement(document.activeElement)) return;
        const target = event.target;
        const targetIsDocument = target === document.body || target === document.documentElement || target === document;
        const command = editCommandOfNativeEvent(event.type, { targetIsDocument, pointerDown });
        if (!command || !claimed() || leavesToNative(command, window.getSelection())) return;
        event.preventDefault();
        run(command);
    };
    onMounted(() => {
        for (const type of EDIT_EVENTS) document.addEventListener(type, onEdit);
        for (const type of POINTER_EVENTS) window.addEventListener(type, onPointer, true);
    });
    onBeforeUnmount(() => {
        for (const type of EDIT_EVENTS) document.removeEventListener(type, onEdit);
        for (const type of POINTER_EVENTS) window.removeEventListener(type, onPointer, true);
    });
}
