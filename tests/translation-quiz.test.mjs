import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  pickSessionSpecs,
  buildGenerationPrompt,
  normalizeGeneratedItems,
  buildGradingPrompt,
  normalizeGrading,
  generateTranslationSession,
  gradeTranslationSession,
  describeLevels,
} from "../assets/js/translation-quiz.mjs";

const grammar = [
  { level: 1, structure: "是", meaning: "to be", example: "我是学生。", examplePinyin: "wǒ shì xuésheng.", translation: "I am a student." },
  { level: 2, structure: "比", meaning: "comparison", example: "他比我高。", examplePinyin: "tā bǐ wǒ gāo.", translation: "He is taller than me." },
  { level: 3, structure: "把", meaning: "disposal", example: "把门关上。", examplePinyin: "bǎ mén guān shang.", translation: "Close the door." },
];
const words = [
  ["苹果", "píngguǒ", "", "apple", "hsk-1"],
  ["学校", "xuéxiào", "", "school", "hsk-1"],
  ["朋友", "péngyou", "", "friend", "hsk-1"],
  ["旅游", "lǚyóu", "", "to travel", "hsk-2"],
];
const fileFetcher = async (url) => ({
  ok: true,
  text: async () => readFile(url, "utf8"),
});

test("pickSessionSpecs honours grammar and word levels and fills the requested count", () => {
  const specs = pickSessionSpecs({ grammarEntries: grammar, grammarLevels: ["1", "2"], words, wordLevels: ["hsk-1"], count: 5 });
  assert.equal(specs.length, 5);
  for (const s of specs) {
    assert.ok([1, 2].includes(s.grammar.level));
    assert.ok(s.words.length > 0 && s.words.every((w) => w[4] === "hsk-1"));
  }
  // first two picks are distinct grammar points
  assert.notEqual(specs[0].grammar, specs[1].grammar);
  assert.throws(() => pickSessionSpecs({ grammarEntries: grammar, grammarLevels: ["6"], words, wordLevels: ["hsk-1"] }), /grammar/);
  assert.throws(() => pickSessionSpecs({ grammarEntries: grammar, grammarLevels: ["1"], words, wordLevels: ["hsk-4"] }), /words/);
});

test("generation and grading prompts contain the session specification", () => {
  const specs = pickSessionSpecs({ grammarEntries: grammar, grammarLevels: ["3"], words, wordLevels: ["hsk-1", "hsk-2"], count: 2 });
  const gen = buildGenerationPrompt({ specs, wordLevels: ["hsk-1", "hsk-2"], grammarLevels: ["3"] });
  assert.match(gen, /exactly 2 independent Chinese sentences/);
  assert.match(gen, /"把"/);
  assert.match(gen, /HSK 1–2 words/);
  const items = normalizeGeneratedItems({ items: [{ hanzi: "我把苹果吃了。", english: "I ate the apple.", pinyin: "wǒ bǎ píngguǒ chī le." }] }, specs);
  assert.equal(items[0].source, "ai");
  assert.equal(items[1].source, "example", "missing AI items fall back to the curriculum example");
  const zh = buildGradingPrompt({ direction: "zh-any", items, answers: ["Saya makan apel itu.", ""] });
  assert.match(zh, /ANY language/);
  assert.match(zh, /Saya makan apel itu\./);
  assert.match(zh, /\(blank\)/);
  const en = buildGradingPrompt({ direction: "en-zh", items, answers: ["我吃了苹果。", ""] });
  assert.match(en, /English source: I ate the apple\./);
  assert.equal(describeLevels(["hsk-1", "hsk-3"]), "HSK 1, 3");
});

test("normalizeGrading clamps scores, derives verdicts and marks missing entries ungraded", () => {
  const r = normalizeGrading({ results: [{ score: 140, feedback: "Great" }, { score: "55" }] }, 3);
  assert.equal(r[0].score, 100);
  assert.equal(r[0].verdict, "correct");
  assert.equal(r[1].verdict, "partial");
  assert.equal(r[2].graded, false);
});

