import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  applyTone,
  splitPinyinSyllables,
  normalizePinyinInput,
  generateTonalDistractors,
  parseCharacterRelationshipsTSV,
  buildPinyinDistractors,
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
