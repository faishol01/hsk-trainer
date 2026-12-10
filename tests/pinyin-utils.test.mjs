import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  applyTone,
  splitPinyinSyllables,
  normalizePinyinInput,
  generateTonalDistractors,
  parseCharacterRelationshipsTSV,
  parseCharacterShapeWeights,
  buildPinyinDistractors,
  matchesPinyinTextAnswer,
  segmentHanziSpans,
  maskSentencePinyin,
} from "../assets/js/pinyin-utils.mjs";

test("applyTone places tone marks following standard Hanyu Pinyin rules", () => {
  assert.equal(applyTone("ma", 1), "mā");
  assert.equal(applyTone("xue", 2), "xué");
  assert.equal(applyTone("gou", 3), "gǒu");
  assert.equal(applyTone("dui", 4), "duì");
  assert.equal(applyTone("liu", 2), "liú");
  assert.equal(applyTone("lv", 3), "lǚ");
  assert.equal(applyTone("ma", 5), "ma");
});

test("splitPinyinSyllables segments spaced and unspaced Mandarin pinyin accurately", () => {
  assert.deepEqual(
    splitPinyinSyllables("xuéxí").map((s) => [s.plain, s.tone]),
    [["xue", 2], ["xi", 2]],
  );
  assert.deepEqual(
    splitPinyinSyllables("kěnéng").map((s) => [s.plain, s.tone]),
    [["ke", 3], ["neng", 2]],
  );
  assert.deepEqual(
    splitPinyinSyllables("bú kèqi").map((s) => [s.plain, s.tone]),
    [["bu", 2], ["ke", 4], ["qi", 5]],
  );
});

test("normalizePinyinInput matches tone-numbered and tone-marked pinyin identically", () => {
  assert.equal(normalizePinyinInput("xue2xi2"), normalizePinyinInput("xuéxí"));
  assert.equal(normalizePinyinInput("xue2 xi2"), normalizePinyinInput("xué xí"));
  assert.equal(normalizePinyinInput("lv3you2"), normalizePinyinInput("lǚyóu"));
  assert.equal(normalizePinyinInput("lu:3 you2"), normalizePinyinInput("lǚyóu"));
  assert.notEqual(normalizePinyinInput("xue1xi2"), normalizePinyinInput("xuéxí"));
});

test("generateTonalDistractors produces 3 distinct same-length tonal minimal pairs", () => {
  const distractors = generateTonalDistractors("xuéxí", 3);
  assert.equal(distractors.length, 3);
  assert.equal(new Set([normalizePinyinInput("xuéxí"), ...distractors.map(normalizePinyinInput)]).size, 4);
  for (const d of distractors) {
    const syls = splitPinyinSyllables(d);
    assert.equal(syls.length, 2, `Expected 2 syllables for ${d}`);
    assert.deepEqual(syls.map((s) => s.plain), ["xue", "xi"]);
  }

  const single = generateTonalDistractors("mā", 3);
  assert.equal(single.length, 3);
  assert.deepEqual(new Set(single), new Set(["má", "mǎ", "mà"]));
});

test("parseCharacterRelationshipsTSV parses real character-relationships.tsv with visual weights", () => {
  const tsv = fs.readFileSync(
    new URL("../data/character-relationships.tsv", import.meta.url),
    "utf8",
  );
  const map = parseCharacterRelationshipsTSV(tsv);
  assert.ok(map.size > 500, `Expected >500 characters in shape map, got ${map.size}`);
  // 七 -> 切 has component_containment (weight >= 6)
  assert.ok(map.get("七")?.get("切") >= 6);
  // Undirected lookup works in reverse too
  assert.ok(map.get("切")?.get("七") >= 6);

  // Compact character-shape-weights.json produces identical undirected weights at <20% file size
  const weightsRaw = fs.readFileSync(
    new URL("../data/character-shape-weights.json", import.meta.url),
    "utf8",
  );
  assert.ok(
    Buffer.byteLength(weightsRaw) < Buffer.byteLength(tsv) * 0.25,
    "compact shape weights JSON is >75% smaller than character-relationships.tsv",
  );
  const compactMap = parseCharacterShapeWeights(JSON.parse(weightsRaw));
  assert.equal(compactMap.size, map.size);
  for (const [ch, neighbors] of map.entries()) {
    const compactNeighbors = compactMap.get(ch);
    assert.ok(compactNeighbors, `missing char ${ch}`);
    assert.equal(compactNeighbors.size, neighbors.size);
    for (const [other, w] of neighbors.entries()) {
      assert.equal(compactNeighbors.get(other), w);
    }
  }
});

