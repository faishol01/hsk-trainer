// Mandarin Pinyin syllable segmentation, tone-mark manipulation,
// text-input normalization (tone numbers & tone marks), and hard tonal distractors.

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

  // 1. Single-syllable tone mutations (hardest minimal pairs!)
  for (let i = 0; i < syls.length; i++) {
    for (const t of tonesList) {
      if (t === syls[i].tone) continue;
      const nextTones = syls.map((s, idx) => (idx === i ? t : s.tone));
      const key = syls.map((s, idx) => applyTone(s.plain, nextTones[idx])).join("");
      if (!seen.has(key)) {
        seen.add(key);
        candidates.push({ text: format(nextTones), key, priority: 1 });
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

  // Shuffle within priority tiers: mostly single-syllable minimal pairs + 1 multi-syllable
  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const tier1 = shuffle(candidates.filter((c) => c.priority === 1));
  const tier2 = shuffle(candidates.filter((c) => c.priority === 2));

  const picked = [];
  if (tier1.length >= 2 && tier2.length >= 1 && count >= 3) {
    picked.push(tier1[0], tier1[1], tier2[0]);
    for (const c of [...tier1.slice(2), ...tier2.slice(1)]) {
      if (picked.length >= count) break;
      picked.push(c);
    }
  } else {
    picked.push(...tier1, ...tier2);
  }
  return picked.slice(0, count).map((c) => c.text);
}
