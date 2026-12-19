// JSON Schema の小さな解釈器。manifestSchema.ts が使う語だけを知っている。
// コードを作って動かす検証器は renderer の CSP に合わないので、値を歩いて見るだけにしてある。
// 知らない語に当たったら例外を投げる（Schema に語を足したのに、黙って読み飛ばすことを防ぐ）。

export type JsonSchema = { readonly [keyword: string]: unknown };

/** 意味を持たない注釈の語 */
const ANNOTATION_KEYWORDS = new Set(["$schema", "title", "description"]);
/** 値が Schema 1 つの語 */
const SCHEMA_KEYWORDS = new Set(["not", "if", "then", "items"]);
/** 値が Schema の配列の語 */
const SCHEMA_LIST_KEYWORDS = new Set(["allOf", "anyOf"]);
/** 値が「名前 → Schema」の組の語 */
const SCHEMA_MAP_KEYWORDS = new Set(["properties", "$defs"]);
/** 値をそのまま読む語 */
const VALUE_KEYWORDS = new Set([
  "type",
  "const",
  "enum",
  "pattern",
  "minLength",
  "minItems",
  "minProperties",
  "uniqueItems",
  "required",
  "$ref",
]);
const TYPE_NAMES = new Set(["object", "array", "string", "boolean"]);

const checkedRoots = new WeakSet<object>();
const patternCache = new Map<string, RegExp>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unsupported(detail: string): never {
  throw new Error(`Unsupported JSON Schema: ${detail}`);
}

function checkNode(schema: unknown, where: string): void {
  if (!isRecord(schema)) unsupported(`${where} is not a schema object`);
  for (const [keyword, value] of Object.entries(schema)) {
    const here = `${where}/${keyword}`;
    if (ANNOTATION_KEYWORDS.has(keyword)) continue;
    if (SCHEMA_KEYWORDS.has(keyword)) {
      checkNode(value, here);
    } else if (SCHEMA_LIST_KEYWORDS.has(keyword)) {
      if (!Array.isArray(value)) unsupported(`${here} is not an array`);
      value.forEach((item, index) => checkNode(item, `${here}/${index}`));
    } else if (SCHEMA_MAP_KEYWORDS.has(keyword)) {
      if (!isRecord(value)) unsupported(`${here} is not an object`);
      for (const [name, item] of Object.entries(value)) checkNode(item, `${here}/${name}`);
    } else if (keyword === "additionalProperties") {
      if (typeof value !== "boolean") checkNode(value, here);
    } else if (keyword === "type") {
      if (typeof value !== "string" || !TYPE_NAMES.has(value)) unsupported(`${here} ${JSON.stringify(value)}`);
    } else if (keyword === "$ref") {
      if (typeof value !== "string" || !value.startsWith("#/$defs/")) unsupported(`${here} ${JSON.stringify(value)}`);
    } else if (!VALUE_KEYWORDS.has(keyword)) {
      unsupported(`unknown keyword "${keyword}" at ${where}`);
    }
  }
}

/** Schema の全体を歩き、この解釈器が知らない語・形があれば例外を投げる */
export function assertSchemaSupported(schema: JsonSchema): void {
  if (checkedRoots.has(schema)) return;
  checkNode(schema, "#");
  checkedRoots.add(schema);
}

function jsonEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => jsonEquals(item, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => Object.hasOwn(b, key) && jsonEquals(a[key], b[key]));
}

function matchesType(type: unknown, value: unknown): boolean {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    default:
      return typeof value === "boolean";
  }
}

function compiled(pattern: string): RegExp {
  let regexp = patternCache.get(pattern);
  if (!regexp) {
    regexp = new RegExp(pattern, "u");
    patternCache.set(pattern, regexp);
  }
  return regexp;
}

function check(schema: Record<string, unknown>, value: unknown, root: Record<string, unknown>): boolean {
  if (typeof schema.$ref === "string") {
    const target = (root.$defs as Record<string, unknown> | undefined)?.[schema.$ref.slice("#/$defs/".length)];
    if (!isRecord(target)) unsupported(`unresolved reference ${schema.$ref}`);
    if (!check(target, value, root)) return false;
  }
  if ("type" in schema && !matchesType(schema.type, value)) return false;
  if ("const" in schema && !jsonEquals(schema.const, value)) return false;
  if ("enum" in schema && !(schema.enum as unknown[]).some((item) => jsonEquals(item, value))) return false;

  if (typeof value === "string") {
    if (typeof schema.pattern === "string" && !compiled(schema.pattern).test(value)) return false;
    if (typeof schema.minLength === "number" && Array.from(value).length < schema.minLength) return false;
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) return false;
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (jsonEquals(value[i], value[j])) return false;
        }
      }
    }
    if (isRecord(schema.items)) {
      for (const item of value) if (!check(schema.items, item, root)) return false;
    }
  }

  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (typeof schema.minProperties === "number" && keys.length < schema.minProperties) return false;
    if (Array.isArray(schema.required)) {
      for (const name of schema.required) if (!Object.hasOwn(value, name as string)) return false;
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const key of keys) {
      if (Object.hasOwn(properties, key)) {
        if (!check(properties[key] as Record<string, unknown>, value[key], root)) return false;
      } else if (isRecord(schema.additionalProperties)) {
        if (!check(schema.additionalProperties, value[key], root)) return false;
      } else if (schema.additionalProperties === false) {
        return false;
      }
    }
  }

  if (isRecord(schema.not) && check(schema.not, value, root)) return false;
  if (Array.isArray(schema.allOf)) {
    for (const item of schema.allOf) if (!check(item as Record<string, unknown>, value, root)) return false;
  }
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some((item) => check(item as Record<string, unknown>, value, root))) return false;
  }
  if (isRecord(schema.if) && isRecord(schema.then) && check(schema.if, value, root)) {
    if (!check(schema.then, value, root)) return false;
  }
  return true;
}

/** value が schema に合うか。schema に知らない語があれば例外を投げる */
export function validateJsonSchemaSubset(schema: JsonSchema, value: unknown): boolean {
  assertSchemaSupported(schema);
  return check(schema as Record<string, unknown>, value, schema as Record<string, unknown>);
}
