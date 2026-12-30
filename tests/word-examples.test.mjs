import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { data as vocabulary } from "../data/vocabulary.mjs";
import { flashcardKey } from "../assets/js/flashcard-model.mjs";
import {
  expandWordMatchVariants,
  highlightWordInSentence,
  lookupWordExamples,
  maskWordInSentence,
  renderWordExamplesReview,
} from "../assets/js/word-examples-ui.mjs";
import { initFlashcards } from "../assets/js/flashcards.mjs";
import { initQuiz } from "../assets/js/quiz.mjs";
import { buildWordRelationships } from "../assets/js/relationships.mjs";

test("word-example-sentences.json has 2 clean diverse sentences matching target word for all 995 HSK 1-3 words", () => {
  const payload = JSON.parse(
    readFileSync(new URL("../data/word-example-sentences.json", import.meta.url), "utf8"),
  );
  assert.equal(payload.version, 1);
  assert.equal(payload.per_word, 2);

  const byKey = payload.by_key;
  const hsk13Keys = vocabulary
    .filter((d) => d[4] === "hsk-1" || d[4] === "hsk-2" || d[4] === "hsk-3")
    .map((d) => flashcardKey(d));

  assert.equal(Object.keys(byKey).length, hsk13Keys.length);

  for (const key of hsk13Keys) {
    const rows = byKey[key];
    assert.ok(Array.isArray(rows) && rows.length === 2, `Expected 2 examples for ${key}`);
    assert.notEqual(rows[0][0], rows[1][0], `Duplicate sentences for ${key}`);
    const [word] = JSON.parse(key);
    const variants = expandWordMatchVariants(word);
    for (const [hanzi, pinyin, english] of rows) {
      assert.ok(hanzi && pinyin && english, `Missing field in ${key}`);
      assert.ok(
        variants.some((v) => hanzi.includes(v)),
        `Sentence "${hanzi}" does not contain any variant of "${word}" (${variants.join(", ")})`,
      );
    }
  }
});

test("highlightWordInSentence marks standard, repeated, and parenthetical optional word forms safely", () => {
  assert.equal(
    highlightWordInSentence("我每天学习中文。", "学习"),
    '我每天<mark class="example-target-highlight">学习</mark>中文。',
  );
  assert.equal(
    highlightWordInSentence("他看一看，我也看一看。", "看"),
    '他<mark class="example-target-highlight">看</mark>一<mark class="example-target-highlight">看</mark>，我也<mark class="example-target-highlight">看</mark>一<mark class="example-target-highlight">看</mark>。',
  );
  assert.equal(
    highlightWordInSentence("有时候我去公园，有时在家。", "有时（候）"),
    '<mark class="example-target-highlight">有时候</mark>我去公园，<mark class="example-target-highlight">有时</mark>在家。',
  );
  assert.equal(
    highlightWordInSentence("<b>学习</b>", "学习"),
    '&lt;b&gt;<mark class="example-target-highlight">学习</mark>&lt;/b&gt;',
  );
  assert.deepEqual(expandWordMatchVariants("有（一）点儿"), ["有一点儿", "有点儿"]);
  assert.deepEqual(expandWordMatchVariants("没（有）"), ["没有", "没"]);

  // Uses segmented_words boundaries to avoid highlighting inside compound words
  assert.equal(
    highlightWordInSentence("他昨天晚上回家很晚。", "晚", "他 昨天 晚上 回 家 很 晚"),
    '他昨天晚上回家很<mark class="example-target-highlight">晚</mark>。',
  );
  // Supports multi-token exact match when segmenter splits a target word
  assert.equal(
    highlightWordInSentence("谢谢！不客气。", "不客气", "谢谢 不 客气"),
    '谢谢！<mark class="example-target-highlight">不客气</mark>。',
  );
});

test("maskWordInSentence removes target word using exact/segmented boundaries", () => {
  assert.equal(
    maskWordInSentence("我每天学习中文。", "学习"),
    "我每天____中文。",
  );
  assert.equal(
    maskWordInSentence("我每天学习中文。", "学习", "", " ____ "),
    "我每天 ____ 中文。",
  );
  assert.equal(
    maskWordInSentence("他看一看，我也看一看。", "看"),
    "他____一____，我也____一____。",
  );
  assert.equal(
    maskWordInSentence("有时候我去公园，有时在家。", "有时（候）"),
    "____我去公园，____在家。",
  );
  assert.equal(
    maskWordInSentence("他昨天晚上回家很晚。", "晚", "他 昨天 晚上 回 家 很 晚"),
    "他昨天晚上回家很____。",
  );
  assert.equal(
    maskWordInSentence("谢谢！不客气。", "不客气", "谢谢 不 客气"),
    "谢谢！____。",
  );
  assert.equal(maskWordInSentence("今天天气很好。", "学习"), "");
  assert.equal(maskWordInSentence("", "学习"), "");
});

