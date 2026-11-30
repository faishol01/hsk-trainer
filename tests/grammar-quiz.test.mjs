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
