// AI translation & listening practice: "Chinese → any language", "English → Chinese",
// "Speak to translate", and "Speak to hanzi".
import {
  loadGrammarData,
  requestAIJson,
  isUnauthorizedError,
} from "./story-ai.mjs";
import { fetchPiperOgg } from "./audio.mjs";
import { flashcardKey, quizToQ } from "./flashcard-model.mjs";
import { maskSentencePinyin, segmentHanziSpans } from "./pinyin-utils.mjs";
import {
  PRIORITY_TIER,
  classifyGrammarPriority,
  classifyWordPriority,
  orderByPriority,
} from "./quiz-priority.mjs";
import {
  buildAllowedVocabularyList,
  formatSilentLexiconAudit,
  formatStrictVocabularyLockSection,
  parseMaxHskLevel,
} from "./hsk-lexicon.mjs";
import {
  ensureWordNeighborSets,
  inspectDistractorDatasetSignals,
  isDirectWordConnectionNeighbor,
} from "./relationships.mjs";

export const TRANSLATION_DIRECTIONS = {
  "zh-any": {
    label: "Chinese → any language",
    instruction: "Translate this sentence into any language you know",
    spoken: false,
    answerLang: "any",
  },
  "en-zh": {
    label: "English → Chinese",
    instruction: "Translate this sentence into Chinese (Hanzi)",
    spoken: false,
    answerLang: "zh",
  },
  "speak-translate": {
    label: "Speak to translate",
    instruction: "Listen to the Chinese sentence and translate it into any language you know",
    spoken: true,
    answerLang: "any",
  },
  "speak-hanzi": {
    label: "Speak to hanzi",
    instruction: "Listen to the Chinese sentence and write the Chinese characters (Hanzi)",
    spoken: true,
    answerLang: "zh",
  },
};

export const isSpokenDirection = (direction) =>
  Boolean(TRANSLATION_DIRECTIONS[direction]?.spoken);

const WORDS_PER_QUESTION = 10;

