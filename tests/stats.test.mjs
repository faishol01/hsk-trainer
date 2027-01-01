import test from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  GRAMMAR_MODES,
  buildGrammarStats,
  buildWordStats,
  filterGrammarStats,
  filterWordStats,
  summarizeGrammarStats,
  summarizeStats,
} from "../assets/js/stats-model.mjs";
import { readGrammarProgress, readProgressSnapshot } from "../assets/js/progress.mjs";
import { flashcardKey } from "../assets/js/flashcard-model.mjs";
import { readGuest } from "../assets/js/cloud-sync.mjs";

globalThis.IDBKeyRange = IDBKeyRange;
const entries = [
  ["行", "xíng", "verb", "to walk", "hsk-1"],
  ["行", "háng", "noun", "row", "hsk-2"],
  ["学", "xué", "verb", "to study", "hsk-1"],
];
const snapshot = {
  quiz: [
    {
      key: flashcardKey(entries[0]),
      correct: 1,
      incorrect: 0,
      lastResult: "correct",
      lastAnswered: "2026-11-13T00:00:00Z",
      byMode: { translation: { correct: 1, incorrect: 0 } },
    },
    {
      key: flashcardKey(entries[1]),
      correct: 1,
      incorrect: 8,
      lastResult: "incorrect",
      byMode: { pinyin: { correct: 1, incorrect: 8 } },
    },
  ],
  flashcards: [
    {
      key: flashcardKey(entries[1]),
      remembered: 2,
      again: 1,
      reviews: 3,
      streak: 1,
      intervalDays: 1,
      dueAt: 1000,
      lastReviewedAt: 500,
      lastResult: "remembered",
    },
  ],
};

test("stats show every word and keep different readings separate", () => {
  const rows = buildWordStats(entries, snapshot, 2000);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].quiz.accuracy, 100);
  assert.equal(rows[0].flashcards.reviews, 0);
  assert.equal(rows[1].quiz.total, 9);
  assert.equal(rows[1].flashcards.reviews, 3);
  assert.equal(rows[1].due, true);
  assert.equal(rows[2].practiced, false);
  assert.equal(rows[2].quiz.accuracy, null);
  assert.equal(rows[2].flashcards.dueAt, null);
});

test("summary uses total answers for accuracy instead of averaging percentages", () => {
  const result = summarizeStats(buildWordStats(entries, snapshot, 2000));
  assert.equal(result.accuracy, 20);
  assert.equal(result.answers, 10);
  assert.equal(result.practiced, 2);
  assert.equal(result.reviews, 3);
  assert.equal(result.due, 1);
  assert.equal(summarizeStats([]).accuracy, null);
});

test("quiz modes report their own counts without leaking totals between modes", () => {
  const row = buildWordStats(entries, snapshot, 2000)[1];
  assert.equal(row.quiz.modes.length, 8);
  assert.equal(row.quiz.modes.find((mode) => mode.mode === "pinyin").total, 9);
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "translation").total,
    0,
  );
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "sentence").accuracy,
    null,
  );
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "zh-any").accuracy,
    null,
  );
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "en-zh").accuracy,
    null,
  );
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "speak-translate").accuracy,
    null,
  );
  assert.equal(
    row.quiz.modes.find((mode) => mode.mode === "speak-hanzi").accuracy,
    null,
  );
});

test("search, level, progress filters and sorts operate on a copy of the rows", () => {
  const rows = buildWordStats(entries, snapshot, 2000);
  assert.deepEqual(
    filterWordStats(rows, { query: "xing" }).map((row) => row.id),
    [0],
  );
  assert.deepEqual(
    filterWordStats(rows, { query: "to study" }).map((row) => row.id),
    [2],
  );
  assert.deepEqual(
    filterWordStats(rows, { level: "hsk-2" }).map((row) => row.id),
    [1],
  );
  assert.deepEqual(
    filterWordStats(rows, { status: "new" }).map((row) => row.id),
    [2],
  );
  assert.deepEqual(
    filterWordStats(rows, { status: "due" }).map((row) => row.id),
    [1],
  );
  assert.equal(filterWordStats(rows, { status: "practiced" }).length, 2);
  assert.deepEqual(
    filterWordStats(rows, { sort: "accuracy" }).map((row) => row.id),
    [1, 0, 2],
  );
  assert.equal(filterWordStats(rows, { sort: "due" })[0].id, 1);
  assert.deepEqual(
    rows.map((row) => row.id),
    [0, 1, 2],
  );
});