test("a session uses one AI call to generate and one AI call to grade, skipping blanks", async () => {
  const calls = [];
  const requestJson = async ({ prompt, action }) => {
    calls.push(action);
    if (action === "GENERATE_TRANSLATION") {
      const n = Number(prompt.match(/exactly (\d+) independent/)[1]);
      return { items: Array.from({ length: n }, (_, i) => ({ hanzi: `句子${i}。`, english: `Sentence ${i}.`, pinyin: "jùzi" })) };
    }
    const n = (prompt.match(/Learner answer:/g) || []).length;
    return { results: Array.from({ length: n }, () => ({ score: 90, verdict: "correct", feedback: "Good", correction: "Sentence." })) };
  };
  const session = await generateTranslationSession({
    direction: "zh-any",
    words,
    wordLevels: ["hsk-1"],
    grammarLevels: ["1"],
    count: 3,
    fetcher: fileFetcher,
    requestJson,
  });
  assert.equal(session.items.length, 3);
  assert.equal(session.notice, "");
  assert.ok(session.items.every((it) => it.grammar.level === 1));

  const graded = await gradeTranslationSession({ session, answers: ["One", "", "Three"], requestJson });
  assert.deepEqual(calls, ["GENERATE_TRANSLATION", "GRADE_TRANSLATION"]);
  assert.equal(graded.results[1].blank, true);
  assert.equal(graded.results[1].score, 0);
  assert.equal(graded.results[0].score, 90);
  assert.equal(graded.summary.correct, 2);
  assert.equal(graded.summary.average, 60);
});

test("generation falls back to curriculum examples with a notice when AI is unavailable", async () => {
  const session = await generateTranslationSession({
    direction: "en-zh",
    words,
    wordLevels: ["hsk-1"],
    grammarLevels: ["1"],
    count: 2,
    fetcher: fileFetcher,
    requestJson: async () => {
      const e = new Error("not configured");
      e.code = "AI_DISABLED";
      throw e;
    },
  });
  assert.equal(session.items.length, 2);
  assert.ok(session.items.every((it) => it.source === "example" && it.hanzi && it.english));
  assert.match(session.notice, /not configured/);
});

test("scoreTranslationResult maps verdicts, time, and hints to SM-2 q scores", async () => {
  const { scoreTranslationResult } = await import("../assets/js/translation-quiz.mjs");
  assert.equal(scoreTranslationResult({ graded: false }), null);

  const fast = scoreTranslationResult({ graded: true, verdict: "correct", score: 95 }, { timeSeconds: 6, usedHint: false });
  assert.equal(fast.correct, true);
  assert.equal(fast.qScore, 5);

  const slowHint = scoreTranslationResult({ graded: true, verdict: "correct", score: 88 }, { timeSeconds: 40, usedHint: true });
  assert.equal(slowHint.correct, true);
  assert.equal(slowHint.qScore, 3, "correct translation never drops below SM-2 pass threshold 3");

  const partial = scoreTranslationResult({ graded: true, verdict: "partial", score: 65 }, { timeSeconds: 12 });
  assert.equal(partial.correct, false);
  assert.equal(partial.nearMiss, true);
  assert.equal(partial.qScore, 2);

  const wrong = scoreTranslationResult({ graded: true, verdict: "incorrect", score: 20 }, { timeSeconds: 12 });
  assert.equal(wrong.correct, false);
  assert.equal(wrong.qScore, 1);
});

