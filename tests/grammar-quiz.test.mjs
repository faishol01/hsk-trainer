import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";
import { parseGrammarTSV } from "../assets/js/grammar-model.mjs";
import {
  GRAMMAR_QUIZ_MODES,
  grammarKey,
  extractGrammarAnchors,
  makeBlankedSentence,
  highlightGrammarInExample,
  makeGrammarQuizEngine,
  grammarOptionDetailHTML,
  createGrammarProgressStore,
} from "../assets/js/grammar-quiz.mjs";

const tsv = readFileSync(
  new URL("../data/hsk-1-6-grammar.tsv", import.meta.url),
  "utf8",
);
const entries = parseGrammarTSV(tsv);

test("extractGrammarAnchors and makeBlankedSentence handle paired patterns and slash alternatives", () => {
  const paired = {
    structure: "只有......才......",
    example: "只有写完作业,才能看电视。",
  };
  const blanked = makeBlankedSentence(paired);
  assert.ok(blanked);
  assert.deepEqual(
    blanked.spans.map((s) => s.text),
    ["只有", "才"],
  );
  assert.equal(blanked.prompt, "____ 写完作业, ____ 能看电视。");
  assert.match(
    highlightGrammarInExample(paired),
    /<mark class="grammar-highlight">只有<\/mark>.*<mark class="grammar-highlight">才<\/mark>/,
  );

  const slash = {
    structure: "不仅......也/还/而且......",
    example: "我不仅看过电影,也看过书。",
  };
  const slashAnchors = extractGrammarAnchors(slash);
  assert.deepEqual(
    slashAnchors.map((s) => s.text),
    ["不仅", "也"],
  );

  const unblankable = {
    structure: "具有语体差别的同义词",
    example: "他便回答说。",
  };
  assert.equal(makeBlankedSentence(unblankable), null);
});

test("makeGrammarQuizEngine generates valid 4-option questions across all 4 modes and HSK 1–6", () => {
  const engine = makeGrammarQuizEngine(entries);
  for (const level of [1, 2, 3, 4, 5, 6]) {
    for (const [mode] of GRAMMAR_QUIZ_MODES) {
      const q = engine.question(mode, [level]);
      assert.ok(q, `Expected question for level ${level} mode ${mode}`);
      assert.equal(q.mode, mode);
      assert.equal(q.entry.level, level);
      assert.equal(q.options.length, 4);
      assert.equal(q.options.filter((o) => o.correct).length, 1);
      assert.equal(new Set(q.options.map((o) => o.text.toLowerCase())).size, 4);
      if (mode === "grammar-blank") {
        assert.match(q.prompt, /____/);
        assert.ok(!q.prompt.includes("\n"), "grammar-blank prompt should be a single sentence");
        assert.ok(q.exampleLine && !q.exampleLine.includes("\n"));
        assert.ok(q.hintPinyin && !q.hintPinyin.includes("\n"));
        assert.ok(q.hintTranslation && !q.hintTranslation.includes("\n"));
      }
      for (const opt of q.options) {
        assert.ok(grammarOptionDetailHTML(opt, mode).length > 0);
      }
    }
  }
});

test("adaptive weighting prioritizes weak/missed grammar points over mastered ones", () => {
  const sample = entries.filter((e) => e.level === 1).slice(0, 6);
  const engine = makeGrammarQuizEngine(sample);
  const weak = sample[0];
  const progressMap = new Map(
    sample.map((e) => [
      grammarKey(e),
      e.id === weak.id
        ? { key: grammarKey(e), correct: 0, incorrect: 4, lastResult: "incorrect" }
        : { key: grammarKey(e), correct: 10, incorrect: 0, lastResult: "correct" },
    ]),
  );

  let weakHits = 0;
  const trials = 300;
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let i = 0; i < trials; i++) {
    const q = engine.question("grammar-meaning", [1], { progressMap, rng });
    if (q.id === weak.id) weakHits++;
  }
  // Weak entry has weight 5 vs five mastered entries with weight 1 each -> ~50% share
  assert.ok(weakHits > trials * 0.35, `Expected weak pattern >35% of draws, got ${weakHits}/${trials}`);
});

test("createGrammarProgressStore persists per-pattern and per-mode accuracy in IndexedDB", async () => {
  const api = new IDBFactory();
  const store = createGrammarProgressStore(api);
  const entry = entries[0];

  const r1 = await store.record(entry, "grammar-blank", true);
  assert.equal(r1.correct, 1);
  assert.equal(r1.incorrect, 0);
  assert.deepEqual(r1.byMode["grammar-blank"], { correct: 1, incorrect: 0 });

  const r2 = await store.record(entry, "grammar-meaning", false);
  assert.equal(r2.correct, 1);
  assert.equal(r2.incorrect, 1);
  assert.equal(r2.lastResult, "incorrect");
  assert.deepEqual(r2.byMode["grammar-meaning"], { correct: 0, incorrect: 1 });

  const all = await store.readAll();
  assert.equal(all.size, 1);
  assert.equal(all.get(grammarKey(entry)).correct, 1);
});