test("malformed counts and dates are not displayed as valid progress", () => {
  const rows = buildWordStats(
    entries,
    {
      quiz: [
        {
          key: flashcardKey(entries[0]),
          correct: -1,
          incorrect: "5",
          lastAnswered: "invalid",
        },
      ],
      flashcards: [
        {
          key: flashcardKey(entries[0]),
          reviews: NaN,
          remembered: -3,
          again: 0,
          dueAt: 9e18,
        },
      ],
    },
    2000,
  );
  assert.equal(rows[0].quiz.total, 0);
  assert.equal(rows[0].quiz.lastAnswered, null);
  assert.equal(rows[0].flashcards.dueAt, null);
  assert.equal(rows[0].due, false);
});

test("due filtering includes the exact due time but excludes unreviewed cards", () => {
  assert.equal(buildWordStats(entries, snapshot, 999)[1].due, false);
  assert.equal(buildWordStats(entries, snapshot, 1000)[1].due, true);
  assert.equal(
    buildWordStats(entries, { quiz: [], flashcards: [] }, 100000)[0].due,
    false,
  );
});

test("unknown historical words are excluded from current-vocabulary summary totals", () => {
  const rows = buildWordStats(entries, {
    quiz: [{ key: "unknown", correct: 100, incorrect: 20 }],
    flashcards: [],
  });
  assert.equal(summarizeStats(rows).answers, 0);
});

