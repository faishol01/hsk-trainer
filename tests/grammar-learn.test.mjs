import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { orderGrammarCandidates, NEW_WORD_CHANCE } from "../assets/js/quiz-priority.mjs";
import { grammarKey } from "../assets/js/grammar-quiz.mjs";
import {
  GRAMMAR_ACCEPTABLE_SCORE,
  GRAMMAR_LEARN_SENTENCE_COUNT,
  pickGrammarForLearning,
  sampleAllowedWords,
  buildGrammarLearnGenerationPrompt,
  buildGrammarLearnGradingPrompt,
  generateGrammarLearnSession,
  gradeGrammarLearnAnswers,
} from "../assets/js/grammar-learn.mjs";
import {
  createCycleState,
  recordWordOutcomeInCycle,
  recordWordShownInCycle,
} from "../assets/js/quiz-queue.mjs";

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

const sampleGrammar = [
  { id: 1, level: 2, code: "2.01", lesson: "词类", structure: "因为……所以……", meaning: "复句 · 因果复句", example: "因为下雨，所以我没去。" },
  { id: 2, level: 2, code: "2.02", lesson: "词类", structure: "虽然……但是……", meaning: "复句 · 转折复句", example: "虽然很累，但是他很高兴。" },
  { id: 3, level: 2, code: "2.03", lesson: "词类", structure: "比", meaning: "介词 · 比较", example: "他比我高。" },
  { id: 4, level: 2, code: "2.04", lesson: "词类", structure: "越来越", meaning: "固定格式", example: "天气越来越冷。" },
  { id: 5, level: 4, code: "4.01", lesson: "复句", structure: "不但……而且……", meaning: "复句 · 递进复句", example: "他不但聪明，而且努力。" },
];

const sampleWords = [
  ["我", "wǒ", "pronoun", "I", "hsk-1"],
  ["吃", "chī", "verb", "to eat", "hsk-1"],
  ["天气", "tiānqì", "noun", "weather", "hsk-2"],
  ["因为", "yīnwèi", "conjunction", "because", "hsk-2"],
  ["经验", "jīngyàn", "noun", "experience", "hsk-3"],
  ["经济发展", "jīngjì fāzhǎn", "noun", "economic development", "hsk-5"],
];

test("orderGrammarCandidates mirrors vocab priority: due -> learned weakest-first -> 3% new chance", () => {
  assert.equal(NEW_WORD_CHANCE, 0.03);
  const gDue = sampleGrammar[0];
  const gWeak = sampleGrammar[1];
  const gStrong = sampleGrammar[2];
  const gNew = sampleGrammar[3];

  const progress = new Map([
    [grammarKey(gDue), { key: grammarKey(gDue), correct: 2, incorrect: 0, lastResult: "correct", dueAt: NOW - 1000 }],
    [grammarKey(gWeak), { key: grammarKey(gWeak), correct: 3, incorrect: 1, lastResult: "correct", dueAt: NOW + 4 * DAY }],
    [grammarKey(gStrong), { key: grammarKey(gStrong), correct: 8, incorrect: 0, lastResult: "correct", dueAt: NOW + 9 * DAY }],
  ]);

  const pool = [gStrong, gNew, gWeak, gDue];
  assert.deepEqual(
    orderGrammarCandidates(pool, { grammarProgressMap: progress, now: NOW, rng: () => 0.5 }).map((g) => g.code),
    ["2.01", "2.02", "2.03", "2.04"],
  );
  assert.deepEqual(
    orderGrammarCandidates(pool, { grammarProgressMap: progress, now: NOW, rng: () => 0.01 }).map((g) => g.code),
    ["2.04", "2.01", "2.02", "2.03"],
  );
});

test("pickGrammarForLearning filters by HSK level and respects excludeKey", () => {
  const picked = pickGrammarForLearning(sampleGrammar, 4, { rng: () => 0.5 });
  assert.equal(picked.level, 4);
  assert.equal(picked.code, "4.01");

  const progress = new Map([
    [grammarKey(sampleGrammar[0]), { key: grammarKey(sampleGrammar[0]), correct: 1, incorrect: 2, lastResult: "incorrect", dueAt: NOW - 1000 }],
    [grammarKey(sampleGrammar[1]), { key: grammarKey(sampleGrammar[1]), correct: 1, incorrect: 0, lastResult: "correct", dueAt: NOW - 500 }],
  ]);
  const skipped = pickGrammarForLearning(sampleGrammar, 2, {
    grammarProgressMap: progress,
    excludeKey: grammarKey(sampleGrammar[0]),
    now: NOW,
    rng: () => 0.5,
  });
  assert.equal(skipped.code, "2.02");
});

