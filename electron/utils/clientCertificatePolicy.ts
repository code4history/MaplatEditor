// クライアント証明書を求められたときの扱い。
//
// Electron 44 から、`select-client-certificate` に応じる処理が無いと、net モジュールや utilityProcess の通信でも
// OS の証明書ストアの最初の一致する証明書を黙って送るようになった（それまでは net の通信は送らずに失敗していた）。
// Editor は利用者の証明書を使う通信を持たないので、どの経路でも送らない（以前の net の動きに揃える）。
// 送らない = event.preventDefault() の後に引数なしで callback を呼ぶ（Electron の文書の「証明書なしで続ける」）。

import type { App } from 'electron';

export function installClientCertificatePolicy(source: Pick<App, 'on'>): void {
  source.on('select-client-certificate', (event, _webContents, _url, _list, callback) => {
    event.preventDefault();
    callback();
  });
}