async function seed(api, name, store, records) {
  const db = await new Promise((resolve, reject) => {
    const request = api.open(name, 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(store, { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite");
    for (const record of records) tx.objectStore(store).put(record);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

test("local stats read both original stores without changing saved progress", async () => {
  const api = new IDBFactory();
  await seed(api, "hsk-word-quiz", "wordProgress", snapshot.quiz);
  await seed(api, "hsk-word-flashcards", "cardProgress", snapshot.flashcards);
  const result = await readProgressSnapshot(api, Promise.resolve(null));
  assert.equal(result.account, null);
  const byKey = (records) => new Map(records.map((record) => [record.key, record]));
  assert.deepEqual(byKey(result.quiz), byKey(snapshot.quiz));
  assert.deepEqual(result.flashcards, snapshot.flashcards);
  assert.deepEqual(
    byKey(await readGuest(api, "hsk-word-quiz", "wordProgress")),
    byKey(snapshot.quiz),
  );
});

test("viewing new-browser stats does not create empty legacy databases", async () => {
  const api = new IDBFactory();
  assert.deepEqual(await readProgressSnapshot(api), {
    account: null,
    quiz: [],
    flashcards: [],
  });
  assert.deepEqual(await api.databases(), []);
});

test("signed-in stats use only the account cache, without reading or mixing local history", async () => {
  const accountSnapshot = {
    account: { uid: "alice", email: "alice@example.com" },
    quiz: [],
    flashcards: [],
  };
  let calls = 0;
  const cloud = {
    signedIn: () => true,
    stats: async () => {
      calls++;
      return accountSnapshot;
    },
  };
  const api = {
    open() {
      throw new Error("Local-only history must not be read");
    },
  };
  assert.equal(
    await readProgressSnapshot(api, Promise.resolve(cloud)),
    accountSnapshot,
  );
  assert.equal(calls, 1);
});

test("signing in during a local read rejects the stale source instead of displaying it", async () => {
  const api = new IDBFactory();
  let signedIn = false;
  const result = readProgressSnapshot(
    api,
    Promise.resolve({ signedIn: () => signedIn }),
  );
  queueMicrotask(() => {
    signedIn = true;
  });
  await assert.rejects(result, /Account changed/);
});

test("storage failures remain errors rather than being reported as zero practice", async () => {
  const api = {
    open() {
      throw new Error("Storage denied");
    },
  };
  await assert.rejects(readProgressSnapshot(api), /Storage denied/);
});

test("word stats compute separated EN->Hanzi, Hanzi->EN, and Pinyin scores with equal-weighted overallScore", () => {
  const rows = buildWordStats(
    entries,
    {
      quiz: [
        {
          key: flashcardKey(entries[0]),
          correct: 10,
          incorrect: 2,
          byMode: {
            translation: { correct: 10, incorrect: 0 },
            character: { correct: 0, incorrect: 2 },
          },
        },
      ],
      flashcards: [],
    },
    2000,
  );
  assert.equal(rows[0].quiz.coreScores.translation.score, 100);
  assert.equal(rows[0].quiz.coreScores.character.score, 0);
  assert.equal(rows[0].quiz.coreScores.pinyin.score, null);
  assert.equal(rows[0].quiz.coreScores.practicedCoreModes, 2);
  assert.equal(rows[0].quiz.overallScore, 50);
  assert.equal(rows[0].quiz.modes.find((m) => m.mode === "character").label, "English → Hanzi");
  assert.equal(rows[0].quiz.modes.find((m) => m.mode === "translation").label, "Hanzi → English");
  assert.equal(rows[0].quiz.modes.find((m) => m.mode === "pinyin").label, "Pinyin");
});

test("grammar stats aggregate accuracy, per-mode results, due state, filters, and missing DB safely", async () => {
  const grammarEntries = [
    { id: 1, level: 1, code: "1.01", lesson: "前缀", structure: "小—、第—", meaning: "Prefixes" },
    { id: 2, level: 2, code: "2.70", lesson: "因果复句", structure: "因为……，所以……", meaning: "Because... therefore..." },
    { id: 3, level: 3, code: "3.86", lesson: "并列复句", structure: "一边……，一边……", meaning: "At the same time" },
  ];
  const records = [
    {
      key: "2.70|因为……，所以……",
      correct: 3,
      incorrect: 1,
      streak: 2,
      dueAt: 1000,
      lastAnswered: "2026-11-13T00:00:00Z",
      lastResult: "correct",
      byMode: {
        "grammar-blank": { correct: 2, incorrect: 0 },
        "ai-learn": { correct: 1, incorrect: 1 },
      },
    },
    {
      key: "3.86|一边……，一边……",
      correct: 0,
      incorrect: 2,
      streak: 0,
      dueAt: 5000,
      lastResult: "incorrect",
      byMode: {
        "grammar-pattern": { correct: 0, incorrect: 2 },
      },
    },
  ];
  const rows = buildGrammarStats(grammarEntries, records, 2000);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].practiced, false);
  assert.equal(rows[1].accuracy, 75);
  assert.equal(rows[1].due, true);
  assert.equal(rows[1].modes.length, GRAMMAR_MODES.length);
  assert.equal(rows[1].modes.find((m) => m.mode === "grammar-blank").accuracy, 100);
  assert.equal(rows[1].modes.find((m) => m.mode === "ai-learn").accuracy, 50);
  assert.equal(rows[2].due, false);

  const summary = summarizeGrammarStats(rows);
  assert.deepEqual(summary, {
    patterns: 3,
    practiced: 2,
    correct: 3,
    answers: 6,
    due: 1,
    accuracy: 50,
  });

  assert.deepEqual(filterGrammarStats(rows, { status: "new" }).map((r) => r.id), [1]);
  assert.deepEqual(filterGrammarStats(rows, { status: "due" }).map((r) => r.id), [2]);
  assert.deepEqual(filterGrammarStats(rows, { level: "3" }).map((r) => r.id), [3]);
  assert.deepEqual(filterGrammarStats(rows, { sort: "accuracy" }).map((r) => r.id), [3, 2, 1]);
  assert.deepEqual(filterGrammarStats(rows, { query: "2.70" }).map((r) => r.id), [2]);

  const missingDb = new IDBFactory();
  assert.deepEqual(await readGrammarProgress(missingDb), []);
});
