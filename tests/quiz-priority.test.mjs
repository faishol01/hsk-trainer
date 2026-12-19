import test from "node:test";
import assert from "node:assert/strict";
import {
  PRIORITY_TIER,
  NEW_WORD_CHANCE,
  classifyWordPriority,
  classifyGrammarPriority,
  orderByPriority,
  orderVocabCandidates,
} from "../assets/js/quiz-priority.mjs";
import { flashcardKey } from "../assets/js/flashcard-model.mjs";
import {
  RECENT_COOLDOWN_WINDOW,
  filterWithCooldown,
  makeQuizEngine,
} from "../assets/js/quiz.mjs";
import { makeGrammarQuizEngine, grammarKey } from "../assets/js/grammar-quiz.mjs";
import { pickSessionSpecs } from "../assets/js/translation-quiz.mjs";

const NOW = 1_700_000_000_000;
const DAY = 86_400_000;

test("classifyWordPriority classifies due/hard, new, and remembered/easy without trapping future-scheduled low-EF words", () => {
  const wDue = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const wLapsed = ["工作", "gōngzuò", "v", "to work", "hsk-1"];
  const wLowEfFuture = ["历史", "lìshǐ", "n", "history", "hsk-2"];
  const wLowAccFuture = ["地理", "dìlǐ", "n", "geography", "hsk-2"];
  const wLowAccUnscheduled = ["物理", "wùlǐ", "n", "physics", "hsk-2"];
  const wNew = ["苹果", "píngguǒ", "n", "apple", "hsk-1"];
  const wEasy = ["朋友", "péngyou", "n", "friend", "hsk-1"];

  const flashcardMap = new Map([
    [flashcardKey(wDue), { key: flashcardKey(wDue), reviews: 2, dueAt: NOW - 1000, easeFactor: 2.5, lastResult: "remembered" }],
    [flashcardKey(wLapsed), { key: flashcardKey(wLapsed), reviews: 3, dueAt: NOW + 5 * 60_000, easeFactor: 1.8, lastResult: "again" }],
    [flashcardKey(wLowEfFuture), { key: flashcardKey(wLowEfFuture), reviews: 4, dueAt: NOW + 5 * DAY, easeFactor: 1.8, lastResult: "remembered" }],
    [flashcardKey(wLowAccFuture), { key: flashcardKey(wLowAccFuture), reviews: 4, dueAt: NOW + 2 * DAY, easeFactor: 2.3, lastResult: "remembered" }],
    [flashcardKey(wEasy), { key: flashcardKey(wEasy), reviews: 4, dueAt: NOW + 10 * DAY, easeFactor: 2.6, lastResult: "remembered" }],
  ]);
  const wordProgressMap = new Map([
    [flashcardKey(wLowAccFuture), { key: flashcardKey(wLowAccFuture), correct: 2, incorrect: 4, lastResult: "correct" }],
    [flashcardKey(wLowAccUnscheduled), { key: flashcardKey(wLowAccUnscheduled), correct: 1, incorrect: 3, lastResult: "correct" }],
  ]);

  assert.equal(classifyWordPriority(wDue, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyWordPriority(wLapsed, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(classifyWordPriority(wLowAccUnscheduled, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);
  assert.equal(
    classifyWordPriority(wLowEfFuture, { flashcardMap, wordProgressMap, now: NOW }),
    PRIORITY_TIER.EASY,
    "low easeFactor does not trap a remembered future-scheduled word in DUE_HARD",
  );
  assert.equal(
    classifyWordPriority(wLowAccFuture, { flashcardMap, wordProgressMap, now: NOW }),
    PRIORITY_TIER.EASY,
    "low historical accuracy does not trap a correct future-scheduled word in DUE_HARD",
  );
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
  const q1 = engine.question("translation", [0, 1, 2, 3], -1, { flashcardMap, now: NOW, rng: () => 0.5 });
  assert.equal(q1.id, 3, "due/hard word is picked first");

  // Excluding id 3, with rng >= 0.05 next pick must be a learned word (0 or 1) before new (2)
  const q2 = engine.question("translation", [0, 1, 2, 3], 3, { flashcardMap, now: NOW, rng: () => 0.5 });
  assert.ok(q2.id === 0 || q2.id === 1, "learned word is picked before new word when 5% roll does not trigger");

  // With rng < 0.05, new word (id 2) is promoted to the front
  const qNew = engine.question("translation", [0, 1, 2, 3], -1, { flashcardMap, now: NOW, rng: () => 0.01 });
  assert.equal(qNew.id, 2, "new word is picked on the 5% chance roll");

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

test("filterWithCooldown excludes up to RECENT_COOLDOWN_WINDOW recent IDs and decays on small pools", () => {
  assert.ok(RECENT_COOLDOWN_WINDOW >= 5);
  const largePool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  const filteredLarge = filterWithCooldown(largePool, 0, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(filteredLarge, [6, 7, 8, 9]);

  // On a 4-word minimal pool, cooldown decays to 1 item so distractors/candidates aren't starved
  const tinyPool = [0, 1, 2, 3];
  const filteredTiny = filterWithCooldown(tinyPool, 2, [2, 1, 0]);
  assert.deepEqual(filteredTiny, [0, 1, 3]);
});

test("orderVocabCandidates prioritizes due -> learned (sorted by quiz/flashcard result) with 5% new-word chance", () => {
  assert.equal(NEW_WORD_CHANCE, 0.05);
  const wDue = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const wWeak = ["工作", "gōngzuò", "v", "to work", "hsk-1"];
  const wMid = ["历史", "lìshǐ", "n", "history", "hsk-2"];
  const wStrong = ["朋友", "péngyou", "n", "friend", "hsk-1"];
  const wNew = ["苹果", "píngguǒ", "n", "apple", "hsk-1"];

  const flashcardMap = new Map([
    [flashcardKey(wDue), { key: flashcardKey(wDue), reviews: 2, dueAt: NOW - 1000, easeFactor: 2.5, lastResult: "remembered" }],
    [flashcardKey(wWeak), { key: flashcardKey(wWeak), reviews: 4, dueAt: NOW + 4 * DAY, easeFactor: 1.9, lastResult: "hard" }],
    [flashcardKey(wMid), { key: flashcardKey(wMid), reviews: 4, dueAt: NOW + 5 * DAY, easeFactor: 2.3, lastResult: "remembered" }],
    [flashcardKey(wStrong), { key: flashcardKey(wStrong), reviews: 5, dueAt: NOW + 10 * DAY, easeFactor: 2.7, lastResult: "easy" }],
  ]);
  const wordProgressMap = new Map([
    [flashcardKey(wWeak), { key: flashcardKey(wWeak), correct: 2, incorrect: 3, lastResult: "correct" }],
    [flashcardKey(wMid), { key: flashcardKey(wMid), correct: 3, incorrect: 1, lastResult: "correct" }],
    [flashcardKey(wStrong), { key: flashcardKey(wStrong), correct: 5, incorrect: 0, lastResult: "correct" }],
  ]);

  const pool = [wStrong, wNew, wMid, wDue, wWeak];
  // Normal roll (rng >= 0.05): due -> weak -> mid -> strong -> new
  const orderedNormal = orderVocabCandidates(pool, (w) => w, {
    flashcardMap,
    wordProgressMap,
    now: NOW,
    rng: () => 0.5,
  });
  assert.deepEqual(
    orderedNormal.map((w) => w[0]),
    ["学习", "工作", "历史", "朋友", "苹果"],
  );

  // 5% roll (rng < 0.05): new -> due -> weak -> mid -> strong
  const orderedNew = orderVocabCandidates(pool, (w) => w, {
    flashcardMap,
    wordProgressMap,
    now: NOW,
    rng: () => 0.02,
  });
  assert.deepEqual(
    orderedNew.map((w) => w[0]),
    ["苹果", "学习", "工作", "历史", "朋友"],
  );
});
