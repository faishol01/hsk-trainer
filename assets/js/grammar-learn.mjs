// AI Grammar Learning mode:
// 1. User chooses an HSK level (1–6).
// 2. Selects a grammar point using the same priority as vocab quiz generation
//    (due/hard -> learned weakest-first -> 5% chance for new).
// 3. Generates 5 AI sentences strictly using that grammar and strictly using
//    vocabulary at or below the chosen HSK level.
// 4. User writes the Chinese translation for each sentence and marks all 5 with AI.

import { requestAIJson } from "./story-ai.mjs";
import { describeAIError } from "./translation-quiz.mjs";
import { grammarKey } from "./grammar-quiz.mjs";
import {
  NEW_WORD_CHANCE,
  orderGrammarCandidates,
} from "./quiz-priority.mjs";
import { selectSessionCandidates } from "./quiz-queue.mjs";
import {
  buildAllowedVocabularyList,
  formatSilentLexiconAudit,
  formatStrictVocabularyLockSection,
} from "./hsk-lexicon.mjs";

export const GRAMMAR_LEARN_SENTENCE_COUNT = 5;
export const GRAMMAR_ACCEPTABLE_SCORE = 70;

export function isLearnedGrammar(entry, grammarProgressMap = null) {
  if (!entry || !grammarProgressMap) return false;
  const rec = grammarProgressMap.get(grammarKey(entry));
  return Boolean(rec && (rec.correct || 0) > 0);
}

