import test from "node:test";
import assert from "node:assert/strict";
import {
  LEARNED_IN_UNSHOWN_CHANCE,
  UNSHOWN_CHANCE,
  WRONG_IN_SHOWN_CHANCE,
  WRONG_REQUEUE_GAPS,
  computeWrongGap,
  createCycleState,
  findNextFreeSlot,
  isWordDueInQueue,
  isWordQueuedForFuture,
  pairKey,
  recordWordOutcomeInCycle,
  recordWordShownInCycle,
  scheduleWordInQueue,
  selectSessionCandidates,
} from "../assets/js/quiz-queue.mjs";
import { makeQuizEngine, makeSentenceQuiz } from "../assets/js/quiz.mjs";

test("wrong-answer gap cycles 3 -> 4 -> 5 -> 3 -> 4 -> 5 ...", () => {
  assert.deepEqual(WRONG_REQUEUE_GAPS, [3, 4, 5]);
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6].map((n) => computeWrongGap(n)),
    [3, 4, 5, 3, 4, 5],
  );

  const spacing = new Map();
  const s1 = scheduleWordInQueue(spacing, 0, false, 0);
  assert.equal(s1.gap, 3);
  assert.equal(s1.nextAllowedAt, 4);

  const s2 = scheduleWordInQueue(spacing, 0, false, 4);
  assert.equal(s2.gap, 4);
  assert.equal(s2.nextAllowedAt, 9);

  const s3 = scheduleWordInQueue(spacing, 0, false, 9);
  assert.equal(s3.gap, 5);
  assert.equal(s3.nextAllowedAt, 15);

  const s4 = scheduleWordInQueue(spacing, 0, false, 15);
  assert.equal(s4.gap, 3);
  assert.equal(s4.nextAllowedAt, 19);

  // Answering right resets missStreak back to 0
  const sRight = scheduleWordInQueue(spacing, 0, true, 19);
  assert.equal(sRight.missStreak, 0);
  assert.equal(sRight.streak, 1);
  assert.equal(sRight.gap, 5);
});

test("findNextFreeSlot resolves slot collisions with unique queue numbers", () => {
  const spacing = new Map();
  const a = scheduleWordInQueue(spacing, 1, true, 0); // desired 6 -> 6
  const b = scheduleWordInQueue(spacing, 2, false, 2); // desired 6 -> bumped to 7
  const c = scheduleWordInQueue(spacing, 3, true, 0); // desired 6 -> bumped to 8
  assert.equal(a.nextAllowedAt, 6);
  assert.equal(b.nextAllowedAt, 7);
  assert.equal(c.nextAllowedAt, 8);
  assert.equal(
    new Set([a.nextAllowedAt, b.nextAllowedAt, c.nextAllowedAt]).size,
    3,
  );
});

test("prevents two words from repeating the same consecutive order after requeue", () => {
  const cycleState = createCycleState();
  // Earlier in session, word 1 was immediately followed by word 2 (pair 1->2).
  recordWordShownInCycle(cycleState, 1);
  recordWordShownInCycle(cycleState, 2);
  assert.ok(cycleState.seenPairs.has(pairKey(1, 2)));

  // Schedule word 1 at slot 6.
  const spacing = new Map([[1, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 6 }]]);
  // Trying to place word 2 at slot 7 would recreate 1->2; scheduler bumps it past 7.
  const slotFor2 = findNextFreeSlot(spacing, 7, 2, {
    seenPairs: cycleState.seenPairs,
  });
  assert.notEqual(slotFor2, 7, "must not place word 2 immediately after word 1 when 1->2 was already seen");
  assert.equal(slotFor2, 8);

  // At selection time, after showing word 1, word 2 is deprioritized behind word 3.
  const picked = selectSessionCandidates([2, 3], {
    previous: 1,
    wordSpacing: new Map(),
    questionIndex: 10,
    cycleState,
    orderFn: (arr) => arr.slice(),
  });
  assert.equal(picked[0], 3, "selection avoids repeating seen pair 1->2 when another word is available");
});

