// 見本のパネル本文の要素「対応点ガイド」。試験用の固定見本で、製品には入らない。
// SDK が渡す表示値だけを受け取り、見出し・現在の点数・次に確認することを描く。
// 要素の定義は start まで実行しないファクトリに包む。
import type { PanelDisplayValue, PanelElementLike } from "../../../src/plugins/panelSdk";

/** この見本の要素名 */
export const POINT_GUIDE_ELEMENT = "sample-point-guide";

const TEXTS: Readonly<Record<string, { title: string; count: (n: number) => string; unknown: string; hint: string }>> =
  Object.freeze({
    ja: Object.freeze({
      title: "対応点ガイド",
      count: (n: number) => `現在の対応点: ${n} 点`,
      unknown: "現在の対応点: —",
      hint: "両側に点を置いて確定すると、図が増えます",
    }),
    en: Object.freeze({
      title: "Point guide",
      count: (n: number) => `Current control points: ${n}`,
      unknown: "Current control points: —",
      hint: "Place points on both maps and confirm to update this figure",
    }),
  });

const DOTS_MAX = 8;

/** 見本の本文のスタイル。配信は SDK・要素とともに単一 HTML に載せる */
export const POINT_GUIDE_STYLES = `
:root {
  color-scheme: light;
  font-family: system-ui, sans-serif;
}
body {
  margin: 0;
  padding: 12px;
  background: var(--panel-background);
  color: var(--panel-foreground);
}
.sample-point-guide {
  display: grid;
  gap: 8px;
}
.sample-point-guide__title {
  margin: 0;
  font-size: 1rem;
  font-weight: 600;
}
.sample-point-guide__count {
  margin: 0;
  font-size: 0.95rem;
  color: var(--panel-foreground);
}
.sample-point-guide__dots {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.sample-point-guide__dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: var(--panel-accent);
}
.sample-point-guide__hint {
  margin: 0;
  font-size: 0.85rem;
  color: var(--panel-muted);
}
`;

/** 要素の定義。start まで実行しないファクトリに包む */
export function pointGuideElementFactory(): CustomElementConstructor {
  class PointGuideElement extends HTMLElement implements PanelElementLike {
    private readonly titleElement = document.createElement("h1");
    private readonly countElement = document.createElement("p");
    private readonly dotsElement = document.createElement("div");
    private readonly hintElement = document.createElement("p");

    constructor() {
      super();
      this.titleElement.className = "sample-point-guide__title";
      this.countElement.className = "sample-point-guide__count";
      this.dotsElement.className = "sample-point-guide__dots";
      this.hintElement.className = "sample-point-guide__hint";
    }

    connectedCallback(): void {
      this.className = "sample-point-guide";
      this.replaceChildren(this.titleElement, this.countElement, this.dotsElement, this.hintElement);
    }

    /** SDK から表示値を受け取って描き直す */
    applyPanelDisplay(values: PanelDisplayValue): void {
      // 適用の回数（初期値と更新の合計）を試験が読めるように残す（送信履歴の照合に使う）
      this.dataset.applied = String(Number(this.dataset.applied ?? "0") + 1);
      const texts = TEXTS[values.lang] ?? TEXTS.en;
      this.titleElement.textContent = texts.title;
      const count = values.pointCount;
      this.countElement.textContent = count === null ? texts.unknown : texts.count(count);
      this.hintElement.textContent = texts.hint;
      const total = Math.min(Math.max(count ?? 0, 0), DOTS_MAX);
      while (this.dotsElement.childElementCount > total) {
        this.dotsElement.lastChild?.remove();
      }
      while (this.dotsElement.childElementCount < total) {
        const dot = document.createElement("span");
        dot.className = "sample-point-guide__dot";
        this.dotsElement.appendChild(dot);
      }
    }
  }
  return PointGuideElement;
}