test("sampleAllowedWords and generation prompt strictly lock vocabulary to HSK level or lower", () => {
  const allowed = sampleAllowedWords(sampleWords, 2, { rng: () => 0.5 });
  assert.ok(allowed.includes("我"));
  assert.ok(allowed.includes("天气"));
  assert.ok(!allowed.includes("经验"), "HSK 3 word must not appear in HSK 2 sample");
  assert.ok(!allowed.includes("经济发展"), "HSK 5 word must not appear in HSK 2 sample");

  const prompt = buildGrammarLearnGenerationPrompt({
    grammar: sampleGrammar[0],
    level: 2,
    allowedWords: allowed,
  });
  assert.match(prompt, /exactly 5/i);
  assert.match(prompt, /因为……所以……/);
  assert.match(prompt, /HIGH VARIETY/i);
  assert.match(prompt, /Do NOT clone their sentence template/i);
  assert.match(prompt, /HSK 2 or lower/i);
  assert.match(prompt, /Do NOT use any HSK 3\+ vocabulary/i);
});

test("generateGrammarLearnSession and gradeGrammarLearnAnswers normalize AI output cleanly", async () => {
  const session = await generateGrammarLearnSession({
    level: 2,
    grammarEntries: sampleGrammar,
    words: sampleWords,
    rng: () => 0.5,
    requestJson: async () => ({
      items: Array.from({ length: GRAMMAR_LEARN_SENTENCE_COUNT }, (_, i) => ({
        english: `Sentence ${i + 1}`,
        hanzi: `因为冷，所以我回家了${i + 1}。`,
        pinyin: "Yīnwèi lěng, suǒyǐ wǒ huí jiā le.",
        grammarNote: "Uses 因为……所以…… to show cause and effect.",
        wordsUsed: ["因为", "所以"],
      })),
    }),
  });
  assert.equal(session.level, 2);
  assert.equal(session.items.length, 5);
  assert.equal(session.isFallback, false);

  const gradingPrompt = buildGrammarLearnGradingPrompt({
    grammar: session.grammar,
    level: 2,
    items: session.items,
    answers: ["因为天气冷，所以我穿外套。", "", "太冷了", "因为冷，所以我回家了。", "因为冷，我回家了。"],
  });
  assert.match(gradingPrompt, /usedTargetGrammar/);
  assert.match(gradingPrompt, /因为……所以……/);

  const grades = await gradeGrammarLearnAnswers({
    grammar: session.grammar,
    level: 2,
    items: session.items,
    answers: ["a", "", "c", "d", "e"],
    requestJson: async () => ({
      grades: [
        { score: 95, verdict: "correct", usedTargetGrammar: true, feedback: "Great!", correction: "", correctionPinyin: "" },
        { score: -5, usedTargetGrammar: false, feedback: "Blank.", correction: "因为冷，所以我回家了。", correctionPinyin: "yīnwèi lěng" },
        { score: 65, verdict: "partial", usedTargetGrammar: false, feedback: "Missing target pattern.", correction: "因为冷，所以我回家了。", correctionPinyin: "" },
        { score: 120, usedTargetGrammar: true, feedback: "Perfect.", correction: "", correctionPinyin: "" },
        { score: 75, verdict: "partial", usedTargetGrammar: true, feedback: "Natural.", correction: "", correctionPinyin: "" },
      ],
    }),
  });
  assert.equal(grades.length, 5);
  assert.equal(grades[0].verdict, "correct");
  assert.equal(grades[1].score, 0);
  assert.equal(grades[1].verdict, "incorrect");
  assert.equal(grades[2].usedTargetGrammar, false);
  assert.equal(grades[3].score, 100);
  assert.equal(grades[3].verdict, "correct");
});