test("extractPracticedWords matches target words, prevents substring false-positives, and disambiguates heteronyms", async () => {
  const { extractPracticedWords } = await import("../assets/js/translation-quiz.mjs");
  const vocab = [
    ["学", "xué", "verb", "to study", "hsk-1"],
    ["学校", "xuéxiào", "noun", "school", "hsk-1"],
    ["朋友", "péngyou", "noun", "friend", "hsk-1"],
    ["苹果", "píngguǒ", "noun", "apple", "hsk-1"],
    ["行", "xíng", "verb", "okay / to walk", "hsk-1"],
    ["行", "háng", "noun", "row / profession", "hsk-2"],
  ];

  // Greedy longest-match ensures "学校" does not falsely credit "学", and unused suggested words ("苹果") are excluded
  const matched = extractPracticedWords({
    item: {
      hanzi: "我和朋友去学校。",
      pinyin: "Wǒ hé péngyou qù xuéxiào.",
      words: [vocab[0], vocab[1], vocab[2], vocab[3]],
      wordsUsed: [],
    },
    direction: "zh-any",
    correct: true,
    words: vocab,
    wordLevels: ["hsk-1"],
  });
  assert.deepEqual(matched.map((e) => e[0]), ["学校", "朋友"]);

  // Heteronym disambiguation via toned pinyin
  const heteronym = extractPracticedWords({
    item: {
      hanzi: "这样行。",
      pinyin: "Zhèyàng xíng.",
      words: [],
      wordsUsed: ["行"],
    },
    direction: "zh-any",
    correct: true,
    words: vocab,
    wordLevels: ["hsk-1", "hsk-2"],
  });
  assert.equal(heteronym.length, 1);
  assert.equal(heteronym[0][1], "xíng");
});

test("recordSessionProgress saves translation results to word progress, flashcard SM-2, and stats", async () => {
  const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
  globalThis.IDBKeyRange = IDBKeyRange;
  const { createWordProgressStore, createFlashcardStore, readProgressSnapshot } = await import("../assets/js/progress.mjs");
  const { buildWordStats } = await import("../assets/js/stats-model.mjs");
  const { buildSessionProgressUpdates, recordSessionProgress } = await import("../assets/js/translation-quiz.mjs");

  const api = new IDBFactory();
  const progressStore = createWordProgressStore(api, Promise.resolve(null));
  const flashcardStore = createFlashcardStore(api, Promise.resolve(null));

  const session = {
    direction: "zh-any",
    wordLevels: ["hsk-1"],
    items: [
      {
        hanzi: "我的朋友喜欢吃苹果。",
        pinyin: "Wǒ de péngyou xǐhuan chī píngguǒ.",
        english: "My friend likes eating apples.",
        words: [words[0], words[2]], // 苹果, 朋友
        wordsUsed: ["朋友", "苹果"],
        grammar: grammar[0],
      },
      {
        hanzi: "我去学校。",
        pinyin: "Wǒ qù xuéxiào.",
        english: "I go to school.",
        words: [words[1]], // 学校
        wordsUsed: ["学校"],
        grammar: grammar[0],
      },
    ],
  };
  const results = [
    { graded: true, score: 95, verdict: "correct" },
    { graded: true, score: 60, verdict: "partial" },
  ];

  const updates = buildSessionProgressUpdates({
    session,
    answers: ["My friend likes eating apples.", "I go home."],
    results,
    words,
    timesSeconds: [8, 20],
    hintsUsed: [false, false],
  });
  const recorded = await recordSessionProgress({ updates, progressStore, flashcardStore });
  assert.equal(recorded.totalWords, 3);

  const snapshot = await readProgressSnapshot(api, Promise.resolve(null));
  const stats = buildWordStats(words, snapshot);

  const appleStats = stats[0];
  assert.equal(appleStats.quiz.correct, 1);
  assert.equal(appleStats.quiz.incorrect, 0);
  assert.equal(appleStats.quiz.modes.find((m) => m.mode === "zh-any").correct, 1);
  assert.equal(appleStats.flashcards.remembered, 1);
  assert.equal(appleStats.flashcards.streak, 1);

  const schoolStats = stats[1];
  assert.equal(schoolStats.quiz.correct, 0);
  assert.equal(schoolStats.quiz.incorrect, 1);
  assert.equal(schoolStats.quiz.modes.find((m) => m.mode === "zh-any").incorrect, 1);
  assert.equal(schoolStats.flashcards.again, 1);
  assert.equal(schoolStats.flashcards.streak, 0);
});