test("strictly blocks queued words until queueNumber matches, and catches up if overdue", () => {
  const pool = [0, 1, 2, 3, 4, 5, 6];
  const spacing = new Map([[0, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 6 }]]);

  for (let q = 1; q <= 5; q++) {
    assert.equal(isWordQueuedForFuture(spacing, 0, q), true);
    const cands = selectSessionCandidates(pool, {
      wordSpacing: spacing,
      questionIndex: q,
    });
    assert.ok(!cands.includes(0), `word 0 must be hidden at Q${q}`);
  }

  // Exact turn match: word 0 is prioritized first at Q6
  assert.equal(isWordDueInQueue(spacing, 0, 6), true);
  const atQ6 = selectSessionCandidates(pool, {
    wordSpacing: spacing,
    questionIndex: 6,
  });
  assert.equal(atQ6[0], 0, "word 0 appears on its exact queue turn Q6");

  // Overdue catch-up: if skipped at Q6 due to filter/mode switch, still prioritized at Q9
  const atQ9 = selectSessionCandidates(pool, {
    wordSpacing: spacing,
    questionIndex: 9,
  });
  assert.equal(atQ9[0], 0, "overdue word catches up when questionIndex >= nextAllowedAt");
});

test("differing cycle order across consecutive passes with no immediate repeat", () => {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  const cycleState = createCycleState();
  const orderFn = (arr) => arr.slice(); // deterministic base order to verify rotation kicks in

  const pass1 = [];
  let prev = -1;
  for (let q = 0; q < pool.length; q++) {
    const cands = selectSessionCandidates(pool, {
      previous: prev,
      recentIds: pass1.slice().reverse(),
      questionIndex: q,
      cycleState,
      orderFn,
    });
    const pick = cands[0];
    pass1.push(pick);
    recordWordShownInCycle(cycleState, pick);
    prev = pick;
  }
  assert.equal(new Set(pass1).size, pool.length, "pass 1 visits every word once");

  const pass2 = [];
  for (let q = pool.length; q < pool.length * 2; q++) {
    const cands = selectSessionCandidates(pool, {
      previous: prev,
      recentIds: [...pass2, ...pass1].reverse(),
      questionIndex: q,
      cycleState,
      orderFn,
    });
    const pick = cands[0];
    pass2.push(pick);
    recordWordShownInCycle(cycleState, pick);
    prev = pick;
  }
  assert.equal(new Set(pass2).size, pool.length, "pass 2 visits every word once");
  assert.notEqual(pass2[0], pass1.at(-1), "pass 2 never starts with the last word of pass 1");
  assert.notDeepEqual(pass2, pass1, "pass 2 order differs from pass 1");
});

test("tiny-pool fallback picks earliest-scheduled non-previous word without stalling", () => {
  const pool = [0, 1, 2, 3];
  const spacing = new Map([
    [0, { streak: 2, missStreak: 0, gap: 10, nextAllowedAt: 20 }],
    [1, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 7 }],
    [2, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 9 }],
    [3, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 7 }],
  ]);
  const cands = selectSessionCandidates(pool, {
    previous: 1,
    wordSpacing: spacing,
    questionIndex: 3,
  });
  assert.deepEqual(cands, [3]);
});

