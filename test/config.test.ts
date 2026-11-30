import * as toml from "@iarna/toml";
import fc from "fast-check";
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deepMerge, loadAndMergeConfigs } from "../src/config";

describe("deepMerge", () => {
  it("merges nested objects recursively", () => {
    const target = { llm: { provider: "openai", model: "gpt" } };
    const source = { llm: { model: "gpt-mini" } };

    expect(deepMerge(target, source)).toEqual({
      llm: { provider: "openai", model: "gpt-mini" },
    });
  });

  it("concatenates arrays", () => {
    const target = { include: ["a.toml"] };
    const source = { include: ["b.toml", "c.toml"] };

    expect(deepMerge(target, source)).toEqual({
      include: ["a.toml", "b.toml", "c.toml"],
    });
  });

  it("overwrites scalar values with the source value", () => {
    expect(deepMerge({ a: 1, b: "x" }, { b: "y" })).toEqual({ a: 1, b: "y" });
  });

  it("adds a source object whose key is missing in the target", () => {
    expect(deepMerge({ a: 1 }, { b: { c: 2 } })).toEqual({ a: 1, b: { c: 2 } });
  });

  it("replaces a non-object target value with a source object", () => {
    expect(deepMerge({ a: "text" }, { a: { c: 2 } })).toEqual({ a: { c: 2 } });
  });

  it("replaces an array target value with a source object", () => {
    expect(deepMerge({ a: [1] }, { a: { c: 2 } })).toEqual({ a: { c: 2 } });
  });

  it("replaces an object target value with a source array", () => {
    expect(deepMerge({ a: { c: 2 } }, { a: [1] })).toEqual({ a: [1] });
  });

  it("returns a copy of the target when the source is not an object", () => {
    expect(deepMerge({ a: 1 }, null)).toEqual({ a: 1 });
    expect(deepMerge({ a: 1 }, ["b"])).toEqual({ a: 1 });
  });

  it("ignores the source when the target is not an object", () => {
    expect(deepMerge(undefined, { a: 1 })).toEqual({});
    expect(deepMerge(["x"], { a: 1 })).toEqual({ 0: "x" });
  });

  // JSON.parse や TOML の読み込みでは "__proto__" も自前のキーになる
  it("keeps a __proto__ key of the source as an own key", () => {
    const source = JSON.parse('{"__proto__": {"polluted": true}, "a": 1}');
    const value = Object.getOwnPropertyDescriptor(source, "__proto__")?.value;

    const merged = deepMerge({}, source);

    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(Object.keys(merged)).toEqual(["__proto__", "a"]);
    expect(Object.getOwnPropertyDescriptor(merged, "__proto__")).toEqual({
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    // target に自前の "__proto__" が無ければ、source の値をそのまま使う
    expect(Object.getOwnPropertyDescriptor(merged, "__proto__")?.value).toBe(
      value
    );
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("merges __proto__ keys of target and source like any other key", () => {
    const target = JSON.parse(
      '{"x": {"__proto__": {"a": 1, "list": [1]}}, "__proto__": [1]}'
    );
    const source = JSON.parse(
      '{"x": {"__proto__": {"b": 2, "list": [2]}}, "__proto__": [2]}'
    );

    const merged = deepMerge(target, source);

    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(merged.x)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(merged, "__proto__")?.value).toEqual(
      [1, 2]
    );
    expect(
      Object.getOwnPropertyDescriptor(merged.x, "__proto__")?.value
    ).toEqual({ a: 1, b: 2, list: [1, 2] });
  });

  it("does not modify its arguments", () => {
    const target = { llm: { model: "a" }, list: [1] };
    const source = { llm: { model: "b" }, list: [2] };

    deepMerge(target, source);

    expect(target).toEqual({ llm: { model: "a" }, list: [1] });
    expect(source).toEqual({ llm: { model: "b" }, list: [2] });
  });
});

// プロパティベーステスト。ケース数は他の言語の PBT（proptest / Hypothesis / rapid）に合わせる。
// Stryker（coverageAnalysis: perTest）ではミュータントごとに走るため、増やすときは実行時間も見る
const NUM_RUNS = 64;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// キーは少数の固定キーに寄せ、target と source で同じキーが出やすくする。
// "__proto__" も入れる: 代入でマージするとプロトタイプが変わってしまうキーで、
// JSON.parse や TOML の読み込みでは自前のキーになる
const jsonKey = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.constantFrom("a", "b", "c", "docs", "llm", "__proto__"),
  },
  { weight: 1, arbitrary: fc.string({ maxLength: 4 }) }
);

const jsonScalar: fc.Arbitrary<Json> = fc.oneof(
  fc.string({ maxLength: 4 }),
  fc.integer(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.boolean(),
  fc.constant(null)
);

// JSON 的な値（プレーンオブジェクト・配列・スカラーの任意の入れ子）。
// オブジェクトは通常のプロトタイプを持つもの（TOML の読み込み結果と同じ）に限る
type JsonObject = { [key: string]: Json };
// 同じキーに対する target と source の値。undefined はそのキーが無いことを表す
type Entry = [Json | undefined, Json | undefined];
type Pair = [JsonObject, JsonObject];

const { jsonObject, pair } = fc.letrec<{
  json: Json;
  jsonObject: JsonObject;
  entry: Entry;
  pair: Pair;
}>((tie) => ({
  json: fc.oneof(
    { depthSize: "small" },
    jsonScalar,
    fc.array(tie("json"), { maxLength: 3 }),
    tie("jsonObject")
  ),
  jsonObject: fc.dictionary(jsonKey, tie("json"), {
    maxKeys: 4,
    noNullPrototype: true,
  }),
  // target と source を独立に作ると、同じキーに配列同士・オブジェクト同士が並ぶことが
  // ほとんど無い（64 件で数件）。そのためキーごとに値の組み合わせを選んで対で作る
  entry: fc.oneof(
    { depthSize: "small" },
    fc.tuple(tie("json"), fc.constant(undefined)),
    fc.tuple(fc.constant(undefined), tie("json")),
    fc.tuple(jsonScalar, jsonScalar),
    fc.tuple(tie("json"), tie("json")),
    fc.tuple(
      fc.array(tie("json"), { minLength: 1, maxLength: 3 }),
      fc.array(tie("json"), { minLength: 1, maxLength: 3 })
    ),
    tie("pair")
  ),
  pair: fc
    .dictionary(jsonKey, tie("entry"), { maxKeys: 4, noNullPrototype: true })
    .map((entries): Pair => {
      // 代入ではなく Object.fromEntries で作り、"__proto__" も自前のキーにする
      const pick = (side: 0 | 1): JsonObject =>
        Object.fromEntries(
          Object.entries(entries).flatMap(([key, entry]) => {
            const value = entry[side];
            return value === undefined ? [] : [[key, value]];
          })
        );
      return [pick(0), pick(1)];
    }),
}));

function isPlainObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// 自前のプロパティだけを読む（"__proto__" で Object.prototype を拾わないため）
function own(object: JsonObject, key: string): Json | undefined {
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

// 2 引数の性質は、生成した値の複製を deepMerge に渡す。deepMerge が引数を変更してしまう
// 不具合があると、fast-check が縮小のために持っている値が実行のたびに書き換わり、
// 縮小が終わらなくなるため
describe("deepMerge: properties", () => {
  it("has the empty object as a left and right identity", () => {
    fc.assert(
      fc.property(jsonObject, (x) => {
        expect(deepMerge(x, {})).toStrictEqual(x);
        expect(deepMerge({}, x)).toStrictEqual(x);
      }),
      { numRuns: NUM_RUNS }
    );
  });

  it("keeps the union of the keys of target and source", () => {
    fc.assert(
      fc.property(pair, (generated) => {
        const [target, source] = structuredClone(generated);
        const keys = Object.keys(deepMerge(target, source)).sort();
        const union = [
          ...new Set([...Object.keys(target), ...Object.keys(source)]),
        ].sort();
        expect(keys).toEqual(union);
      }),
      { numRuns: NUM_RUNS }
    );
  });

  it("merges each key by the kinds of the two values", () => {
    fc.assert(
      fc.property(pair, (generated) => {
        const [target, source] = structuredClone(generated);
        const merged = deepMerge(target, source);
        expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
        for (const key of Object.keys(merged)) {
          const m = own(merged, key);
          const t = own(target, key);
          const s = own(source, key);
          if (!Object.hasOwn(source, key)) {
            // source に無いキーは target の値のまま
            expect(m).toBe(t);
          } else if (Array.isArray(t) && Array.isArray(s)) {
            // 両方が配列なら target に source を連結する
            expect(m).toStrictEqual([...t, ...s]);
          } else if (isPlainObject(t) && isPlainObject(s)) {
            // 両方がオブジェクトなら再帰的にマージする
            expect(m).toStrictEqual(deepMerge(t, s));
          } else {
            // それ以外（スカラー・片方だけ配列やオブジェクト）は source の値が勝つ
            expect(m).toBe(s);
          }
        }
      }),
      { numRuns: NUM_RUNS }
    );
  });

  it("does not modify its arguments", () => {
    fc.assert(
      fc.property(pair, (generated) => {
        const [target, source] = structuredClone(generated);

        deepMerge(target, source);

        // generated は deepMerge に渡していないので、呼ぶ前の値として比べられる
        expect([target, source]).toStrictEqual(generated);
      }),
      { numRuns: NUM_RUNS }
    );
  });
});

describe("loadAndMergeConfigs", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "llm-review-config-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeToml(name: string, content: string): string {
    const filePath = path.join(dir, name);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
    return filePath;
  }

  it("loads a single config file", async () => {
    const configPath = writeToml(
      "llm-review.toml",
      `
[llm]
provider = "openai"

[docs.default]
prompt = "default prompt"
`
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      llm: { provider: "openai" },
      docs: { default: { prompt: "default prompt" } },
    });
  });

  it("returns null and logs when the file does not exist", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const missing = path.join(dir, "missing.toml");

    expect(await loadAndMergeConfigs(missing)).toBeNull();
    expect(log).toHaveBeenCalledWith(`Config file not found: ${missing}`);
  });

  it("resolves a relative path from the current directory", async () => {
    writeToml("llm-review.toml", '[docs.default]\nprompt = "p"\n');
    vi.spyOn(process, "cwd").mockReturnValue(dir);

    expect(await loadAndMergeConfigs("llm-review.toml")).toEqual({
      docs: { default: { prompt: "p" } },
    });
  });

  it("returns null when the docs section is missing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const configPath = writeToml(
      "llm-review.toml",
      '[llm]\nprovider = "openai"\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toBeNull();
    expect(error).toHaveBeenCalledWith(
      `Configuration loaded from ${configPath} (and its includes) is missing the required 'docs' section.`
    );
  });

  it("returns null when the file is not valid TOML", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const configPath = writeToml("llm-review.toml", "docs = [");

    expect(await loadAndMergeConfigs(configPath)).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining(`Error loading or parsing config ${configPath}:`)
    );
  });

  it("merges included files relative to the config file", async () => {
    writeToml(
      "config.d/default.toml",
      '[docs.default]\nprompt = "included default"\n'
    );
    writeToml(
      "config.d/readme.toml",
      '[docs."README.md"]\nprompt = "readme prompt"\n'
    );
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["./config.d/*.toml"]\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      docs: {
        default: { prompt: "included default" },
        "README.md": { prompt: "readme prompt" },
      },
    });
  });

  it("lets the including file override included values", async () => {
    writeToml(
      "base.toml",
      `
[llm]
provider = "google"
model = "gemini"

[docs.default]
prompt = "base prompt"
`
    );
    const configPath = writeToml(
      "llm-review.toml",
      `
include = ["base.toml"]

[llm]
provider = "openai"
`
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      llm: { provider: "openai", model: "gemini" },
      docs: { default: { prompt: "base prompt" } },
    });
  });

  it("merges includes in order, so later includes win", async () => {
    writeToml("first.toml", '[docs.default]\nprompt = "first"\n');
    writeToml("second.toml", '[docs.default]\nprompt = "second"\n');
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["first.toml", "second.toml"]\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      docs: { default: { prompt: "second" } },
    });
  });

  it("concatenates folderDefaults from several includes", async () => {
    writeToml(
      "react.toml",
      `
[docs.default]
prompt = "p"

[[docs.folderDefaults]]
pattern = "src/**/*.tsx"
prompt = "react"
`
    );
    writeToml(
      "typescript.toml",
      `
[docs.default]
prompt = "p"

[[docs.folderDefaults]]
pattern = "src/**/*.ts"
prompt = "typescript"
`
    );
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["react.toml", "typescript.toml"]\n'
    );

    const config = await loadAndMergeConfigs(configPath);

    expect(config?.docs.folderDefaults).toEqual([
      { pattern: "src/**/*.tsx", prompt: "react" },
      { pattern: "src/**/*.ts", prompt: "typescript" },
    ]);
  });

  it("loads nested includes", async () => {
    writeToml("nested/leaf.toml", '[docs.default]\nprompt = "leaf"\n');
    writeToml(
      "nested/middle.toml",
      'include = ["leaf.toml"]\n\n[llm]\nprovider = "openai"\n'
    );
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["nested/middle.toml"]\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      llm: { provider: "openai" },
      docs: { default: { prompt: "leaf" } },
    });
  });

  it("does not keep the include key in the result", async () => {
    writeToml("base.toml", '[docs.default]\nprompt = "p"\n');
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["base.toml"]\n'
    );

    const config = await loadAndMergeConfigs(configPath);

    expect(config).not.toHaveProperty("include");
  });

  it("skips an include pattern that matches nothing", async () => {
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["missing/*.toml"]\n\n[docs.default]\nprompt = "p"\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      docs: { default: { prompt: "p" } },
    });
  });

  it("stops at a circular include and warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const aPath = writeToml(
      "a.toml",
      'include = ["b.toml"]\n\n[docs.default]\nprompt = "a"\n'
    );
    writeToml(
      "b.toml",
      'include = ["a.toml"]\n\n[docs."B.md"]\nprompt = "b"\n'
    );

    expect(await loadAndMergeConfigs(aPath)).toEqual({
      docs: { default: { prompt: "a" }, "B.md": { prompt: "b" } },
    });
    expect(warn).toHaveBeenCalledWith(
      `Circular dependency detected involving ${aPath}. Skipping.`
    );
  });

  it("ignores an include that is not an array", async () => {
    // 文字列のまま繰り返すと 1 文字ずつのパターンになり、ファイル a が読まれてしまう
    writeToml("a", '[docs."A.md"]\nprompt = "a"\n');
    const configPath = writeToml(
      "llm-review.toml",
      'include = "a"\n\n[docs.default]\nprompt = "p"\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      docs: { default: { prompt: "p" } },
    });
  });

  it("skips an included file that does not exist without logging", async () => {
    // glob は壊れたシンボリックリンクも返すが、existsSync はリンク先が無いと false になる
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    fs.symlinkSync(
      path.join(dir, "missing.toml"),
      path.join(dir, "dangling.toml")
    );
    const configPath = writeToml(
      "llm-review.toml",
      'include = ["dangling.toml"]\n\n[docs.default]\nprompt = "p"\n'
    );

    expect(await loadAndMergeConfigs(configPath)).toEqual({
      docs: { default: { prompt: "p" } },
    });
    expect(log).not.toHaveBeenCalled();
  });

  // 設定の断片。docs は必須（docs の無い断片は include されても読み飛ばされる）。
  // 値は文字列だけにし、TOML の型の往復（整数・日時など）は扱わない
  const promptEntry = fc.record({ prompt: fc.string({ maxLength: 8 }) });
  const fragment = fc.record(
    {
      llm: fc.record(
        { model: fc.constantFrom("m1", "m2"), basePath: fc.string({ maxLength: 8 }) },
        { requiredKeys: [] }
      ),
      docs: fc.record(
        {
          default: promptEntry,
          "README.md": promptEntry,
          folderDefaults: fc.array(
            fc.record({
              pattern: fc.constantFrom("src/**/*.ts", "docs/*.md"),
              prompt: fc.string({ maxLength: 8 }),
            }),
            { maxLength: 2 }
          ),
        },
        { requiredKeys: [] }
      ),
    },
    { requiredKeys: ["docs"] }
  );

  it("loads included TOML fragments like deepMerge of the fragments", async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.array(fragment, { maxLength: 3 }),
        fragment,
        async (included, own) => {
          // 実行ごとに別のサブディレクトリへ書く（dir は afterEach で消える）
          const runDir = `run-${run++}`;
          const names = included.map((part, i) => {
            writeToml(`${runDir}/part-${i}.toml`, toml.stringify(part));
            return `part-${i}.toml`;
          });
          const configPath = writeToml(
            `${runDir}/llm-review.toml`,
            toml.stringify({ include: names, ...own })
          );

          // include は順に後勝ちでマージされ、最後に自分自身の設定が上書きする
          const expected = deepMerge(included.reduce(deepMerge, {}), own);
          expect(await loadAndMergeConfigs(configPath)).toEqual(expected);
        }
      ),
      { numRuns: NUM_RUNS }
    );
  });

  it("removes a file that fails to parse from the processed paths", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const configPath = writeToml("llm-review.toml", "docs = [");
    const processedPaths = new Set<string>();

    expect(await loadAndMergeConfigs(configPath, processedPaths)).toBeNull();
    expect([...processedPaths]).toEqual([]);
  });
});