test("HTML exposes Grammar quiz tab with only grammar-blank and grammar-pattern modes", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.deepEqual(
    GRAMMAR_QUIZ_MODES.map(([m]) => m),
    ["grammar-blank", "grammar-pattern"],
  );
  assert.match(html, /name="quiz-type"\s+value="grammar"/);
  assert.match(html, /id="quiz-grammar-settings"/);
  assert.match(html, /id="quiz-grammar"/);
  assert.match(html, /id="grammar-practice-quiz"/);
  assert.doesNotMatch(html, /class="grammar-mode-option"\s+value="grammar-meaning"/);
  assert.doesNotMatch(html, /class="grammar-mode-option"\s+value="grammar-example"/);
  for (const [mode] of GRAMMAR_QUIZ_MODES) {
    assert.match(html, new RegExp(`class="grammar-mode-option"\\s+value="${mode}"`));
  }
});

test("highlightGrammarInExample highlights the exact CSV sub_pattern (bundled, split, affix, template, numeric)", () => {
  const cases = [
    // Bundled pronouns & demonstratives (must NOT match shorter prefix 我/这/那/多/哪/在/不/常/北)
    [{ structure: "多、多少、几、哪、哪儿、哪里、哪些、什么、谁、怎么、怎么样", subPattern: "多少", example: "这件衣服多少钱？" }, ["多少"]],
    [{ structure: "我、你、您、他、她、我们、你们、他们、她们、它、它们、大家", subPattern: "她们", example: "她们都是我的好朋友。" }, ["她们"]],
    [{ structure: "这、那、这儿、那儿、这里、那里、这些、那些、有的、这个、那个、有些", subPattern: "这些", example: "这些包子真好吃！" }, ["这些"]],
    [{ structure: "一、二/两、三、四、五、六、七、八、九、零、十、百、半、千", subPattern: "零", example: "现在是七点零五分。" }, ["零"]],
    [{ structure: "在、正在", subPattern: "正在", example: "王老师正在上课。" }, ["正在"]],
    [{ structure: "不、没（有）、不要", subPattern: "不要", example: "请大家不要在这儿睡觉。" }, ["不要"]],
    [{ structure: "常、经常", subPattern: "经常", example: "你经常上网买东西吗？" }, ["经常"]],
    [{ structure: "但、但是、那、虽然、还是2、因为2、所以", subPattern: "虽然", example: "手机虽然不大，但是很有意思。" }, ["虽然"]],
    // Separated separable verbs (离合词)
    [{ structure: "看病、睡觉、说话、上课、下课、上班、下班、生病", meaning: "动词 · 离合词", subPattern: "上课", example: "今天上午我上汉语课。" }, ["上", "课"]],
    [{ structure: "看病、睡觉、说话、上课、下课、上班、下班、生病", meaning: "动词 · 离合词", subPattern: "下班", example: "下了班，妈妈要去超市买菜。" }, ["下", "班"]],
    // Reduplication & frame templates
    [{ structure: "AA、A一A、A了A、ABAB", subPattern: "ABAB", example: "喝一点儿茶，休息休息吧。" }, ["休息休息"]],
    [{ structure: "AA、AABB", subPattern: "AABB", example: "大家高高兴兴地回家了。" }, ["高高兴兴"]],
    // Split compound directional complement & existential 着
    [{ structure: "复合趋向补语的趋向意义用法：动词+出来/出去/过来/过去/回来/回去/进来/进去/起来/上来/上去/下来/下去", subPattern: "复合趋向补语", example: "老师走进教室来了。" }, ["进", "来"]],
    [{ structure: "处所+动词+着(+数量短语)+名词", subPattern: "处所+动词+着+名词", example: "门上写着一个名字。" }, ["着"]],
    // Numeric formats
    [{ structure: "小数、分数、百分数、倍数的表示法", subPattern: "分数", example: "我们班有三分之一的同学去过中国。" }, ["三分之一"]],
    [{ structure: "小数、分数、百分数、倍数的表示法", subPattern: "百分数", example: "今年游客数量提高了百分之二十。" }, ["百分之二十"]],
  ];
  for (const [entry, expected] of cases) {
    assert.deepEqual(
      extractGrammarAnchors(entry).map((s) => s.text),
      expected,
      `Failed for subPattern=${entry.subPattern} in "${entry.example}"`,
    );
  }
});
