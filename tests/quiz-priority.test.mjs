import test from "node:test";
import assert from "node:assert/strict";
import {
  PRIORITY_TIER,
  NEW_WORD_CHANCE,
  CORE_WORD_MODES,
  UNFAMILIAR_DISTRACTOR_CHANCE,
  classifyWordPriority,
  classifyGrammarPriority,
  computeModeProbabilities,
  computeWordModeScores,
  isLearnedWord,
  isUnfamiliarWord,
  orderByPriority,
  orderVocabCandidates,
  pickModeByWordAccuracy,
} from "../assets/js/quiz-priority.mjs";
import { flashcardKey } from "../assets/js/flashcard-model.mjs";
import {
  BASE_CORRECT_GAP,
  RECENT_COOLDOWN_WINDOW,
  computeCorrectGap,
  filterWithCooldown,
  formatWordScoreSummary,
  makeQuizEngine,
  shouldRecordQuizEntry,
  updateWordSpacing,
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

test("orderVocabCandidates prioritizes due -> learned (sorted by quiz/flashcard result) with 3% new-word chance", () => {
  assert.equal(NEW_WORD_CHANCE, 0.03);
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

test("new words answered incorrectly stay in NEW tier and are excluded from learned pool", () => {
  const wWrongOnly = ["飞机", "fēijī", "n", "airplane", "hsk-2"];
  const wPollutedFc = ["火车", "huǒchē", "n", "train", "hsk-2"];
  const wLearnedThenWrong = ["地铁", "dìtiě", "n", "subway", "hsk-2"];
  const wNew = ["苹果", "píngguǒ", "n", "apple", "hsk-1"];

  const flashcardMap = new Map([
    [
      flashcardKey(wPollutedFc),
      { key: flashcardKey(wPollutedFc), reviews: 1, remembered: 0, again: 1, dueAt: NOW - 1000, lastResult: "again" },
    ],
    [
      flashcardKey(wLearnedThenWrong),
      { key: flashcardKey(wLearnedThenWrong), reviews: 2, remembered: 1, again: 1, dueAt: NOW + 300_000, lastResult: "again" },
    ],
  ]);
  const wordProgressMap = new Map([
    [
      flashcardKey(wWrongOnly),
      { key: flashcardKey(wWrongOnly), correct: 0, incorrect: 2, lastResult: "incorrect" },
    ],
    [
      flashcardKey(wPollutedFc),
      { key: flashcardKey(wPollutedFc), correct: 0, incorrect: 1, lastResult: "incorrect" },
    ],
    [
      flashcardKey(wLearnedThenWrong),
      { key: flashcardKey(wLearnedThenWrong), correct: 1, incorrect: 1, lastResult: "incorrect" },
    ],
  ]);

  assert.equal(isLearnedWord(wWrongOnly, { flashcardMap, wordProgressMap }), false);
  assert.equal(isLearnedWord(wPollutedFc, { flashcardMap, wordProgressMap }), false);
  assert.equal(isLearnedWord(wLearnedThenWrong, { flashcardMap, wordProgressMap }), true);
  assert.equal(isLearnedWord(wNew, { flashcardMap, wordProgressMap }), false);

  assert.equal(classifyWordPriority(wWrongOnly, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.NEW);
  assert.equal(classifyWordPriority(wPollutedFc, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.NEW);
  assert.equal(classifyWordPriority(wLearnedThenWrong, { flashcardMap, wordProgressMap, now: NOW }), PRIORITY_TIER.DUE_HARD);

  assert.equal(shouldRecordQuizEntry(wNew, false, { flashcardMap, wordProgressMap }), false);
  assert.equal(shouldRecordQuizEntry(wNew, true, { flashcardMap, wordProgressMap }), true);
  assert.equal(shouldRecordQuizEntry(wWrongOnly, false, { flashcardMap, wordProgressMap }), false);
  assert.equal(shouldRecordQuizEntry(wLearnedThenWrong, false, { flashcardMap, wordProgressMap }), true);

  const ordered = orderVocabCandidates([wWrongOnly, wPollutedFc, wLearnedThenWrong], (w) => w, {
    flashcardMap,
    wordProgressMap,
    now: NOW,
    rng: () => 0.5, // skip 5% new roll
  });
  assert.equal(ordered[0][0], "地铁", "only actually-learned missed word is in due/hard front bucket");
});

test("separate character, translation, and pinyin scores drive equal-weighted overall word score", () => {
  assert.deepEqual(CORE_WORD_MODES, ["character", "translation", "pinyin"]);

  const wpSkewed = {
    word: "学习",
    correct: 10,
    incorrect: 2,
    byMode: {
      translation: { correct: 10, incorrect: 0 }, // 100%
      character: { correct: 0, incorrect: 2 },   // 0%
    },
  };
  const scores = computeWordModeScores(wpSkewed);
  assert.equal(scores.translation.score, 100);
  assert.equal(scores.character.score, 0);
  assert.equal(scores.pinyin.score, null);
  assert.equal(scores.practicedCoreModes, 2);
  assert.equal(scores.overallScore, 50, "equal weight across practiced core modes (100+0)/2 = 50, not 10/12 = 83.3");

  // Priority classification sees overallScore 50% < 70% even though raw accuracy is 83.3%
  const wSkewed = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const wpMap = new Map([[flashcardKey(wSkewed), { ...wpSkewed, lastResult: "correct" }]]);
  assert.equal(classifyWordPriority(wSkewed, { wordProgressMap: wpMap, now: NOW }), PRIORITY_TIER.DUE_HARD);

  // All 3 core modes
  const wpAll3 = {
    word: "朋友",
    correct: 7,
    incorrect: 2,
    byMode: {
      translation: { correct: 3, incorrect: 0 }, // 100%
      character: { correct: 1, incorrect: 1 },   // 50%
      pinyin: { correct: 3, incorrect: 1 },      // 75%
    },
  };
  const all3Scores = computeWordModeScores(wpAll3);
  assert.equal(all3Scores.practicedCoreModes, 3);
  assert.equal(all3Scores.overallScore, 75);
  assert.match(formatWordScoreSummary(wpAll3), /朋友: Overall 75% \(EN→汉 50% · 汉→EN 100% · Pīnyīn 75%\)/);

  // Non-core mode fallback & empty
  assert.equal(
    computeWordModeScores({ correct: 2, incorrect: 2, byMode: { sentence: { correct: 2, incorrect: 2 } } }).overallScore,
    50,
  );
  assert.equal(computeWordModeScores(null).overallScore, null);
});

test("correct answers increase the reappearance gap (5 -> 10 -> 15) and wrong answers reset it", () => {
  assert.equal(BASE_CORRECT_GAP, 5);
  assert.equal(computeCorrectGap(0), 0);
  assert.equal(computeCorrectGap(1), 5);
  assert.equal(computeCorrectGap(2), 10);
  assert.equal(computeCorrectGap(3), 15);

  const spacing = new Map();
  // Q0: word 0 answered correctly -> gap 5 -> eligible at Q6 (5 intervening questions: Q1..Q5)
  const s1 = updateWordSpacing(spacing, 0, true, 0);
  assert.equal(s1.streak, 1);
  assert.equal(s1.gap, 5);
  assert.equal(s1.nextAllowedAt, 6);

  const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  for (let qi = 1; qi <= 5; qi++) {
    const allowed = filterWithCooldown(pool, -1, [], RECENT_COOLDOWN_WINDOW, {
      wordSpacing: spacing,
      questionIndex: qi,
    });
    assert.ok(!allowed.includes(0), `word 0 must be blocked at Q${qi} (gap 5)`);
  }
  const allowedAt6 = filterWithCooldown(pool, -1, [], RECENT_COOLDOWN_WINDOW, {
    wordSpacing: spacing,
    questionIndex: 6,
  });
  assert.ok(allowedAt6.includes(0), "word 0 becomes eligible again at Q6 after 5 intervening questions");

  // Q6: word 0 answered correctly again -> gap 10 -> eligible at Q17 (10 intervening questions: Q7..Q16)
  const s2 = updateWordSpacing(spacing, 0, true, 6);
  assert.equal(s2.streak, 2);
  assert.equal(s2.gap, 10);
  assert.equal(s2.nextAllowedAt, 17);
  for (let qi = 7; qi <= 16; qi++) {
    const allowed = filterWithCooldown(pool, -1, [], RECENT_COOLDOWN_WINDOW, {
      wordSpacing: spacing,
      questionIndex: qi,
    });
    assert.ok(!allowed.includes(0), `word 0 must be blocked at Q${qi} (gap 10)`);
  }
  assert.ok(
    filterWithCooldown(pool, -1, [], RECENT_COOLDOWN_WINDOW, {
      wordSpacing: spacing,
      questionIndex: 17,
    }).includes(0),
    "word 0 becomes eligible again at Q17 after 10 intervening questions",
  );

  // Wrong answer resets streak and cycles requeue gap: 3 -> 4 -> 5 -> 3 -> 4 -> 5 ...
  const sReset = updateWordSpacing(spacing, 0, false, 17);
  assert.equal(sReset.streak, 0);
  assert.equal(sReset.missStreak, 1);
  assert.equal(sReset.gap, 3);
  assert.equal(sReset.nextAllowedAt, 21);

  // Small pool fallback when every word is on spacing cooldown picks earliest-expiring word
  const tinyPool = [0, 1, 2, 3];
  const tinySpacing = new Map([
    [0, { streak: 2, gap: 10, nextAllowedAt: 20 }],
    [1, { streak: 1, gap: 5, nextAllowedAt: 8 }],
    [2, { streak: 1, gap: 5, nextAllowedAt: 10 }],
    [3, { streak: 1, gap: 5, nextAllowedAt: 8 }],
  ]);
  const fallback = filterWithCooldown(tinyPool, 1, [], RECENT_COOLDOWN_WINDOW, {
    wordSpacing: tinySpacing,
    questionIndex: 3,
  });
  assert.deepEqual(fallback, [3], "picks earliest-expiring word while avoiding immediate repeat of previous");
});

test("classifyWordPriority and orderVocabCandidates use the specific test mode score instead of overall", () => {
  const wTrStrongCharWeak = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const wTrWeakCharStrong = ["工作", "gōngzuò", "v", "to work", "hsk-1"];
  const wordProgressMap = new Map([
    [
      flashcardKey(wTrStrongCharWeak),
      {
        key: flashcardKey(wTrStrongCharWeak),
        correct: 6,
        incorrect: 4,
        lastResult: "incorrect",
        byMode: {
          translation: { correct: 6, incorrect: 0, lastResult: "correct" }, // 100%
          character: { correct: 0, incorrect: 4, lastResult: "incorrect" }, // 0%
        },
      },
    ],
    [
      flashcardKey(wTrWeakCharStrong),
      {
        key: flashcardKey(wTrWeakCharStrong),
        correct: 6,
        incorrect: 4,
        lastResult: "correct",
        byMode: {
          translation: { correct: 0, incorrect: 4, lastResult: "incorrect" }, // 0%
          character: { correct: 6, incorrect: 0, lastResult: "correct" }, // 100%
        },
      },
    ],
  ]);

  // Translation mode: 工作 (0%) is DUE_HARD, 学习 (100%) is EASY
  assert.equal(
    classifyWordPriority(wTrStrongCharWeak, { wordProgressMap, mode: "translation", now: NOW }),
    PRIORITY_TIER.EASY,
  );
  assert.equal(
    classifyWordPriority(wTrWeakCharStrong, { wordProgressMap, mode: "translation", now: NOW }),
    PRIORITY_TIER.DUE_HARD,
  );
  assert.deepEqual(
    orderVocabCandidates([wTrStrongCharWeak, wTrWeakCharStrong], (w) => w, {
      wordProgressMap,
      mode: "translation",
      now: NOW,
      rng: () => 0.5,
    }).map((w) => w[0]),
    ["工作", "学习"],
  );

  // Character mode: 学习 (0%) is DUE_HARD, 工作 (100%) is EASY
  assert.equal(
    classifyWordPriority(wTrStrongCharWeak, { wordProgressMap, mode: "character", now: NOW }),
    PRIORITY_TIER.DUE_HARD,
  );
  assert.equal(
    classifyWordPriority(wTrWeakCharStrong, { wordProgressMap, mode: "character", now: NOW }),
    PRIORITY_TIER.EASY,
  );
  assert.deepEqual(
    orderVocabCandidates([wTrStrongCharWeak, wTrWeakCharStrong], (w) => w, {
      wordProgressMap,
      mode: "character",
      now: NOW,
      rng: () => 0.5,
    }).map((w) => w[0]),
    ["学习", "工作"],
  );
});

test("computeModeProbabilities and pickModeByWordAccuracy weight weaker and unpracticed modes higher", () => {
  const wp = {
    word: "学习",
    correct: 17,
    incorrect: 13,
    byMode: {
      translation: { correct: 9, incorrect: 1 }, // 90% -> weight 0.2
      character: { correct: 3, incorrect: 7 },   // 30% -> weight 0.8
      pinyin: { correct: 5, incorrect: 5 },      // 50% -> weight 0.6
    },
  };
  const modes = ["translation", "character", "pinyin"];
  const dist = computeModeProbabilities(wp, modes);
  assert.equal(dist.length, 3);
  assert.ok(Math.abs(dist.reduce((s, d) => s + d.probability, 0) - 1) < 1e-9);
  assert.ok(Math.abs(dist[0].probability - 0.125) < 1e-9);
  assert.ok(Math.abs(dist[1].probability - 0.5) < 1e-9);
  assert.ok(Math.abs(dist[2].probability - 0.375) < 1e-9);

  // Deterministic rolls map to the right cumulative buckets
  assert.equal(pickModeByWordAccuracy(wp, modes, { rng: () => 0.05 }), "translation");
  assert.equal(pickModeByWordAccuracy(wp, modes, { rng: () => 0.3 }), "character");
  assert.equal(pickModeByWordAccuracy(wp, modes, { rng: () => 0.9 }), "pinyin");

  // Single mode passes through directly
  assert.equal(pickModeByWordAccuracy(wp, ["pinyin"], { rng: () => 0.99 }), "pinyin");

  // Unpracticed mode gets weight 1.0 vs 100%-accurate mode floor 0.1
  const wpOneDone = {
    word: "朋友",
    correct: 5,
    incorrect: 0,
    byMode: {
      translation: { correct: 5, incorrect: 0 }, // 100% -> weight 0.1
    },
  };
  const unpracticedDist = computeModeProbabilities(wpOneDone, ["translation", "character"]);
  assert.ok(Math.abs(unpracticedDist[0].probability - 0.1 / 1.1) < 1e-9);
  assert.ok(Math.abs(unpracticedDist[1].probability - 1.0 / 1.1) < 1e-9);

  // makeQuizEngine respects preferredIds when multi-mode picks the word first
  const words = [
    ["苹果", "píngguǒ", "n", "apple", "hsk-1"],
    ["香蕉", "xiāngjiāo", "n", "banana", "hsk-1"],
    ["西瓜", "xīguā", "n", "watermelon", "hsk-1"],
    ["草莓", "cǎoméi", "n", "strawberry", "hsk-1"],
  ];
  const engine = makeQuizEngine(words, {});
  const q = engine.question("translation", [0, 1, 2, 3], -1, { preferredIds: [2] });
  assert.equal(q.id, 2);
  assert.equal(q.entry[0], "西瓜");
});

test("isUnfamiliarWord covers expanded signals and makeQuizEngine injects unfamiliar distractors at low probability", () => {
  const recent = new Date(NOW - 2 * DAY).toISOString();
  const stale = new Date(NOW - 20 * DAY).toISOString();
  const mastered = ["苹果", "píngguǒ", "n", "apple", "hsk-1"];
  const unlearned = ["香蕉", "xiāngjiāo", "n", "banana", "hsk-1"];
  const lowAcc = ["西瓜", "xīguā", "n", "watermelon", "hsk-1"];
  const modeMissing = ["草莓", "cǎoméi", "n", "strawberry", "hsk-1"];
  const lowEase = ["芒果", "mángguǒ", "n", "mango", "hsk-1"];
  const dueWord = ["葡萄", "pútao", "n", "grape", "hsk-1"];
  const lowExposure = ["梨子", "lízi", "n", "pear", "hsk-1"];
  const staleWord = ["桃子", "táozi", "n", "peach", "hsk-1"];
  const missedLast = ["橘子", "júzi", "n", "tangerine", "hsk-1"];

  const flashcardMap = new Map([
    [flashcardKey(mastered), { reviews: 4, remembered: 4, easeFactor: 2.5, dueAt: NOW + 10 * DAY, lastReviewedAt: NOW - 2 * DAY, lastResult: "good" }],
    [flashcardKey(lowEase), { reviews: 4, remembered: 3, easeFactor: 1.8, dueAt: NOW + 10 * DAY, lastReviewedAt: NOW - 2 * DAY, lastResult: "good" }],
    [flashcardKey(dueWord), { reviews: 4, remembered: 4, easeFactor: 2.5, dueAt: NOW - 1000, lastReviewedAt: NOW - 2 * DAY, lastResult: "good" }],
    [flashcardKey(staleWord), { reviews: 4, remembered: 4, easeFactor: 2.5, dueAt: NOW + 10 * DAY, lastReviewedAt: NOW - 20 * DAY, lastResult: "good" }],
  ]);
  const wordProgressMap = new Map([
    [flashcardKey(mastered), { correct: 5, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 5, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(lowAcc), { correct: 2, incorrect: 3, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 2, incorrect: 3, lastResult: "correct" } } }],
    [flashcardKey(modeMissing), { correct: 4, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { character: { correct: 4, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(lowEase), { correct: 4, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 4, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(dueWord), { correct: 4, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 4, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(lowExposure), { correct: 1, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 1, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(staleWord), { correct: 4, incorrect: 0, lastResult: "correct", lastAnswered: stale, byMode: { translation: { correct: 4, incorrect: 0, lastResult: "correct" } } }],
    [flashcardKey(missedLast), { correct: 9, incorrect: 1, lastResult: "incorrect", lastAnswered: recent, byMode: { translation: { correct: 9, incorrect: 1, lastResult: "incorrect" } } }],
  ]);

  const ctx = { flashcardMap, wordProgressMap, mode: "translation", now: NOW };
  assert.equal(isUnfamiliarWord(mastered, ctx), false);
  assert.equal(isUnfamiliarWord(unlearned, ctx), true);
  assert.equal(isUnfamiliarWord(lowAcc, ctx), true);
  assert.equal(isUnfamiliarWord(modeMissing, ctx), true);
  assert.equal(isUnfamiliarWord(lowEase, ctx), true);
  assert.equal(isUnfamiliarWord(dueWord, ctx), true);
  assert.equal(isUnfamiliarWord(lowExposure, ctx), true);
  assert.equal(isUnfamiliarWord(staleWord, ctx), true);
  assert.equal(isUnfamiliarWord(missedLast, ctx), true);

  // Verify low-probability distractor swap inside makeQuizEngine
  assert.equal(UNFAMILIAR_DISTRACTOR_CHANCE, 0.2);
  const words = [
    ["苹果", "píngguǒ", "n", "apple", "hsk-1"],
    ["香蕉", "xiāngjiāo", "n", "banana", "hsk-1"],
    ["西瓜", "xīguā", "n", "watermelon", "hsk-1"],
    ["草莓", "cǎoméi", "n", "strawberry", "hsk-1"],
    ["电视", "diànshì", "v", "television", "hsk-5"], // unfamiliar & lower similarity
  ];
  const fcAll = new Map();
  const wpAll = new Map();
  for (const w of words.slice(0, 4)) {
    fcAll.set(flashcardKey(w), { reviews: 5, remembered: 5, easeFactor: 2.6, dueAt: NOW + 30 * DAY, lastReviewedAt: NOW - DAY, lastResult: "good" });
    wpAll.set(flashcardKey(w), { correct: 5, incorrect: 0, lastResult: "correct", lastAnswered: recent, byMode: { translation: { correct: 5, incorrect: 0, lastResult: "correct" } } });
  }
  const engine = makeQuizEngine(words, {});
  const qAlways = engine.question("translation", [0, 1, 2, 3, 4], -1, {
    flashcardMap: fcAll,
    wordProgressMap: wpAll,
    preferredIds: [0],
    unfamiliarDistractorChance: 1,
    now: NOW,
    rng: () => 0.1,
  });
  assert.ok(qAlways.options.some((o) => o.id === 4), "chance=1 injects unfamiliar distractor");

  const qNever = engine.question("translation", [0, 1, 2, 3, 4], -1, {
    flashcardMap: fcAll,
    wordProgressMap: wpAll,
    preferredIds: [0],
    unfamiliarDistractorChance: 0,
    now: NOW,
    rng: () => 0.1,
  });
  assert.ok(!qNever.options.some((o) => o.id === 4), "chance=0 keeps top-3 similar mastered distractors");
});