test("index.html wires Learn Grammar (AI) tab inside Quiz feature cleanly without inline styles or handlers", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /name="quiz-type" value="grammar-learn"/);
  assert.match(html, /id="quiz-grammar-learn-settings"/);
  assert.match(html, /name="grammar-learn-level"/);
  assert.match(html, /id="quiz-grammar-learn"/);
  assert.match(html, /id="grammar-learn-body"/);
  assert.doesNotMatch(html, /id="grammar-learn-panel"/);
  assert.doesNotMatch(html, /<style\b|\sstyle=|\sonclick=/i);
});

test("grammar learn uses acceptable score 70 and 70/30 probabilistic queue (97% learned / 3% new, 80% wrong / 20% correct)", () => {
  assert.equal(GRAMMAR_ACCEPTABLE_SCORE, 70);
  const prompt = buildGrammarLearnGradingPrompt({
    grammar: sampleGrammar[0],
    level: 2,
    items: [{ english: "Because it rained, I stayed home.", hanzi: "因为下雨，所以我在家。" }],
    answers: ["因为下雨，我在家。"],
  });
  assert.match(prompt, />= 70/);

  const progress = new Map([
    [grammarKey(sampleGrammar[0]), { key: grammarKey(sampleGrammar[0]), correct: 2, incorrect: 0 }],
    [grammarKey(sampleGrammar[1]), { key: grammarKey(sampleGrammar[1]), correct: 1, incorrect: 1 }],
    [grammarKey(sampleGrammar[2]), { key: grammarKey(sampleGrammar[2]), correct: 1, incorrect: 0 }],
  ]);
  const cycleState = createCycleState();
  recordWordShownInCycle(cycleState, sampleGrammar[1].id);
  recordWordOutcomeInCycle(cycleState, sampleGrammar[1].id, false);
  recordWordShownInCycle(cycleState, sampleGrammar[2].id);
  recordWordOutcomeInCycle(cycleState, sampleGrammar[2].id, true);
  const spacing = new Map([
    [sampleGrammar[1].id, { streak: 0, missStreak: 1, gap: 3, nextAllowedAt: 5 }],
    [sampleGrammar[2].id, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 6 }],
  ]);
  const makeSeqRng = (...vals) => {
    let i = 0;
    return () => vals[i++ % vals.length];
  };

  // Unshown learned (97% inside 70%)
  assert.equal(
    pickGrammarForLearning(sampleGrammar, 2, {
      grammarProgressMap: progress,
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      rng: makeSeqRng(0.2, 0.2, 0.5),
    }).id,
    sampleGrammar[0].id,
  );
  // Unshown new (3% inside 70%)
  assert.equal(
    pickGrammarForLearning(sampleGrammar, 2, {
      grammarProgressMap: progress,
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      rng: makeSeqRng(0.2, 0.99, 0.5),
    }).id,
    sampleGrammar[3].id,
  );
  // Shown wrong (80% inside 30%)
  assert.equal(
    pickGrammarForLearning(sampleGrammar, 2, {
      grammarProgressMap: progress,
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      rng: makeSeqRng(0.85, 0.2, 0.5),
    }).id,
    sampleGrammar[1].id,
  );
  // Shown correct gap-matched (20% inside 30%)
  assert.equal(
    pickGrammarForLearning(sampleGrammar, 2, {
      grammarProgressMap: progress,
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      rng: makeSeqRng(0.85, 0.95, 0.5),
    }).id,
    sampleGrammar[2].id,
  );
});

test("generateGrammarLearnSession uses targetGrammar directly when pinned from Grammar Explore", async () => {
  const pinned = sampleGrammar[2];
  let capturedPrompt = "";
  const session = await generateGrammarLearnSession({
    level: 1, // deliberately different from pinned.level (2)
    grammarEntries: sampleGrammar,
    targetGrammar: pinned,
    words: [["因为", "yīnwèi", "conj", "because", "hsk-2"]],
    requestJson: async ({ prompt }) => {
      capturedPrompt = prompt;
      return {
        items: [
          {
            english: "Example prompt",
            hanzi: "例句",
            pinyin: "lìjù",
            grammarNote: "Uses pinned pattern.",
          },
        ],
      };
    },
  });
  assert.equal(session.grammar, pinned);
  assert.equal(session.level, pinned.level);
  assert.match(capturedPrompt, new RegExp(pinned.structure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