test("renderWordExamplesReview renders highlighted sentences and hides when word has no examples", () => {
  class MockContainer extends EventTarget {
    constructor() {
      super();
      this.hidden = true;
      this.innerHTML = "";
    }
  }
  const container = new MockContainer();
  const entry = ["学习", "xuéxí", "verb", "to study", "hsk-1"];
  const byKey = {
    [flashcardKey(entry)]: [
      ["我在学校学习中文。", "Wǒ zài xuéxiào xuéxí Zhōngwén.", "I study Chinese at school.", "statement"],
      ["你喜欢学习吗？", "Nǐ xǐhuan xuéxí ma?", "Do you like studying?", "question"],
    ],
  };

  assert.equal(lookupWordExamples(byKey, entry).length, 2);
  const rendered = renderWordExamplesReview(container, {
    wordExamplesByKey: byKey,
    entries: [entry],
    onPlayAudio: () => {},
  });
  assert.equal(rendered, true);
  assert.equal(container.hidden, false);
  assert.match(container.innerHTML, /Example sentences \(2\)/);
  assert.match(container.innerHTML, /<mark class="example-target-highlight">学习<\/mark>/);
  assert.match(container.innerHTML, /statement/);
  assert.match(container.innerHTML, /question/);

  const missingEntry = ["罕见", "hǎnjiàn", "adj", "rare", "hsk-6"];
  const hiddenResult = renderWordExamplesReview(container, {
    wordExamplesByKey: byKey,
    entries: [missingEntry],
  });
  assert.equal(hiddenResult, false);
  assert.equal(container.hidden, true);
  assert.equal(container.innerHTML, "");
});