test("gradeHanziDirect compares Hanzi directly ignoring punctuation and whitespace", async () => {
  const { gradeHanziDirect, normalizeHanziForCompare } = await import("../assets/js/translation-quiz.mjs");
  assert.equal(normalizeHanziForCompare("  我 喜欢，苹果！ "), "我喜欢苹果");

  const exact = gradeHanziDirect("我喜欢吃苹果。", "我喜欢吃苹果");
  assert.equal(exact.verdict, "correct");
  assert.equal(exact.score, 100);
  assert.equal(exact.correction, "");

  const near = gradeHanziDirect("我喜欢吃苹果。", "我喜欢吃平果");
  assert.equal(near.verdict, "partial");
  assert.ok(near.score >= 50 && near.score <= 84);
  assert.equal(near.correction, "我喜欢吃苹果。");

  const blank = gradeHanziDirect("我喜欢吃苹果。", "   ");
  assert.equal(blank.verdict, "incorrect");
  assert.equal(blank.score, 0);
  assert.equal(blank.blank, true);
});

test("speak-hanzi grades directly with 0 AI calls while speak-translate uses 1 batched AI call", async () => {
  let aiCalls = 0;
  const requestJson = async ({ prompt }) => {
    aiCalls++;
    const n = (prompt.match(/Learner answer:/g) || []).length;
    return {
      results: Array.from({ length: n }, () => ({
        score: 92,
        verdict: "correct",
        feedback: "Accurate translation.",
        correction: "I eat apples.",
        detectedLanguage: "English",
      })),
    };
  };

  const baseItems = [
    { hanzi: "我吃苹果。", pinyin: "Wǒ chī píngguǒ.", english: "I eat apples.", grammar: grammar[0], words: [words[0]] },
    { hanzi: "他去学校。", pinyin: "Tā qù xuéxiào.", english: "He goes to school.", grammar: grammar[0], words: [words[1]] },
  ];

  // Speak to hanzi: direct comparison, 0 AI calls
  const hanziGraded = await gradeTranslationSession({
    session: { direction: "speak-hanzi", items: baseItems, wordLevels: ["hsk-1"] },
    answers: ["我吃苹果", "他去学"],
    requestJson,
  });
  assert.equal(aiCalls, 0);
  assert.equal(hanziGraded.results[0].verdict, "correct");
  assert.equal(hanziGraded.results[0].score, 100);
  assert.equal(hanziGraded.results[1].verdict, "partial");
  assert.equal(hanziGraded.summary.correct, 1);

  // Speak to translate: 1 batched AI call
  const translateGraded = await gradeTranslationSession({
    session: { direction: "speak-translate", items: baseItems, wordLevels: ["hsk-1"] },
    answers: ["I eat apples.", "He goes to school."],
    requestJson,
  });
  assert.equal(aiCalls, 1);
  assert.equal(translateGraded.summary.correct, 2);
});

