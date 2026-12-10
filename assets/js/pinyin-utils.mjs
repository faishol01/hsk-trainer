// Mandarin Pinyin syllable segmentation, tone-mark manipulation,
// text-input normalization (tone numbers & tone marks), and hard tonal distractors.
import {
  inspectDistractorDatasetSignals,
  isDirectWordConnectionNeighbor,
} from "./relationships.mjs";

const TONE_MARKS = {
  a: ["a", "ā", "á", "ǎ", "à", "a"],
  e: ["e", "ē", "é", "ě", "è", "e"],
  i: ["i", "ī", "í", "ǐ", "ì", "i"],
  o: ["o", "ō", "ó", "ǒ", "ò", "o"],
  u: ["u", "ū", "ú", "ǔ", "ù", "u"],
  ü: ["ü", "ǖ", "ǘ", "ǚ", "ǜ", "ü"],
};

const CHAR_TO_PLAIN_TONE = new Map();
for (const [base, forms] of Object.entries(TONE_MARKS)) {
  for (let tone = 1; tone <= 4; tone++) {
    CHAR_TO_PLAIN_TONE.set(forms[tone], [base, tone]);
  }
}

const STANDALONE_SYLLABLE = "(?:ang|ai|ao|an|ei|en|er|ou|a|e|o)";
const INITIALS = "(?:zh|ch|sh|b|p|m|f|d|t|n|l|g|k|h|j|q|x|r|z|c|s|y|w)";
const FINALS =
  "(?:iang|iong|uang|ueng|ang|eng|ing|ong|iao|ian|uai|uan|üan|ai|ei|ao|ou|an|en|in|un|ün|ia|ie|iu|ua|uo|ui|ue|üe|a|o|e|i|u|ü)";
const SYLLABLE_RE = new RegExp(`^(?:${INITIALS}${FINALS}|${STANDALONE_SYLLABLE})r?$`);

/** Strips tone marks from a syllable and returns `{ plain, tone }` (tone 1–4, or 5 for neutral). */
export function stripSyllableTone(syllable) {
  let plain = "";
  let tone = 5;
  for (const ch of String(syllable || "").normalize("NFC").toLowerCase()) {
    const mapped = CHAR_TO_PLAIN_TONE.get(ch);
    if (mapped) {
      plain += mapped[0];
      tone = mapped[1];
    } else if (ch === "v") {
      plain += "ü";
    } else {
      plain += ch;
    }
  }
  plain = plain.replace(/u:/g, "ü");
  return { plain, tone };
}

/**
 * Applies a Mandarin tone (1–4, or 5 for neutral) to a plain syllable using
 * standard Hanyu Pinyin tone-mark placement rules (`a/e` > `o` in `ou` > last vowel).
 */
export function applyTone(plainSyllable, tone) {
  const plain = stripSyllableTone(plainSyllable).plain;
  if (!plain || tone < 1 || tone > 4) return plain;

  let idx = plain.indexOf("a");
  if (idx < 0) idx = plain.indexOf("e");
  if (idx < 0) {
    const ou = plain.indexOf("ou");
    if (ou >= 0) idx = ou;
  }
  if (idx < 0) {
    for (let i = plain.length - 1; i >= 0; i--) {
      if (TONE_MARKS[plain[i]]) {
        idx = i;
        break;
      }
    }
  }
  if (idx < 0) return plain;
  const base = plain[idx];
  return plain.slice(0, idx) + TONE_MARKS[base][tone] + plain.slice(idx + 1);
}

function segmentPlainChunk(origChunk) {
  const nfc = origChunk.normalize("NFC").toLowerCase();
  const chars = [...nfc];
  const plainChars = chars.map((ch) => (CHAR_TO_PLAIN_TONE.get(ch)?.[0] ?? ch));
  const plainStr = plainChars.join("");
  const n = plainChars.length;
  const memo = new Map();

  function solve(pos) {
    if (pos === n) return [];
    if (memo.has(pos)) return memo.get(pos);
    // Try longest valid Mandarin syllable first so backtracking prefers natural splits
    for (let end = Math.min(n, pos + 7); end > pos; end--) {
      const sub = plainStr.slice(pos, end);
      if (!SYLLABLE_RE.test(sub)) continue;
      // Standalone "ng"/"r" isn't valid; SYLLABLE_RE already requires a vowel
      const rest = solve(end);
      if (rest !== null) {
        const result = [chars.slice(pos, end).join(""), ...rest];
        memo.set(pos, result);
        return result;
      }
    }
    memo.set(pos, null);
    return null;
  }

  return solve(0) || [nfc];
}