function shuffled(arr, rng = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const levelNumber = (value) => {
  const m = String(value).match(/([1-6])/);
  return m ? Number(m[1]) : null;
};

export function describeLevels(levels) {
  const nums = [...new Set(levels.map(levelNumber).filter(Boolean))].sort((a, b) => a - b);
  if (!nums.length) return "HSK 1";
  if (nums.length === 1) return `HSK ${nums[0]}`;
  const contiguous = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  return contiguous ? `HSK ${nums[0]}–${nums.at(-1)}` : `HSK ${nums.join(", ")}`;
}

/**
 * Picks a random grammar point (distinct where possible) and a handful of suggested
 * words for every question in the session.
 * @param words vocabulary rows: [hanzi, pinyin, ?, meaning, "hsk-N"]
 */
export function pickSessionSpecs({
  grammarEntries = [],
  grammarLevels = [],
  words = [],
  wordLevels = [],
  count = 5,
  flashcardMap = null,
  wordProgressMap = null,
  grammarProgressMap = null,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const gLevels = new Set(grammarLevels.map(levelNumber));
  const grammarPool = grammarEntries.filter((g) => gLevels.has(g.level) && g.structure);
  if (!grammarPool.length) throw new Error("No grammar points found for the selected grammar levels.");
  const wLevels = new Set(wordLevels.map((l) => `hsk-${levelNumber(l)}`));
  const wordPool = words.filter((w) => w?.[0] && w?.[3] && wLevels.has(w[4]));
  if (!wordPool.length) throw new Error("No words found for the selected word levels.");

  const grammarOrder = [];
  while (grammarOrder.length < count) {
    grammarOrder.push(
      ...orderByPriority(
        grammarPool,
        (g) => classifyGrammarPriority(g, { grammarProgressMap, now }),
        rng,
      ),
    );
  }
  const prioritizedWords = orderByPriority(
    wordPool,
    (w) => classifyWordPriority(w, { flashcardMap, wordProgressMap, now }),
    rng,
  );
  return grammarOrder.slice(0, count).map((grammar, idx) => {
    const start = (idx * WORDS_PER_QUESTION) % prioritizedWords.length;
    const picked = [];
    for (let k = 0; k < Math.min(WORDS_PER_QUESTION, prioritizedWords.length); k++) {
      picked.push(prioritizedWords[(start + k) % prioritizedWords.length]);
    }
    return {
      grammar,
      words: picked,
    };
  });
}

export function buildGenerationPrompt({ specs, wordLevels = [], grammarLevels = [], words = [] }) {
  const wordLevelName = describeLevels(wordLevels);
  const maxWordLevel = Math.min(parseMaxHskLevel(wordLevels, 1), 6);
  const allowedLevelLabel = `HSK ${maxWordLevel}`;
  const allowedWords = buildAllowedVocabularyList(words, maxWordLevel);
  const vocabLockSection = formatStrictVocabularyLockSection({
    levelLabel: allowedLevelLabel,
    allowedWords,
    targetAllowance: "plus each item's own grammar pattern",
  });
  const lexiconAudit = formatSilentLexiconAudit(allowedLevelLabel);
  const items = specs
    .map((spec, i) => {
      const g = spec.grammar;
      const suggested = spec.words.map((w) => `${w[0]} (${w[1]}, ${w[3]})`).join("; ");
      return `${i + 1}. Grammar pattern: "${g.structure}"${g.meaning ? ` — ${g.meaning}` : ""} [HSK ${g.level}]${g.example ? `\n   Pattern example: ${g.example}` : ""}\n   Suggested words: ${suggested}`;
    })
    .join("\n");

  return `You are a native Mandarin Chinese speaker and experienced New HSK (新汉语水平考试, 3.0 standard) teacher writing realistic translation exercises.

Write exactly ${specs.length} independent Chinese sentences, one per item below.

${vocabLockSection}

Rules (in priority order):
1. Strict Vocabulary Lock (HIGHEST PRIORITY):
   - Use ONLY ${wordLevelName} words from the allowed New ${allowedLevelLabel} whitelist above (plus the item's grammar pattern and the narrow numeral/name/punctuation exceptions).
   - Suggested words are OPTIONAL: pick 1 (or 2 ONLY if they genuinely belong to the same real-life situation). If none of the suggested words fit naturally with the grammar pattern, skip them and use other words strictly from the allowed whitelist.
2. Native Naturalness & Real-World Sense:
   - Every sentence MUST make complete real-world logical sense and sound like something a native Chinese speaker in Mainland China would genuinely say or text in everyday life (e.g. talking with friends, family, coworkers, or at a shop/restaurant).
   - Use idiomatic Mandarin collocations, accurate measure words, and natural aspect/modal particles (了, 过, 着, 吧, 呢) within ${allowedLevelLabel}.
   - Avoid stiff "textbookese" or English-style translationese (翻译腔), and NEVER combine unrelated objects or actions into absurd/forced sentences.
   - Match the register to the grammar level (natural spoken Mandarin for HSK 1–3; natural spoken or written register where native speakers actually use the pattern for HSK 4–6).
3. Grammar & Quality:
   - Each sentence MUST clearly and naturally use its item's grammar pattern (grammar levels: ${describeLevels(grammarLevels)}). Write an original sentence — do NOT copy the "Pattern example" verbatim.
   - Keep each sentence self-contained, 6–25 characters, across varied everyday situations.
   - Provide accurate pinyin with tone marks and a natural English translation.
4. Mandatory Silent Verification:
${lexiconAudit}
   - "Would a native Mandarin speaker actually say this in real life? Does it make complete sense?" If anything feels awkward, forced, or uses an out-of-level word, rewrite it.

Items:
${items}

Return ONLY valid JSON (no markdown) in this exact shape:
{
  "items": [
    {
      "hanzi": "Chinese sentence",
      "pinyin": "Pinyin with tone marks",
      "english": "Natural English translation",
      "grammarNote": "One short English sentence explaining how the pattern is used here",
      "wordsUsed": ["词语"],
      "segmentedWords": ["词一", "词二"]
    }
  ]
}
The "items" array must have exactly ${specs.length} entries in the same order as the items above. "segmentedWords" must list every lexical word used in "hanzi" (excluding punctuation) in order so each sentence can be verified against the strict New ${allowedLevelLabel} whitelist.`;
}

/** Fallback item built from the grammar point's curriculum example sentence. */
function exampleItem(spec) {
  const g = spec.grammar;
  return {
    hanzi: g.example || g.structure,
    pinyin: g.examplePinyin || "",
    english: g.translation || g.meaning || "",
    grammarNote: g.meaning ? `"${g.structure}" means ${g.meaning}.` : "",
    wordsUsed: [],
    grammar: g,
    words: spec.words,
    source: "example",
  };
}

export function normalizeGeneratedItems(json, specs) {
  const raw = Array.isArray(json?.items) ? json.items : Array.isArray(json) ? json : [];
  return specs.map((spec, i) => {
    const item = raw[i];
    if (!item || typeof item.hanzi !== "string" || !item.hanzi.trim() || typeof item.english !== "string" || !item.english.trim()) {
      return exampleItem(spec);
    }
    return {
      hanzi: item.hanzi.replace(/\*\*/g, "").trim(),
      pinyin: typeof item.pinyin === "string" ? item.pinyin.trim() : "",
      english: item.english.trim(),
      grammarNote: typeof item.grammarNote === "string" ? item.grammarNote.trim() : "",
      wordsUsed: Array.isArray(item.wordsUsed) ? item.wordsUsed.filter((w) => typeof w === "string") : [],
      grammar: spec.grammar,
      words: spec.words,
      source: "ai",
    };
  });
}

/** Text shown to the learner for each direction. */
export function promptText(item, direction) {
  return direction === "en-zh" ? item.english : item.hanzi;
}

/** Distributes selected directions evenly across `count` items in shuffled order. */
export function assignDirections(count, directions = ["zh-any"], rng = Math.random) {
  const valid = [...new Set((directions || []).filter((d) => TRANSLATION_DIRECTIONS[d]))];
  const pool = valid.length ? valid : ["zh-any"];
  const assigned = [];
  while (assigned.length < count) {
    assigned.push(...shuffled(pool, rng));
  }
  return shuffled(assigned.slice(0, count), rng);
}

const EN_ZH_RULES = `For English → Chinese items:
- Judge whether the Chinese is grammatical, natural and faithful to the English meaning.
- Accept any correct alternative wording; using the target grammar is encouraged but not mandatory if the answer is otherwise correct.
- Penalise wrong characters, wrong word order, missing information and wrong meaning.
- "correction" = the learner's answer with minimal edits to make it correct (or the best natural translation if the answer is unusable). Give its pinyin in "correctionPinyin".`;

const ZH_ANY_RULES = `For Chinese → any language items:
- The learner translated Chinese sentences into ANY language of their choice. Detect the language of each answer and report it in "detectedLanguage".
- Judge only whether the meaning faithfully conveys the Chinese sentence (all key information, who/what/when, negation, aspect, and the meaning of the target grammar).
- Ignore minor spelling, punctuation and capitalisation slips in the learner's language.
- "correction" = a natural, accurate translation written in the SAME language the learner used.`;

export function buildGradingPrompt({ direction = "zh-any", items, answers }) {
  let hasEnZh = false;
  let hasZhAny = false;
  const list = items
    .map((item, i) => {
      const dir = item.direction || direction;
      const answer = (answers[i] || "").trim();
      if (dir === "en-zh") {
        hasEnZh = true;
        return `${i + 1}. [English → Chinese]\n   English source: ${item.english}\n   Reference Chinese: ${item.hanzi}\n   Target grammar: "${item.grammar.structure}" (${item.grammar.meaning || ""})\n   Learner answer: ${answer || "(blank)"}`;
      }
      hasZhAny = true;
      return `${i + 1}. [Chinese → any language]\n   Chinese source: ${item.hanzi}\n   Reference English: ${item.english}\n   Target grammar: "${item.grammar.structure}" (${item.grammar.meaning || ""})\n   Learner answer: ${answer || "(blank)"}`;
    })
    .join("\n");

  const rules = [hasEnZh ? EN_ZH_RULES : "", hasZhAny ? ZH_ANY_RULES : ""]
    .filter(Boolean)
    .join("\n\n");

  return `You are a fair, encouraging Chinese teacher marking a translation exercise.
${rules}
- Score each answer from 0 to 100. verdict: "correct" (score >= 85), "partial" (50–84) or "incorrect" (< 50). Blank answers score 0.
- "feedback" = 1–2 short sentences in English explaining the main issue or confirming what was good.

Answers to mark:
${list}

Return ONLY valid JSON (no markdown) in this exact shape:
{
  "results": [
    {
      "score": 0,
      "verdict": "correct | partial | incorrect",
      "feedback": "Short feedback in English",
      "correction": "Corrected or model translation",
      "correctionPinyin": "Pinyin (only for Chinese answers, else empty)",
      "detectedLanguage": "Language of the learner's answer"
    }
  ]
}
The "results" array must have exactly ${items.length} entries in the same order.`;
}

const verdictFor = (score) => (score >= 85 ? "correct" : score >= 50 ? "partial" : "incorrect");

export function normalizeGrading(json, count) {
  const raw = Array.isArray(json?.results) ? json.results : Array.isArray(json) ? json : [];
  return Array.from({ length: count }, (_, i) => {
    const r = raw[i];
    if (!r || typeof r !== "object") {
      return { graded: false, score: null, verdict: "ungraded", feedback: "The AI did not return a mark for this answer.", correction: "", correctionPinyin: "", detectedLanguage: "" };
    }
    let score = Number(r.score);
    if (!Number.isFinite(score)) score = r.verdict === "correct" ? 100 : r.verdict === "partial" ? 60 : 0;
    score = Math.max(0, Math.min(100, Math.round(score)));
    return {
      graded: true,
      score,
      verdict: ["correct", "partial", "incorrect"].includes(r.verdict) ? r.verdict : verdictFor(score),
      feedback: typeof r.feedback === "string" ? r.feedback : "",
      correction: typeof r.correction === "string" ? r.correction : "",
      correctionPinyin: typeof r.correctionPinyin === "string" ? r.correctionPinyin : "",
      detectedLanguage: typeof r.detectedLanguage === "string" ? r.detectedLanguage : "",
    };
  });
}

export function summarizeResults(results) {
  const graded = results.filter((r) => r.graded);
  const total = graded.reduce((sum, r) => sum + r.score, 0);
  return {
    graded: graded.length,
    count: results.length,
    correct: graded.filter((r) => r.verdict === "correct").length,
    average: graded.length ? Math.round(total / graded.length) : null,
  };
}

export function describeAIError(err) {
  if (err?.code === "AI_DISABLED") return "AI is not configured for this site, so answers can't be generated or marked by AI.";
  if (err?.code === "AUTH_REQUIRED") return "Please sign in via Cloud sync to use AI translation practice.";
  if (isUnauthorizedError(err)) return "The AI service rejected the request (401 Unauthorized / App Check). Please try again later.";
  return `AI request failed: ${String(err?.message || err)}`;
}

/**
 * Generates a translation session. When AI is unavailable, falls back to the grammar
 * curriculum example sentences and reports the reason in `notice`.
 */
export async function generateTranslationSession({
  direction = "zh-any",
  directions = null,
  words,
  wordLevels,
  grammarLevels,
  count = 5,
  flashcardMap = null,
  wordProgressMap = null,
  grammarProgressMap = null,
  now = Date.now(),
  fetcher = fetch,
  requestJson = requestAIJson,
  aiOptions = {},
  rng = Math.random,
} = {}) {
  const selectedDirs =
    Array.isArray(directions) && directions.length ? directions : [direction];
  const resolvedDirs = [
    ...new Set(selectedDirs.filter((d) => TRANSLATION_DIRECTIONS[d])),
  ];
  const activeDirs = resolvedDirs.length ? resolvedDirs : ["zh-any"];

  const grammarEntries = await loadGrammarData(fetcher);
  const specs = pickSessionSpecs({
    grammarEntries,
    grammarLevels,
    words,
    wordLevels,
    count,
    flashcardMap,
    wordProgressMap,
    grammarProgressMap,
    now,
    rng,
  });
  let items,
    notice = "";
  try {
    const json = await requestJson({
      prompt: buildGenerationPrompt({ specs, wordLevels, grammarLevels, words }),
      fetcher,
      action: "GENERATE_TRANSLATION",
      ...aiOptions,
    });
    items = normalizeGeneratedItems(json, specs);
  } catch (err) {
    console.warn("Translation generation fell back to curriculum examples:", err);
    items = specs.map(exampleItem);
    notice = `${describeAIError(err)} Using curriculum example sentences instead.`;
  }
  const assigned = assignDirections(items.length, activeDirs, rng);
  items = items.map((item, i) => ({ ...item, direction: assigned[i] }));
  return {
    direction: activeDirs[0],
    directions: activeDirs,
    items,
    notice,
    wordLevels,
    grammarLevels,
  };
}

/** Normalizes Hanzi for direct dictation comparison (strips whitespace & punctuation). */
export function normalizeHanziForCompare(text) {
  return String(text || "")
    .normalize("NFKC")
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function levenshtein(a, b) {
  const m = a.length,
    n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array(n + 1);
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

/** Directly compares learner Hanzi against the expected Chinese sentence (no AI call). */
export function gradeHanziDirect(expectedHanzi, learnerAnswer, expectedPinyin = "") {
  const rawAns = String(learnerAnswer || "").trim();
  const normExp = normalizeHanziForCompare(expectedHanzi);
  const normAns = normalizeHanziForCompare(rawAns);
  if (!normAns) {
    return {
      graded: true,
      score: 0,
      verdict: "incorrect",
      feedback: "No answer given.",
      correction: expectedHanzi,
      correctionPinyin: expectedPinyin,
      detectedLanguage: "Chinese",
      blank: true,
    };
  }
  if (normAns === normExp) {
    return {
      graded: true,
      score: 100,
      verdict: "correct",
      feedback: "Exact match!",
      correction: "",
      correctionPinyin: "",
      detectedLanguage: "Chinese",
    };
  }
  const expChars = [...normExp];
  const ansChars = [...normAns];
  const dist = levenshtein(expChars, ansChars);
  const maxLen = Math.max(expChars.length, ansChars.length, 1);
  const score = Math.min(84, Math.max(0, Math.round((1 - dist / maxLen) * 100)));
  const verdict = score >= 50 ? "partial" : "incorrect";
  return {
    graded: true,
    score,
    verdict,
    feedback:
      dist === 1
        ? "Almost! 1 character differs from the sentence."
        : `${dist} character differences from the sentence.`,
    correction: expectedHanzi,
    correctionPinyin: expectedPinyin,
    detectedLanguage: "Chinese",
  };
}

/** Fallback TTS: generates OGG speech via https://tts.ai/text-to-speech/?model=piper. */
export async function synthesizeSpeech(
  text,
  { requestTTS = fetchPiperOgg, aiOptions = {} } = {},
) {
  return requestTTS({ text, ...aiOptions });
}

/**
 * Grades all answers of a session (supports mixed modes in one session):
 * - "speak-hanzi" items: direct character comparison (0 AI calls).
 * - Blank answers: scored 0 locally (0 AI calls).
 * - All remaining "zh-any", "en-zh", "speak-translate" items: 1 batched AI call.
 */
export async function gradeTranslationSession({
  session,
  answers,
  fetcher = fetch,
  requestJson = requestAIJson,
  aiOptions = {},
} = {}) {
  const { direction, items } = session;
  const results = items.map(() => null);
  const toGrade = [];
  items.forEach((item, i) => {
    const itemDir = item.direction || direction;
    if (itemDir === "speak-hanzi") {
      results[i] = gradeHanziDirect(item.hanzi, answers[i], item.pinyin);
    } else if ((answers[i] || "").trim()) {
      toGrade.push(i);
    } else {
      results[i] = {
        graded: true,
        score: 0,
        verdict: "incorrect",
        feedback: "No answer given.",
        correction: "",
        correctionPinyin: "",
        detectedLanguage: "",
        blank: true,
      };
    }
  });
  if (toGrade.length) {
    const json = await requestJson({
      prompt: buildGradingPrompt({
        direction,
        items: toGrade.map((i) => items[i]),
        answers: toGrade.map((i) => answers[i]),
      }),
      fetcher,
      action: "GRADE_TRANSLATION",
      ...aiOptions,
    });
    normalizeGrading(json, toGrade.length).forEach((r, k) => {
      results[toGrade[k]] = r;
    });
  }
  return { results, summary: summarizeResults(results) };
}

const cleanHanzi = (word) => String(word || "").replace(/\d+$/, "");
const tonedPinyin = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .normalize("NFC");

/**
 * Converts a graded translation item into a quiz correctness flag and SM-2 q score (0–5).
 * Returns null if the item was not graded (e.g. malformed AI response).
 */
export function scoreTranslationResult(
  result,
  { timeSeconds = 15, usedHint = false } = {},
) {
  if (!result?.graded) return null;
  const time = Math.max(0, Number.isFinite(timeSeconds) ? timeSeconds : 15);
  const correct = result.verdict === "correct";
  const nearMiss = result.verdict === "partial";
  const rawQ = quizToQ(
    { correct, nearMiss, time, usedHint: Boolean(usedHint), type: "typed" },
    8,
    35,
  );
  const qScore = correct ? Math.max(3, rawQ) : rawQ;
  return { correct, nearMiss, qScore, time, usedHint: Boolean(usedHint) };
}

/**
 * Identifies the HSK vocabulary entries practiced in a translation question,
 * prioritizing target words suggested for the sentence (`item.words` / `item.wordsUsed`),
 * and falling back to greedy longest-match segmentation of the Chinese sentence.
 */
export function extractPracticedWords({
  item,
  direction = "zh-any",
  answer = "",
  correct = false,
  pinyinHint = "",
  words = [],
  wordLevels = [],
  maxWords = 4,
} = {}) {
  if (!item || !words.length) return [];

  const byHanzi = new Map();
  let maxLen = 1;
  for (const entry of words) {
    const h = cleanHanzi(entry?.[0]);
    if (!h) continue;
    if (h.length > maxLen) maxLen = h.length;
    if (!byHanzi.has(h)) byHanzi.set(h, []);
    byHanzi.get(h).push(entry);
  }

  const wLevels = new Set(
    (wordLevels || []).map((l) => `hsk-${levelNumber(l)}`).filter((l) => !l.endsWith("null")),
  );
  const inLevel = (entry) => !wLevels.size || wLevels.has(entry[4]);

  function resolveEntry(hanzi, pinyinSource) {
    const all = byHanzi.get(hanzi);
    if (!all?.length) return null;
    if (all.length === 1) return all[0];
    const pNorm = tonedPinyin(pinyinSource);
    if (!pNorm) return null;
    const syllables = new Set(pNorm.match(/[\p{L}]+/gu) || []);
    const compact = [...syllables].join("");
    const matches = all.filter((e) => {
      const target = tonedPinyin(e[1]).replace(/\s+/g, "");
      if (!target) return false;
      return hanzi.length === 1
        ? syllables.has(target) || pNorm.includes(target)
        : compact.includes(target) || pNorm.includes(target);
    });
    return matches.length === 1 ? matches[0] : null;
  }

  const knownTerms = new Set(byHanzi.keys());

  function segmentHanzi(text) {
    const { spans, tokenSet } = segmentHanziSpans(text, knownTerms, maxLen);
    const ordered = [];
    const seen = new Set();
    for (const sp of spans) {
      if (!seen.has(sp.term)) {
        seen.add(sp.term);
        ordered.push(sp.term);
      }
    }
    return { ordered, tokenSet };
  }

  function collectFromText(text, pinyinSource) {
    if (!text) return [];
    const { ordered, tokenSet } = segmentHanzi(text);
    const picked = [];
    const seenKeys = new Set();
    const add = (entry) => {
      if (!entry) return;
      const key = flashcardKey(entry);
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      picked.push(entry);
    };

    for (const entry of item.words || []) {
      const h = cleanHanzi(entry?.[0]);
      if (h && tokenSet.has(h)) {
        add(entry);
      }
    }

    for (const rawWord of item.wordsUsed || []) {
      const h = cleanHanzi(rawWord);
      if (h && tokenSet.has(h)) {
        const entry = resolveEntry(h, pinyinSource);
        if (entry && inLevel(entry)) add(entry);
      }
    }

    if (picked.length < 2) {
      const candidates = ordered
        .map((t) => resolveEntry(t, pinyinSource))
        .filter(Boolean);
      const levelCandidates = candidates.filter(inLevel);
      const pool = levelCandidates.length ? levelCandidates : candidates;
      const prioritized = [
        ...pool.filter((e) => cleanHanzi(e[0]).length >= 2),
        ...pool.filter((e) => cleanHanzi(e[0]).length < 2),
      ];
      for (const entry of prioritized) {
        if (picked.length >= maxWords) break;
        add(entry);
      }
    }

    return picked.slice(0, Math.max(maxWords, (item.words || []).length));
  }

  if (direction === "en-zh" && correct && /[\u4e00-\u9fff]/.test(answer)) {
    const fromAnswer = collectFromText(
      answer,
      [pinyinHint, item.pinyin].filter(Boolean).join(" "),
    );
    if (fromAnswer.length) return fromAnswer;
  }
  return collectFromText(item.hanzi || "", item.pinyin || "");
}

/** Builds per-question word progress updates for a graded translation session. */
export function buildSessionProgressUpdates({
  session,
  answers = [],
  results = [],
  words = [],
  timesSeconds = [],
  hintsUsed = [],
} = {}) {
  if (!session?.items?.length) return [];
  return session.items.map((item, index) => {
    const result = results[index];
    const scored = scoreTranslationResult(result, {
      timeSeconds: timesSeconds[index],
      usedHint: hintsUsed[index],
    });
    const mode = item.direction || session.direction;
    if (!scored) {
      return { index, mode, scored: null, entries: [], grammar: item.grammar || null };
    }
    const entries = extractPracticedWords({
      item,
      direction: mode,
      answer: answers[index] || "",
      correct: scored.correct,
      pinyinHint: result?.correctionPinyin || "",
      words,
      wordLevels: session.wordLevels,
    });
    return { index, mode, scored, entries, grammar: item.grammar || null };
  });
}

export const RETEST_PASS_BASELINE = 85;

/**
 * Returns a new session object with the same generated items reshuffled into a
 * new random order (guaranteed different when items.length > 1). When multiple
 * modes are active, items that scored >= `baseline` switch to a different mode,
 * while items below `baseline` keep their original mode so the learner retries it.
 */
export function reshuffleTranslationSession(session, optionsOrRng = Math.random) {
  if (!session?.items?.length) return session;
  const opts =
    typeof optionsOrRng === "function" ? { rng: optionsOrRng } : optionsOrRng || {};
  const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
  const baseline =
    typeof opts.baseline === "number" ? opts.baseline : RETEST_PASS_BASELINE;
  const results = Array.isArray(opts.results)
    ? opts.results
    : Array.isArray(session.lastResults)
      ? session.lastResults
      : null;

  const paired = session.items.map((item, idx) => ({
    item,
    result: results ? results[idx] : null,
  }));
  let shuffledPairs = shuffled(paired, rng);
  if (
    paired.length > 1 &&
    shuffledPairs.every((p, idx) => p.item === paired[idx].item)
  ) {
    shuffledPairs = [...shuffledPairs.slice(1), shuffledPairs[0]];
  }

  const activeDirs =
    Array.isArray(session.directions) && session.directions.length
      ? session.directions.filter((d) => TRANSLATION_DIRECTIONS[d])
      : [session.direction || "zh-any"];

  const items = shuffledPairs.map(({ item, result }) => {
    if (activeDirs.length <= 1) return item;
    if (results) {
      const passed =
        Boolean(result?.graded) &&
        typeof result.score === "number" &&
        result.score >= baseline;
      if (!passed) return item;
    }
    const prevDir = item.direction || session.direction;
    const alternatives = activeDirs.filter((d) => d !== prevDir);
    const nextDir = alternatives[Math.floor(rng() * alternatives.length)];
    return { ...item, direction: nextDir };
  });

  return {
    ...session,
    items,
    lastResults: null,
    progressRecorded: false,
  };
}

/**
 * Persists session word progress, SM-2 flashcard scheduling, and grammar progress
 * sequentially so repeated words/grammar across questions update deterministically.
 */
export async function recordSessionProgress({
  updates = [],
  progressStore,
  flashcardStore,
  grammarStore = null,
} = {}) {
  const byQuestion = updates.map(() => []);
  const grammarByQuestion = updates.map(() => null);
  const uniqueKeys = new Set();
  const uniqueGrammarKeys = new Set();
  for (const u of updates) {
    if (!u?.scored) continue;
    for (const entry of u.entries || []) {
      const quiz = await progressStore.record(entry, u.mode, u.scored.correct, {
        qScore: u.scored.qScore,
        time: u.scored.time,
        usedHint: u.scored.usedHint,
      });
      const flashcard = flashcardStore
        ? await flashcardStore.record(entry, u.scored.qScore, { isQuiz: true })
        : null;
      uniqueKeys.add(flashcardKey(entry));
      byQuestion[u.index].push({
        entry,
        quiz,
        flashcard,
        qScore: u.scored.qScore,
        correct: u.scored.correct,
      });
    }
    if (grammarStore && u.grammar) {
      const savedGrammar = await grammarStore.record(
        u.grammar,
        u.mode,
        u.scored.correct,
      );
      if (savedGrammar) {
        uniqueGrammarKeys.add(savedGrammar.key);
        grammarByQuestion[u.index] = savedGrammar;
      }
    }
  }
  return {
    byQuestion,
    grammarByQuestion,
    totalWords: uniqueKeys.size,
    totalGrammar: uniqueGrammarKeys.size,
  };
}

export const SENTENCE_REUSE_PROB_CORRECT = 0.25;
export const SENTENCE_REUSE_PROB_INCORRECT = 0.4;

export function shouldReuseSentence(isCorrect, rng = Math.random) {
  const prob = isCorrect
    ? SENTENCE_REUSE_PROB_CORRECT
    : SENTENCE_REUSE_PROB_INCORRECT;
  return rng() < prob;
}

/**
 * Builds a Fill-in-the-Sentence question from an AI-generated sentence item by
 * removing 1–2 HSK vocabulary words from `item.hanzi` and generating separate
 * 4-option choice sets per blank (`blankOptions`).
 * Pass `excludeBlankKeys` / `excludePositions` when reusing a sentence so a
 * different blank position is chosen.
 */
export function buildAISentenceBlankQuestion(
  item,
  {
    words = [],
    wordLevels = [],
    neighborSets = null,
    wordThemeMap = null,
    wordRadicalMap = null,
    flashcardMap = null,
    wordProgressMap = null,
    now = Date.now(),
    excludeBlankKeys = null,
    excludePositions = null,
    rng = Math.random,
  } = {},
) {
  if (!item?.hanzi || !words.length) return null;
  const zh = String(item.hanzi).trim();
  const wLevels = new Set(
    (wordLevels || []).map((l) => `hsk-${levelNumber(l)}`).filter((l) => !l.endsWith("null")),
  );
  const wordPool = words.filter((w) => w?.[0] && w?.[1] && w?.[3] && (!wLevels.size || wLevels.has(w[4])));
  if (wordPool.length < 4) return null;

  const indexByKey = new Map();
  const allKnownTerms = new Set();
  let maxLexLen = 1;
  words.forEach((w, idx) => {
    indexByKey.set(flashcardKey(w), idx);
    const h = cleanHanzi(w?.[0]);
    if (h) {
      allKnownTerms.add(h);
      if (h.length > maxLexLen) maxLexLen = h.length;
    }
  });

  const practiced = extractPracticedWords({
    item,
    direction: "zh-any",
    correct: true,
    words,
    wordLevels,
    maxWords: 8,
  });
  const practicedByTerm = new Map();
  for (const entry of practiced) {
    const term = cleanHanzi(entry[0]);
    if (term && !practicedByTerm.has(term)) practicedByTerm.set(term, entry);
  }

  // Restrict blank candidates strictly to segmented token spans so compound words are never bisected
  const { spans, counts } = segmentHanziSpans(zh, allKnownTerms, maxLexLen);
  const hasPriorityMaps = Boolean(flashcardMap || wordProgressMap);
  const located = [];
  for (const sp of spans) {
    if (counts.get(sp.term) !== 1) continue;
    const entry = practicedByTerm.get(sp.term);
    if (!entry) continue;
    const tier = hasPriorityMaps
      ? classifyWordPriority(entry, { flashcardMap, wordProgressMap, now })
      : PRIORITY_TIER.NEW;
    located.push({
      entry,
      term: sp.term,
      at: sp.at,
      end: sp.end,
      pos: `${sp.at}-${sp.end}`,
      tier,
    });
  }
  if (!located.length) return null;

  const excludedKeys = new Set(excludeBlankKeys || []);
  const excludedPos = new Set(excludePositions || []);

  // Rank strictly by priority tier (DUE_HARD -> NEW -> EASY), then multi-char before single-char
  const ranked = [];
  for (const tier of [
    PRIORITY_TIER.DUE_HARD,
    PRIORITY_TIER.NEW,
    PRIORITY_TIER.EASY,
  ]) {
    const inTier = located.filter((x) => x.tier === tier);
    if (!inTier.length) continue;
    const multi = shuffled(
      inTier.filter((x) => x.term.length >= 2),
      rng,
    );
    const single = shuffled(
      inTier.filter((x) => x.term.length < 2),
      rng,
    );
    ranked.push(...multi, ...single);
  }

  const keyOf = (list) =>
    list
      .slice()
      .sort((a, b) => a.at - b.at)
      .map((b) => b.pos)
      .join(",");

  const overlapsAny = (list, cand) =>
    list.some((b) => !(cand.end <= b.at || cand.at >= b.end) || cand.term === b.term);

  const wantTwo = zh.length >= 10 && rng() < 0.65;

  function pickBlanks(candidates, requireUnusedPos) {
    const pool = requireUnusedPos
      ? candidates.filter((c) => !excludedPos.has(c.pos))
      : candidates;
    if (!pool.length) return null;

    if (wantTwo && pool.length >= 2) {
      for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          if (overlapsAny([pool[i]], pool[j])) continue;
          const pair = [pool[i], pool[j]];
          if (!excludedKeys.has(keyOf(pair))) return pair;
        }
      }
    }
    for (const c of pool) {
      if (!excludedKeys.has(keyOf([c]))) return [c];
    }
    if (!wantTwo && pool.length >= 2) {
      for (let i = 0; i < pool.length; i++) {
        for (let j = i + 1; j < pool.length; j++) {
          if (overlapsAny([pool[i]], pool[j])) continue;
          const pair = [pool[i], pool[j]];
          if (!excludedKeys.has(keyOf(pair))) return pair;
        }
      }
    }
    return null;
  }

  // First try completely fresh blank positions; fall back to any unseen blank combination
  const blanks =
    (excludedPos.size ? pickBlanks(ranked, true) : null) ||
    pickBlanks(ranked, false);
  if (!blanks) return null;

  const primaryBlank = blanks
    .slice()
    .sort((a, b) => a.tier - b.tier || b.term.length - a.term.length)[0];
  const primaryId = indexByKey.get(flashcardKey(primaryBlank.entry)) ?? -1;

  blanks.sort((a, b) => a.at - b.at);
  const blankKey = blanks.map((b) => b.pos).join(",");
  const blankPositions = blanks.map((b) => b.pos);

  const entries = blanks.map((b) => b.entry);
  const correctTerms = blanks.map((b) => b.term);
  const correctSet = new Set(correctTerms);

  // Build masked sentence prompt (numbered when there are 2 blanks)
  let prompt = "";
  let cursor = 0;
  blanks.forEach((b, bi) => {
    const marker = blanks.length > 1 ? ` ____(${bi + 1}) ` : " ____ ";
    prompt += zh.slice(cursor, b.at) + marker;
    cursor = b.end;
  });
  prompt += zh.slice(cursor);
  prompt = prompt.replace(/\s{2,}/g, " ").trim();

  // Build syllable-aligned masked pinyin hint; empty string hides hint button if alignment fails
  const pinyinHint =
    maskSentencePinyin(item.pinyin || "", blanks, { zh }) || "";

  const normPlain = (s) =>
    String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z]/g, "");
  const extractPosTags = (s) =>
    new Set(String(s || "").toLowerCase().match(/[a-z]+/g) || []);
  const sharesPos = (posA, posB) =>
    posA.size > 0 && posB.size > 0 && [...posA].some((t) => posB.has(t));

  // Pick 3 plausible distractors per blank from wordPool (excluding ONLY direct word-connection neighbors)
  const effectiveNeighbors = ensureWordNeighborSets(words, neighborSets);
  const cleanWords = words.map((w) => cleanHanzi(w?.[0]));
  const byTerm = new Map();
  wordPool.forEach((w) => {
    const t = cleanHanzi(w[0]);
    if (t && !byTerm.has(t)) byTerm.set(t, w);
  });

  const blankOptions = blanks.map((b, bi) => {
    const bIdx = indexByKey.get(flashcardKey(b.entry)) ?? -1;
    const bPlain = normPlain(b.entry[1]);
    const bPos = extractPosTags(b.entry[2]);
    const seenTerms = new Set([b.term]);
    const distractors = shuffled(
      wordPool.filter((w) => {
        const wTerm = cleanHanzi(w[0]);
        if (!wTerm || correctSet.has(wTerm)) return false;
        const wIdx = indexByKey.get(flashcardKey(w)) ?? -1;
        return !isDirectWordConnectionNeighbor(bIdx, wIdx, {
          neighborSets: effectiveNeighbors,
          cleanWords,
          wordA: b.term,
          wordB: wTerm,
        });
      }),
      rng,
    )
      .map((w) => {
        const wTerm = cleanHanzi(w[0]);
        const wIdx = indexByKey.get(flashcardKey(w)) ?? -1;
        const wPos = extractPosTags(w[2]);
        const lenMatch = wTerm.length === b.term.length ? 4 : 0;
        const posMatch = sharesPos(bPos, wPos) ? 2.5 : 0;
        const datasetSignals = inspectDistractorDatasetSignals({
          aIdx: bIdx,
          bIdx: wIdx,
          wordA: b.term,
          wordB: wTerm,
          neighborSets: effectiveNeighbors,
          cleanWords,
          wordThemeMap,
          wordRadicalMap,
        });
        const levelMatch = w[4] === b.entry[4] ? 2 : 0;
        const phon =
          bPlain.slice(0, 2) && normPlain(w[1]).slice(0, 2) === bPlain.slice(0, 2)
            ? 2
            : 0;
        return {
          term: wTerm,
          entry: w,
          s:
            lenMatch +
            posMatch +
            datasetSignals.totalBonus +
            levelMatch +
            phon +
            rng(),
        };
      })
      .sort((a, b2) => b2.s - a.s);

    const picked = [
      {
        text: b.term,
        correct: true,
        entry: entries[bi],
        entries: [entries[bi]],
      },
    ];
    for (const d of distractors) {
      if (picked.length >= 4) break;
      if (!d.term || seenTerms.has(d.term)) continue;
      seenTerms.add(d.term);
      const e = byTerm.get(d.term) || d.entry;
      picked.push({
        text: d.term,
        correct: false,
        entry: e,
        entries: e ? [e] : [],
      });
    }
    return picked.length === 4 ? shuffled(picked, rng) : null;
  });

  if (blankOptions.some((opts) => !opts)) return null;

  return {
    id: primaryId,
    mode: "sentence",
    prompt,
    blanks: correctTerms,
    blankKey,
    blankPositions,
    entry: primaryBlank.entry,
    entries,
    blankOptions,
    options: blankOptions[0],
    pinyinHint,
    sentence: [zh, item.pinyin || "", item.english || ""],
    grammar: item.grammar || null,
    grammarNote: item.grammarNote || "",
    sourceItem: item,
  };
}