test("buildPinyinDistractors builds all 3 hard-to-distinguish distractor set templates", () => {
  const target = ["学习", "xuéxí", "v", "to study", "hsk-1"];
  const poolEntries = [
    { idx: 0, entry: target },
    { idx: 1, entry: ["学生", "xuésheng", "n", "student", "hsk-1"] }, // shared syllable `xue`
    { idx: 2, entry: ["复习", "fùxí", "v", "to review", "hsk-2"] }, // shared syllable `xi`
    { idx: 3, entry: ["字羽", "zìyǔ", "n", "fake shape twin", "hsk-1"] }, // visually similar chars
    { idx: 4, entry: ["苹果", "píngguǒ", "n", "apple", "hsk-1"] },
  ];
  const charShapeMap = new Map([
    ["学", new Map([["字", 10]])],
    ["习", new Map([["羽", 10]])],
  ]);

  const plainOf = (p) => splitPinyinSyllables(p).map((s) => s.plain).join("");
  const targetPlain = plainOf(target[1]);

  // Template A: all-tone -> all 3 distractors have exact same base syllables as target
  const setA = buildPinyinDistractors(target, {
    poolEntries,
    charShapeMap,
    count: 3,
    template: "all-tone",
    rng: () => 0.2,
  });
  assert.equal(setA.length, 3);
  assert.ok(setA.every((o) => plainOf(o.text) === targetPlain));
  assert.equal(
    new Set([normalizePinyinInput(target[1]), ...setA.map((o) => normalizePinyinInput(o.text))]).size,
    4,
  );

  // Template B: tone-and-confusable-pair -> 2+2 structure (1 target tone + 2 of same confusable base)
  const setB = buildPinyinDistractors(target, {
    poolEntries,
    charShapeMap,
    count: 3,
    template: "tone-and-confusable-pair",
    rng: () => 0.2,
  });
  assert.equal(setB.length, 3);
  const baseCountsB = new Map([[targetPlain, 1]]);
  for (const o of setB) {
    const b = plainOf(o.text);
    baseCountsB.set(b, (baseCountsB.get(b) || 0) + 1);
  }
  assert.deepEqual(
    [...baseCountsB.values()].sort(),
    [2, 2],
    "2+2 balanced pair structure prevents frequency guessing",
  );
  assert.equal(
    new Set([normalizePinyinInput(target[1]), ...setB.map((o) => normalizePinyinInput(o.text))]).size,
    4,
  );

  // Template C: confusable-with-tones -> confusable word(s) in normal + different tone
  const setC = buildPinyinDistractors(target, {
    poolEntries,
    charShapeMap,
    count: 3,
    template: "confusable-with-tones",
    rng: () => 0.2,
  });
  assert.equal(setC.length, 3);
  assert.ok(
    setC.every((o) => splitPinyinSyllables(o.text).length === 2),
    "all distractors match target syllable length",
  );
  assert.ok(
    setC.every((o) => plainOf(o.text) !== targetPlain),
    "confusable-with-tones distractors use confusable base(s) rather than target base",
  );
  assert.ok(
    setC.some((o) => o.criterion.endsWith("-tone")),
    "includes tone-mutated form of confusable word",
  );

  // Randomized rotation exercises all 3 templates
  const seenTemplates = new Set();
  let seed = 11;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  for (let trial = 0; trial < 40; trial++) {
    const opts = buildPinyinDistractors(target, {
      poolEntries,
      charShapeMap,
      count: 3,
      rng,
    });
    assert.equal(opts.length, 3);
    assert.equal(
      new Set([normalizePinyinInput(target[1]), ...opts.map((o) => normalizePinyinInput(o.text))]).size,
      4,
    );
    seenTemplates.add(opts[0].template);
  }
  assert.ok(seenTemplates.has("all-tone"), "rotates through all-tone");
  assert.ok(seenTemplates.has("tone-and-confusable-pair"), "rotates through tone-and-confusable-pair");
  assert.ok(seenTemplates.has("confusable-with-tones"), "rotates through confusable-with-tones");
});