/**
 * Splits a pinyin string (spaced or unspaced, e.g. `"xuéxí"` or `"bú kèqi"`)
 * into `{ raw, plain, tone }[]` syllable descriptors.
 */
export function splitPinyinSyllables(pinyin) {
  const cleaned = String(pinyin || "")
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/[’']/g, " ");
  if (!cleaned) return [];
  const rawChunks = cleaned.split(/[\s\-–—]+/).filter(Boolean);
  const syllables = [];
  for (const chunk of rawChunks) {
    // Strip non-letter punctuation at chunk edges
    const letters = chunk.replace(/^[^a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+|[^a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+$/g, "");
    if (!letters) continue;
    for (const part of segmentPlainChunk(letters)) {
      const { plain, tone } = stripSyllableTone(part);
      if (plain) syllables.push({ raw: part, plain, tone });
    }
  }
  return syllables;
}

/**
 * Normalizes user-typed pinyin (accepting BOTH tone marks like `xuéxí` / `xué xí`
 * and tone numbers like `xue2xi2`, `xue2 xi2`, `lv3you2`, `ma5`) into a canonical
 * space-free, tone-marked NFC string for exact tone-sensitive comparison.
 */
export function normalizePinyinInput(input) {
  const raw = String(input || "")
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .replace(/u:/g, "ü")
    .replace(/v/g, "ü")
    .replace(/[’',.!?;:。，！？；：\s\-]+/g, " ")
    .trim();
  if (!raw) return "";

  // If the input contains tone digits 1–5, convert each numbered syllable to tone marks
  if (/[1-5]/.test(raw)) {
    const out = [];
    for (const token of raw.split(/\s+/)) {
      const matches = token.matchAll(/([a-züāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]+)([1-5])?/g);
      for (const m of matches) {
        const [, letters, digit] = m;
        if (digit) {
          // If user typed `xue2` -> single syllable; if `xuéxi2` -> segment prefix + last syllable gets digit
          const segs = segmentPlainChunk(letters);
          for (let i = 0; i < segs.length; i++) {
            const { plain, tone } = stripSyllableTone(segs[i]);
            const effectiveTone = i === segs.length - 1 ? Number(digit) : tone;
            out.push(applyTone(plain, effectiveTone));
          }
        } else {
          for (const seg of segmentPlainChunk(letters)) {
            const { plain, tone } = stripSyllableTone(seg);
            out.push(applyTone(plain, tone));
          }
        }
      }
    }
    return out.join("");
  }

  return splitPinyinSyllables(raw)
    .map((s) => applyTone(s.plain, s.tone))
    .join("");
}

/**
 * Generates `count` hard tonal distractors matching the exact syllable count and
 * base syllables of `correctPinyin` (even if the mutated combinations are not real words).
 */
export function generateTonalDistractors(
  correctPinyin,
  count = 3,
  rng = Math.random,
) {
  const syls = splitPinyinSyllables(correctPinyin);
  if (!syls.length) return [];

  const canonicalCorrect = syls.map((s) => applyTone(s.plain, s.tone)).join("");
  const hadSpaces = /\s/.test(String(correctPinyin || "").trim());
  const joiner = hadSpaces ? " " : "";
  const format = (tones) =>
    syls.map((s, i) => applyTone(s.plain, tones[i])).join(joiner);

  const candidates = [];
  const seen = new Set([canonicalCorrect]);
  const tonesList = [1, 2, 3, 4];

  // Confusing Mandarin tone pairs: 2<->3 and 1<->4 are hardest to distinguish
  const isHardToneSwap = (a, b) =>
    (a === 2 && b === 3) ||
    (a === 3 && b === 2) ||
    (a === 1 && b === 4) ||
    (a === 4 && b === 1);

  // 1. Single-syllable tone mutations (hardest minimal pairs!)
  for (let i = 0; i < syls.length; i++) {
    for (const t of tonesList) {
      if (t === syls[i].tone) continue;
      const nextTones = syls.map((s, idx) => (idx === i ? t : s.tone));
      const key = syls.map((s, idx) => applyTone(s.plain, nextTones[idx])).join("");
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({
          text: format(nextTones),
          key,
          priority: isHardToneSwap(syls[i].tone, t) ? 0 : 1,
        });
      }
    }
  }

  // 2. Two-syllable tone mutations (adds variety for 2+ char words)
  if (syls.length >= 2) {
    for (let i = 0; i < syls.length; i++) {
      for (let j = i + 1; j < syls.length; j++) {
        for (const t1 of tonesList) {
          if (t1 === syls[i].tone) continue;
          for (const t2 of tonesList) {
            if (t2 === syls[j].tone) continue;
            const nextTones = syls.map((s, idx) =>
              idx === i ? t1 : idx === j ? t2 : s.tone,
            );
            const key = syls
              .map((s, idx) => applyTone(s.plain, nextTones[idx]))
              .join("");
            if (!seen.has(key)) {
              seen.add(key);
              candidates.push({ text: format(nextTones), key, priority: 2 });
            }
          }
        }
      }
    }
  }

  // Shuffle within priority tiers: prioritize hard single-syllable swaps (2<->3, 1<->4)
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const tier0 = shuffle(candidates.filter((c) => c.priority === 0));
  const tier1 = shuffle(candidates.filter((c) => c.priority === 1));
  const tier2 = shuffle(candidates.filter((c) => c.priority === 2));
  const singleTier = [...tier0, ...tier1];

  const picked = [];
  if (singleTier.length >= 2 && tier2.length >= 1 && count >= 3) {
    picked.push(singleTier[0], singleTier[1], tier2[0]);
    for (const c of [...singleTier.slice(2), ...tier2.slice(1)]) {
      if (picked.length >= count) break;
      picked.push(c);
    }
  } else {
    picked.push(...singleTier, ...tier2);
  }
  return picked.slice(0, count).map((c) => c.text);
}

/**
 * Parses `data/character-relationships.tsv` (`source\ttarget\ttypes\tshared_components\tvisual_notes`)
 * into an undirected `Map<char, Map<otherChar, weight>>` of visual shape similarity weights.
 */
export function parseCharacterRelationshipsTSV(tsvText) {
  const map = new Map();
  const addEdge = (a, b, weight) => {
    if (!a || !b || a === b) return;
    let inner = map.get(a);
    if (!inner) {
      inner = new Map();
      map.set(a, inner);
    }
    if ((inner.get(b) || 0) < weight) inner.set(b, weight);
  };
  const lines = String(tsvText || "").split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const src = parts[0].trim();
    const tgt = parts[1].trim();
    const types = parts[2].split(",").map((t) => t.trim());
    const sharedCount = (parts[3] || "")
      .split(/[,，\s]+/)
      .filter(Boolean).length;
    let weight = 0;
    if (types.includes("visual_similarity")) weight = Math.max(weight, 10);
    if (types.includes("component_containment")) weight = Math.max(weight, 6);
    if (types.includes("shared_component")) {
      weight = Math.max(weight, 3 + Math.min(sharedCount, 3));
    }
    if (weight > 0) {
      addEdge(src, tgt, weight);
      addEdge(tgt, src, weight);
    }
  }
  return map;
}

/**
 * Parses compact pre-bucketed `data/character-shape-weights.json`
 * (`{ "10": "千干无天...", "6": "七切...", ... }`) into the same undirected
 * `Map<char, Map<otherChar, weight>>` returned by `parseCharacterRelationshipsTSV`.
 */
export function parseCharacterShapeWeights(buckets) {
  const map = new Map();
  if (!buckets || typeof buckets !== "object") return map;
  const addEdge = (a, b, weight) => {
    if (!a || !b || a === b) return;
    let inner = map.get(a);
    if (!inner) {
      inner = new Map();
      map.set(a, inner);
    }
    if ((inner.get(b) || 0) < weight) inner.set(b, weight);
  };
  for (const [rawWeight, pairsStr] of Object.entries(buckets)) {
    const weight = Number(rawWeight);
    if (!Number.isFinite(weight) || weight <= 0 || typeof pairsStr !== "string") {
      continue;
    }
    const chars = [...pairsStr];
    for (let i = 0; i + 1 < chars.length; i += 2) {
      const a = chars[i];
      const b = chars[i + 1];
      addEdge(a, b, weight);
      addEdge(b, a, weight);
    }
  }
  return map;
}

export const PINYIN_DISTRACTOR_SETS = [
  "all-tone",
  "tone-and-confusable-pair",
  "confusable-with-tones",
];

const CONFUSABLE_INITIAL_GROUPS = [
  ["zh", "z"],
  ["ch", "c"],
  ["sh", "s"],
  ["n", "l"],
  ["j", "q", "x"],
  ["b", "p"],
  ["d", "t"],
  ["g", "k"],
];

const CONFUSABLE_FINAL_GROUPS = [
  ["in", "ing"],
  ["en", "eng"],
  ["an", "ang"],
  ["ian", "iang"],
  ["uan", "uang"],
];

function splitInitialFinal(plainSyl) {
  const m = String(plainSyl || "").match(
    /^(zh|ch|sh|b|p|m|f|d|t|n|l|g|k|h|j|q|x|r|z|c|s|y|w)?(.+)$/,
  );
  return m ? [m[1] || "", m[2] || ""] : ["", plainSyl];
}

function phoneticConfusabilityScore(sylsA, sylsB) {
  let score = 0;
  const len = Math.min(sylsA.length, sylsB.length);
  for (let i = 0; i < len; i++) {
    const a = sylsA[i].plain;
    const b = sylsB[i].plain;
    if (a === b) continue;
    const [ia, fa] = splitInitialFinal(a);
    const [ib, fb] = splitInitialFinal(b);
    if (
      fa === fb &&
      CONFUSABLE_INITIAL_GROUPS.some((g) => g.includes(ia) && g.includes(ib))
    ) {
      score += 4;
    } else if (
      ia === ib &&
      CONFUSABLE_FINAL_GROUPS.some((g) => g.includes(fa) && g.includes(fb))
    ) {
      score += 4;
    } else if (ia && ia === ib) {
      score += 1;
    } else if (fa && fa === fb) {
      score += 1;
    }
  }
  return score;
}

/**
 * Finds real HSK words that are hard to distinguish from `targetEntry`:
 * strictly same syllable count, distinct toneless base pinyin, ranked by
 * visual character shape similarity, shared syllable(s), and phonetic confusability.
 */
export function findConfusablePinyinWords(
  targetEntry,
  {
    targetIdx = -1,
    poolEntries = [],
    charShapeMap = null,
    neighborSets = null,
    wordThemeMap = null,
    wordRadicalMap = null,
    rng = Math.random,
  } = {},
) {
  if (!targetEntry?.[0] || !targetEntry?.[1]) return [];
  const targetHanzi = String(targetEntry[0]).trim();
  const targetPinyin = String(targetEntry[1]).trim();
  const targetSyls = splitPinyinSyllables(targetPinyin);
  if (!targetSyls.length) return [];
  const targetPlainList = targetSyls.map((s) => s.plain);
  const targetPlainSet = new Set(targetPlainList);
  const targetPlainJoined = targetPlainList.join("");
  const targetChars = [...targetHanzi];
  const targetCharSet = new Set(targetChars);

  const byBasePlain = new Map();

  for (const item of poolEntries) {
    const entry = Array.isArray(item) ? item : item?.entry;
    const idx = Array.isArray(item) ? -1 : item?.idx ?? -1;
    if (!entry?.[0] || !entry?.[1]) continue;
    const h = String(entry[0]).trim();
    const p = String(entry[1]).trim();
    if (h === targetHanzi) continue;
    if (
      isDirectWordConnectionNeighbor(targetIdx, idx, {
        neighborSets,
        wordA: targetHanzi,
        wordB: h,
      })
    ) {
      continue;
    }

    const syls = splitPinyinSyllables(p);
    if (syls.length !== targetSyls.length) continue;

    const plainList = syls.map((s) => s.plain);
    const plainJoined = plainList.join("");
    if (!plainJoined || plainJoined === targetPlainJoined) continue;

    // 1. Shared syllable(s) score
    let sharedSyls = 0;
    for (const pl of plainList) {
      if (targetPlainSet.has(pl)) sharedSyls++;
    }

    // 2. Visual character shape similarity score
    let shapeWeight = 0;
    let sharedExactChars = 0;
    const candChars = [...h];
    if (charShapeMap && charShapeMap.size > 0) {
      for (const tc of targetChars) {
        const neighbors = charShapeMap.get(tc);
        for (const cc of candChars) {
          if (tc === cc) sharedExactChars++;
          else if (neighbors?.has(cc)) shapeWeight += neighbors.get(cc);
        }
      }
    } else if (targetChars.length >= 2) {
      for (const cc of candChars) {
        if (targetCharSet.has(cc)) sharedExactChars++;
      }
    }

    // 3. Phonetic confusability bonus
    const phonScore = phoneticConfusabilityScore(targetSyls, syls);

    // 4. Word connection (2-hop), semantic theme, and radical dataset signals
    const datasetSignals = inspectDistractorDatasetSignals({
      aIdx: targetIdx,
      bIdx: idx,
      wordA: targetHanzi,
      wordB: h,
      neighborSets,
      wordThemeMap,
      wordRadicalMap,
    });

    const hasSignal =
      sharedSyls > 0 ||
      shapeWeight > 0 ||
      sharedExactChars > 0 ||
      phonScore >= 4 ||
      datasetSignals.totalBonus > 0;
    if (!hasSignal) continue;

    const criterion =
      shapeWeight >= sharedSyls * 4 && shapeWeight > 0
        ? "shape"
        : sharedSyls > 0
          ? "syllable"
          : datasetSignals.themeBonus > 0 &&
              datasetSignals.themeBonus >= datasetSignals.radicalBonus
            ? "theme"
            : datasetSignals.radicalBonus > 0
              ? "radical"
              : datasetSignals.wordConnectionBonus > 0
                ? "word-connection"
                : "shape";

    const totalScore =
      shapeWeight +
      sharedSyls * 6 +
      Math.min(sharedExactChars, 1) * 3 +
      phonScore +
      datasetSignals.totalBonus +
      (entry[4] === targetEntry[4] ? 1.5 : 0) +
      rng() * 3;

    const prev = byBasePlain.get(plainJoined);
    if (!prev || totalScore > prev.score) {
      byBasePlain.set(plainJoined, {
        id: idx,
        text: p,
        normKey: normalizePinyinInput(p),
        plainJoined,
        entry,
        criterion,
        score: totalScore,
      });
    }
  }

  return [...byBasePlain.values()].sort((a, b) => b.score - a.score);
}

/**
 * Builds `count` hard-to-distinguish distractors for `Character → pinyin` using
 * one of three anti-elimination distractor set templates:
 * - `"all-tone"` (35%): 3 tone mutations of the target syllables
 * - `"tone-and-confusable-pair"` (40%): 1 target tone mutation + confusable word normal & tone-mutated pair (2 vs 2)
 * - `"confusable-with-tones"` (25%): confusable word(s) in normal + tone-mutated forms
 */
export function buildPinyinDistractors(
  targetEntry,
  {
    targetIdx = -1,
    poolEntries = [],
    pinyinLookup = null,
    charShapeMap = null,
    neighborSets = null,
    wordThemeMap = null,
    wordRadicalMap = null,
    count = 3,
    template = null,
    rng = Math.random,
  } = {},
) {
  if (!targetEntry?.[0] || !targetEntry?.[1]) return [];
  const targetHanzi = String(targetEntry[0]).trim();
  const targetPinyin = String(targetEntry[1]).trim();
  const targetNorm = normalizePinyinInput(targetPinyin);

  const makeToneOption = (text, criterion = "tone") => {
    const normKey = normalizePinyinInput(text);
    const matched = pinyinLookup?.get(normKey) || null;
    const safeMatched =
      matched &&
      !isDirectWordConnectionNeighbor(targetIdx, matched.idx, {
        neighborSets,
        wordA: targetHanzi,
        wordB: matched.entry?.[0],
      })
        ? matched
        : null;
    return {
      id: safeMatched ? safeMatched.idx : -1,
      text,
      normKey,
      correct: false,
      entry: safeMatched ? safeMatched.entry : null,
      criterion,
    };
  };

  const makeRealOption = (cand) => ({
    id: cand.id,
    text: cand.text,
    normKey: cand.normKey,
    correct: false,
    entry: cand.entry,
    criterion: cand.criterion,
  });

  const confusables = findConfusablePinyinWords(targetEntry, {
    targetIdx,
    poolEntries,
    charShapeMap,
    neighborSets,
    wordThemeMap,
    wordRadicalMap,
    rng,
  });

  // Choose template (35% all-tone, 40% tone-and-confusable-pair, 25% confusable-with-tones)
  let chosenTemplate = template;
  if (!PINYIN_DISTRACTOR_SETS.includes(chosenTemplate)) {
    if (!confusables.length) {
      chosenTemplate = "all-tone";
    } else {
      const r = rng();
      chosenTemplate =
        r < 0.35
          ? "all-tone"
          : r < 0.75
            ? "tone-and-confusable-pair"
            : "confusable-with-tones";
    }
  } else if (chosenTemplate !== "all-tone" && !confusables.length) {
    chosenTemplate = "all-tone";
  }

  const seen = new Set([targetNorm]);
  const picked = [];
  const addOpt = (opt) => {
    if (!opt?.normKey || seen.has(opt.normKey) || picked.length >= count) {
      return false;
    }
    seen.add(opt.normKey);
    picked.push({
      id: opt.id,
      text: opt.text,
      correct: false,
      entry: opt.entry,
      criterion: opt.criterion,
      template: chosenTemplate,
    });
    return true;
  };

  const targetTones = generateTonalDistractors(targetPinyin, Math.max(count * 2, 6), rng);

  if (chosenTemplate === "tone-and-confusable-pair" && confusables.length >= 1) {
    // Pair 1: 1 tone mutation of target (pairs with the correct answer -> 2x target base)
    for (const t of targetTones) {
      if (addOpt(makeToneOption(t, "tone"))) break;
    }
    // Pair 2: confusable word in normal form + 1 tone mutation of that same confusable
    const c1 = confusables[0];
    addOpt(makeRealOption(c1));
    const c1Tones = generateTonalDistractors(c1.text, 4, rng);
    for (const t of c1Tones) {
      if (addOpt(makeToneOption(t, `${c1.criterion}-tone`))) break;
    }
  } else if (chosenTemplate === "confusable-with-tones" && confusables.length >= 1) {
    // Confusable word 1 in normal form + tone mutation
    const c1 = confusables[0];
    addOpt(makeRealOption(c1));
    const c1Tones = generateTonalDistractors(c1.text, 4, rng);
    for (const t of c1Tones) {
      if (addOpt(makeToneOption(t, `${c1.criterion}-tone`))) break;
    }
    // 3rd distractor: second confusable word (normal or tone-mutated), or 2nd tone mutation of c1
    if (picked.length < count && confusables.length >= 2) {
      const c2 = confusables[1];
      if (rng() < 0.5) {
        addOpt(makeRealOption(c2));
      } else {
        const c2Tones = generateTonalDistractors(c2.text, 3, rng);
        const added = c2Tones.some((t) =>
          addOpt(makeToneOption(t, `${c2.criterion}-tone`)),
        );
        if (!added) addOpt(makeRealOption(c2));
      }
    }
    for (const t of c1Tones) {
      if (picked.length >= count) break;
      addOpt(makeToneOption(t, `${c1.criterion}-tone`));
    }
  } else {
    // "all-tone": 3 different-tone mutations of the target
    for (const t of targetTones) {
      if (picked.length >= count) break;
      addOpt(makeToneOption(t, "tone"));
    }
  }

  // Backfill any remaining slot from target tone mutations so we always return `count` options
  for (const t of targetTones) {
    if (picked.length >= count) break;
    addOpt(makeToneOption(t, "tone"));
  }

  return picked;
}

/**
 * Accepts user-typed pinyin in `pinyin` text mode, allowing standard dictionary
 * citation tones `bu4` (`bù`) and `yi1` (`yī`) alongside their tone-sandhi forms
 * (`bú` before 4th tone; `yí` before 4th tone, `yì` before tones 1–3).
 * @param {string} userInput
 * @param {string | Array} entryOrPinyin - `[hanzi, pinyin, ...]` entry or expected pinyin string
 */
export function matchesPinyinTextAnswer(userInput, entryOrPinyin) {
  const expectedPinyin = Array.isArray(entryOrPinyin)
    ? entryOrPinyin[1]
    : entryOrPinyin;
  const normUser = normalizePinyinInput(userInput);
  const normExp = normalizePinyinInput(expectedPinyin);
  if (!normUser || !normExp) return false;
  if (normUser === normExp) return true;

  const userSyls = splitPinyinSyllables(normUser);
  const expSyls = splitPinyinSyllables(normExp);
  if (!userSyls.length || userSyls.length !== expSyls.length) return false;

  const rawHanzi = Array.isArray(entryOrPinyin)
    ? String(entryOrPinyin[0] || "")
        .replace(/\d+$/, "")
        .trim()
    : "";
  const hanziChars = rawHanzi ? [...rawHanzi] : [];

  for (let i = 0; i < expSyls.length; i++) {
    const u = userSyls[i];
    const e = expSyls[i];
    if (u.plain !== e.plain) return false;
    if (u.tone === e.tone) continue;

    const ch = hanziChars[i] || "";
    const nextTone = i + 1 < expSyls.length ? expSyls[i + 1].tone : null;

    // `不` citation `bu4` <-> sandhi `bu2` (before 4th tone or when stored as `bú`)
    if (e.plain === "bu" && (!hanziChars.length || ch === "不")) {
      if (e.tone === 2 && u.tone === 4) continue;
      if (e.tone === 4 && nextTone === 4 && u.tone === 2) continue;
    }

    // `一` citation `yi1` <-> sandhi `yi2` (before tone 4) / `yi4` (before tones 1–3)
    if (e.plain === "yi" && (!hanziChars.length || ch === "一")) {
      if ((e.tone === 2 || e.tone === 4) && u.tone === 1) continue;
      if (e.tone === 1 && nextTone === 4 && u.tone === 2) continue;
      if (
        e.tone === 1 &&
        (nextTone === 1 || nextTone === 2 || nextTone === 3) &&
        u.tone === 4
      ) {
        continue;
      }
    }

    return false;
  }

  return true;
}

/**
 * Greedy longest-match Hanzi tokenizer over `text` against `knownTerms` (`Set<string>`).
 * Returns `{ spans, tokenSet, counts }` where `spans` holds `{ term, at, end }` token boundaries.
 */
export function segmentHanziSpans(text, knownTerms, maxLen = 0) {
  const s = String(text || "");
  const spans = [];
  const tokenSet = new Set();
  const counts = new Map();
  if (!s || !knownTerms?.size) return { spans, tokenSet, counts };

  let effectiveMax = maxLen;
  if (effectiveMax <= 0) {
    for (const term of knownTerms) {
      if (term.length > effectiveMax) effectiveMax = term.length;
    }
  }

  for (let i = 0; i < s.length; ) {
    let matched = "";
    for (let len = Math.min(effectiveMax, s.length - i); len >= 1; len--) {
      const sub = s.slice(i, i + len);
      if (knownTerms.has(sub)) {
        matched = sub;
        break;
      }
    }
    if (matched) {
      spans.push({ term: matched, at: i, end: i + matched.length });
      tokenSet.add(matched);
      counts.set(matched, (counts.get(matched) || 0) + 1);
      i += matched.length;
    } else {
      i += 1;
    }
  }

  return { spans, tokenSet, counts };
}

const PINYIN_LETTER_RUN_RE =
  /[A-Za-züÜāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛ]+/g;

/**
 * Tokenizes a sentence pinyin string into syllable tokens `{ raw, plain, tone, start, end }`
 * with exact `[start, end)` character offsets in the NFC-normalized string.
 */
export function tokenizePinyinWithSpans(pinyinText) {
  const nfc = String(pinyinText || "").normalize("NFC");
  if (!nfc) return [];
  const tokens = [];
  for (const m of nfc.matchAll(PINYIN_LETTER_RUN_RE)) {
    const run = m[0];
    const runStart = m.index;
    const parts = segmentPlainChunk(run.toLowerCase());
    let offset = 0;
    for (const part of parts) {
      const { plain, tone } = stripSyllableTone(part);
      const start = runStart + offset;
      const end = Math.min(runStart + run.length, start + part.length);
      if (plain && end > start) {
        tokens.push({
          raw: nfc.slice(start, end),
          plain,
          tone,
          start,
          end,
        });
      }
      offset += part.length;
    }
  }
  return tokens;
}

/**
 * Masks the pinyin syllables of `blanks` (each `[hanzi, pinyin, ...]` or `{ entry, at }`)
 * inside `pinyinText` using syllable-level token alignment (`splitPinyinSyllables`) rather
 * than raw letter substrings. Returns `null` if `pinyinText` is empty or any blank fails to align.
 */
export function maskSentencePinyin(pinyinText, blanks, { zh = "" } = {}) {
  const nfc = String(pinyinText || "").normalize("NFC");
  if (!nfc.trim() || !Array.isArray(blanks) || !blanks.length) return null;
  const tokens = tokenizePinyinWithSpans(nfc);
  if (!tokens.length) return null;

  const isCjk = (ch) => /[\u3400-\u9fff]/.test(ch);
  const totalCjk = zh ? [...zh].filter(isCjk).length : 0;

  const syllableMatches = (tok, target, tier) => {
    const plainOk =
      tok.plain === target.plain || tok.plain === `${target.plain}r`;
    if (!plainOk) return false;
    if (tier === 0) return tok.tone === target.tone;
    if (tier === 1) {
      if (tok.tone === target.tone) return true;
      if (tok.tone === 5 || target.tone === 5) return true;
      if (target.tone === 3 && tok.tone === 2) return true;
      if (
        target.plain === "bu" &&
        (target.tone === 4 || target.tone === 2) &&
        (tok.tone === 4 || tok.tone === 2)
      ) {
        return true;
      }
      if (
        target.plain === "yi" &&
        [1, 2, 4].includes(target.tone) &&
        [1, 2, 4].includes(tok.tone)
      ) {
        return true;
      }
      return false;
    }
    return true;
  };

  const usedTokenIndices = new Set();
  const maskedSpans = [];

  for (const item of blanks) {
    const entry = Array.isArray(item) ? item : item?.entry;
    const at =
      !Array.isArray(item) && typeof item?.at === "number" ? item.at : -1;
    const targetSyls = splitPinyinSyllables(entry?.[1]);
    if (!targetSyls.length || targetSyls.length > tokens.length) return null;
    const k = targetSyls.length;

    let chosenStart = -1;
    for (let tier = 0; tier <= 2; tier++) {
      const cands = [];
      for (let s = 0; s <= tokens.length - k; s++) {
        let ok = true;
        for (let m = 0; m < k; m++) {
          if (
            usedTokenIndices.has(s + m) ||
            !syllableMatches(tokens[s + m], targetSyls[m], tier)
          ) {
            ok = false;
            break;
          }
        }
        if (ok) cands.push(s);
      }
      if (cands.length) {
        if (cands.length > 1 && zh && at >= 0 && totalCjk > 0) {
          const cjkBefore = [...zh.slice(0, at)].filter(isCjk).length;
          const expected = (cjkBefore / totalCjk) * tokens.length;
          cands.sort((a, b) => Math.abs(a - expected) - Math.abs(b - expected));
        }
        chosenStart = cands[0];
        break;
      }
    }

    if (chosenStart < 0) return null;
    for (let m = 0; m < k; m++) usedTokenIndices.add(chosenStart + m);
    maskedSpans.push([
      tokens[chosenStart].start,
      tokens[chosenStart + k - 1].end,
    ]);
  }

  maskedSpans.sort((a, b) => a[0] - b[0]);
  let out = "";
  let cursor = 0;
  for (const [start, end] of maskedSpans) {
    if (start < cursor) continue;
    out += nfc.slice(cursor, start) + "____";
    cursor = end;
  }
  out += nfc.slice(cursor);
  return out;
}
