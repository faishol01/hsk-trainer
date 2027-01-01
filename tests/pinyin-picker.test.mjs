import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { data as vocabulary } from "../data/vocabulary.mjs";
import {
  extractTrailingPinyinToken,
  lookupExactPinyinChars,
  normalizeTonelessPinyin,
  replaceTokenAtCaret,
} from "../assets/js/pinyin-picker.mjs";

const pinyinMap = JSON.parse(
  readFileSync(new URL("../data/pinyin-chars.json", import.meta.url), "utf8"),
);

test("data/pinyin-chars.json covers 100% of HSK 1-6 characters with exact toneless keys", () => {
  assert.equal(pinyinMap.version, 1);
  const allIndexed = new Set();
  for (const [k, v] of Object.entries(pinyinMap)) {
    if (k === "version") continue;
    assert.match(k, /^[a-zv]+$/);
    assert.equal(typeof v, "string");
    const chars = [...v];
    // Verify deterministic Unicode codepoint sort & uniqueness
    assert.deepEqual(
      chars,
      [...new Set(chars)].sort(),
      `key "${k}" must contain unique codepoint-sorted characters`,
    );
    for (const ch of chars) {
      assert.equal([...ch].length, 1, "only single characters allowed");
      allIndexed.add(ch);
    }
  }

  for (const [word] of vocabulary) {
    for (const ch of word) {
      if (ch >= "\u4e00" && ch <= "\u9fff") {
        assert.ok(allIndexed.has(ch), `HSK character "${ch}" missing from pinyin-chars.json`);
      }
    }
  }
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "nv"), ["女"]);
  assert.ok(lookupExactPinyinChars(pinyinMap, "lv").includes("绿"));
  assert.ok(lookupExactPinyinChars(pinyinMap, "lv").includes("旅"));
});

test("lookupExactPinyinChars performs strictly exact matching with zero prediction", () => {
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "x"), []);
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "zh"), []);
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "xua"), []);
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "xuexi"), []);
  // "xu" is a valid syllable itself, so it matches ONLY exact "xu" chars — NEVER "学" (xue)
  const xu = lookupExactPinyinChars(pinyinMap, "xu");
  assert.ok(xu.includes("需"));
  assert.ok(!xu.includes("学"), "prefix xu must NOT predict xue character 学");
  const xue = lookupExactPinyinChars(pinyinMap, "xue");
  assert.ok(xue.includes("学"));
  assert.ok(xue.includes("雪"));
  assert.ok(xue.every((ch) => [...ch].length === 1));
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "nǚ"), ["女"]);
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "nu:"), ["女"]);
  assert.deepEqual(lookupExactPinyinChars(pinyinMap, "version"), []);
});

test("extractTrailingPinyinToken and replaceTokenAtCaret handle mixed Hanzi and pinyin cleanly", () => {
  assert.equal(normalizeTonelessPinyin("Lǚ"), "lv");
  assert.equal(normalizeTonelessPinyin("lu:"), "lv");
  assert.deepEqual(extractTrailingPinyinToken("我想xu", 4), {
    token: "xu",
    start: 2,
    end: 4,
  });
  assert.deepEqual(extractTrailingPinyinToken("学习nv习", 4), {
    token: "nv",
    start: 2,
    end: 4,
  });
  assert.equal(extractTrailingPinyinToken("我想学", 3), null);
  assert.equal(extractTrailingPinyinToken("我 ", 2), null);

  assert.deepEqual(replaceTokenAtCaret("我想xue习", 2, 5, "学"), {
    value: "我想学习",
    caretPos: 3,
  });
  assert.deepEqual(replaceTokenAtCaret("nv", 0, 2, "女"), {
    value: "女",
    caretPos: 1,
  });
});

test("quiz.mjs tags only Hanzi quiz text inputs with data-pinyin-picker", () => {
  const src = readFileSync(new URL("../assets/js/quiz.mjs", import.meta.url), "utf8");
  assert.match(src, /data-vocab-blank="\$\{bi\}" data-pinyin-picker="1"/);
  assert.match(src, /question\.mode === "character" \? 'lang="zh-Hans" data-pinyin-picker="1"/);
  assert.match(src, /isHanziAnswer \? 'lang="zh-Hans" data-pinyin-picker="1"/);
  assert.match(src, /data-learn-input="\$\{idx\}" data-pinyin-picker="1"/);
});

test("attachPinyinPicker shuffles exact character suggestions randomly", () => {
  const src = readFileSync(new URL("../assets/js/pinyin-picker.mjs", import.meta.url), "utf8");
  assert.match(src, /function shuffleArray\(/);
  assert.match(src, /candidates = shuffleArray\(matches, rng\)/);
});

test("pinyin-chars.json includes polyphonic readings from multi-character HSK words", () => {
  const expected = [
    ["jiao", "觉"], // 睡觉
    ["jue", "觉"],  // 觉得
    ["yue", "乐"],  // 音乐
    ["le", "乐"],   // 快乐
    ["pian", "便"], // 便宜
    ["bian", "便"], // 方便
    ["du", "都"],   // 首都
    ["dou", "都"],  // 都是
    ["jue", "角"],  // 角色
    ["jiao", "角"], // 角度
    ["di", "的"],   // 目的
    ["huo", "和"],  // 暖和
    ["chai", "差"], // 出差
    ["kuai", "会"], // 会计
    ["dai", "大"],  // 大夫
    ["mu", "模"],   // 模样
    ["mo", "没"],   // 淹没
    ["shuai", "率"], // 率领
    ["chen", "称"], // 对称
    ["ji", "给"],   // 供给
    ["qie", "茄"],  // 番茄
    ["zhu", "著"],  // 著名
    ["bo", "薄"],   // 薄弱
    ["si", "似"],   // 似乎
    ["zai", "仔"],  // 牛仔裤
    ["zhui", "椎"], // 颈椎
  ];
  for (const [py, ch] of expected) {
    assert.ok(
      lookupExactPinyinChars(pinyinMap, py).includes(ch),
      `expected "${ch}" under "${py}"`,
    );
  }
  assert.ok(
    !lookupExactPinyinChars(pinyinMap, "xia").includes("线"),
    "typo reading xia for 线 must be excluded",
  );
});
