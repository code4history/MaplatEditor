// プラグインの manifest の requires.host と照らす、このホストの名前と版。
// 版は package.json から名前つきで読む（default で読むと package.json の全部が bundle に入る）。
// vite の define や別名に依らないので、Editor の画面を別の設定で束ねるホストでも同じ値になる。
import { version } from "../../package.json";

export const EDITOR_HOST_NAME = "maplat-editor";
export const EDITOR_HOST_VERSION: string = version;