test("recordSessionProgress records grammar progress alongside word progress and reshuffleTranslationSession reorders items", async () => {
  const { IDBFactory, IDBKeyRange } = await import("fake-indexeddb");
  globalThis.IDBKeyRange = IDBKeyRange;
  const { createWordProgressStore, createFlashcardStore } = await import("../assets/js/progress.mjs");
  const { createGrammarProgressStore, grammarKey } = await import("../assets/js/grammar-quiz.mjs");
  const {
    buildSessionProgressUpdates,
    recordSessionProgress,
    reshuffleTranslationSession,
  } = await import("../assets/js/translation-quiz.mjs");

  const api = new IDBFactory();
  const progressStore = createWordProgressStore(api, Promise.resolve(null));
  const flashcardStore = createFlashcardStore(api, Promise.resolve(null));
  const grammarStore = createGrammarProgressStore(api);

  const g1 = { ...grammar[0], code: "1.01" };
  const g2 = { ...grammar[1], code: "2.01" };
  const session = {
    direction: "en-zh",
    wordLevels: ["hsk-1"],
    progressRecorded: true,
    items: [
      { hanzi: "我是学生。", pinyin: "Wǒ shì xuésheng.", english: "I am a student.", words: [words[0]], grammar: g1 },
      { hanzi: "他比我高。", pinyin: "Tā bǐ wǒ gāo.", english: "He is taller than me.", words: [words[1]], grammar: g2 },
    ],
  };

  const updates = buildSessionProgressUpdates({
    session,
    answers: ["我是学生。", "他高。"],
    results: [
      { graded: true, score: 95, verdict: "correct" },
      { graded: true, score: 40, verdict: "incorrect" },
    ],
    words,
    timesSeconds: [10, 15],
    hintsUsed: [false, false],
  });

  const saved = await recordSessionProgress({
    updates,
    progressStore,
    flashcardStore,
    grammarStore,
  });
  assert.equal(saved.totalGrammar, 2);
  assert.equal(saved.grammarByQuestion[0].correct, 1);
  assert.equal(saved.grammarByQuestion[1].incorrect, 1);

  const allGrammar = await grammarStore.readAll();
  assert.equal(allGrammar.get(grammarKey(g1)).byMode["en-zh"].correct, 1);
  assert.equal(allGrammar.get(grammarKey(g2)).byMode["en-zh"].incorrect, 1);

  // Reshuffle changes order and resets progressRecorded without mutating original items
  const reshuffled = reshuffleTranslationSession(session, () => 0.99);
  assert.equal(reshuffled.progressRecorded, false);
  assert.equal(reshuffled.items.length, 2);
  assert.notEqual(reshuffled.items[0], session.items[0]);
  assert.equal(reshuffled.items[0], session.items[1]);
  assert.equal(reshuffled.items[1], session.items[0]);
});

test("multi-select AI translation assigns balanced modes, grades mixed sessions in 1 AI call, and switches modes on retest", async () => {
  const {
    assignDirections,
    generateTranslationSession,
    gradeTranslationSession,
    buildSessionProgressUpdates,
    reshuffleTranslationSession,
  } = await import("../assets/js/translation-quiz.mjs");

  const dist = assignDirections(4, ["zh-any", "en-zh", "speak-translate", "speak-hanzi"]);
  assert.equal(dist.length, 4);
  assert.equal(new Set(dist).size, 4, "all 4 selected modes appear once in a 4-question session");

  const calls = [];
  let gradingPrompt = "";
  const requestJson = async ({ prompt, action }) => {
    calls.push(action);
    if (action === "GENERATE_TRANSLATION") {
      return {
        items: [
          { hanzi: "我吃苹果。", pinyin: "Wǒ chī píngguǒ.", english: "I eat apples." },
          { hanzi: "他去学校。", pinyin: "Tā qù xuéxiào.", english: "He goes to school." },
          { hanzi: "朋友来了。", pinyin: "Péngyou lái le.", english: "Friend came." },
        ],
      };
    }
    gradingPrompt = prompt;
    const n = (prompt.match(/Learner answer:/g) || []).length;
    return {
      results: Array.from({ length: n }, () => ({
        score: 95,
        verdict: "correct",
        feedback: "Great!",
        correction: "",
      })),
    };
  };

  const session = await generateTranslationSession({
    directions: ["zh-any", "en-zh", "speak-hanzi"],
    words,
    wordLevels: ["hsk-1"],
    grammarLevels: ["1"],
    count: 3,
    fetcher: fileFetcher,
    requestJson,
  });
  assert.deepEqual(session.directions, ["zh-any", "en-zh", "speak-hanzi"]);
  assert.equal(new Set(session.items.map((it) => it.direction)).size, 3);

  // Answers tailored to each item's assigned direction
  const answers = session.items.map((it) =>
    it.direction === "speak-hanzi" ? it.hanzi : it.direction === "en-zh" ? it.hanzi : it.english,
  );
  const graded = await gradeTranslationSession({ session, answers, requestJson });
  assert.deepEqual(calls, ["GENERATE_TRANSLATION", "GRADE_TRANSLATION"]);
  // Only the 2 non-speak-hanzi items were sent to AI in 1 batched call
  assert.equal((gradingPrompt.match(/Learner answer:/g) || []).length, 2);
  assert.match(gradingPrompt, /\[English → Chinese\]/);
  assert.match(gradingPrompt, /\[Chinese → any language\]/);
  assert.equal(graded.summary.correct, 3);

  // Each update uses its own item's direction as the mode
  const updates = buildSessionProgressUpdates({
    session,
    answers,
    results: graded.results,
    words,
  });
  assert.deepEqual(
    updates.map((u) => u.mode),
    session.items.map((it) => it.direction),
  );

  // Retest switches each item to a different selected mode
  const beforeByHanzi = new Map(session.items.map((it) => [it.hanzi, it.direction]));
  const retested = reshuffleTranslationSession(session);
  for (const item of retested.items) {
    assert.notEqual(
      item.direction,
      beforeByHanzi.get(item.hanzi),
      "retest switches question to a different selected mode",
    );
    assert.ok(session.directions.includes(item.direction));
  }
});

