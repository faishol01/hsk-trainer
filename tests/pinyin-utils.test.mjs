import test from "node:test";
import assert from "node:assert/strict";
import {
  applyTone,
  splitPinyinSyllables,
  normalizePinyinInput,
  generateTonalDistractors,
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
