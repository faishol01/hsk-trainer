import test from "node:test";
import assert from "node:assert/strict";
import { data as vocabulary } from "../data/vocabulary.mjs";
import {
  buildAllowedVocabularyList,
  expandOptionalWordForms,
  parseMaxHskLevel,
} from "../assets/js/hsk-lexicon.mjs";
import { buildGenerationPrompt } from "../assets/js/translation-quiz.mjs";
import { buildGrammarLearnGenerationPrompt, sampleAllowedWords } from "../assets/js/grammar-learn.mjs";
import {
  buildComprehensionPrompt,
  pickRandomComprehensionConfig,
} from "../assets/js/comprehension-quiz.mjs";
import { buildStoryPrompt } from "../assets/js/story-ai.mjs";

test("expandOptionalWordForms and buildAllowedVocabularyList match generate_hsk_sentences.py cumulative rules", () => {
  assert.deepEqual(expandOptionalWordForms("没（有）").sort(), ["没", "没有"]);
  assert.deepEqual(expandOptionalWordForms("有（一）点儿").sort(), ["有一点儿", "有点儿"]);
  assert.deepEqual(expandOptionalWordForms("还1"), ["还"]);

  assert.equal(parseMaxHskLevel(["hsk-1", "hsk-3"]), 3);
  assert.equal(parseMaxHskLevel("HSK 2"), 2);

  const hsk1 = buildAllowedVocabularyList(vocabulary, 1);
  const hsk2 = buildAllowedVocabularyList(vocabulary, 2);
  assert.ok(hsk1.length >= 290 && hsk1.length < hsk2.length);
  assert.ok(hsk1.includes("我"));
  assert.ok(hsk1.includes("有点儿"));
  assert.ok(hsk1.includes("有一点儿"));
  assert.ok(!hsk1.includes("因为"), "HSK 2 word must not be in HSK 1 whitelist");
  assert.ok(hsk2.includes("因为"), "HSK 2 word must be in HSK 1–2 cumulative whitelist");
});

test("all 4 AI sentence/passage prompt builders enforce the strict closed whitelist lock and silent audit", () => {
  const sampleGrammar = {
    level: 1,
    code: "1.01",
    structure: "想 + 动词",
    meaning: "want to",
    example: "我想喝茶。",
  };

  // 1. Translation / Sentence Blank AI prompt
  const trPrompt = buildGenerationPrompt({
    specs: [{ grammar: sampleGrammar, words: [["茶", "chá", "noun", "tea", "hsk-1"]] }],
    wordLevels: ["hsk-1"],
    grammarLevels: ["1"],
    words: vocabulary,
  });
  assert.match(trPrompt, /Strict Vocabulary Lock \(Highest Priority Constraint\)/);
  assert.match(trPrompt, /authoritative closed lexicon/);
  assert.match(trPrompt, /Do NOT confuse old HSK 2\.0 levels with New HSK 3\.0 levels/);
  assert.match(trPrompt, /Word-by-word lexicon audit/);
  assert.match(trPrompt, /"segmentedWords"/);

  // 2. Grammar Learn prompt
  const glAllowed = sampleAllowedWords(vocabulary, 1);
  assert.ok(glAllowed.length >= 290, "full cumulative HSK 1 list is passed, not a tiny 90-word sample");
  const glPrompt = buildGrammarLearnGenerationPrompt({
    grammar: sampleGrammar,
    level: 1,
    allowedWords: glAllowed,
  });
  assert.match(glPrompt, /Strict Vocabulary Lock \(Highest Priority Constraint\)/);
  assert.match(glPrompt, /authoritative closed lexicon/);
  assert.match(glPrompt, /Word-by-word lexicon audit/);
  assert.match(glPrompt, /"segmentedWords"/);

  // 3. Comprehension Quiz prompt
  const compCfg = pickRandomComprehensionConfig({
    section: "reading",
    hskLevel: "HSK 1",
    passageCount: 1,
    words: vocabulary,
    rng: () => 0.5,
  });
  assert.ok(compCfg.allowedWords.length >= 290, "full cumulative HSK 1 list is passed, not a 48-word sample");
  const compPrompt = buildComprehensionPrompt(compCfg);
  assert.match(compPrompt, /Strict Vocabulary Lock \(Highest Priority Constraint\)/);
  assert.match(compPrompt, /authoritative closed lexicon/);
  assert.match(compPrompt, /Word-by-word lexicon audit/);
  assert.doesNotMatch(compPrompt, /Preferred level lexicon \(optional\)/);

  // 4. Story Generator prompt
  const stPrompt = buildStoryPrompt({
    level: "HSK 1",
    targetLength: "200 characters",
    theme: "Tea house",
    grammarEntries: [sampleGrammar],
    words: vocabulary,
  });
  assert.match(stPrompt, /Strict Vocabulary Lock \(Highest Priority Constraint\)/);
  assert.match(stPrompt, /authoritative closed lexicon/);
  assert.match(stPrompt, /Word-by-word lexicon audit/);
});
