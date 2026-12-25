// ピンの動き（iconAnimation）を編集する欄のための純関数。
// 値の読み方・上限・コマの四角・画像の大きさの判定は @maplat/core/common のものをそのまま使う
// （ここに写しを作らない）。このファイルが持つのは「欄で何を選んだか」と「書く値」の往復だけ。
import { ICON_ANIMATION, iconSpriteFits } from "@maplat/core/common";

export type IconAnimationKind = "pulse" | "ripple" | "bounce" | "sprite";
export type IconAnimationWhen = "always" | "selected";

export const ICON_ANIMATION_PIN_KINDS = ["pulse", "ripple", "bounce"] as const;
export const ICON_ANIMATION_KINDS: readonly IconAnimationKind[] = [...ICON_ANIMATION_PIN_KINDS, "sprite"];

/** 輪の既定の色（Core の定数）。欄で既定のままのときは color を書かない。 */
export const RIPPLE_DEFAULT_COLOR: string = ICON_ANIMATION.ripple.defaultColor;

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

export interface SpriteNumbers {
  width: number;
  height: number;
  frames: number;
  /** 省略されていれば frames と同じ（1 行） */
  columns?: number;
  fps?: number;
}

/** 欄が読んだ値。foreign は「このエディタで編集できない値」（触らなければそのまま保存する）。 */
export type IconAnimationReading =
  | { state: "unset" }
  | { state: "off" }
  | { state: "pin"; kind: (typeof ICON_ANIMATION_PIN_KINDS)[number]; when: IconAnimationWhen; color?: string }
  | { state: "sprite"; when: IconAnimationWhen; sprite: SpriteNumbers }
  | { state: "foreign" };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function intIn(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

function onlyKeys(object: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(object).every((key) => allowed.includes(key));
}

function readWhen(value: unknown): IconAnimationWhen | null {
  if (value === undefined) return "always";
  return value === "always" || value === "selected" ? value : null;
}

/**
 * 保存されている値を欄の状態に読む。欄が書き戻せる形（Core が読む形と同じで、余計なキーが無いもの）だけを
 * 編集できる値とする。それ以外（知らない type・手で書いた余計なキー・範囲外の数など）は foreign。
 */
export function readIconAnimation(raw: unknown): IconAnimationReading {
  if (raw === undefined) return { state: "unset" };
  if (raw === false) return { state: "off" };
  if (typeof raw === "string") {
    return (ICON_ANIMATION_PIN_KINDS as readonly string[]).includes(raw)
      ? { state: "pin", kind: raw as (typeof ICON_ANIMATION_PIN_KINDS)[number], when: "always" }
      : { state: "foreign" };
  }
  if (!isPlainObject(raw)) return { state: "foreign" };
  const when = readWhen(raw.when);
  if (when === null) return { state: "foreign" };
  const type = raw.type;
  if (typeof type === "string" && (ICON_ANIMATION_PIN_KINDS as readonly string[]).includes(type)) {
    const colorAllowed = type === "ripple";
    if (!onlyKeys(raw, colorAllowed ? ["type", "when", "color"] : ["type", "when"])) return { state: "foreign" };
    const color = raw.color;
    if (color !== undefined && !(typeof color === "string" && HEX_COLOR.test(color))) return { state: "foreign" };
    return {
      state: "pin",
      kind: type as (typeof ICON_ANIMATION_PIN_KINDS)[number],
      when,
      ...(typeof color === "string" ? { color } : {}),
    };
  }
  if (type === "sprite") {
    if (!onlyKeys(raw, ["type", "when", "width", "height", "frames", "columns", "fps"])) return { state: "foreign" };
    const limit = ICON_ANIMATION.sprite;
    const { width, height, frames, columns, fps } = raw;
    if (!intIn(width, limit.maxSize) || !intIn(height, limit.maxSize) || !intIn(frames, limit.maxFrames)) {
      return { state: "foreign" };
    }
    if (columns !== undefined && !intIn(columns, limit.maxFrames)) return { state: "foreign" };
    if (fps !== undefined && !(typeof fps === "number" && Number.isFinite(fps) && fps >= 0 && fps <= limit.maxFps)) {
      return { state: "foreign" };
    }
    return {
      state: "sprite",
      when,
      sprite: {
        width,
        height,
        frames,
        ...(columns !== undefined ? { columns } : {}),
        ...(fps !== undefined ? { fps } : {}),
      },
    };
  }
  return { state: "foreign" };
}

/** 欄の選択を書く値にする。最も短い書き方（既定のままなら文字列 1 つ）にする。 */
export function buildPinAnimation(
  kind: (typeof ICON_ANIMATION_PIN_KINDS)[number],
  when: IconAnimationWhen,
  color?: string,
): unknown {
  const wantColor = kind === "ripple" && color !== undefined && color.toLowerCase() !== RIPPLE_DEFAULT_COLOR.toLowerCase();
  if (when === "always" && !wantColor) return kind;
  return { type: kind, ...(when === "selected" ? { when } : {}), ...(wantColor ? { color } : {}) };
}

export function buildSpriteAnimation(sprite: SpriteNumbers, when: IconAnimationWhen): unknown {
  return {
    type: "sprite",
    width: sprite.width,
    height: sprite.height,
    frames: sprite.frames,
    ...(sprite.columns !== undefined && sprite.columns !== sprite.frames ? { columns: sprite.columns } : {}),
    ...(sprite.fps !== undefined ? { fps: sprite.fps } : {}),
    ...(when === "selected" ? { when } : {}),
  };
}

/** 入力欄（文字列）の組。 */
export interface SpriteFields {
  width: string;
  height: string;
  frames: string;
  columns: string;
  fps: string;
}

export type SpriteFieldName = keyof SpriteFields;
export type SpriteFieldError = "required" | "integer" | "range";

export interface SpriteFieldLimits {
  width: [number, number];
  height: [number, number];
  frames: [number, number];
  columns: [number, number];
  fps: [number, number];
}

export function spriteFieldLimits(): SpriteFieldLimits {
  const limit = ICON_ANIMATION.sprite;
  return {
    width: [1, limit.maxSize],
    height: [1, limit.maxSize],
    frames: [1, limit.maxFrames],
    columns: [1, limit.maxFrames],
    fps: [0, limit.maxFps],
  };
}

export function spriteFieldsFromNumbers(sprite: SpriteNumbers): SpriteFields {
  return {
    width: String(sprite.width),
    height: String(sprite.height),
    frames: String(sprite.frames),
    columns: sprite.columns !== undefined ? String(sprite.columns) : "",
    fps: sprite.fps !== undefined ? String(sprite.fps) : "",
  };
}

const INTEGER_TEXT = /^\d+$/;

/** 入力欄の文字列を数にする。columns・fps は空なら省略。1 つでも直すところがあれば errors を返す。 */
export function parseSpriteFields(
  fields: SpriteFields,
): { ok: true; value: SpriteNumbers } | { ok: false; errors: Partial<Record<SpriteFieldName, SpriteFieldError>> } {
  const limits = spriteFieldLimits();
  const errors: Partial<Record<SpriteFieldName, SpriteFieldError>> = {};
  const value: Partial<SpriteNumbers> = {};
  const read = (name: SpriteFieldName, optional: boolean): number | undefined => {
    const text = fields[name].trim();
    if (text === "") {
      if (!optional) errors[name] = "required";
      return undefined;
    }
    if (!INTEGER_TEXT.test(text)) {
      errors[name] = "integer";
      return undefined;
    }
    const n = Number(text);
    const [min, max] = limits[name];
    if (n < min || n > max) {
      errors[name] = "range";
      return undefined;
    }
    return n;
  };
  const width = read("width", false);
  const height = read("height", false);
  const frames = read("frames", false);
  const columns = read("columns", true);
  const fps = read("fps", true);
  if (Object.keys(errors).length > 0 || width === undefined || height === undefined || frames === undefined) {
    return { ok: false, errors };
  }
  value.width = width;
  value.height = height;
  value.frames = frames;
  if (columns !== undefined) value.columns = columns;
  if (fps !== undefined) value.fps = fps;
  return { ok: true, value: value as SpriteNumbers };
}

export interface ImageSize {
  width: number;
  height: number;
}

export interface SpriteCheck {
  fits: boolean;
  rows: number;
  columns: number;
  /** この並べ方で必要な画像の大きさ */
  expected: ImageSize;
  /** 画像の大きさをそのまま割ったときに合うコマの大きさ（割り切れなければ null） */
  suggestion: ImageSize | null;
}

/** 画像の大きさが、コマの並べ方とちょうど合うか（判定は Core の iconSpriteFits）。合わないときは直し方を添える。 */
export function checkSprite(sprite: SpriteNumbers, image: ImageSize): SpriteCheck {
  const columns = sprite.columns ?? sprite.frames;
  const rows = Math.ceil(sprite.frames / columns);
  const full = {
    type: "sprite" as const,
    width: sprite.width,
    height: sprite.height,
    frames: sprite.frames,
    columns,
    fps: sprite.fps ?? ICON_ANIMATION.sprite.defaultFps,
    when: "always" as const,
  };
  return {
    fits: iconSpriteFits(full, image.width, image.height),
    rows,
    columns,
    expected: { width: columns * sprite.width, height: rows * sprite.height },
    suggestion: suggestSpriteSize(image, sprite.frames, columns),
  };
}

/** 画像の大きさとコマの並べ方から、1 コマの大きさを割り出す（割り切れて上限に収まるときだけ）。 */
export function suggestSpriteSize(image: ImageSize, frames: number, columns: number): ImageSize | null {
  if (!(frames >= 1) || !(columns >= 1)) return null;
  const rows = Math.ceil(frames / columns);
  if (image.width % columns !== 0 || image.height % rows !== 0) return null;
  const width = image.width / columns;
  const height = image.height / rows;
  const max = ICON_ANIMATION.sprite.maxSize;
  if (width < 1 || height < 1 || width > max || height > max) return null;
  return { width, height };
}

/**
 * コマ送りを初めて選んだときの値。横 1 列（高さで割り切れる）か縦 1 列（幅で割り切れる）の帯ならコマの数を割り出し、
 * そうでなければ 4 コマを 1 行に並べたものとして大きさを割る。割り切れないときは画像の大きさそのままを 1 コマにする。
 */
export function initialSpriteFor(image: ImageSize): SpriteNumbers {
  const limit = ICON_ANIMATION.sprite;
  const clamp = (n: number, max: number): number => Math.max(1, Math.min(max, Math.round(n)));
  let frames = 4;
  let columns = 4;
  if (image.width > image.height && image.width % image.height === 0) {
    frames = image.width / image.height;
    columns = frames;
  } else if (image.height > image.width && image.height % image.width === 0) {
    frames = image.height / image.width;
    columns = 1;
  }
  frames = clamp(frames, limit.maxFrames);
  columns = clamp(columns, limit.maxFrames);
  const size = suggestSpriteSize(image, frames, columns);
  return {
    width: size ? size.width : clamp(image.width, limit.maxSize),
    height: size ? size.height : clamp(image.height, limit.maxSize),
    frames,
    columns: columns === frames ? undefined : columns,
  } as SpriteNumbers;
}

/** 2 つの値が書いたとき同じ JSON になるか（変えていないのに保存を走らせないため）。 */
export function sameAnimationValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
