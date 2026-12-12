// #347: 更新のダウンロード中に出す、進み具合の小窓。
//
// 小窓は public/update-progress.html（script を持たない静的な頁。renderer の CSP はそのまま）を app:// で読む。
// preload も、主窓との通信の口も使わない（更新の口を renderer に開かない。update-ux smoke の [8]）。
//   - 中身は main から webContents.executeJavaScript で DOM の textContent と progress の値に入れる
//     （値は JSON.stringify した文字列だけ。HTML としては差し込まない）
//   - 「ダウンロードをやめる」は頁の中のリンク（#cancel）。押すと頁の中の移動（did-navigate-in-page）が起き、main がそれを受ける
//   - Esc と窓の × も「やめる」と同じ（確かめの間は × を効かせない）
import { app, BrowserWindow } from 'electron'
import { installNavigationGuard } from '../navigation-guard'
import { updateText } from './updateMessages'
import { progressView, type ProgressState, type ProgressUi, type ProgressView } from '../utils/updateProgressView'

const PAGE_URL = 'app://bundle/update-progress.html'

/** 頁の DOM へ view を入れる式（値は JSON で渡す） */
export function renderScript(view: ProgressView): string {
  return `(() => {
  const v = ${JSON.stringify(view)};
  document.title = v.title;
  document.getElementById('heading').textContent = v.heading;
  document.getElementById('amount').textContent = v.amount;
  const bar = document.getElementById('bar');
  if (v.value == null) bar.removeAttribute('value'); else bar.value = v.value;
  bar.setAttribute('aria-label', v.heading);
  document.getElementById('note').textContent = v.note;
  const cancel = document.getElementById('cancel');
  cancel.textContent = v.cancelLabel;
  cancel.setAttribute('aria-disabled', v.cancelEnabled ? 'false' : 'true');
  cancel.tabIndex = v.cancelEnabled ? 0 : -1;
  if (v.cancelEnabled && document.activeElement !== cancel) cancel.focus();
  document.getElementById('reason').textContent = v.cancelReason;
  return true;
})()`
}

export class UpdateProgressWindow implements ProgressUi {
  private win: BrowserWindow | null = null
  private loaded = false
  private view: ProgressView | null = null
  private cancelHandler: (() => void) | null = null
  private closing = false

  constructor(
    private readonly lang: string,
    private readonly parent: BrowserWindow | null,
    private readonly options: { show: boolean; devServerUrl?: string | null } = { show: true },
  ) {}

  /** 「やめる」（リンク・Esc・×）を受ける口 */
  onCancel(handler: () => void): void {
    this.cancelHandler = handler
  }

  show(state: ProgressState): void {
    this.view = progressView((key, vars) => updateText(this.lang, key, vars), state)
    if (!this.win) this.create()
    this.render()
  }

  close(): void {
    this.closing = true
    const win = this.win
    this.win = null
    if (win && !win.isDestroyed()) win.destroy()
  }

  /** e2e の口から読む（いま出している view と窓） */
  inspect(): { view: ProgressView | null; window: BrowserWindow | null } {
    return { view: this.view, window: this.win }
  }

  private requestCancel(): void {
    if (!this.view?.cancelEnabled) return
    this.cancelHandler?.()
  }

  private create(): void {
    const parent = this.parent && !this.parent.isDestroyed() ? this.parent : undefined
    const win = new BrowserWindow({
      width: 440,
      height: 210,
      useContentSize: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: this.view?.title ?? 'MaplatEditor',
      autoHideMenuBar: true,
      parent,
      show: false,
      webPreferences: {
        // About と同じ: preload なし・nodeIntegration と contextIsolation は既定
      },
    })
    this.win = win
    win.setMenu(null)
    installNavigationGuard(win.webContents, this.options.devServerUrl)
    win.webContents.on('did-finish-load', () => {
      this.loaded = true
      this.render()
    })
    win.webContents.on('did-navigate-in-page', (_event, url) => {
      if (url.endsWith('#cancel')) {
        // 次に押したときも移動が起きるよう、印を消しておく
        void win.webContents.executeJavaScript("history.replaceState(null, '', location.pathname)").catch(() => undefined)
        this.requestCancel()
      }
    })
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        this.requestCancel()
      }
    })
    win.on('close', (event) => {
      if (this.closing) return
      // × は「やめる」と同じ。やめられない間（確かめの間）は閉じない。閉じるのは結果が出たときの close() だけ
      event.preventDefault()
      this.requestCancel()
    })
    // アプリの終了（メニューの終了・入れ替えの再起動）と主窓を閉じたときは、× の扱いに入らず閉じる。
    // 主窓を閉じたら、利用者は作業をやめたので、ダウンロードもやめる
    const allowClose = () => { this.closing = true }
    app.on('before-quit', allowClose)
    const onParentClosed = () => {
      this.closing = true
      if (this.view?.cancelEnabled) this.cancelHandler?.()
    }
    parent?.once('closed', onParentClosed)
    win.on('closed', () => {
      app.removeListener('before-quit', allowClose)
      if (parent && !parent.isDestroyed()) parent.removeListener('closed', onParentClosed)
      if (this.win === win) this.win = null
    })
    win.once('ready-to-show', () => {
      if (this.options.show && !win.isDestroyed()) win.show()
    })
    void win.loadURL(PAGE_URL)
  }

  private render(): void {
    const win = this.win
    if (!win || win.isDestroyed() || !this.loaded || !this.view) return
    win.setTitle(this.view.title)
    void win.webContents.executeJavaScript(renderScript(this.view)).catch((error) => {
      console.warn('[update] progress window render failed', error)
    })
  }
}