test("Flashcards and Quiz display highlighted example sentences during word review", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="flashcard-examples"/);

  const { IDBFactory } = await import("fake-indexeddb");
  class MockEl extends EventTarget {
    constructor(value = "") {
      super();
      this.hidden = true;
      this.disabled = false;
      this.value = value;
      this.textContent = "";
      this.innerHTML = "";
      this.dataset = {};
      this.style = {};
      this.childrenBySel = new Map();
      const classes = new Set();
      this.classList = {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        toggle: (c, force) =>
          force === undefined
            ? classes.has(c)
              ? classes.delete(c)
              : classes.add(c)
            : force
              ? classes.add(c)
              : classes.delete(c),
        contains: (c) => classes.has(c),
      };
    }
    focus() {}
    setAttribute() {}
    removeAttribute() {}
    querySelector(sel) {
      if (!this.childrenBySel.has(sel)) {
        this.childrenBySel.set(sel, new MockEl());
      }
      return this.childrenBySel.get(sel);
    }
    querySelectorAll() {
      return [];
    }
  }

  const keys = ["window", "document"];
  const saved = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, new MockEl());
    return els.get(id);
  };
  const vocabSubset = [
    ["学习", "xuéxí", "verb", "to study", "hsk-1"],
    ["医院", "yīyuàn", "noun", "hospital", "hsk-1"],
    ["学校", "xuéxiào", "noun", "school", "hsk-1"],
    ["朋友", "péngyou", "noun", "friend", "hsk-1"],
  ];
  const mockExamples = Object.fromEntries(
    vocabSubset.map((entry) => [
      flashcardKey(entry),
      [
        [`我喜欢${entry[0]}。`, "p1", `Sentence 1 for ${entry[3]}.`, "statement"],
        [`你看到${entry[0]}了吗？`, "p2", `Sentence 2 for ${entry[3]}.`, "question"],
      ],
    ]),
  );
  const levelInputs = [new MockEl("hsk-1")];
  levelInputs[0].checked = true;

  const doc = new EventTarget();
  doc.body = new MockEl();
  doc.getElementById = getEl;
  doc.querySelector = (sel) => {
    if (sel.startsWith("#")) return getEl(sel.slice(1));
    if (sel === ".flashcard-level") return levelInputs[0];
    return null;
  };
  doc.querySelectorAll = (sel) => {
    if (sel === ".flashcard-level" || sel === ".flashcard-level:checked") return levelInputs;
    if (sel === ".quiz-level" || sel === ".quiz-level:checked") return levelInputs;
    return [];
  };
  const win = new EventTarget();
  win.indexedDB = new IDBFactory();

  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });

  try {
    // 1. Flashcards: hidden before reveal, highlighted 2 sentences shown on reveal
    getEl("flashcard-scope").value = "all";
    getEl("flashcard-limit").value = "20";
    const fc = initFlashcards(vocabSubset, Promise.resolve(null), {
      bindLaunch: false,
      loadWordExamples: async () => mockExamples,
    });
    await fc.open();
    getEl("flashcard-start").dispatchEvent(new Event("click"));
    assert.equal(getEl("flashcard-examples").hidden, true);

    getEl("flashcard-reveal").dispatchEvent(new Event("click"));
    const fcDeadline = Date.now() + 2000;
    while (getEl("flashcard-examples").hidden && Date.now() < fcDeadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(getEl("flashcard-examples").hidden, false);
    assert.match(getEl("flashcard-examples").innerHTML, /Example sentences \(2\)/);
    assert.match(getEl("flashcard-examples").innerHTML, /class="example-target-highlight"/);

    // 2. Quiz: hidden container before answer, highlighted 2 sentences shown after answering
    getEl("quiz-mode").value = "translation";
    const rel = buildWordRelationships(vocabSubset);
    initQuiz({
      data: vocabSubset,
      neighborSets: rel.neighborSets,
      localSentenceData: { byWord: {}, sentences: null },
      cloudReady: Promise.resolve(null),
      loadWordExamples: async () => mockExamples,
      bindLaunch: false,
    });
    getEl("quiz-start").dispatchEvent(new Event("click"));
    const startDeadline = Date.now() + 2000;
    while (getEl("quiz-test").hidden && Date.now() < startDeadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.match(getEl("quiz-body").innerHTML, /id="quiz-word-examples"[^>]*hidden/);

    const quizBody = getEl("quiz-body");
    const optBtn = new MockEl();
    optBtn.dataset = { option: "0" };
    optBtn.closest = (sel) => (sel === "[data-option]" ? optBtn : null);
    const clickEvt = new Event("click");
    Object.defineProperty(clickEvt, "target", { value: optBtn });
    quizBody.dispatchEvent(clickEvt);

    const quizExEl = quizBody.querySelector("#quiz-word-examples");
    const exDeadline = Date.now() + 2000;
    while (quizExEl.hidden && Date.now() < exDeadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(quizExEl.hidden, false);
    assert.match(quizExEl.innerHTML, /Example sentences \(2\)/);
    assert.match(quizExEl.innerHTML, /class="example-target-highlight"/);
  } finally {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test("Word Explorer filters words and shows highlighted examples, corpus examples, and word connections without a graph", async () => {
  const { filterExplorerWords, initWordExplorer } = await import(
    "../assets/js/word-explorer.mjs"
  );
  const { buildExplorerConnectionIndex } = await import(
    "../assets/js/relationships.mjs"
  );

  const vocabSubset = [
    ["学", "xué", "verb", "to study", "hsk-1"],
    ["学习", "xuéxí", "verb", "to learn", "hsk-1"],
    ["苹果", "píngguǒ", "noun", "apple", "hsk-2"],
  ];
  assert.deepEqual(
    filterExplorerWords(vocabSubset, { query: "learn" }).map((r) => r.id),
    [1],
  );
  assert.deepEqual(
    filterExplorerWords(vocabSubset, { level: "hsk-2" }).map((r) => r.id),
    [2],
  );

  class MockEl extends EventTarget {
    constructor(value = "") {
      super();
      this.hidden = true;
      this.disabled = false;
      this.value = value;
      this.textContent = "";
      this.innerHTML = "";
      this.dataset = {};
      const classes = new Set();
      this.classList = {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      };
    }
    focus() {}
    setAttribute() {}
    querySelectorAll() {
      return [];
    }
  }

  const keys = ["document"];
  const saved = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const els = new Map();
  const getEl = (id) => {
    if (!els.has(id)) els.set(id, new MockEl());
    return els.get(id);
  };
  getEl("explorer-level").value = "all";
  getEl("explorer-sort").value = "level";
  const doc = new EventTarget();
  doc.getElementById = getEl;
  Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });

  try {
    const idx = buildExplorerConnectionIndex(vocabSubset);
    const mockExamples = {
      [flashcardKey(vocabSubset[1])]: [
        ["我每天学习中文。", "Wǒ měitiān xuéxí Zhōngwén.", "I study Chinese every day.", "statement"],
        ["你喜欢学习吗？", "Nǐ xǐhuan xuéxí ma?", "Do you like studying?", "question"],
      ],
    };
    const explorer = initWordExplorer({
      entries: vocabSubset,
      loadExplorerConnections: async () => idx,
      loadWordExamples: async () => mockExamples,
      getSentenceCorpus: async () => ({
        byWord: { 学习: [1] },
        sentences: { 1: ["他在学校学习。", "Tā zài xuéxiào xuéxí.", "He studies at school."] },
      }),
    });
    await explorer.activate(1);
    assert.equal(getEl("explorer-word").textContent, "学习");
    assert.equal(getEl("explorer-detail").hidden, false);
    assert.equal(getEl("explorer-examples").hidden, false);
    assert.match(getEl("explorer-examples").innerHTML, /<mark class="example-target-highlight">学习<\/mark>/);
    assert.equal(getEl("explorer-connections").hidden, false);
    assert.match(getEl("explorer-connections").innerHTML, /conn-review-details" open/);
    assert.match(getEl("explorer-connections").innerHTML, /View word →/);

    getEl("explorer-load-more-examples").dispatchEvent(new Event("click"));
    const deadline = Date.now() + 2000;
    while (getEl("explorer-corpus-examples").hidden && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(getEl("explorer-corpus-examples").hidden, false);
    assert.match(getEl("explorer-corpus-examples").innerHTML, /<mark class="example-target-highlight">学习<\/mark>/);
  } finally {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});