test("matchesPinyinTextAnswer accepts bu4 and yi1 citation tones alongside sandhi forms without false positives", () => {
  const buKeQi = ["不客气", "bú kèqi", "", "you're welcome", "hsk-1"];
  const buYao = ["不要", "búyào", "adverb", "don't", "hsk-1"];
  const buHao = ["不好", "bùhǎo", "adj", "not good", "hsk-1"];
  const yiQi = ["一起", "yìqǐ", "adverb", "together", "hsk-2"];
  const yiDing = ["一定", "yídìng", "adverb", "definitely", "hsk-3"];
  const yiXiaCitation = ["一下", "yīxià", "classifier", "a bit", "hsk-2"];
  const yiYuan = ["医院", "yīyuàn", "noun", "hospital", "hsk-1"];

  assert.equal(matchesPinyinTextAnswer("bú kèqi", buKeQi), true);
  assert.equal(matchesPinyinTextAnswer("bu4 ke4qi", buKeQi), true);
  assert.equal(matchesPinyinTextAnswer("bùkèqi", buKeQi), true);
  assert.equal(matchesPinyinTextAnswer("bu4yao4", buYao), true);
  assert.equal(matchesPinyinTextAnswer("bu2yao4", buYao), true);
  assert.equal(matchesPinyinTextAnswer("bu3yao4", buYao), false);
  assert.equal(matchesPinyinTextAnswer("bu2hao3", buHao), false, "不 does not become tone 2 before tone 3");

  assert.equal(matchesPinyinTextAnswer("yi1qi3", yiQi), true);
  assert.equal(matchesPinyinTextAnswer("yi4qi3", yiQi), true);
  assert.equal(matchesPinyinTextAnswer("yi2qi3", yiQi), false);
  assert.equal(matchesPinyinTextAnswer("yi1ding4", yiDing), true);
  assert.equal(matchesPinyinTextAnswer("yi2ding4", yiDing), true);
  assert.equal(matchesPinyinTextAnswer("yi2xia4", yiXiaCitation), true);
  assert.equal(matchesPinyinTextAnswer("yi2yuan4", yiYuan), false, "医 is not 一 and cannot take sandhi tone 2");
});

test("segmentHanziSpans and maskSentencePinyin align by full word and syllable boundaries", () => {
  const known = new Set(["大学", "大学生", "他", "是"]);
  const seg = segmentHanziSpans("他是大学生。", known);
  assert.equal(seg.tokenSet.has("大学生"), true);
  assert.equal(seg.tokenSet.has("大学"), false, "greedy longest-match protects compound 大学生");

  // Syllable alignment: "shí" (tone 2) must not mask "shì" (tone 4) or "shī" inside "lǎoshī"
  const maskedShi = maskSentencePinyin(
    "Tā shì lǎoshī, yǒu shí běn shū.",
    [{ entry: ["十", "shí", "num", "ten", "hsk-1"], at: 9 }],
    { zh: "他是老师，有十本书。" },
  );
  assert.equal(maskedShi, "Tā shì lǎoshī, yǒu ____ běn shū.");

  // Syllable alignment: "yī" must not mask "yi" inside "Diànyǐng"
  const maskedYi = maskSentencePinyin(
    "Diànyǐng hěn hǎo, yī gè rén kàn.",
    [{ entry: ["一", "yī", "num", "one", "hsk-1"], at: 6 }],
    { zh: "电影很好，一个人看。" },
  );
  assert.equal(maskedYi, "Diànyǐng hěn hǎo, ____ gè rén kàn.");

  // Failed alignment returns null so UI hides the pinyin hint instead of leaking the answer
  assert.equal(
    maskSentencePinyin("Completely unrelated pinyin", [["苹果", "píngguǒ"]]),
    null,
  );
});