function shuffled(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function normalizeGrammarLevel(level) {
  const m = String(level ?? "1").match(/([1-6])/);
  return m ? Number(m[1]) : 1;
}

/**
 * Picks a single grammar entry for `level` using the same priority rule as
 * vocabulary quiz generation (due/hard -> learned weakest-first -> 5% new).
 */
export function pickGrammarForLearning(
  grammarEntries = [],
  level = 1,
  {
    grammarProgressMap = null,
    excludeKey = null,
    wordSpacing = null,
    questionIndex = 0,
    cycleState = null,
    now = Date.now(),
    rng = Math.random,
    newWordChance = NEW_WORD_CHANCE,
  } = {},
) {
  const targetLevel = normalizeGrammarLevel(level);
  const matching = (grammarEntries || []).filter(
    (g) => Number(g?.level) === targetLevel && (g?.structure || g?.meaning),
  );
  if (!matching.length) {
    throw new Error(`No grammar patterns found for HSK ${targetLevel}.`);
  }
  const pool =
    excludeKey && matching.length > 1
      ? matching.filter((g) => grammarKey(g) !== excludeKey)
      : matching;

  if (cycleState) {
    const idList = pool.map((g) => g.id);
    const byId = new Map(pool.map((g) => [g.id, g]));
    const previousId =
      excludeKey != null
        ? matching.find((g) => grammarKey(g) === excludeKey)?.id ?? -1
        : -1;
    const pickedIds = selectSessionCandidates(idList, {
      previous: previousId,
      wordSpacing,
      questionIndex,
      cycleState,
      isLearnedFn: (id) => isLearnedGrammar(byId.get(id), grammarProgressMap),
      rng,
      learnedInUnshownChance: 1 - newWordChance,
    });
    return byId.get(pickedIds[0]) || pool[0];
  }

  const ordered = orderGrammarCandidates(pool, {
    grammarProgressMap,
    now,
    rng,
    newWordChance,
  });
  return ordered[0];
}

/**
 * Returns the full cumulative allowed vocabulary list strictly at `hsk-1`
 * through `hsk-<level>` (expanding optional parenthetical forms) to enforce
 * the closed whitelist during AI sentence generation.
 */
export function sampleAllowedWords(
  words = [],
  level = 1,
  { maxSample = Infinity, rng = Math.random } = {},
) {
  const targetLevel = normalizeGrammarLevel(level);
  const full = buildAllowedVocabularyList(words, targetLevel);
  if (!Number.isFinite(maxSample) || full.length <= maxSample) return full;
  return shuffled(full, rng).slice(0, maxSample);
}

/**
 * Builds the AI prompt to generate 5 English→Chinese translation sentences
 * strictly using `grammar` and strictly limited to the closed HSK `level` or
 * lower vocabulary whitelist (matching `generate_hsk_sentences.py`).
 */
export function buildGrammarLearnGenerationPrompt({
  grammar,
  level = grammar?.level || 1,
  allowedWords = [],
  count = GRAMMAR_LEARN_SENTENCE_COUNT,
}) {
  const lvl = normalizeGrammarLevel(level);
  const levelLabel = `HSK ${lvl}`;
  const vocabLockSection = formatStrictVocabularyLockSection({
    levelLabel,
    allowedWords,
    targetAllowance: `plus the target grammar pattern "${grammar.structure || grammar.meaning}"`,
  });
  const lexiconAudit = formatSilentLexiconAudit(levelLabel);
  const exampleLines = String(grammar?.example || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const pinyinLines = String(grammar?.examplePinyin || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const translationLines = String(grammar?.translation || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const exampleLine = exampleLines.length
    ? `\n- Reference pattern example(s) (do NOT copy verbatim):\n${exampleLines
        .map((line, idx) => {
          const py = pinyinLines.length === exampleLines.length ? ` [${pinyinLines[idx]}]` : "";
          const en =
            translationLines.length === exampleLines.length
              ? ` — ${translationLines[idx]}`
              : "";
          return `  - ${line}${py}${en}`;
        })
        .join("\n")}`
    : "";
  const patternEnglishLine = grammar?.patternEnglish
    ? `\n- Pattern explanation: ${grammar.patternEnglish}`
    : "";
  const meaningLine = grammar?.meaning
    ? `\n- Category / note: ${grammar.meaning}`
    : "";

  return `You are a native Mandarin Chinese speaker and experienced New HSK (新汉语水平考试, 3.0 standard) teacher.

Generate exactly ${count} original, natural everyday sentences for a learner practicing ONE target grammar pattern via English → Chinese translation.

## Target Grammar Pattern
- Level: ${levelLabel}
- Structure: ${grammar.structure || grammar.meaning}
- Type: ${grammar.lesson || "Grammar"}${patternEnglishLine}${meaningLine}${exampleLine}

${vocabLockSection}

## STRICT Rules
1. STRICT GRAMMAR REQUIREMENT: EVERY single one of the ${count} Chinese sentences MUST explicitly and naturally use the target grammar pattern "${grammar.structure || grammar.meaning}". Do NOT omit it or swap it for an unrelated structure.
2. HIGH VARIETY — DO NOT ANCHOR TO THE REFERENCE EXAMPLES:
   - Treat the reference example(s) ONLY as a guide to the grammar rule. Do NOT clone their sentence template, subjects, objects, verbs, locations, or topics with minor word swaps.
   - Across the ${count} sentences, deliberately vary:
     * Real-life scenarios & topics (e.g., home, work/school, travel/transit, shopping/dining, health/weather, hobbies/social plans)
     * Subjects & perspectives (first person, second person, third person, plural/named people)
     * Sentence functions where the grammar naturally allows (statements, questions, negations, polite suggestions, comparisons, past/present/future contexts)
     * Lexical choices & sentence structures around the target grammar pattern (all strictly from the allowed whitelist above)
3. STRICT VOCABULARY LEVEL LOCK (HSK ${lvl} OR LOWER):
   - Do NOT use any HSK ${lvl + 1}+ vocabulary, idioms, or literary words.
   - Every single word outside the target grammar pattern and narrow numeral/name/punctuation exceptions MUST come strictly from the allowed vocabulary whitelist above.
4. Naturalness & Clarity:
   - Write crisp, idiomatic Mainland China Mandarin (6–24 characters per sentence).
   - Make each English prompt unambiguous and natural so the learner can accurately translate it back into Chinese using the target grammar pattern.
   - Provide tone-marked pinyin for each Chinese sentence and a one-sentence English note explaining how the grammar pattern works in that sentence.
5. Mandatory Silent Verification:
${lexiconAudit}

Return ONLY valid JSON (no markdown fences, no commentary) in this exact shape:
{
  "items": [
    {
      "english": "Natural English sentence to translate into Chinese",
      "hanzi": "Original Chinese sentence strictly using the target grammar",
      "pinyin": "Tone-marked pinyin",
      "grammarNote": "Short English explanation of how the target grammar is used here",
      "wordsUsed": ["词1", "词2"],
      "segmentedWords": ["词1", "词2"]
    }
  ]
}
The "items" array must contain exactly ${count} entries. "segmentedWords" must list every lexical word used in "hanzi" (excluding punctuation) in order so each sentence can be verified against the strict New ${levelLabel} whitelist.`;
}

export function normalizeGrammarLearnItems(
  json,
  grammar,
  expectedCount = GRAMMAR_LEARN_SENTENCE_COUNT,
) {
  const raw = Array.isArray(json?.items)
    ? json.items
    : Array.isArray(json)
      ? json
      : [];
  const items = raw
    .map((item) => {
      if (
        !item ||
        typeof item.hanzi !== "string" ||
        !item.hanzi.trim() ||
        typeof item.english !== "string" ||
        !item.english.trim()
      ) {
        return null;
      }
      return {
        english: item.english.trim(),
        hanzi: item.hanzi.replace(/\*\*/g, "").trim(),
        pinyin: typeof item.pinyin === "string" ? item.pinyin.trim() : "",
        grammarNote:
          typeof item.grammarNote === "string" ? item.grammarNote.trim() : "",
        wordsUsed: Array.isArray(item.wordsUsed)
          ? item.wordsUsed.filter((w) => typeof w === "string" && w.trim())
          : [],
        grammar,
      };
    })
    .filter(Boolean)
    .slice(0, expectedCount);

  if (!items.length) {
    throw new Error("AI did not return any usable practice sentences.");
  }
  return items;
}

/**
 * Builds the AI prompt to grade the learner's 5 Chinese translations, checking
 * both translation accuracy and strict use of the target grammar pattern.
 */
export function buildGrammarLearnGradingPrompt({
  grammar,
  level = grammar?.level || 1,
  items = [],
  answers = [],
}) {
  const lvl = normalizeGrammarLevel(level);
  const rows = items
    .map((item, i) => {
      const ans = String(answers[i] || "").trim();
      return `${i + 1}. English prompt: ${item.english}\n   Reference Chinese: ${item.hanzi}\n   Learner Chinese answer: ${ans || "(blank)"}`;
    })
    .join("\n");

  return `You are a fair, encouraging Mandarin Chinese teacher grading an HSK ${lvl} English → Chinese grammar translation exercise.

Target grammar pattern: "${grammar.structure || grammar.meaning}"${grammar.meaning ? ` (${grammar.meaning})` : ""} [HSK ${lvl}]

Grading Rules:
- Judge whether each learner answer is grammatical, natural, and faithful to the English prompt.
- Check specifically whether the learner correctly USED the target grammar pattern "${grammar.structure || grammar.meaning}" and report that as boolean "usedTargetGrammar".
- If the meaning is right but the target grammar pattern was avoided or misused, cap the score at 65 ("partial") and explain how to use the target pattern in "feedback".
- Accept any natural alternative phrasing/synonyms as long as meaning is faithful and the target grammar is used correctly.
- Score 0 to 100. verdict: "correct" (>= ${GRAMMAR_ACCEPTABLE_SCORE}), "partial" (50–${GRAMMAR_ACCEPTABLE_SCORE - 1}), "incorrect" (< 50). Blank answers score 0 with usedTargetGrammar: false.
- "correction": the learner's sentence with minimal edits to make it correct using the target grammar (or the best natural translation if blank/unusable). Include tone-marked pinyin in "correctionPinyin".

Items:
${rows}

Return ONLY valid JSON (no markdown fences) in this exact shape:
{
  "grades": [
    {
      "score": 90,
      "verdict": "correct",
      "usedTargetGrammar": true,
      "feedback": "Concise, helpful English feedback",
      "correction": "Corrected Chinese sentence (empty string if already perfect)",
      "correctionPinyin": "Tone-marked pinyin of correction"
    }
  ]
}
The "grades" array must have exactly ${items.length} entries in the same order.`;
}

export function normalizeGrammarLearnGrades(json, expectedCount) {
  const raw = Array.isArray(json?.grades)
    ? json.grades
    : Array.isArray(json)
      ? json
      : [];
  return Array.from({ length: expectedCount }, (_, i) => {
    const g = raw[i] || {};
    const score = Math.max(0, Math.min(100, Math.round(Number(g.score) || 0)));
    const verdict =
      g.verdict === "correct" || g.verdict === "partial" || g.verdict === "incorrect"
        ? g.verdict
        : score >= GRAMMAR_ACCEPTABLE_SCORE
          ? "correct"
          : score >= 50
            ? "partial"
            : "incorrect";
    return {
      score,
      verdict,
      usedTargetGrammar: Boolean(g.usedTargetGrammar),
      feedback: typeof g.feedback === "string" ? g.feedback.trim() : "",
      correction: typeof g.correction === "string" ? g.correction.trim() : "",
      correctionPinyin:
        typeof g.correctionPinyin === "string" ? g.correctionPinyin.trim() : "",
    };
  });
}

export async function generateGrammarLearnSession({
  level = 1,
  grammarEntries = [],
  targetGrammar = null,
  words = [],
  grammarProgressMap = null,
  excludeKey = null,
  wordSpacing = null,
  questionIndex = 0,
  cycleState = null,
  count = GRAMMAR_LEARN_SENTENCE_COUNT,
  now = Date.now(),
  rng = Math.random,
  fetcher = fetch,
  requestJson = requestAIJson,
  aiOptions = {},
} = {}) {
  const lvl = normalizeGrammarLevel(targetGrammar?.level || level);
  const grammar = targetGrammar
    ? targetGrammar
    : pickGrammarForLearning(grammarEntries, lvl, {
        grammarProgressMap,
        excludeKey,
        wordSpacing,
        questionIndex,
        cycleState,
        now,
        rng,
      });
  const allowedWords = sampleAllowedWords(words, lvl, { rng });
  const prompt = buildGrammarLearnGenerationPrompt({
    grammar,
    level: lvl,
    allowedWords,
    count,
  });
  try {
    const json = await requestJson({
      prompt,
      fetcher,
      action: "GENERATE_GRAMMAR_LEARN",
      ...aiOptions,
    });
    const items = normalizeGrammarLearnItems(json, grammar, count);
    return { level: lvl, grammar, items, isFallback: false, notice: "" };
  } catch (err) {
    throw new Error(describeAIError(err));
  }
}

export async function gradeGrammarLearnAnswers({
  grammar,
  level = grammar?.level || 1,
  items = [],
  answers = [],
  fetcher = fetch,
  requestJson = requestAIJson,
  aiOptions = {},
} = {}) {
  const prompt = buildGrammarLearnGradingPrompt({
    grammar,
    level,
    items,
    answers,
  });
  try {
    const json = await requestJson({
      prompt,
      fetcher,
      action: "GRADE_GRAMMAR_LEARN",
      ...aiOptions,
    });
    return normalizeGrammarLearnGrades(json, items.length);
  } catch (err) {
    throw new Error(describeAIError(err));
  }
}