test("makeQuizEngine and makeSentenceQuiz honor queue gating (including secondary blanks)", () => {
  const words = [
    ["猫", "māo", "noun", "cat", "hsk-1"],
    ["狗", "gǒu", "noun", "dog", "hsk-1"],
    ["鱼", "yú", "noun", "fish", "hsk-1"],
    ["鸟", "niǎo", "noun", "bird", "hsk-1"],
    ["水", "shuǐ", "noun", "water", "hsk-1"],
    ["茶", "chá", "noun", "tea", "hsk-1"],
  ];
  const neighbors = words.map(() => new Set());
  const engine = makeQuizEngine(words, neighbors);
  const spacing = new Map([
    [0, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 8 }],
  ]);
  const q = engine.question("translation", [0, 1, 2, 3, 4, 5], -1, {
    wordSpacing: spacing,
    questionIndex: 2,
    rng: () => 0.5,
  });
  assert.notEqual(q.id, 0, "queued word 0 must not be picked at Q2");

  // Local sentence quiz: word 1 (狗) is queued for future, so it must NOT appear even as Blank 2.
  const sentenceData = {
    sentences: [
      ["猫喜欢狗。", "Māo xǐhuan gǒu.", "The cat likes the dog."],
      ["鱼喝水。", "Yú hē shuǐ.", "The fish drinks water."],
      ["鸟喝茶。", "Niǎo hē chá.", "The bird drinks tea."],
    ],
    byWord: { 猫: [0], 狗: [0], 鱼: [1], 水: [1], 鸟: [2], 茶: [2] },
  };
  const sEngine = makeSentenceQuiz(words, neighbors, sentenceData);
  const sSpacing = new Map([
    [1, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 10 }],
  ]);
  const sq = sEngine.question([0, 1, 2, 3, 4, 5], -1, {
    wordSpacing: sSpacing,
    questionIndex: 2,
    rng: () => 0.1, // always attempts 2-blank
  });
  if (sq) {
    assert.ok(
      !sq.entries.some((e) => e[0] === "狗"),
      "queued word 狗 must not appear as primary or secondary blank before Q10",
    );
  }
});

test("70/30 probabilistic selector splits unshown (97% learned / 3% new) and shown (80% wrong / 20% correct gap-matched)", () => {
  assert.equal(UNSHOWN_CHANCE, 0.7);
  assert.equal(LEARNED_IN_UNSHOWN_CHANCE, 0.97);
  assert.equal(WRONG_IN_SHOWN_CHANCE, 0.8);

  const cycleState = createCycleState();
  // Pool: 0=unshown learned, 1=unshown new, 2=shown wrong (due), 3=shown correct (due), 4=shown correct (future-blocked)
  const learnedSet = new Set([0, 2, 3, 4]);
  const isLearnedFn = (id) => learnedSet.has(id);
  for (const id of [2, 3, 4]) {
    recordWordShownInCycle(cycleState, id);
  }
  recordWordOutcomeInCycle(cycleState, 2, false);
  recordWordOutcomeInCycle(cycleState, 3, true);
  recordWordOutcomeInCycle(cycleState, 4, true);

  const spacing = new Map([
    [2, { streak: 0, missStreak: 1, gap: 3, nextAllowedAt: 5 }],
    [3, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 6 }],
    [4, { streak: 1, missStreak: 0, gap: 5, nextAllowedAt: 20 }], // still blocked at Q10
  ]);

  const makeSeqRng = (...vals) => {
    let i = 0;
    return () => vals[i++ % vals.length];
  };

  // 70% unshown -> 95% learned (0)
  assert.equal(
    selectSessionCandidates([0, 1, 2, 3, 4], {
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      isLearnedFn,
      rng: makeSeqRng(0.2, 0.2, 0.5),
    })[0],
    0,
  );
  // 70% unshown -> 5% new (1)
  assert.equal(
    selectSessionCandidates([0, 1, 2, 3, 4], {
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      isLearnedFn,
      rng: makeSeqRng(0.2, 0.99, 0.5),
    })[0],
    1,
  );
  // 30% shown -> 80% wrong (2)
  assert.equal(
    selectSessionCandidates([0, 1, 2, 3, 4], {
      wordSpacing: spacing,
      questionIndex: 10,
      cycleState,
      isLearnedFn,
      rng: makeSeqRng(0.85, 0.3, 0.5),
    })[0],
    2,
  );
  // 30% shown -> 20% correct gap-matched (3, NEVER future-blocked 4)
  const correctPicked = selectSessionCandidates([0, 1, 2, 3, 4], {
    wordSpacing: spacing,
    questionIndex: 10,
    cycleState,
    isLearnedFn,
    rng: makeSeqRng(0.85, 0.95, 0.5),
  });
  assert.equal(correctPicked[0], 3);
  assert.ok(!correctPicked.includes(4), "future-blocked word 4 must never appear at Q10");
});
