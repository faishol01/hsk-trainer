import test from "node:test";
import assert from "node:assert/strict";
import {
  PRIORITY_TIER,
  classifyWordPriority,
  classifyGrammarPriority,
  orderByPriority,
} from "../assets/js/quiz-priority.mjs";
import { flashcardKey } from "../assets/js/flashcard-model.mjs";
import { makeQuizEngine } from "../assets/js/quiz.mjs";
import { makeGrammarQuizEngine, grammarKey } from "../assets/js/grammar-quiz.mjs";
import { pickSessionSpecs } from "../assets/js/translation-quiz.mjs";

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

test("classifyWordPriority classifies due/hard, new, and remembered/easy accurately", () => {
  const wDue = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const wHard = ["工作", "gōngzuò", "v", "to work", "hsk-1"];
  const wNew = ["苹果", "píngguǒ", "n", "apple", "hsk-1"];
  const wEasy = ["朋友", "péngyou", "n", "friend", "hsk-1"];

  const flashcardMap = new Map([
    [flashcardKey(wDue), { key: flashcardKey(wDue), reviews: 2, dueAt: NOW - 1000, easeFactor: 2.5, lastResult: "remembered" }],
    [flashcardKey(wHard), { key: flashcardKey(wHard), reviews: 3, dueAt: NOW + 5 * DAY, easeFactor: 1.8, lastResult: "remembered" }],
    [flashcardKey(wEasy), { key: flashcardKey(wEasy), reviews: 4, dueAt: NOW + 10 * DAY, easeFactor: 2.6, lastResult: "remembered" }],
  ]);
  const wordProgressMap = new Map();

  assert.equal(classifyWordPriority(wDue, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyWordPriority(wHard, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyWordPriority(wNew, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.NEW);
  assert.equal(classifyWordPriority(wEasy, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.EASY);
});

test("classifyGrammarPriority classifies due/hard, new, and remembered/easy accurately", () => {
  const gDue = { id: 1, code: "G1", structure: "很 + Adj", level: 1 };
  const gHard = { id: 2, code: "G2", structure: "不 + V", level: 1 };
  const gNew = { id: 3, code: "G3", structure: "了", level: 1 };
  const gEasy = { id: 4, code: "G4", structure: "吗", level: 1 };

  const grammarProgressMap = new Map([
    [grammarKey(gDue), { key: grammarKey(gDue), correct: 2, incorrect: 0, lastResult: "correct", dueAt: NOW - 1000 }],
    [grammarKey(gHard), { key: grammarKey(gHard), correct: 1, incorrect: 2, lastResult: "incorrect", dueAt: NOW + DAY }],
    [grammarKey(gEasy), { key: grammarKey(gEasy), correct: 5, incorrect: 0, lastResult: "correct", dueAt: NOW + 6 * DAY }],
  ]);

  assert.equal(classifyGrammarPriority(gDue, { grammarProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyGrammarPriority(gHard, { grammarProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyGrammarPriority(gNew, { grammarProgressMap, now: NOW }), PRIORITY_TIER.NEW);
  assert.equal(classifyGrammarPriority(gEasy, { grammarProgressMap, now: NOW }), PRIORITY_TIER.EASY);
});

test("orderByPriority strictly orders due/hard -> new -> remembered/easy", () => {
  const items = [
    { id: "easy1", tier: PRIORITY_TIER.EASY },
    { id: "new1", tier: PRIORITY_TIER.NEW },
    { id: "due1", tier: PRIORITY_TIER.DUE_HARD },
    { id: "easy2", tier: PRIORITY_TIER.EASY },
    { id: "due2", tier: PRIORITY_TIER.DUE_HARD },
    { id: "new2", tier: PRIORITY_TIER.NEW },
  ];
  const ordered = orderByPriority(items, (x) => x.tier, () => 0.5);
  assert.deepEqual(
    ordered.map((x) => x.tier),
    [0, 0, 1, 1, 2, 2],
  );
});

test("makeQuizEngine, makeGrammarQuizEngine, and pickSessionSpecs follow due/hard -> new -> easy priority", () => {
  const words = [
    ["学习", "xuéxí", "v", "to study", "hsk-1"],
    ["工作", "gōngzuò", "v", "to work", "hsk-1"],
    ["苹果", "píngguǒ", "n", "apple", "hsk-1"],
    ["朋友", "péngyou", "n", "friend", "hsk-1"],
  ];
  const neighborSets = words.map(() => new Set());
  const engine = makeQuizEngine(words, neighborSets);

  // Mark 0 & 1 easy, 2 new, 3 due/hard
  const flashcardMap = new Map([
    [flashcardKey(words[0]), { key: flashcardKey(words[0]), reviews: 3, dueAt: NOW + 5 * DAY, easeFactor: 2.5, lastResult: "remembered" }],
    [flashcardKey(words[1]), { key: flashcardKey(words[1]), reviews: 3, dueAt: NOW + 5 * DAY, easeFactor: 2.5, lastResult: "remembered" }],
    [flashcardKey(words[3]), { key: flashcardKey(words[3]), reviews: 1, dueAt: NOW - 1000, easeFactor: 2.0, lastResult: "again" }],
  ]);

  // First pick must be due/hard (id 3)
  const q1 = engine.question("translation", [0, 1, 2, 3], -1, { flashcardMap, now: NOW });
  assert.equal(q1.id, 3, "due/hard word is picked first");

  // Excluding id 3, next pick must be new (id 2) before easy (0, 1)
  const q2 = engine.question("translation", [0, 1, 2, 3], 3, { flashcardMap, now: NOW });
  assert.equal(q2.id, 2, "new word is picked before remembered/easy words");

  // Grammar engine & pickSessionSpecs
  const grammarEntries = [
    { id: 1, code: "G1", level: 1, structure: "很 + Adj", meaning: "very", example: "他很高。" },
    { id: 2, code: "G2", level: 1, structure: "不 + V", meaning: "not", example: "我不去。" },
    { id: 3, code: "G3", level: 1, structure: "在 + Place", meaning: "at", example: "我在家。" },
    { id: 4, code: "G4", level: 1, structure: "想 + V", meaning: "want to", example: "我想去。" },
  ];
  const grammarProgressMap = new Map([
    [grammarKey(grammarEntries[0]), { key: grammarKey(grammarEntries[0]), correct: 5, incorrect: 0, lastResult: "correct", dueAt: NOW + 5 * DAY }],
    [grammarKey(grammarEntries[1]), { key: grammarKey(grammarEntries[1]), correct: 5, incorrect: 0, lastResult: "correct", dueAt: NOW + 5 * DAY }],
    [grammarKey(grammarEntries[3]), { key: grammarKey(grammarEntries[3]), correct: 0, incorrect: 2, lastResult: "incorrect", dueAt: NOW - 1000 }],
  ]);

  const gEngine = makeGrammarQuizEngine(grammarEntries);
  const gq1 = gEngine.question("grammar-pattern", [1], { progressMap: grammarProgressMap, now: NOW });
  assert.equal(gq1.id, 4, "due/hard grammar is picked first");
  const gq2 = gEngine.question("grammar-pattern", [1], { previousId: 4, progressMap: grammarProgressMap, now: NOW });
  assert.equal(gq2.id, 3, "new grammar is picked before remembered/easy grammar");

  const specs = pickSessionSpecs({
    grammarEntries,
    grammarLevels: ["1"],
    words,
    wordLevels: ["hsk-1"],
    count: 2,
    flashcardMap,
    grammarProgressMap,
    now: NOW,
  });
  assert.equal(specs[0].grammar.id, 4, "AI session picks due/hard grammar first");
  assert.equal(specs[1].grammar.id, 3, "AI session picks new grammar second");
  assert.equal(specs[0].words[0][0], "朋友", "AI session prioritizes due/hard word first");
  assert.equal(specs[0].words[1][0], "苹果", "AI session prioritizes new word second");
});