test("generation prompt enforces native Mandarin naturalness, real-world sense, and optional suggested words", async () => {
  const { buildGenerationPrompt, pickSessionSpecs } = await import("../assets/js/translation-quiz.mjs");
  const { buildStoryPrompt } = await import("../assets/js/story-ai.mjs");

  const specs = pickSessionSpecs({
    grammarEntries: grammar,
    grammarLevels: ["1"],
    words,
    wordLevels: ["hsk-1"],
    count: 1,
  });
  const genPrompt = buildGenerationPrompt({ specs, wordLevels: ["hsk-1"], grammarLevels: ["1"] });
  assert.match(genPrompt, /native Chinese speaker/i);
  assert.match(genPrompt, /real-world logical sense/i);
  assert.match(genPrompt, /Suggested words are OPTIONAL/);
  assert.match(genPrompt, /do NOT copy the "Pattern example" verbatim/i);
  assert.doesNotMatch(genPrompt, /Use at least 2 of the item's suggested words/);

  const storyPrompt = buildStoryPrompt({ level: "HSK 2", theme: "Tea house" });
  assert.match(storyPrompt, /Native Mandarin Naturalness/i);
  assert.match(storyPrompt, /real-world logical sense/i);
});

test("reshuffleTranslationSession keeps original mode for questions below baseline (85) and switches mode for passed questions", async () => {
  const { reshuffleTranslationSession, RETEST_PASS_BASELINE } = await import(
    "../assets/js/translation-quiz.mjs"
  );
  assert.equal(RETEST_PASS_BASELINE, 85);

  const session = {
    direction: "zh-any",
    directions: ["zh-any", "en-zh", "speak-hanzi"],
    items: [
      { hanzi: "句子一。", english: "Sentence 1.", direction: "zh-any" },
      { hanzi: "句子二。", english: "Sentence 2.", direction: "en-zh" },
      { hanzi: "句子三。", english: "Sentence 3.", direction: "speak-hanzi" },
      { hanzi: "句子四。", english: "Sentence 4.", direction: "zh-any" },
    ],
    lastResults: [
      { graded: true, score: 90, verdict: "correct" }, // >= 85 -> switch
      { graded: true, score: 75, verdict: "partial" }, // < 85 -> keep
      { graded: true, score: 0, verdict: "incorrect", blank: true }, // < 85 -> keep
      { graded: false, score: null, verdict: "ungraded" }, // ungraded -> keep
    ],
  };

  const retested = reshuffleTranslationSession(session);
  assert.equal(retested.lastResults, null);
  assert.equal(retested.progressRecorded, false);

  const byHanzi = new Map(retested.items.map((it) => [it.hanzi, it.direction]));
  assert.notEqual(byHanzi.get("句子一。"), "zh-any", "passed item switches mode");
  assert.equal(byHanzi.get("句子二。"), "en-zh", "partial item below baseline keeps mode");
  assert.equal(byHanzi.get("句子三。"), "speak-hanzi", "blank/incorrect item keeps mode");
  assert.equal(byHanzi.get("句子四。"), "zh-any", "ungraded item keeps mode");
});

test("buildAISentenceBlankQuestion builds separate options per blank and supports reusing a sentence with different blanks", async () => {
  const {
    buildAISentenceBlankQuestion,
    SENTENCE_REUSE_PROB_CORRECT,
    SENTENCE_REUSE_PROB_INCORRECT,
    shouldReuseSentence,
  } = await import("../assets/js/translation-quiz.mjs");

  assert.equal(SENTENCE_REUSE_PROB_CORRECT, 0.25);
  assert.equal(SENTENCE_REUSE_PROB_INCORRECT, 0.4);
  assert.equal(shouldReuseSentence(true, () => 0.24), true);
  assert.equal(shouldReuseSentence(true, () => 0.25), false);
  assert.equal(shouldReuseSentence(false, () => 0.39), true);
  assert.equal(shouldReuseSentence(false, () => 0.4), false);

  const vocab = [
    ["苹果", "píngguǒ", "noun", "apple", "hsk-1"],
    ["学校", "xuéxiào", "noun", "school", "hsk-1"],
    ["朋友", "péngyou", "noun", "friend", "hsk-1"],
    ["牛奶", "niúnǎi", "noun", "milk", "hsk-1"],
    ["西瓜", "xīguā", "noun", "watermelon", "hsk-1"],
    ["电脑", "diànnǎo", "noun", "computer", "hsk-1"],
  ];
  const item = {
    hanzi: "我和我的朋友在学校一起吃苹果。",
    pinyin: "Wǒ hé wǒ de péngyou zài xuéxiào yìqǐ chī píngguǒ.",
    english: "My friend and I eat apples together at school.",
    words: [vocab[0], vocab[1], vocab[2]],
    wordsUsed: ["朋友", "学校", "苹果"],
    grammar: grammar[0],
  };

  // rng() = 0.1 triggers 2 blanks (wantTwo = zh.length >= 10 && rng() < 0.65)
  const q1 = buildAISentenceBlankQuestion(item, {
    words: vocab,
    wordLevels: ["hsk-1"],
    rng: () => 0.1,
  });

  assert.ok(q1);
  assert.equal(q1.blanks.length, 2);
  assert.match(q1.prompt, /____\(1\)/);
  assert.match(q1.prompt, /____\(2\)/);
  assert.match(q1.pinyinHint, /____/);
  assert.equal(q1.blankOptions.length, 2);
  for (let bi = 0; bi < q1.blankOptions.length; bi++) {
    const opts = q1.blankOptions[bi];
    assert.equal(opts.length, 4);
    const correctOpts = opts.filter((o) => o.correct);
    assert.equal(correctOpts.length, 1);
    assert.equal(correctOpts[0].text, q1.blanks[bi]);
    assert.equal(new Set(opts.map((o) => o.text)).size, 4);
  }

  // Reusing the sentence picks a different blank position
  const q2 = buildAISentenceBlankQuestion(item, {
    words: vocab,
    wordLevels: ["hsk-1"],
    excludeBlankKeys: [q1.blankKey],
    excludePositions: q1.blankPositions,
    rng: () => 0.1,
  });
  assert.ok(q2);
  assert.notEqual(q2.blankKey, q1.blankKey);
  assert.ok(
    q2.blankPositions.some((p) => !q1.blankPositions.includes(p)),
    "reused sentence uses a previously unblanked word position",
  );
});

test("buildAISentenceBlankQuestion enforces word boundaries, priority-first blanking, direct-neighbor exclusion, and safe pinyin hints", async () => {
  const { buildAISentenceBlankQuestion } = await import(
    "../assets/js/translation-quiz.mjs"
  );
  const { flashcardKey } = await import("../assets/js/flashcard-model.mjs");
  const NOW = 1_700_000_000_000;

  const vocab = [
    ["商", "shāng", "noun", "commerce", "hsk-2"],
    ["店", "diàn", "noun", "shop", "hsk-1"],
    ["商店", "shāngdiàn", "noun", "shop, store", "hsk-1"],
    ["大", "dà", "adjective", "big", "hsk-1"],
    ["大学", "dàxué", "noun", "university", "hsk-1"],
    ["大学生", "dàxuéshēng", "noun", "university student", "hsk-1"],
    ["书", "shū", "noun", "book", "hsk-1"],
    ["医院", "yīyuàn", "noun", "hospital", "hsk-1"],
    ["学校", "xuéxiào", "noun", "school", "hsk-1"],
    ["饭馆", "fànguǎn", "noun", "restaurant", "hsk-2"],
  ];

  // 1. Word boundary: suggested "大学" must NOT bisect "大学生" into "____ 生",
  // and 1-char DUE_HARD word "书" is prioritized over 2-char EASY word "商店".
  const flashcardMap = new Map([
    [
      flashcardKey(vocab[2]), // 商店 -> EASY (future due)
      {
        key: flashcardKey(vocab[2]),
        reviews: 4,
        dueAt: NOW + 7 * 86_400_000,
        easeFactor: 2.6,
        lastResult: "remembered",
      },
    ],
    [
      flashcardKey(vocab[6]), // 书 -> DUE_HARD (overdue)
      {
        key: flashcardKey(vocab[6]),
        reviews: 2,
        dueAt: NOW - 1000,
        easeFactor: 2.3,
        lastResult: "remembered",
      },
    ],
  ]);

  // Single-blank pick (rng = 0.99 => wantTwo is false)
  const qPriority = buildAISentenceBlankQuestion(
    {
      hanzi: "这个大学生去商店买书。",
      pinyin: "Zhège dàxuéshēng qù shāngdiàn mǎi shū.",
      english: "This university student goes to the store to buy books.",
      words: [vocab[4], vocab[2], vocab[6]], // 大学 (should NOT match inside 大学生), 商店, 书
      wordsUsed: [],
    },
    {
      words: vocab,
      wordLevels: ["hsk-1", "hsk-2"],
      flashcardMap,
      now: NOW,
      rng: () => 0.99,
    },
  );
  assert.ok(qPriority);
  assert.deepEqual(qPriority.blanks, ["书"], "DUE_HARD 1-char word beats EASY 2-char word");
  assert.doesNotMatch(qPriority.prompt, /____\s*生/, "never bisects 大学生");

  // 2. Direct-neighbor exclusion: when "商店" is blanked, neither "商" nor "店" appears as a distractor
  const qStore = buildAISentenceBlankQuestion(
    {
      hanzi: "我今天去商店。",
      pinyin: "Wǒ jīntiān qù shāngdiàn.",
      english: "I go to the store today.",
      words: [vocab[2]],
      wordsUsed: ["商店"],
    },
    {
      words: vocab,
      wordLevels: ["hsk-1", "hsk-2"],
      rng: () => 0.5,
    },
  );
  assert.ok(qStore);
  assert.deepEqual(qStore.blanks, ["商店"]);
  const optionTexts = qStore.blankOptions[0].map((o) => o.text);
  assert.ok(!optionTexts.includes("商"), "direct neighbor 商 excluded");
  assert.ok(!optionTexts.includes("店"), "direct neighbor 店 excluded");

  // 3. Unaligned pinyin hides pinyinHint ("") instead of leaking unmasked pinyin
  const qBadPinyin = buildAISentenceBlankQuestion(
    {
      hanzi: "我今天去商店。",
      pinyin: "invalid pinyin string",
      english: "I go to the store today.",
      words: [vocab[2]],
      wordsUsed: ["商店"],
    },
    {
      words: vocab,
      wordLevels: ["hsk-1", "hsk-2"],
      rng: () => 0.5,
    },
  );
  assert.ok(qBadPinyin);
  assert.equal(qBadPinyin.pinyinHint, "");
});
