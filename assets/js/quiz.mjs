import { esc } from "./utils.mjs";
import {
  createWordProgressStore,
  createFlashcardStore,
  readProgressSnapshot,
} from "./progress.mjs";
import { flashcardKey, quizToQ } from "./flashcard-model.mjs";
import { createSpeechPlayer, speakWithWebSpeech } from "./audio.mjs";
import {
  buildPinyinDistractors,
  maskSentencePinyin,
  matchesPinyinTextAnswer,
  normalizePinyinInput,
  parseCharacterRelationshipsTSV,
  parseCharacterShapeWeights,
  segmentHanziSpans,
  splitPinyinSyllables,
} from "./pinyin-utils.mjs";
import {
  PRIORITY_TIER,
  UNFAMILIAR_ACCURACY_THRESHOLD,
  UNFAMILIAR_DISTRACTOR_CHANCE,
  UNFAMILIAR_MIN_EXPOSURE,
  UNFAMILIAR_STALE_DAYS,
  classifyWordPriority,
  computeModeProbabilities,
  computeWordModeScores,
  isLearnedWord,
  isUnfamiliarWord,
  orderByPriority,
  orderVocabCandidates,
  pickModeByWordAccuracy,
} from "./quiz-priority.mjs";
import {
  buildExplorerConnectionIndex,
  ensureWordNeighborSets,
  inspectDistractorDatasetSignals,
  isDirectWordConnectionNeighbor,
} from "./relationships.mjs";
import { renderWordConnectionsReview } from "./word-connections-ui.mjs";
import {
  lookupWordExamples,
  maskWordInSentence,
  renderWordExamplesReview,
} from "./word-examples-ui.mjs";
import { attachPinyinPicker } from "./pinyin-picker.mjs";
import {
  BASE_CORRECT_GAP,
  LEARNED_IN_UNSHOWN_CHANCE,
  RECENT_COOLDOWN_WINDOW,
  UNSHOWN_CHANCE,
  WRONG_IN_SHOWN_CHANCE,
  WRONG_REQUEUE_GAP,
  WRONG_REQUEUE_GAPS,
  avoidRepeatedOrder,
  computeCorrectGap,
  computeWrongGap,
  createCycleState,
  findNextFreeSlot,
  isWordDueInQueue,
  isWordQueuedForFuture,
  pairKey,
  recordWordOutcomeInCycle,
  recordWordShownInCycle,
  scheduleWordInQueue,
  selectSessionCandidates,
} from "./quiz-queue.mjs";

export {
  BASE_CORRECT_GAP,
  LEARNED_IN_UNSHOWN_CHANCE,
  RECENT_COOLDOWN_WINDOW,
  UNFAMILIAR_ACCURACY_THRESHOLD,
  UNFAMILIAR_DISTRACTOR_CHANCE,
  UNFAMILIAR_MIN_EXPOSURE,
  UNFAMILIAR_STALE_DAYS,
  UNSHOWN_CHANCE,
  WRONG_IN_SHOWN_CHANCE,
  WRONG_REQUEUE_GAP,
  WRONG_REQUEUE_GAPS,
  avoidRepeatedOrder,
  computeCorrectGap,
  computeModeProbabilities,
  computeWrongGap,
  createCycleState,
  findNextFreeSlot,
  isUnfamiliarWord,
  isWordDueInQueue,
  isWordQueuedForFuture,
  pairKey,
  pickModeByWordAccuracy,
  recordWordOutcomeInCycle,
  recordWordShownInCycle,
  scheduleWordInQueue,
  selectSessionCandidates,
};

/**
 * Updates per-word session spacing/queue after a quiz answer.
 * - Correct: increases the gap (`5, 10, 15, ...`) before the word can appear again.
 * - Incorrect: resets streak to 0 and cycles wrong requeue gap (`3, 4, 5, 3, 4, 5, ...`).
 * Resolves slot collisions and avoids repeating consecutive word pairs after requeue.
 */
export function updateWordSpacing(
  wordSpacing,
  wordId,
  isCorrect,
  questionIndex = 0,
  baseGap = BASE_CORRECT_GAP,
  { cycleState = null, wrongGaps = WRONG_REQUEUE_GAPS } = {},
) {
  return scheduleWordInQueue(wordSpacing, wordId, isCorrect, questionIndex, {
    baseGap,
    wrongGaps,
    cycleState,
  });
}

/**
 * Returns false for a brand-new (never learned) word answered incorrectly so
 * it stays in the new-word pool instead of entering learned/review records.
 */
export function shouldRecordQuizEntry(
  entry,
  isCorrect,
  { flashcardMap = null, wordProgressMap = null } = {},
) {
  if (isCorrect) return true;
  return isLearnedWord(entry, { flashcardMap, wordProgressMap });
}

const fmtShortPct = (value) =>
  value === null || value === undefined ? "–" : `${Math.round(value * 10) / 10}%`;

export function formatWordScoreSummary(wordProgress) {
  if (!wordProgress) return "";
  const scores = computeWordModeScores(wordProgress);
  const overall = fmtShortPct(scores.overallScore);
  const breakdown = `EN→汉 ${fmtShortPct(scores.character?.score)} · 汉→EN ${fmtShortPct(scores.translation?.score)} · Pīnyīn ${fmtShortPct(scores.pinyin?.score)}`;
  return `${wordProgress.word}: Overall ${overall} (${breakdown})`;
}

const cleanHanzi = (s) =>
  String(s || "")
    .replace(/\d+$/, "")
    .trim();

const normalizeHanziAnswer = (s) =>
  String(s || "")
    .normalize("NFKC")
    .replace(/\d+$/, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

const normalizeMeaningPrompt = (s) =>
  String(s || "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

export function filterWithCooldown(
  pool,
  previous = -1,
  recentIds = null,
  maxWindow = RECENT_COOLDOWN_WINDOW,
  { wordSpacing = null, questionIndex = 0 } = {},
) {
  if (!Array.isArray(pool) || pool.length <= 1) return pool || [];
  const hasSpacing = wordSpacing instanceof Map && wordSpacing.size > 0;
  const afterSpacing = hasSpacing
    ? pool.filter((id) => {
        const state = wordSpacing.get(id);
        return !state || !(state.nextAllowedAt > questionIndex);
      })
    : pool;
  if (hasSpacing && afterSpacing.length === 0) {
    // All pool words are on spacing cooldown: prefer the ones expiring soonest
    // (avoiding an immediate back-to-back repeat of `previous` if possible).
    const nonPrev =
      previous >= 0 && pool.length > 1
        ? pool.filter((id) => id !== previous)
        : pool;
    let minAllowed = Infinity;
    for (const id of nonPrev) {
      const nextAt = wordSpacing.get(id)?.nextAllowedAt ?? 0;
      if (nextAt < minAllowed) minAllowed = nextAt;
    }
    return nonPrev.filter(
      (id) => (wordSpacing.get(id)?.nextAllowedAt ?? 0) === minAllowed,
    );
  }
  const activePool = afterSpacing;
  const poolSet = new Set(activePool);
  const orderedRecent = [];
  const seen = new Set();
  const pushId = (id) => {
    if (typeof id === "number" && id >= 0 && poolSet.has(id) && !seen.has(id)) {
      seen.add(id);
      orderedRecent.push(id);
    }
  };
  pushId(previous);
  if (Array.isArray(recentIds)) {
    for (const id of recentIds) pushId(id);
  }
  if (!orderedRecent.length) return activePool;
  const cap = Math.min(
    maxWindow,
    orderedRecent.length,
    Math.max(1, activePool.length - 3),
  );
  const excluded = new Set(orderedRecent.slice(0, cap));
  const filtered = activePool.filter((i) => !excluded.has(i));
  return filtered.length ? filtered : activePool;
}

function expandOptionalHanziVariants(word) {
  const cleaned = String(word || "")
    .normalize("NFKC")
    .replace(/\d+$/, "")
    .trim();
  if (!cleaned) return [];
  const matches = [...cleaned.matchAll(/[（(]([^（）()]+)[）)]/g)];
  if (!matches.length) return [normalizeHanziAnswer(cleaned)].filter(Boolean);
  let forms = [""];
  let last = 0;
  for (const m of matches) {
    const prefix = cleaned.slice(last, m.index);
    const opt = m[1];
    const next = [];
    for (const base of forms) {
      next.push(base + prefix);
      next.push(base + prefix + opt);
    }
    forms = next;
    last = m.index + m[0].length;
  }
  const suffix = cleaned.slice(last);
  return [...new Set(forms.map((b) => normalizeHanziAnswer(b + suffix)).filter(Boolean))];
}

export function matchesCharacterTextAnswer(
  userInput,
  promptMeaning,
  targetEntry,
  allEntries = [],
) {
  const normInput = normalizeHanziAnswer(userInput);
  if (!normInput) return false;
  if (
    targetEntry?.[0] &&
    expandOptionalHanziVariants(targetEntry[0]).includes(normInput)
  ) {
    return true;
  }
  const targetMeaning = normalizeMeaningPrompt(promptMeaning);
  if (!targetMeaning) return false;
  return (allEntries || []).some(
    (entry) =>
      entry?.[0] &&
      normalizeMeaningPrompt(entry[3]) === targetMeaning &&
      expandOptionalHanziVariants(entry[0]).includes(normInput),
  );
}

export const TYPED_T_FAST = 8;
export const TYPED_T_SLOW = 25;
export const EXTRA_BLANK_T_FAST = 5;
export const EXTRA_BLANK_T_SLOW = 10;

export function getQuizTimingThresholds(
  answerType = "multipleChoice",
  blankCount = 1,
) {
  if (answerType === "typed") {
    const extra = Math.max(0, Math.floor(Number(blankCount) || 1) - 1);
    return {
      tFast: TYPED_T_FAST + extra * EXTRA_BLANK_T_FAST,
      tSlow: TYPED_T_SLOW + extra * EXTRA_BLANK_T_SLOW,
    };
  }
  return { tFast: 2, tSlow: 10 };
}

export function applyQuizOutcomeToSession({
  cycleState = null,
  wordSpacing = null,
  entry = null,
  entryId = -1,
  entryCorrect = false,
  questionIndex = 0,
  flashcardMap = null,
  wordProgressMap = null,
  baseGap = BASE_CORRECT_GAP,
} = {}) {
  const shouldSave = shouldRecordQuizEntry(entry, entryCorrect, {
    flashcardMap,
    wordProgressMap,
  });
  if (!shouldSave) {
    // Brand-new word answered incorrectly: never add to wrongIds or wrong-requeue,
    // and remove from seenIds so it stays eligible in the 3% new-word pool.
    if (cycleState && typeof entryId === "number" && entryId >= 0) {
      cycleState.wrongIds?.delete?.(entryId);
      cycleState.seenIds?.delete?.(entryId);
    }
    return { shouldSave: false, spacing: null };
  }
  recordWordOutcomeInCycle(cycleState, entryId, entryCorrect);
  const spacing = updateWordSpacing(
    wordSpacing,
    entryId,
    entryCorrect,
    questionIndex,
    baseGap,
    { cycleState },
  );
  return { shouldSave: true, spacing };
}

export function scoreQuizEntries({
  entries = [],
  blankResults = null,
  isCorrect = false,
  responseTime = 0,
  hintUsed = false,
  answerType = "multipleChoice",
} = {}) {
  const { tFast, tSlow } = getQuizTimingThresholds(
    answerType,
    Array.isArray(entries) && entries.length ? entries.length : 1,
  );
  return (entries || []).map((entry, idx) => {
    const entryCorrect =
      Array.isArray(blankResults) && idx < blankResults.length
        ? Boolean(blankResults[idx])
        : Boolean(isCorrect);
    const qScore = quizToQ(
      {
        correct: entryCorrect,
        time: responseTime,
        usedHint: hintUsed,
        type: answerType,
      },
      tFast,
      tSlow,
    );
    return { entry, correct: entryCorrect, qScore };
  });
}

export function makeQuizEngine(
  data,
  neighborSets,
  {
    getCharShapeMap = () => null,
    getWordThemeMap = () => null,
    getWordRadicalMap = () => null,
  } = {},
) {
  const effectiveNeighbors = ensureWordNeighborSets(data, neighborSets);
  const readings = new Map();
  data.forEach((d) => {
    if (!readings.has(d[0])) readings.set(d[0], new Set());
    readings.get(d[0]).add(d[1].trim().normalize("NFC").toLowerCase());
  });
  const strip = (s) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]/g, "");
  const tokens = (s) =>
    new Set(
      (s.toLowerCase().match(/[a-z]+/g) || []).filter(
        (x) =>
          x.length > 2 &&
          ![
            "the",
            "and",
            "for",
            "with",
            "to",
            "of",
            "measure",
            "word",
          ].includes(x),
      ),
    );
  const extractPos = (s) =>
    new Set(String(s || "").toLowerCase().match(/[a-z]+/g) || []);
  const textTokens = data.map((d) => tokens(d[3]));
  const posTags = data.map((d) => extractPos(d[2]));
  const cleanWords = data.map((d) => cleanHanzi(d[0]));
  const sharesPos = (i, j) =>
    posTags[i].size > 0 &&
    posTags[j].size > 0 &&
    [...posTags[i]].some((t) => posTags[j].has(t));
  const isDirectNeighbor = (i, j) =>
    isDirectWordConnectionNeighbor(i, j, {
      neighborSets: effectiveNeighbors,
      cleanWords,
    });
  const chooseWith = (arr, rng = Math.random) =>
    arr[Math.floor(rng() * arr.length)];
  const shuffleWith = (arr, rng = Math.random) => {
    for (let i = arr.length - 1; i > 0; i--) {
      let j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  function answer(d, mode) {
    return mode === "translation"
      ? d[3].trim()
      : mode === "character"
        ? d[0].trim()
        : d[1].trim();
  }
  function score(
    i,
    j,
    mode,
    rng = Math.random,
    { themeMap = null, radicalMap = null } = {},
  ) {
    let a = data[i],
      b = data[j],
      s = 0;
    if (a[4] === b[4]) s += 1.5;
    if (sharesPos(i, j)) s += 2.5;
    else if (posTags[i].size === 0 && posTags[j].size === 0) s += 1;

    // Score indirect (2-hop) word connections, shared themes, and shared radicals
    const datasetSignals = inspectDistractorDatasetSignals({
      aIdx: i,
      bIdx: j,
      neighborSets: effectiveNeighbors,
      cleanWords,
      wordThemeMap: themeMap,
      wordRadicalMap: radicalMap,
    });
    s += datasetSignals.totalBonus;

    if (
      mode === "character" &&
      cleanWords[i].length > 0 &&
      cleanWords[i].length === cleanWords[j].length
    ) {
      s += 2;
    }
    let ap = strip(a[1]),
      bp = strip(b[1]);
    if (ap && bp) {
      if (ap === bp) s += mode === "pinyin" ? 16 : 4;
      else if (ap.slice(0, 2) === bp.slice(0, 2)) s += 2;
    }
    let overlap = 0;
    for (const x of textTokens[i]) if (textTokens[j].has(x)) overlap++;
    if (overlap > 0) {
      const minSize = Math.max(
        1,
        Math.min(textTokens[i].size, textTokens[j].size),
      );
      if (mode === "translation") {
        // Penalize overlapping English gloss tokens to avoid near-synonym ambiguity
        s -= overlap * 4;
      } else if (overlap / minSize >= 0.5) {
        s -= overlap * 4;
      } else {
        s += 1.5;
      }
    }
    return s + rng() * 1.5;
  }
  const pinyinLookup = new Map();
  data.forEach((d, idx) => {
    const key = normalizePinyinInput(d[1]);
    if (key && !pinyinLookup.has(key)) pinyinLookup.set(key, { idx, entry: d });
  });
  function question(
    mode,
    eligible,
    previous = -1,
    {
      flashcardMap = null,
      wordProgressMap = null,
      charShapeMap = null,
      wordThemeMap = null,
      wordRadicalMap = null,
      recentIds = null,
      wordSpacing = null,
      questionIndex = 0,
      cycleState = null,
      preferredIds = null,
      unfamiliarDistractorChance = UNFAMILIAR_DISTRACTOR_CHANCE,
      now = Date.now(),
      rng = Math.random,
    } = {},
  ) {
    const activeThemeMap = wordThemeMap || getWordThemeMap?.() || null;
    const activeRadicalMap = wordRadicalMap || getWordRadicalMap?.() || null;
    const scoreMeta = {
      themeMap: activeThemeMap,
      radicalMap: activeRadicalMap,
    };
    if (mode === "mix") {
      mode = chooseWith(["translation", "character", "pinyin"], rng);
    }
    const pool = eligible.filter(
      (i) =>
        data[i][0] &&
        data[i][1] &&
        data[i][3] &&
        (mode === "character" || readings.get(data[i][0]).size === 1),
    );
    if (pool.length < 4) return null;
    const hasPriorityMaps = Boolean(flashcardMap || wordProgressMap);
    const candidates = Array.isArray(preferredIds) && preferredIds.length
      ? preferredIds.filter((id) => pool.includes(id))
      : selectSessionCandidates(pool, {
          previous,
          recentIds,
          maxWindow: RECENT_COOLDOWN_WINDOW,
          wordSpacing,
          questionIndex,
          cycleState,
          isLearnedFn: hasPriorityMaps
            ? (id) => isLearnedWord(data[id], { flashcardMap, wordProgressMap })
            : null,
          rng,
          orderFn: (arr) =>
            hasPriorityMaps
              ? orderVocabCandidates(arr, (i) => data[i], {
                  flashcardMap,
                  wordProgressMap,
                  mode,
                  now,
                  rng,
                })
              : shuffleWith(arr.slice(), rng),
        });
    for (const id of candidates) {
      let correct = answer(data[id], mode),
        seen = new Set([correct.toLocaleLowerCase()]);
      let options = [{ id, text: correct, correct: true, entry: data[id] }];

      if (mode === "pinyin") {
        // Mix-and-match distractors across: different tone (even non-real word),
        // same/shared syllables from another word, and visually similar character shapes
        const targetSylCount = splitPinyinSyllables(correct).length;
        const mixed = buildPinyinDistractors(data[id], {
          targetIdx: id,
          poolEntries: pool
            .filter((idx) => idx === id || !isDirectNeighbor(id, idx))
            .map((idx) => ({ idx, entry: data[idx] })),
          pinyinLookup,
          charShapeMap: charShapeMap || getCharShapeMap?.() || null,
          neighborSets: effectiveNeighbors,
          wordThemeMap: activeThemeMap,
          wordRadicalMap: activeRadicalMap,
          count: 3,
          rng,
        });
        for (const opt of mixed) {
          const key = opt.text.toLocaleLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          options.push(opt);
          if (options.length === 4) break;
        }
        // Fallback: same-syllable-count real words if needed (excluding direct neighbors)
        if (options.length < 4) {
          const sameLen = pool
            .filter(
              (j) =>
                j !== id &&
                data[j][0] !== data[id][0] &&
                !isDirectNeighbor(id, j) &&
                splitPinyinSyllables(data[j][1]).length === targetSylCount,
            )
            .map((j) => ({ j, s: score(id, j, mode, rng, scoreMeta) }))
            .sort((a, b) => b.s - a.s);
          for (const item of sameLen) {
            const value = answer(data[item.j], mode),
              key = value.toLocaleLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              options.push({
                id: item.j,
                text: value,
                correct: false,
                entry: data[item.j],
              });
              if (options.length === 4) break;
            }
          }
        }
      }

      if (options.length < 4) {
        let distractors = pool
          .filter(
            (j) =>
              j !== id &&
              data[j][0] !== data[id][0] &&
              !isDirectNeighbor(id, j) &&
              (mode !== "character" ||
                data[j][3].trim().toLowerCase() !==
                  data[id][3].trim().toLowerCase()) &&
              answer(data[j], mode).toLocaleLowerCase() !==
                correct.toLocaleLowerCase(),
          )
          .map((j) => ({ j, s: score(id, j, mode, rng, scoreMeta) }))
          .sort((a, b) => b.s - a.s);
        for (const item of distractors) {
          let value = answer(data[item.j], mode),
            key = value.toLocaleLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            options.push({
              id: item.j,
              text: value,
              correct: false,
              entry: data[item.j],
            });
            if (options.length === 4) break;
          }
        }
        // Low-probability passive exposure: occasionally swap the 3rd distractor
        // for the highest-scoring unfamiliar word (if none are already unfamiliar).
        if (
          hasPriorityMaps &&
          options.length === 4 &&
          unfamiliarDistractorChance > 0 &&
          rng() < unfamiliarDistractorChance
        ) {
          const isUnfam = (entry) =>
            isUnfamiliarWord(entry, {
              flashcardMap,
              wordProgressMap,
              mode,
              now,
            });
          const alreadyHasUnfamiliar = options
            .slice(1)
            .some((opt) => isUnfam(opt.entry));
          if (!alreadyHasUnfamiliar) {
            for (const item of distractors) {
              const candEntry = data[item.j];
              if (!isUnfam(candEntry)) continue;
              const value = answer(candEntry, mode);
              const key = value.toLocaleLowerCase();
              if (seen.has(key)) continue;
              options[3] = {
                id: item.j,
                text: value,
                correct: false,
                entry: candEntry,
              };
              break;
            }
          }
        }
      }
      if (options.length === 4)
        return {
          id,
          mode,
          prompt: mode === "character" ? data[id][3] : data[id][0],
          options: shuffleWith(options, rng),
          entry: data[id],
        };
    }
    return null;
  }
  return { question };
}

export function makeSentenceQuiz(
  data,
  neighborSets,
  sentenceData,
  {
    getWordThemeMap = () => null,
    getWordRadicalMap = () => null,
  } = {},
) {
  const effectiveNeighbors = ensureWordNeighborSets(data, neighborSets);
  const readingCounts = new Map();
  const wordsByChar = new Map();
  const knownTerms = new Set();
  let maxLexLen = 1;
  data.forEach((d) => {
    if (!readingCounts.has(d[0])) readingCounts.set(d[0], new Set());
    readingCounts.get(d[0]).add(d[1].toLowerCase().trim());
    if (!wordsByChar.has(d[0])) wordsByChar.set(d[0], d);
    const term = cleanHanzi(d[0]);
    if (term) {
      knownTerms.add(term);
      if (term.length > maxLexLen) maxLexLen = term.length;
    }
  });
  const extractPos = (s) =>
    new Set(String(s || "").toLowerCase().match(/[a-z]+/g) || []);
  const posTags = data.map((d) => extractPos(d[2]));
  const cleanWords = data.map((d) => cleanHanzi(d[0]));
  const sharesPos = (i, j) =>
    posTags[i].size > 0 &&
    posTags[j].size > 0 &&
    [...posTags[i]].some((t) => posTags[j].has(t));
  const isDirectNeighbor = (i, j) =>
    isDirectWordConnectionNeighbor(i, j, {
      neighborSets: effectiveNeighbors,
      cleanWords,
    });
  const shuffleWith = (a, rng = Math.random) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const norm = (s) =>
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z]/g, "");
  function pinyinHint(pinyin, entries, zh = "") {
    return maskSentencePinyin(pinyin, entries, { zh });
  }
  function question(
    eligible,
    previous = -1,
    {
      flashcardMap = null,
      wordProgressMap = null,
      wordThemeMap = null,
      wordRadicalMap = null,
      recentIds = null,
      wordSpacing = null,
      questionIndex = 0,
      cycleState = null,
      preferredIds = null,
      unfamiliarDistractorChance = UNFAMILIAR_DISTRACTOR_CHANCE,
      now = Date.now(),
      rng = Math.random,
    } = {},
  ) {
    if (!sentenceData?.sentences || !sentenceData?.byWord) return null;
    const activeThemeMap = wordThemeMap || getWordThemeMap?.() || null;
    const activeRadicalMap = wordRadicalMap || getWordRadicalMap?.() || null;
    const pool = eligible.filter(
      (i) =>
        data[i][0] &&
        data[i][1] &&
        data[i][3] &&
        readingCounts.get(data[i][0]).size === 1 &&
        sentenceData.byWord[data[i][0]]?.length,
    );
    if (pool.length < 4) return null;
    const poolByTerm = new Map();
    for (const idx of pool) {
      const term = cleanWords[idx];
      if (term && !poolByTerm.has(term)) poolByTerm.set(term, idx);
    }
    const hasPriorityMaps = Boolean(flashcardMap || wordProgressMap);
    const all = Array.isArray(preferredIds) && preferredIds.length
      ? preferredIds.filter((id) => pool.includes(id))
      : selectSessionCandidates(pool, {
          previous,
          recentIds,
          maxWindow: RECENT_COOLDOWN_WINDOW,
          wordSpacing,
          questionIndex,
          cycleState,
          isLearnedFn: hasPriorityMaps
            ? (id) => isLearnedWord(data[id], { flashcardMap, wordProgressMap })
            : null,
          rng,
          orderFn: (arr) =>
            hasPriorityMaps
              ? orderVocabCandidates(arr, (i) => data[i], {
                  flashcardMap,
                  wordProgressMap,
                  mode: "sentence",
                  now,
                  rng,
                })
              : shuffleWith(arr.slice(), rng),
        });
    for (const id of all) {
      let target = data[id],
        targetTerm = cleanWords[id],
        sentences = shuffleWith([...sentenceData.byWord[target[0]]], rng);
      for (const sid of sentences) {
        let row = sentenceData.sentences[sid];
        if (!row?.[0]) continue;
        let zh = row[0];
        const { spans, counts } = segmentHanziSpans(zh, knownTerms, maxLexLen);
        if (counts.get(targetTerm) !== 1) continue;
        const primarySpan = spans.find((sp) => sp.term === targetTerm);
        if (!primarySpan) continue;
        const at = primarySpan.at;
        if (
          !pinyinHint(row[1], [{ entry: target, at }], zh)
        ) {
          continue;
        }
        let blanks = [{ id, entry: target, at, end: primarySpan.end }];
        if (rng() < 0.5) {
          const secondarySpans = spans
            .filter(
              (sp) =>
                sp.term !== targetTerm &&
                counts.get(sp.term) === 1 &&
                poolByTerm.has(sp.term) &&
                !isWordQueuedForFuture(wordSpacing, poolByTerm.get(sp.term), questionIndex) &&
                (sp.end <= primarySpan.at || sp.at >= primarySpan.end),
            )
            .map((sp) => {
              const j = poolByTerm.get(sp.term);
              const tier = hasPriorityMaps
                ? classifyWordPriority(data[j], {
                    flashcardMap,
                    wordProgressMap,
                    mode: "sentence",
                    now,
                  })
                : PRIORITY_TIER.NEW;
              return { j, sp, tier };
            });
          const rankedSecondary = [];
          for (const tier of [
            PRIORITY_TIER.DUE_HARD,
            PRIORITY_TIER.NEW,
            PRIORITY_TIER.EASY,
          ]) {
            const group = secondarySpans.filter((x) => x.tier === tier);
            if (!group.length) continue;
            rankedSecondary.push(
              ...shuffleWith(
                group.filter((x) => x.sp.term.length >= 2),
                rng,
              ),
              ...shuffleWith(
                group.filter((x) => x.sp.term.length < 2),
                rng,
              ),
            );
          }
          for (const cand of rankedSecondary) {
            const candidateBlanks = [
              blanks[0],
              {
                id: cand.j,
                entry: data[cand.j],
                at: cand.sp.at,
                end: cand.sp.end,
              },
            ];
            if (!pinyinHint(row[1], candidateBlanks, zh)) continue;
            blanks.push(candidateBlanks[1]);
            break;
          }
        }
        blanks.sort((a, b) => a.at - b.at);
        let entries = blanks.map((x) => data[x.id]),
          correct = entries.map((d) => d[0]);
        let alternatives = blanks.map((b) =>
          shuffleWith(
            pool.filter(
              (j) =>
                !correct.includes(data[j][0]) && !isDirectNeighbor(b.id, j),
            ),
            rng,
          )
            .map((j) => {
              const datasetSignals = inspectDistractorDatasetSignals({
                aIdx: b.id,
                bIdx: j,
                neighborSets: effectiveNeighbors,
                cleanWords,
                wordThemeMap: activeThemeMap,
                wordRadicalMap: activeRadicalMap,
              });
              return {
                j,
                score:
                  (cleanWords[j].length === cleanWords[b.id].length ? 4 : 0) +
                  (sharesPos(b.id, j) ? 2.5 : 0) +
                  datasetSignals.totalBonus +
                  (data[j][4] === data[b.id][4] ? 2 : 0) +
                  (norm(data[j][1]).slice(0, 2) ===
                  norm(data[b.id][1]).slice(0, 2)
                    ? 2
                    : 0) +
                  rng(),
              };
            })
            .sort((a, b) => b.score - a.score)
            .slice(0, 12)
            .map((x) => data[x.j][0]),
        );
        if (alternatives.some((a) => new Set(a).size < 3)) continue;
        let prompt = "",
          cursor = 0;
        blanks.forEach((b, bi) => {
          const marker = blanks.length > 1 ? ` ____(${bi + 1}) ` : " ____ ";
          prompt += zh.slice(cursor, b.at) + marker;
          cursor = b.end;
        });
        prompt += zh.slice(cursor);
        prompt = prompt.replace(/\s{2,}/g, " ").trim();
        const blankOptions = blanks.map((b, bi) => {
          const seen = new Set([correct[bi]]);
          const picked = [
            {
              text: correct[bi],
              correct: true,
              entry: entries[bi],
              entries: [entries[bi]],
            },
          ];
          for (const alt of alternatives[bi]) {
            if (picked.length >= 4) break;
            if (!alt || seen.has(alt)) continue;
            seen.add(alt);
            const e = wordsByChar.get(alt) || null;
            picked.push({
              text: alt,
              correct: false,
              entry: e,
              entries: e ? [e] : [],
            });
          }
          return shuffleWith(picked, rng);
        });
        if (blankOptions.some((opts) => opts.length < 4)) continue;
        return {
          id,
          mode: "sentence",
          prompt,
          blanks: correct,
          entry: target,
          entries,
          sentence: row,
          pinyinHint: pinyinHint(row[1], blanks, zh) || "",
          blankOptions,
          options: blankOptions[0],
        };
      }
    }
    return null;
  }
  return { question, pinyinHint };
}

export function optionDetailHTML(option, mode) {
  const entry = option?.entry;
  if (!entry) return "";
  const [word, pinyin, , meaning] = entry;
  if (mode === "translation") {
    return `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(word)}</span> <span class="quiz-option-pinyin" lang="zh-Latn">${esc(pinyin)}</span>`;
  }
  if (mode === "character") {
    return `<span class="quiz-option-pinyin" lang="zh-Latn">${esc(pinyin)}</span> · <span class="quiz-option-meaning">${esc(meaning)}</span>`;
  }
  if (mode === "pinyin") {
    return `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(word)}</span> · <span class="quiz-option-meaning">${esc(meaning)}</span>`;
  }
  if (mode === "sentence") {
    if (option.entries?.length > 1) {
      return option.entries
        .map(
          (e) =>
            `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(e[0])}</span> (<span class="quiz-option-pinyin" lang="zh-Latn">${esc(e[1])}</span> · ${esc(e[3])})`,
        )
        .join(" / ");
    }
    return `<span class="quiz-option-pinyin" lang="zh-Latn">${esc(pinyin)}</span> · <span class="quiz-option-meaning">${esc(meaning)}</span>`;
  }
  return `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(word)}</span> · <span class="quiz-option-pinyin" lang="zh-Latn">${esc(pinyin)}</span> · ${esc(meaning)}`;
}

export function initQuiz({
  data,
  neighborSets,
  localSentenceData,
  cloudReady,
  loadWordMetadata = null,
  loadWordExamples = null,
  loadExplorerConnections = null,
  onExploreWord = null,
  getSentenceCorpus,
  network,
  isLayoutFixed = () => false,
  bindLaunch = true,
  onClose,
}) {
  let charShapeMap = null,
    charShapePromise = null,
    wordThemeMap = null,
    wordRadicalMap = null,
    wordMetaPromise = null,
    explorerIndexCache = null,
    wordExamplesByKey = null,
    wordExamplesPromise = null,
    wordProgressMap = new Map(),
    flashcardMap = new Map();

  function ensureWordExamplesMap() {
    if (wordExamplesByKey) return Promise.resolve(wordExamplesByKey);
    if (!wordExamplesPromise) {
      const loader =
        typeof loadWordExamples === "function"
          ? loadWordExamples()
          : fetch(
              new URL("../../data/word-example-sentences.json", import.meta.url),
            )
              .then((res) => (res.ok ? res.json() : null))
              .then((json) => json?.by_key || null);
      wordExamplesPromise = Promise.resolve(loader)
        .then((byKey) => {
          wordExamplesByKey = byKey || null;
          return wordExamplesByKey;
        })
        .catch(() => {
          wordExamplesPromise = null;
          return null;
        });
    }
    return wordExamplesPromise;
  }

  function getMaskedExampleHint(byKey, entry) {
    const rows = lookupWordExamples(byKey, entry);
    for (const row of rows) {
      const [hanzi, , , , segmentedWords = ""] = row;
      const masked = maskWordInSentence(hanzi, entry[0], segmentedWords, " ____ ");
      if (masked) return masked.trim();
    }
    return "";
  }

  async function renderQuizWordExamples(question) {
    const exEl = quizBody?.querySelector?.("#quiz-word-examples");
    if (!exEl || !question) return;
    const entries = question.entries?.length
      ? question.entries
      : question.entry
        ? [question.entry]
        : [];
    if (!entries.length) return;
    const byKey = await ensureWordExamplesMap();
    if (quizCurrent !== question || !byKey) return;
    renderWordExamplesReview(exEl, {
      wordExamplesByKey: byKey,
      entries,
      onPlayAudio: (sentence) =>
        sentenceAISpeech.playSpeech(
          sentence,
          document.querySelector("#quiz-storage-status"),
        ),
    });
  }

  async function ensureQuizExplorerIndex() {
    if (explorerIndexCache) return explorerIndexCache;
    if (typeof loadExplorerConnections === "function") {
      try {
        const loaded = await loadExplorerConnections();
        if (loaded) {
          explorerIndexCache = loaded;
          return explorerIndexCache;
        }
      } catch {
        // fall back to local index below
      }
    }
    explorerIndexCache = buildExplorerConnectionIndex(data, {
      themesData: wordThemeMap ? { by_word: wordThemeMap } : null,
      radicalsData: wordRadicalMap ? { by_word: wordRadicalMap } : null,
    });
    return explorerIndexCache;
  }

  function ensureCharShapeMap() {
    if (charShapeMap) return Promise.resolve(charShapeMap);
    if (!charShapePromise) {
      charShapePromise = (async () => {
        try {
          const compactRes = await fetch(
            new URL("../../data/character-shape-weights.json", import.meta.url),
          );
          if (compactRes.ok) {
            charShapeMap = parseCharacterShapeWeights(await compactRes.json());
            return charShapeMap;
          }
        } catch {
          // fall back to TSV
        }
        try {
          const tsvRes = await fetch(
            new URL("../../data/character-relationships.tsv", import.meta.url),
          );
          const text = tsvRes.ok ? await tsvRes.text() : "";
          charShapeMap = text ? parseCharacterRelationshipsTSV(text) : new Map();
          return charShapeMap;
        } catch {
          charShapePromise = null;
          return null;
        }
      })();
    }
    return charShapePromise;
  }

  function ensureWordMetaMaps() {
    if (wordThemeMap && wordRadicalMap) {
      return Promise.resolve({ wordThemeMap, wordRadicalMap });
    }
    if (!wordMetaPromise) {
      const loader =
        typeof loadWordMetadata === "function"
          ? loadWordMetadata().then((res) => [
              res?.themesData || null,
              res?.radicalsData || null,
            ])
          : Promise.all([
              fetch(new URL("../../data/word-themes.json", import.meta.url))
                .then((res) => (res.ok ? res.json() : null))
                .catch(() => null),
              fetch(new URL("../../data/word-radicals.json", import.meta.url))
                .then((res) => (res.ok ? res.json() : null))
                .catch(() => null),
            ]);
      wordMetaPromise = loader.then(([themesJson, radicalsJson]) => {
        if (themesJson?.by_word) wordThemeMap = themesJson.by_word;
        if (radicalsJson?.by_word) wordRadicalMap = radicalsJson.by_word;
        if (explorerIndexCache && (wordThemeMap || wordRadicalMap)) {
          explorerIndexCache = null;
        }
        return { wordThemeMap, wordRadicalMap };
      });
    }
    return wordMetaPromise;
  }

  async function refreshPriorityMaps() {
    try {
      const snap = await readProgressSnapshot(window.indexedDB, cloudReady);
      wordProgressMap = new Map((snap?.quiz || []).map((r) => [r.key, r]));
      flashcardMap = new Map((snap?.flashcards || []).map((r) => [r.key, r]));
    } catch {
      // keep existing cache if storage is unavailable
    }
    if (grammarStore) {
      try {
        grammarProgressMap = await grammarStore.readAll();
      } catch {
        // keep existing cache
      }
    }
  }

  function updateCachedWordProgress(saved, entryCount) {
    const quizEntries = saved.slice(0, entryCount);
    const fcEntries = saved.slice(entryCount);
    for (const v of quizEntries) {
      if (v?.key) wordProgressMap.set(v.key, v);
    }
    for (const f of fcEntries) {
      if (f?.key) flashcardMap.set(f.key, f);
    }
    return quizEntries;
  }

  const sentenceQuiz = makeSentenceQuiz(data, neighborSets, localSentenceData, {
    getWordThemeMap: () => wordThemeMap,
    getWordRadicalMap: () => wordRadicalMap,
  });
  const quizEngine = makeQuizEngine(data, neighborSets, {
      getCharShapeMap: () => charShapeMap,
      getWordThemeMap: () => wordThemeMap,
      getWordRadicalMap: () => wordRadicalMap,
    }),
    quizOverlay = document.querySelector("#quiz-overlay"),
    quizMode = document.querySelector("#quiz-mode"),
    quizBody = document.querySelector("#quiz-body"),
    quizNext = document.querySelector("#quiz-next"),
    quizScore = document.querySelector("#quiz-score"),
    quizSetup = document.querySelector("#quiz-setup"),
    quizTest = document.querySelector("#quiz-test"),
    quizDbNote = document.querySelector("#quiz-db-note"),
    quizWordProgress = document.querySelector("#quiz-word-progress");
  const quizTranslate = document.querySelector("#quiz-translate"),
    translateBody = document.querySelector("#translate-body"),
    translateProgress = document.querySelector("#translate-progress"),
    translateNotice = document.querySelector("#translate-notice");
  const quizComprehension = document.querySelector("#quiz-comprehension"),
    quizGrammarLearn = document.querySelector("#quiz-grammar-learn"),
    grammarLearnProgress = document.querySelector("#grammar-learn-progress"),
    grammarLearnStatus = document.querySelector("#grammar-learn-status"),
    grammarLearnBody = document.querySelector("#grammar-learn-body"),
    compBody = document.querySelector("#comprehension-body"),
    compProgress = document.querySelector("#comprehension-progress"),
    compNotice = document.querySelector("#comprehension-notice");
  const progressStore = createWordProgressStore(window.indexedDB, cloudReady);
  const flashcardStore = createFlashcardStore(window.indexedDB, cloudReady);
  const pinyinPicker =
    quizOverlay && typeof document?.createElement === "function"
      ? attachPinyinPicker(quizOverlay)
      : { hide: () => {}, destroy: () => {} };
  const entryIndexByKey = new Map(
    data.map((entry, idx) => [flashcardKey(entry), idx]),
  );
  let quizCurrent = null,
    quizLast = -1,
    quizRecentIds = [],
    quizSpacing = new Map(),
    quizCycleState = createCycleState(),
    quizQuestionIndex = 0,
    quizCorrect = 0,
    quizTotal = 0,
    questionStartTime = Date.now(),
    hintUsed = false;

  function resolveEntryId(entry, fallbackId = -1) {
    if (entry) {
      const idx = entryIndexByKey.get(flashcardKey(entry));
      if (typeof idx === "number") return idx;
    }
    return typeof fallbackId === "number" ? fallbackId : -1;
  }

  function dequeueAISentenceQuestion({ targetId = -1 } = {}) {
    if (!sentenceAIQueue.length) return null;
    const recentSet = new Set(quizRecentIds);
    const seenPairs = quizCycleState?.seenPairs;
    let bestIdx = -1;
    let bestRank = Infinity;

    for (let i = 0; i < sentenceAIQueue.length; i++) {
      const cand = sentenceAIQueue[i];
      const entries =
        Array.isArray(cand?.entries) && cand.entries.length
          ? cand.entries
          : cand?.entry
            ? [cand.entry]
            : [];
      const ids = entries
        .map((e, idx) => resolveEntryId(e, idx === 0 ? cand?.id : -1))
        .filter((id) => id >= 0);

      // When targeting a specific word (multi-mode word-first selection), only
      // match queued AI sentences that actually include that word.
      if (targetId >= 0 && !ids.includes(targetId)) {
        continue;
      }

      // Strictly block if ANY blank word is queued for a future turn.
      if (ids.some((id) => isWordQueuedForFuture(quizSpacing, id, quizQuestionIndex))) {
        continue;
      }

      const primaryId = ids[0] ?? -1;
      const primaryState = primaryId >= 0 ? quizSpacing.get(primaryId) : null;
      const isExactDue =
        primaryState && primaryState.nextAllowedAt === quizQuestionIndex;
      const isOverdue =
        primaryState && primaryState.nextAllowedAt < quizQuestionIndex;
      const isPrev = primaryId >= 0 && primaryId === quizLast;
      const isRecent = ids.some((id) => recentSet.has(id));
      const repeatsPair =
        seenPairs instanceof Set &&
        quizLast >= 0 &&
        primaryId >= 0 &&
        seenPairs.has(pairKey(quizLast, primaryId));

      // Lower rank = better choice.
      let rank = 100;
      if (isExactDue) rank = 0;
      else if (isOverdue) rank = 10;
      else rank = 30;
      if (repeatsPair) rank += 25;
      if (isRecent) rank += 40;
      if (isPrev) rank += 200;

      if (rank < bestRank) {
        bestRank = rank;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) return null;
    // Do not leak an immediate back-to-back repeat from the AI queue if we can fall back.
    if (bestRank >= 200) return null;
    return sentenceAIQueue.splice(bestIdx, 1)[0];
  }

  function recordAndFormatQuizProgress(
    question,
    perEntry,
    { responseTime = 0, hintUsed: usedHint = false } = {},
  ) {
    const qIdx =
      typeof question.questionIndex === "number"
        ? question.questionIndex
        : Math.max(0, quizQuestionIndex - 1);
    const results = perEntry.map(({ entry, correct: entryCorrect, qScore }) => {
      const entryId = resolveEntryId(
        entry,
        perEntry.length === 1 ? question.id : -1,
      );
      const { shouldSave, spacing } = applyQuizOutcomeToSession({
        cycleState: quizCycleState,
        wordSpacing: quizSpacing,
        entry,
        entryId,
        entryCorrect,
        questionIndex: qIdx,
        flashcardMap,
        wordProgressMap,
        baseGap: BASE_CORRECT_GAP,
      });
      return { entry, correct: entryCorrect, qScore, spacing, shouldSave };
    });

    const toSave = results.filter((r) => r.shouldSave);
    if (!toSave.length) {
      if (quizCurrent === question) {
        quizWordProgress.textContent = results
          .map(
            (r) =>
              `${r.entry?.[0] || "Word"}: New word — not added to learned words.`,
          )
          .join(" | ");
      }
      return;
    }

    quizWordProgress.textContent = "Saving word progress…";
    Promise.all(
      toSave.map(async (r) => {
        const [savedQuiz, savedFc] = await Promise.all([
          progressStore.record(r.entry, question.mode, r.correct, {
            qScore: r.qScore,
            time: responseTime,
            usedHint,
          }),
          flashcardStore.record(r.entry, r.qScore, { isQuiz: true }),
        ]);
        if (savedQuiz?.key) wordProgressMap.set(savedQuiz.key, savedQuiz);
        if (savedFc?.key) flashcardMap.set(savedFc.key, savedFc);
        return { ...r, savedQuiz };
      }),
    )
      .then((savedItems) => {
        const savedByEntry = new Map(savedItems.map((item) => [item.entry, item]));
        if (quizCurrent === question) {
          quizWordProgress.textContent = results
            .map((r) => {
              const saved = savedByEntry.get(r.entry);
              if (!saved) {
                return `${r.entry?.[0] || "Word"}: New word — not added to learned words.`;
              }
              const summary = formatWordScoreSummary(saved.savedQuiz);
              const gapNote =
                r.correct && r.spacing?.gap > 0
                  ? ` · next in ${r.spacing.gap}`
                  : "";
              return summary + gapNote;
            })
            .join(" | ");
        }
        quizDbNote.textContent =
          "Progress is saved on this device. Check Cloud sync for upload status.";
      })
      .catch(() => {
        if (quizCurrent === question)
          quizWordProgress.textContent = "Could not save this answer.";
        quizDbNote.textContent = "Progress could not be saved in this browser.";
      });
  }

  function getSelectedModes() {
    const checked = [
      ...document.querySelectorAll(".quiz-mode-option:checked"),
    ].map((el) => el.value);
    if (checked.length > 0) return checked;
    if (quizMode?.value) {
      return quizMode.value === "mix"
        ? ["translation", "character", "pinyin"]
        : [quizMode.value];
    }
    return ["translation"];
  }

  function updateModeSelection() {
    const checked = [
      ...document.querySelectorAll(".quiz-mode-option:checked"),
    ].map((el) => el.value);
    if (quizMode) {
      quizMode.value =
        checked.length === 1 ? checked[0] : checked.length > 1 ? "mix" : "";
    }
    document.querySelectorAll(".quiz-mode-card").forEach((card) => {
      const input = card.querySelector?.(".quiz-mode-option");
      if (input?.checked) card.classList?.add?.("checked");
      else card.classList?.remove?.("checked");
    });
  }

  function updateLevelSelection() {
    document.querySelectorAll(".quiz-levels label").forEach((label) => {
      const input = label.querySelector?.(".quiz-level");
      if (input?.checked) label.classList?.add?.("checked");
      else label.classList?.remove?.("checked");
    });
  }

  const wordReadingCounts = new Map();
  data.forEach((d) => {
    if (!d?.[0]) return;
    if (!wordReadingCounts.has(d[0])) wordReadingCounts.set(d[0], new Set());
    wordReadingCounts.get(d[0]).add(String(d[1] || "").trim().normalize("NFC").toLowerCase());
  });

  async function tryBuildSentenceQuestion(eligible, targetId = -1) {
    if (!sentenceAIQueue.length && targetId < 0) {
      quizNext.disabled = true;
      quizWordProgress.textContent = "Generating sentences with AI…";
      try {
        if (sentenceAIPrefetch) await sentenceAIPrefetch;
        if (!sentenceAIQueue.length && sentenceAILevels.length) {
          await fetchSentenceAIBatch(sentenceAILevels, sentenceAIGen);
        }
      } catch {
        // fall through to local fallback
      } finally {
        quizNext.disabled = false;
      }
    }
    let question = dequeueAISentenceQuestion({ targetId });
    if (!question) {
      if (
        !localSentenceData?.sentences &&
        typeof getSentenceCorpus === "function"
      ) {
        quizNext.disabled = true;
        quizWordProgress.textContent = "Loading local sentence corpus…";
        try {
          await getSentenceCorpus();
        } catch {
          // handled below if question remains null
        } finally {
          quizNext.disabled = false;
        }
      }
      question = sentenceQuiz.question(eligible, quizLast, {
        flashcardMap,
        wordProgressMap,
        recentIds: quizRecentIds,
        wordSpacing: quizSpacing,
        questionIndex: quizQuestionIndex,
        cycleState: quizCycleState,
        preferredIds: targetId >= 0 ? [targetId] : null,
      });
    }
    if (sentenceAILevels.length) maybePrefetchSentences();
    return question;
  }

  async function quizNextQuestion() {
    sentenceAISpeech.stopSpeech();
    let levels = new Set(
      [...document.querySelectorAll(".quiz-level:checked")].map(
        (el) => el.value,
      ),
    );
    let eligible = data.map((_, i) => i).filter((i) => levels.has(data[i][4]));
    const modes = getSelectedModes();
    if (!modes.length) {
      document.querySelector("#quiz-setup-error").textContent =
        "Choose at least one quiz mode to continue.";
      return false;
    }
    let question = null;
    if (modes.length > 1) {
      // Multi-mode: choose the word FIRST using overall priority & session queue,
      // then probabilistically pick the test mode from that word's per-mode accuracy.
      const basePool = eligible.filter(
        (i) => data[i][0] && data[i][1] && data[i][3],
      );
      const hasPriorityMaps = Boolean(flashcardMap || wordProgressMap);
      const orderedWordIds = selectSessionCandidates(basePool, {
        previous: quizLast,
        recentIds: quizRecentIds,
        maxWindow: RECENT_COOLDOWN_WINDOW,
        wordSpacing: quizSpacing,
        questionIndex: quizQuestionIndex,
        cycleState: quizCycleState,
        isLearnedFn: hasPriorityMaps
          ? (id) => isLearnedWord(data[id], { flashcardMap, wordProgressMap })
          : null,
        orderFn: (arr) =>
          hasPriorityMaps
            ? orderVocabCandidates(arr, (i) => data[i], {
                flashcardMap,
                wordProgressMap,
                mode: null,
              })
            : arr.slice(),
      });
      for (const wordId of orderedWordIds) {
        const entry = data[wordId];
        const multiReading = (wordReadingCounts.get(entry[0])?.size || 0) > 1;
        let remainingModes = multiReading
          ? modes.filter((m) => m === "character")
          : modes.slice();
        if (!remainingModes.length) continue;
        const wp = wordProgressMap?.get(flashcardKey(entry)) || null;
        while (remainingModes.length) {
          const chosenMode = pickModeByWordAccuracy(wp, remainingModes);
          remainingModes = remainingModes.filter((m) => m !== chosenMode);
          if (chosenMode === "sentence") {
            question = await tryBuildSentenceQuestion(eligible, wordId);
          } else {
            question = quizEngine.question(chosenMode, eligible, quizLast, {
              flashcardMap,
              wordProgressMap,
              charShapeMap,
              recentIds: quizRecentIds,
              wordSpacing: quizSpacing,
              questionIndex: quizQuestionIndex,
              cycleState: quizCycleState,
              preferredIds: [wordId],
            });
          }
          if (question) break;
        }
        if (question) break;
      }
    } else {
      const mode = modes[0];
      if (mode === "sentence") {
        question = await tryBuildSentenceQuestion(eligible);
      } else {
        question = quizEngine.question(mode, eligible, quizLast, {
          flashcardMap,
          wordProgressMap,
          charShapeMap,
          recentIds: quizRecentIds,
          wordSpacing: quizSpacing,
          questionIndex: quizQuestionIndex,
          cycleState: quizCycleState,
        });
      }
    }
    quizNext.hidden = true;
    if (!question) {
      document.querySelector("#quiz-setup-error").textContent =
        "Not enough distinct words match these levels. Select more levels to continue.";
      return false;
    }
    document.querySelector("#quiz-setup-error").textContent = "";
    question.questionIndex = quizQuestionIndex++;
    quizCurrent = question;
    quizLast = resolveEntryId(question.entry, question.id);
    if (quizLast >= 0) {
      recordWordShownInCycle(quizCycleState, quizLast);
      quizRecentIds = [
        quizLast,
        ...quizRecentIds.filter((x) => x !== quizLast),
      ].slice(0, RECENT_COOLDOWN_WINDOW);
    }
    if (Array.isArray(question.entries) && question.entries.length > 1) {
      for (const extraEntry of question.entries.slice(1)) {
        const extraId = resolveEntryId(extraEntry, -1);
        if (extraId >= 0) quizCycleState.seenIds.add(extraId);
      }
    }
    quizWordProgress.textContent = "";
    questionStartTime = Date.now();
    hintUsed = false;
    const isTextMode =
      (question.mode === "character" ||
        question.mode === "pinyin" ||
        (question.mode === "sentence" && Array.isArray(question.blanks))) &&
      document.querySelector('input[name="vocab-answer-format"]:checked')?.value === "text";
    question.isTextMode = isTextMode;
    let label =
      question.mode === "sentence"
        ? isTextMode
          ? question.blanks.length > 1
            ? "Type the missing words for each blank"
            : "Type the missing word (Hanzi)"
          : "Choose the missing word or words"
        : question.mode === "translation"
          ? "Choose the English translation"
          : question.mode === "character"
            ? isTextMode
              ? "Type the Chinese characters (Hanzi)"
              : "Choose the Chinese characters"
            : isTextMode
              ? "Type the pinyin with tones (e.g. xue2xi2 or xuéxí)"
              : "Choose the pinyin with the correct tones";
    const cachedExampleHint =
      question.mode !== "sentence" && wordExamplesByKey
        ? getMaskedExampleHint(wordExamplesByKey, question.entry)
        : "";
    const showExampleHintBtn =
      question.mode !== "sentence" &&
      (!wordExamplesByKey || Boolean(cachedExampleHint));
    let hints =
      question.mode === "sentence"
        ? `<div class="quiz-hints">${question.pinyinHint ? `<button type="button" data-hint="pinyin">Show pinyin</button>` : ""}${question.sentence?.[2] ? `<button type="button" data-hint="translation">Show translation</button>` : ""}</div>${question.pinyinHint ? `<p id="quiz-hint-pinyin" class="quiz-meta" hidden>${esc(question.pinyinHint)}</p>` : ""}${question.sentence?.[2] ? `<p id="quiz-hint-translation" class="quiz-meta" hidden>${esc(question.sentence[2])}</p>` : ""}`
        : showExampleHintBtn
          ? `<div class="quiz-hints"><button type="button" data-hint="example">Show hint sentence</button></div><p id="quiz-hint-example" class="quiz-meta" lang="zh-Hans" hidden></p>`
          : "";
    const isMultiBlankChoice =
      !isTextMode &&
      question.mode === "sentence" &&
      Array.isArray(question.blankOptions) &&
      question.blankOptions.length > 1;
    if (isMultiBlankChoice) {
      question.blankSelections = new Array(question.blankOptions.length).fill(null);
    }
    const answerArea = isTextMode
      ? question.mode === "sentence"
        ? `<form class="quiz-text-form" data-vocab-text-form>
            ${question.blanks
              .map(
                (_, bi) =>
                  `<div class="quiz-text-field"><label for="quiz-blank-${bi}">${question.blanks.length > 1 ? `Blank ${bi + 1}` : "Missing word"}</label><input id="quiz-blank-${bi}" class="quiz-text-input" data-vocab-blank="${bi}" data-pinyin-picker="1" type="text" lang="zh-Hans" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="输入中文 or toneless pinyin…" /></div>`,
              )
              .join("")}
            <button type="submit" class="quiz-text-submit">Check answer</button>
          </form>`
        : `<form class="quiz-text-form" data-vocab-text-form>
            <div class="quiz-text-field">
              <label for="quiz-text-answer">${question.mode === "character" ? "Chinese characters" : "Pinyin with tones"}</label>
              <input id="quiz-text-answer" class="quiz-text-input" type="text" autocomplete="off" ${question.mode === "character" ? 'lang="zh-Hans" data-pinyin-picker="1" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="输入中文 or toneless pinyin…"' : 'placeholder="e.g. xue2xi2 or xuéxí"'} />
            </div>
            <button type="submit" class="quiz-text-submit">Check answer</button>
          </form>`
      : isMultiBlankChoice
        ? `<div class="quiz-blank-groups">${question.blankOptions
            .map(
              (opts, bi) =>
                `<div class="quiz-blank-group" data-blank-group="${bi}">
                  <p class="quiz-blank-group-label">Blank ${bi + 1}</p>
                  <div class="quiz-options">${opts
                    .map((o, oi) => {
                      const detail = optionDetailHTML(o, question.mode);
                      return `<button type="button" class="quiz-option" data-blank-idx="${bi}" data-blank-opt="${oi}"><span class="quiz-option-text" lang="zh-Hans">${esc(o.text)}</span>${detail ? `<span class="quiz-option-detail" hidden style="display: none;">${detail}</span>` : ""}</button>`;
                    })
                    .join("")}</div>
                </div>`,
            )
            .join("")}</div>`
        : `<div class="quiz-options">${question.options
            .map((o, i) => {
              const detail = optionDetailHTML(o, question.mode);
              return `<button type="button" class="quiz-option" data-option="${i}"><span class="quiz-option-text">${esc(o.text)}</span>${detail ? `<span class="quiz-option-detail" hidden style="display: none;">${detail}</span>` : ""}</button>`;
            })
            .join("")}</div>`;
    quizBody.innerHTML = `<p class="quiz-prompt-label">${label}</p><div class="quiz-prompt">${esc(question.prompt)}</div>${hints}${answerArea}<p class="quiz-feedback" aria-live="polite"></p><div id="quiz-vocab-audio" hidden><button type="button" class="grammar-speak-btn" data-vocab-speak="1">🔊 Play</button></div><div id="quiz-sentence-explain" class="grammar-quiz-card" hidden></div><div id="quiz-word-examples" class="review-examples" hidden></div><div id="quiz-word-connections" class="review-connections" hidden></div>`;
    if (isTextMode) {
      (quizBody.querySelector("[data-vocab-blank='0']") ||
        quizBody.querySelector("#quiz-text-answer"))?.focus();
    }
    return true;
  }
  window.addEventListener("hsk-progress-changed", (e) => {
    if (e.detail?.accountChanged && !quizOverlay.hidden) showQuizSetup();
  });
  function showQuizSetup() {
    cleanupTranslateAudio();
    pinyinPicker.hide();
    grammarSpeech.stopSpeech();
    sentenceAISpeech.stopSpeech();
    compSpeech.stopSpeech();
    quizSetup.hidden = false;
    quizTest.hidden = true;
    if (quizGrammar) quizGrammar.hidden = true;
    if (quizTranslate) quizTranslate.hidden = true;
    if (quizComprehension) quizComprehension.hidden = true;
    if (quizGrammarLearn) quizGrammarLearn.hidden = true;
    translateRun++; // cancel any pending AI translation request
    compRun++; // cancel any pending AI comprehension request
    grammarLearnRun++; // cancel any pending AI grammar learn request
    sentenceAIGen++; // cancel any pending AI sentence prefetch
    sentenceAIQueue = [];
    sentenceAIPrefetch = null;
    sentenceAILevels = [];
    sentenceUsedBlanks = new Map();
    quizCurrent = null;
    quizLast = -1;
    quizRecentIds = [];
    quizSpacing = new Map();
    quizCycleState = createCycleState();
    quizQuestionIndex = 0;
    grammarLearnSpacing = new Map();
    grammarLearnCycleState = createCycleState();
    grammarLearnQuestionIndex = 0;
    quizCorrect = quizTotal = 0;
    quizScore.textContent = "Score: 0 / 0";
    grammarCurrent = null;
    grammarLastId = -1;
    grammarCorrect = grammarTotal = 0;
    if (grammarScoreEl) grammarScoreEl.textContent = "Score: 0 / 0";
    document.querySelector("#quiz-setup-error").textContent = "";
    updateModeSelection();
    updateLevelSelection();
    updateQuizType();
    document.querySelector(".quiz-mode-option")?.focus();
  }

  // ---------- Grammar quiz (offline HSK 1–6) ----------
  const quizGrammar = document.querySelector("#quiz-grammar"),
    grammarBodyEl = document.querySelector("#grammar-quiz-body"),
    grammarScoreEl = document.querySelector("#grammar-quiz-score"),
    grammarProgressEl = document.querySelector("#grammar-quiz-progress"),
    grammarSpeechEl = document.querySelector("#grammar-quiz-speech"),
    grammarNextBtn = document.querySelector("#grammar-quiz-next");
  const grammarSpeech = createSpeechPlayer();
  let grammarResources = null,
    grammarQuizMod = null,
    grammarEngine = null,
    grammarStore = null,
    grammarProgressMap = new Map(),
    grammarCurrent = null,
    grammarLastId = -1,
    grammarCorrect = 0,
    grammarTotal = 0;

  async function ensureGrammarQuiz() {
    if (grammarEngine) return grammarResources;
    if (!grammarResources) {
      grammarResources = Promise.all([
        import("./grammar-quiz.mjs"),
        import("./grammar-model.mjs"),
      ])
        .then(async ([quizMod, modelMod]) => {
          const [rawEntries, meta] = await Promise.all([
            modelMod.loadGrammarEntries(),
            modelMod.loadGrammarMeta(),
          ]);
          const entries = modelMod.attachGrammarMeta(rawEntries, meta);
          grammarQuizMod = quizMod;
          grammarEngine = quizMod.makeGrammarQuizEngine(entries);
          grammarStore = quizMod.createGrammarProgressStore(window.indexedDB);
          try {
            grammarProgressMap = await grammarStore.readAll();
          } catch {
            grammarProgressMap = new Map();
          }
          return { quizMod, entries };
        })
        .catch((err) => {
          grammarResources = null;
          throw err;
        });
    }
    return grammarResources;
  }

  function getSelectedGrammarModes() {
    return [
      ...document.querySelectorAll(".grammar-mode-option:checked"),
    ].map((el) => el.value);
  }

  function getSelectedGrammarLevels() {
    return [
      ...document.querySelectorAll(".grammar-quiz-level:checked"),
    ].map((el) => Number(el.value));
  }

  function grammarNextQuestion(quizMod) {
    grammarSpeech.stopSpeech();
    if (grammarSpeechEl) grammarSpeechEl.textContent = "";
    const modes = getSelectedGrammarModes();
    const levels = getSelectedGrammarLevels();
    if (!modes.length || !levels.length || !grammarEngine) return false;
    const mode = modes[Math.floor(Math.random() * modes.length)];
    const q = grammarEngine.question(mode, levels, {
      previousId: grammarLastId,
      progressMap: grammarProgressMap,
    });
    if (!q) {
      document.querySelector("#quiz-setup-error").textContent =
        "Not enough grammar entries match these levels. Select more levels to continue.";
      return false;
    }
    grammarCurrent = q;
    grammarLastId = q.id;
    if (grammarNextBtn) grammarNextBtn.hidden = true;
    if (grammarProgressEl) grammarProgressEl.textContent = "";
    const label =
      q.mode === "grammar-blank"
        ? "Choose the grammar pattern that completes the sentence"
        : q.mode === "grammar-meaning"
          ? "Choose the English equivalent for this grammar pattern"
          : q.mode === "grammar-pattern"
            ? "Choose the Chinese grammar pattern for this meaning"
            : "Which grammar pattern is used in this sentence?";
    const e = q.entry;
    const hintPinyin = q.hintPinyin || (q.mode === "grammar-meaning" ? e.pinyin : e.examplePinyin);
    const hintTranslation = q.hintTranslation || e.translation;
    const hints = [];
    if (q.mode === "grammar-blank" || q.mode === "grammar-example") {
      if (hintPinyin) hints.push(`<button type="button" data-g-hint="pinyin">Show pinyin</button>`);
      if (hintTranslation) hints.push(`<button type="button" data-g-hint="translation">Show translation</button>`);
      if (q.mode === "grammar-example") {
        hints.push(`<button type="button" data-g-speak="example">🔊 Listen</button>`);
      }
    } else if (q.mode === "grammar-meaning") {
      if (e.pinyin) hints.push(`<button type="button" data-g-hint="pinyin">Show pinyin</button>`);
      if (e.example) hints.push(`<button type="button" data-g-hint="example">Show example</button>`);
    } else if (q.mode === "grammar-pattern") {
      if (hintTranslation) hints.push(`<button type="button" data-g-hint="translation">Show example translation</button>`);
    }
    const hintPanels = `
      ${hintPinyin ? `<p id="g-hint-pinyin" class="quiz-meta" lang="zh-Latn" hidden>${esc(hintPinyin)}</p>` : ""}
      ${hintTranslation ? `<p id="g-hint-translation" class="quiz-meta" hidden>${esc(hintTranslation)}</p>` : ""}
      ${q.mode === "grammar-meaning" && e.example ? `<p id="g-hint-example" class="quiz-meta" lang="zh-Hans" hidden>${esc(e.example)}</p>` : ""}`;

    grammarBodyEl.innerHTML = `
      <p class="quiz-prompt-label">${label} <span class="grammar-quiz-card-meta">· HSK ${esc(e.level)}</span></p>
      <div class="quiz-prompt" lang="${esc(q.promptLang)}">${esc(q.prompt)}</div>
      ${hints.length ? `<div class="quiz-hints">${hints.join("")}</div>${hintPanels}` : ""}
      <div class="quiz-options">${q.options
        .map((o, i) => {
          const detail = quizMod.grammarOptionDetailHTML(o, q.mode);
          return `<button type="button" class="quiz-option" data-g-option="${i}"><span class="quiz-option-text" lang="${esc(o.textLang)}">${esc(o.text)}</span>${detail ? `<span class="quiz-option-detail" hidden style="display: none;">${detail}</span>` : ""}</button>`;
        })
        .join("")}</div>
      <p class="quiz-feedback" aria-live="polite"></p>
      <div id="grammar-quiz-explain" class="grammar-quiz-card" hidden></div>`;
    return true;
  }

  async function startGrammarQuiz() {
    const err = document.querySelector("#quiz-setup-error");
    const startButton = document.querySelector("#quiz-start");
    if (!getSelectedGrammarModes().length) {
      err.textContent = "Choose at least one grammar quiz mode to begin.";
      return;
    }
    if (!getSelectedGrammarLevels().length) {
      err.textContent = "Choose at least one grammar level to begin.";
      return;
    }
    startButton.disabled = true;
    err.textContent = "Loading grammar patterns…";
    try {
      const { quizMod } = await ensureGrammarQuiz();
      err.textContent = "";
      grammarCorrect = grammarTotal = 0;
      if (grammarScoreEl) grammarScoreEl.textContent = "Score: 0 / 0";
      if (grammarNextQuestion(quizMod)) {
        quizSetup.hidden = true;
        quizTest.hidden = true;
        if (quizTranslate) quizTranslate.hidden = true;
        if (quizGrammar) quizGrammar.hidden = false;
        grammarBodyEl?.querySelector("[data-g-option]")?.focus();
      }
    } catch (e) {
      err.textContent = String(e?.message || "Could not load grammar patterns.");
    } finally {
      startButton.disabled = false;
    }
  }

  grammarNextBtn?.addEventListener("click", async () => {
    const res = await ensureGrammarQuiz();
    if (grammarNextQuestion(res.quizMod)) {
      grammarBodyEl?.querySelector("[data-g-option]")?.focus();
    }
  });
  document
    .querySelector("#grammar-quiz-settings")
    ?.addEventListener("click", showQuizSetup);
  document.querySelector("#grammar-mode-all")?.addEventListener("click", () => {
    document.querySelectorAll(".grammar-mode-option").forEach((i) => {
      i.checked = true;
    });
  });
  document.querySelector("#grammar-mode-clear")?.addEventListener("click", () => {
    document.querySelectorAll(".grammar-mode-option").forEach((i) => {
      i.checked = false;
    });
  });
  grammarBodyEl?.addEventListener("click", async (e) => {
    const speakBtn = e.target.closest?.("[data-g-speak]");
    if (speakBtn && (grammarCurrent?.exampleLine || grammarCurrent?.entry?.example)) {
      grammarSpeech.playSpeech(
        grammarCurrent.exampleLine || grammarCurrent.entry.example,
        grammarSpeechEl,
      );
      return;
    }
    const hint = e.target.closest?.("[data-g-hint]");
    if (hint) {
      const panel = grammarBodyEl.querySelector("#g-hint-" + hint.dataset.gHint);
      if (panel) {
        panel.hidden = !panel.hidden;
        hint.textContent = hint.textContent.replace(
          /^(Show|Hide)/,
          panel.hidden ? "Show" : "Hide",
        );
      }
      return;
    }
    const button = e.target.closest?.("[data-g-option]");
    if (!button || !grammarCurrent || button.disabled) return;
    const q = grammarCurrent;
    const chosen = q.options[+button.dataset.gOption];
    grammarTotal++;
    if (chosen.correct) grammarCorrect++;
    if (grammarScoreEl) {
      grammarScoreEl.textContent = `Score: ${grammarCorrect} / ${grammarTotal}`;
    }
    grammarBodyEl.querySelectorAll("[data-g-option]").forEach((el) => {
      const item = q.options[+el.dataset.gOption];
      el.disabled = true;
      if (item.correct) el.classList.add("correct");
      el.classList?.add?.("revealed");
      const detailEl = el.querySelector?.(".quiz-option-detail");
      if (detailEl) {
        detailEl.removeAttribute?.("hidden");
        if (detailEl.style) detailEl.style.display = "";
      }
    });
    if (!chosen.correct) button.classList.add("wrong");
    const fb = grammarBodyEl.querySelector(".quiz-feedback");
    if (fb) fb.textContent = chosen.correct ? "Correct!" : "Not quite.";

    const { quizMod } = await ensureGrammarQuiz();
    const entry = q.entry;
    const explainEl = grammarBodyEl.querySelector("#grammar-quiz-explain");
    if (explainEl) {
      explainEl.hidden = false;
      const shownExample = q.exampleLine || entry.example;
      const shownPinyin = q.hintPinyin || entry.examplePinyin;
      const shownTranslation = q.hintTranslation || entry.translation;
      const shownNote =
        q.exampleIndex >= 0 && Array.isArray(entry.grammarNotes)
          ? entry.grammarNotes[q.exampleIndex] || ""
          : "";
      const shownSubPattern =
        q.exampleIndex >= 0 && Array.isArray(entry.subPatterns)
          ? entry.subPatterns[q.exampleIndex] || ""
          : "";
      explainEl.innerHTML = `
        <div class="grammar-quiz-card-head">
          <span class="grammar-quiz-card-title" lang="zh-Hans">${esc(entry.structure)}</span>
          <span class="grammar-quiz-card-meta">HSK ${esc(entry.level)} · ${esc(entry.code)}</span>
        </div>
        ${entry.patternEnglish || entry.pinyin ? `<p class="quiz-meta">${esc(entry.patternEnglish || entry.pinyin)}</p>` : ""}
        <p><strong>Meaning:</strong> ${esc(entry.meaning)}</p>
        <p class="grammar-quiz-example" lang="zh-Hans">${quizMod.highlightGrammarInExample({ structure: entry.structure, example: shownExample, subPattern: shownSubPattern, meaning: entry.meaning })}</p>
        ${shownPinyin ? `<p class="quiz-meta" lang="zh-Latn">${esc(shownPinyin)}</p>` : ""}
        ${shownTranslation ? `<p class="quiz-meta">${esc(shownTranslation)}</p>` : ""}
        ${shownNote ? `<p class="quiz-meta">${esc(shownNote)}</p>` : ""}
        <button type="button" class="grammar-speak-btn" data-g-speak="card">🔊 Listen to example</button>`;
    }
    if (grammarNextBtn) {
      grammarNextBtn.hidden = false;
      grammarNextBtn.focus();
    }
    if (grammarStore) {
      grammarStore
        .record(entry, q.mode, chosen.correct)
        .then((saved) => {
          grammarProgressMap.set(saved.key, saved);
          if (grammarCurrent === q && grammarProgressEl) {
            grammarProgressEl.textContent = `${entry.structure}: ${saved.correct} correct · ${saved.incorrect} incorrect`;
          }
        })
        .catch(() => {});
    }
  });

  // ---------- Batched AI Fill-in-the-Sentence Queue (inside Vocabulary) ----------
  const SENTENCE_BATCH_SIZE = 10;
  const SENTENCE_PREFETCH_THRESHOLD = 5;
  const sentenceAISpeech = createSpeechPlayer();
  let sentenceAIQueue = [],
    sentenceAIGen = 0,
    sentenceAIPrefetch = null,
    sentenceAILevels = [],
    sentenceUsedBlanks = new Map();

  function maybeReuseSentenceQuestion(question, isCorrect) {
    if (
      !question ||
      question.mode !== "sentence" ||
      !question.sourceItem ||
      !translationModule
    ) {
      return;
    }
    const zh = String(question.sourceItem.hanzi || "").trim();
    if (!zh) return;
    let used = sentenceUsedBlanks.get(zh);
    if (!used) {
      used = { keys: new Set(), positions: new Set() };
      sentenceUsedBlanks.set(zh, used);
    }
    if (question.blankKey) used.keys.add(question.blankKey);
    for (const p of question.blankPositions || []) used.positions.add(p);

    if (!translationModule.shouldReuseSentence(isCorrect)) return;
    const reused = translationModule.buildAISentenceBlankQuestion(
      question.sourceItem,
      {
        words: data,
        wordLevels: sentenceAILevels,
        neighborSets,
        wordThemeMap,
        wordRadicalMap,
        flashcardMap,
        wordProgressMap,
        excludeBlankKeys: used.keys,
        excludePositions: used.positions,
      },
    );
    if (!reused) return;
    // Insert spaced at least 2 ahead and never ahead of the target word's queue slot.
    const reusedEntry = reused.entries?.[0] || reused.entry;
    const reusedId = resolveEntryId(reusedEntry, reused.id);
    const queuedState = reusedId >= 0 ? quizSpacing.get(reusedId) : null;
    const minQueueOffset = queuedState
      ? Math.max(0, queuedState.nextAllowedAt - quizQuestionIndex)
      : 0;
    const minIdx = Math.min(Math.max(2, minQueueOffset), sentenceAIQueue.length);
    const maxIdx = Math.min(Math.max(5, minQueueOffset + 2), sentenceAIQueue.length);
    const insertAt =
      minIdx + Math.floor(Math.random() * (maxIdx - minIdx + 1));
    sentenceAIQueue.splice(insertAt, 0, reused);
  }

  async function fetchSentenceAIBatch(wordLevels, gen) {
    translationModule ||= await import("./translation-quiz.mjs");
    const grammarLevels = wordLevels
      .map((l) => String(l).match(/([1-6])/)?.[1])
      .filter(Boolean);
    const session = await translationModule.generateTranslationSession({
      direction: "zh-any",
      words: data,
      wordLevels,
      grammarLevels: grammarLevels.length ? grammarLevels : ["1"],
      count: SENTENCE_BATCH_SIZE,
      flashcardMap,
      wordProgressMap,
      grammarProgressMap,
    });
    if (gen !== sentenceAIGen) return [];
    const built = session.items
      .map((item) =>
        translationModule.buildAISentenceBlankQuestion(item, {
          words: data,
          wordLevels,
          neighborSets,
          wordThemeMap,
          wordRadicalMap,
          flashcardMap,
          wordProgressMap,
        }),
      )
      .filter(Boolean);
    if (gen === sentenceAIGen && built.length) {
      sentenceAIQueue.push(...built);
    }
    return built;
  }

  function maybePrefetchSentences() {
    if (
      sentenceAIQueue.length < SENTENCE_PREFETCH_THRESHOLD &&
      !sentenceAIPrefetch &&
      sentenceAILevels.length
    ) {
      const gen = sentenceAIGen;
      const levelsCopy = sentenceAILevels.slice();
      sentenceAIPrefetch = fetchSentenceAIBatch(levelsCopy, gen)
        .catch(() => [])
        .finally(() => {
          if (gen === sentenceAIGen) sentenceAIPrefetch = null;
        });
    }
  }

  async function renderQuizAnswerConnections(question, extraEntries = []) {
    const connEl = quizBody?.querySelector?.("#quiz-word-connections");
    if (!connEl || !question) return;
    const primaryEntries = question.entries?.length
      ? question.entries
      : question.entry
        ? [question.entry]
        : [];
    if (!primaryEntries.length) return;
    const explorerIndex = await ensureQuizExplorerIndex();
    if (quizCurrent !== question) return;
    renderWordConnectionsReview(connEl, {
      data,
      explorerIndex,
      primaryEntries,
      extraEntries,
      defaultOpen: false,
      onExploreWord,
    });
  }

  function renderSentenceExplainCard(question) {
    if (question.mode !== "sentence" && question.entry?.[0]) {
      const audioWrap = quizBody.querySelector("#quiz-vocab-audio");
      if (audioWrap) audioWrap.hidden = false;
      return;
    }
    const explain = quizBody.querySelector("#quiz-sentence-explain");
    if (!explain || question.mode !== "sentence" || !question.sentence) return;
    explain.hidden = false;
    explain.innerHTML = `
      <p class="grammar-quiz-example" lang="zh-Hans">${esc(question.sentence[0])}</p>
      ${question.sentence[1] ? `<p class="quiz-meta" lang="zh-Latn">${esc(question.sentence[1])}</p>` : ""}
      ${question.sentence[2] ? `<p class="quiz-meta">${esc(question.sentence[2])}</p>` : ""}
      ${question.grammar ? `<p class="quiz-meta"><strong>Grammar:</strong> <span lang="zh-Hans">${esc(question.grammar.structure)}</span>${question.grammar.meaning ? ` — ${esc(question.grammar.meaning)}` : ""} (HSK ${esc(question.grammar.level)})${question.grammarNote ? `. ${esc(question.grammarNote)}` : ""}</p>` : ""}
      <button type="button" class="grammar-speak-btn" data-vocab-speak="1">🔊 Listen</button>`;
  }

  function recordSentenceGrammarIfPresent(question, isCorrect) {
    if (question.mode !== "sentence" || !question.grammar) return;
    (grammarStore
      ? Promise.resolve(grammarStore)
      : import("./grammar-quiz.mjs").then((m) => {
          grammarStore = m.createGrammarProgressStore(window.indexedDB);
          return grammarStore;
        })
    )
      .then((store) => store.record(question.grammar, "sentence", isCorrect))
      .then((saved) => {
        if (saved) grammarProgressMap.set(saved.key, saved);
      })
      .catch(() => {});
  }

  // ---------- AI translation sessions ----------
  let translationModule = null,
    translateSession = null,
    translateAnswers = [],
    translateTimes = [],
    translateHintsUsed = [],
    translateEnteredAt = 0,
    translateIndex = 0,
    translateRun = 0,
    translateRetry = null,
    lastTranslateSettings = null,
    translateAudio = null,
    translateAudioRun = 0,
    translatePlaybackRate = 1;

  const PLAYBACK_RATES = [1, 0.75, 0.5];
  const playbackRateLabel = (rate) =>
    rate === 1 ? "1× speed" : rate === 0.75 ? "0.75× slow" : "0.5× very slow";

  const DIRECTION_LABELS = {
    "zh-any": "Chinese → any language",
    "en-zh": "English → Chinese",
    "speak-translate": "Speak to translate",
    "speak-hanzi": "Speak to hanzi",
  };

  function stopTranslateAudio() {
    translateAudioRun++;
    if (translateAudio) {
      translateAudio.pause();
      translateAudio.removeAttribute?.("src");
      translateAudio = null;
    }
    if (typeof window !== "undefined") {
      window.speechSynthesis?.cancel?.();
    }
  }

  function cleanupTranslateAudio(session = translateSession) {
    stopTranslateAudio();
    if (session?.items && typeof URL?.revokeObjectURL === "function") {
      for (const item of session.items) {
        if (item._audioUrl) {
          URL.revokeObjectURL(item._audioUrl);
          item._audioUrl = null;
        }
      }
    }
  }

  async function playTranslateAudio(index, { force = false, statusEl = null } = {}) {
    if (!translateSession?.items?.[index]) return;
    stopTranslateAudio();
    const audioRun = translateAudioRun;
    const item = translateSession.items[index];
    const status =
      statusEl || translateBody.querySelector("#translate-audio-status");
    const playBtn = translateBody.querySelector("[data-translate='play']");
    const setAudioStatus = (msg, isError = false) => {
      if (status) {
        status.textContent = msg;
        status.dataset.error = String(isError);
      }
    };

    const playFallbackOgg = async () => {
      if (audioRun !== translateAudioRun) return;
      try {
        if (!item._audioUrl || force) {
          if (item._audioUrl && typeof URL?.revokeObjectURL === "function") {
            URL.revokeObjectURL(item._audioUrl);
            item._audioUrl = null;
          }
          if (playBtn) playBtn.disabled = true;
          setAudioStatus("Loading fallback OGG audio…");
          translationModule ||= await import("./translation-quiz.mjs");
          const { bytes, mimeType } = await translationModule.synthesizeSpeech(
            item.hanzi,
            { aiOptions: { speed: translatePlaybackRate } },
          );
          if (audioRun !== translateAudioRun) return;
          const blob = new Blob([bytes], { type: mimeType || "audio/ogg" });
          item._audioUrl = URL.createObjectURL(blob);
        }
        if (playBtn) playBtn.disabled = false;
        const audio = new Audio(item._audioUrl);
        audio.playbackRate = translatePlaybackRate;
        translateAudio = audio;
        audio.onplaying = () => {
          if (audioRun === translateAudioRun) setAudioStatus("Playing…");
        };
        audio.onended = () => {
          if (audioRun === translateAudioRun) setAudioStatus("");
        };
        audio.onerror = () => {
          if (audioRun === translateAudioRun)
            setAudioStatus("Could not play audio. Click Play audio to try again.", true);
        };
        await audio.play();
      } catch (e) {
        if (playBtn) playBtn.disabled = false;
        if (audioRun !== translateAudioRun) return;
        if (e?.name === "NotAllowedError") {
          setAudioStatus("Click Play audio to listen.", false);
          return;
        }
        console.warn("Piper OGG fallback TTS failed in quiz:", e);
        setAudioStatus("Speech unavailable. Click Play audio to try again.", true);
      }
    };

    // Primary: browser Web Speech API directly
    const started = speakWithWebSpeech(item.hanzi, {
      playbackRate: translatePlaybackRate,
      onStart: () => {
        if (audioRun === translateAudioRun) setAudioStatus("Playing…");
      },
      onEnd: () => {
        if (audioRun === translateAudioRun) setAudioStatus("");
      },
      onError: () => {
        if (audioRun === translateAudioRun) playFallbackOgg();
      },
    });
    if (!started) {
      await playFallbackOgg();
    }
  }

  function flushTranslateTime() {
    if (
      translateSession &&
      translateEnteredAt > 0 &&
      translateTimes[translateIndex] != null
    ) {
      translateTimes[translateIndex] += Math.max(
        0,
        Date.now() - translateEnteredAt,
      );
    }
    translateEnteredAt = 0;
  }

  function getQuizType() {
    const val = document.querySelector('input[name="quiz-type"]:checked')?.value;
    if (
      val === "translate" ||
      val === "grammar" ||
      val === "comprehension" ||
      val === "grammar-learn"
    ) {
      return val;
    }
    return "choice";
  }

  function updateQuizType() {
    const type = getQuizType();
    const choice = document.querySelector("#quiz-choice-settings");
    const grammar = document.querySelector("#quiz-grammar-settings");
    const translate = document.querySelector("#quiz-translate-settings");
    const comp = document.querySelector("#quiz-comprehension-settings");
    const grammarLearn = document.querySelector("#quiz-grammar-learn-settings");
    const wordLevels = document.querySelector("#quiz-word-levels");
    const sentenceRow = document.querySelector("#quiz-sentence-row");
    if (choice) choice.hidden = type !== "choice";
    if (grammar) grammar.hidden = type !== "grammar";
    if (translate) translate.hidden = type !== "translate";
    if (comp) comp.hidden = type !== "comprehension";
    if (grammarLearn) grammarLearn.hidden = type !== "grammar-learn";
    if (wordLevels) {
      wordLevels.hidden =
        type === "grammar" ||
        type === "comprehension" ||
        type === "grammar-learn";
    }
    if (sentenceRow) sentenceRow.hidden = true;
    const start = document.querySelector("#quiz-start");
    if (start) {
      start.textContent =
        type === "grammar"
          ? "Start grammar quiz"
          : type === "translate"
            ? "Start AI session"
            : type === "comprehension"
              ? "Start comprehension quiz"
              : type === "grammar-learn"
                ? "Generate 5 sentences"
                : "Start quiz";
    }
    const err = document.querySelector("#quiz-setup-error");
    if (err) err.textContent = "";
  }

  function setTranslateNotice(text) {
    if (!translateNotice) return;
    translateNotice.textContent = text || "";
    translateNotice.hidden = !text;
  }

  function renderTranslateLoading(message) {
    translateBody.innerHTML = `<div class="translate-loading"><div class="translate-spinner" aria-hidden="true"></div><p>${esc(message)}</p></div>`;
  }

  function renderTranslateError(message, retry, { canGoBack = false } = {}) {
    translateRetry = retry;
    translateBody.innerHTML = `<div class="translate-error"><p class="quiz-feedback">${esc(message)}</p><div class="translate-nav">${canGoBack ? `<button type="button" data-translate="back">← Back to answers</button>` : ""}<button type="button" class="translate-primary" data-translate="retry">Try again</button></div></div>`;
  }

  function readTranslateSettings() {
    const wordLevels = [...document.querySelectorAll(".quiz-level:checked")].map(
      (el) => el.value,
    );
    const grammarLevels = [
      ...document.querySelectorAll(".translate-grammar-level:checked"),
    ].map((el) => el.value);
    const directions = [
      ...document.querySelectorAll('input[name="translate-direction"]:checked'),
    ]
      .map((el) => el.value)
      .filter((v) => DIRECTION_LABELS[v]);
    const count =
      parseInt(document.querySelector("#translate-count")?.value, 10) || 5;
    return {
      directions,
      direction: directions[0] || "zh-any",
      wordLevels,
      grammarLevels,
      count,
    };
  }

  function startTranslationSession() {
    const err = document.querySelector("#quiz-setup-error");
    const settings = readTranslateSettings();
    if (!settings.directions.length) {
      err.textContent = "Choose at least one translation mode to begin.";
      return;
    }
    if (!settings.grammarLevels.length) {
      err.textContent = "Choose at least one grammar level to begin.";
      return;
    }
    if (!settings.wordLevels.length) {
      err.textContent = "Choose at least one word level to begin.";
      return;
    }
    err.textContent = "";
    lastTranslateSettings = settings;
    runTranslationSession(settings);
  }

  async function runTranslationSession(settings) {
    cleanupTranslateAudio();
    pinyinPicker.hide();
    const run = ++translateRun;
    quizSetup.hidden = true;
    quizTest.hidden = true;
    quizTranslate.hidden = false;
    setTranslateNotice("");
    translateSession = null;
    translateProgress.textContent =
      settings.directions?.length > 1
        ? `Mixed modes (${settings.directions.length})`
        : DIRECTION_LABELS[settings.direction] || "AI translation";
    renderTranslateLoading(`Generating ${settings.count} sentences with AI…`);
    try {
      translationModule ||= await import("./translation-quiz.mjs");
      await refreshPriorityMaps();
      if (!grammarStore && typeof window !== "undefined" && window.indexedDB) {
        try {
          const gm = await import("./grammar-quiz.mjs");
          grammarStore = gm.createGrammarProgressStore(window.indexedDB);
          grammarProgressMap = await grammarStore.readAll();
        } catch {
          // ignore if grammar store unavailable
        }
      }
      const session = await translationModule.generateTranslationSession({
        ...settings,
        words: data,
        flashcardMap,
        wordProgressMap,
        grammarProgressMap,
      });
      if (run !== translateRun) return;
      translateSession = session;
      translateAnswers = session.items.map(() => "");
      translateTimes = session.items.map(() => 0);
      translateHintsUsed = session.items.map(() => false);
      translateEnteredAt = 0;
      translateIndex = 0;
      setTranslateNotice(session.notice);
      renderTranslateQuestion();
    } catch (e) {
      if (run !== translateRun) return;
      renderTranslateError(String(e?.message || e), () =>
        runTranslationSession(settings),
      );
    }
  }

  function renderTranslateQuestion() {
    const session = translateSession,
      item = session.items[translateIndex],
      total = session.items.length,
      dir = item.direction || session.direction,
      isSpoken = dir === "speak-translate" || dir === "speak-hanzi",
      isHanziAnswer = dir === "en-zh" || dir === "speak-hanzi",
      isSpeakHanzi = dir === "speak-hanzi",
      last = translateIndex === total - 1,
      blanks = translateAnswers.filter((a) => !a.trim()).length;
    const g = item.grammar;
    const dirLabel = DIRECTION_LABELS[dir] || "AI translation";
    translateProgress.textContent = `${dirLabel} · Question ${translateIndex + 1} of ${total}`;
    const instruction =
      dir === "en-zh"
        ? "Translate this sentence into Chinese (Hanzi)"
        : dir === "speak-translate"
          ? "Listen to the Chinese sentence and translate it into any language you know"
          : dir === "speak-hanzi"
            ? "Listen to the Chinese sentence and write the Chinese characters (Hanzi)"
            : "Translate this sentence into any language you know";
    const hintWords = (() => {
      const usedInSentence = (item.words || []).filter((w) =>
        item.hanzi?.includes(String(w[0] || "").replace(/\d+$/, "")),
      );
      return usedInSentence.length ? usedInSentence : (item.words || []).slice(0, 5);
    })();
    const words = hintWords
      .map(
        (w) =>
          `<span class="translate-word"><span lang="zh-Hans">${esc(w[0])}</span> ${esc(w[1])} · ${esc(w[3])}</span>`,
      )
      .join("");
    const dots = session.items
      .map(
        (_, i) =>
          `<button type="button" class="translate-dot${i === translateIndex ? " current" : ""}${translateAnswers[i].trim() ? " answered" : ""}" data-translate-go="${i}" aria-label="Question ${i + 1}${translateAnswers[i].trim() ? ", answered" : ""}">${i + 1}</button>`,
      )
      .join("");
    const promptBlock = isSpoken
      ? `<div class="translate-audio-box">
          <div class="translate-audio-controls">
            <button type="button" class="translate-audio-btn" data-translate="play">🔊 Play audio</button>
            <button type="button" class="translate-speed-btn" data-translate="speed" aria-label="Toggle playback speed">${playbackRateLabel(translatePlaybackRate)}</button>
          </div>
          <p id="translate-audio-status" class="quiz-meta" role="status"></p>
        </div>`
      : `<div class="quiz-prompt translate-prompt" lang="${dir === "en-zh" ? "en" : "zh-Hans"}">${esc(dir === "en-zh" ? item.english : item.hanzi)}</div>`;
    const hintsHtml = isSpoken
      ? `<div class="quiz-hints">
          ${dir === "speak-translate" ? `<button type="button" data-translate-hint="hanzi">Show Hanzi</button>` : ""}
          ${item.pinyin ? `<button type="button" data-translate-hint="pinyin">Show pinyin</button>` : ""}
          <button type="button" data-translate-hint="grammar">Show grammar</button>
          ${isSpeakHanzi && item.english ? `<button type="button" data-translate-hint="english">Show translation</button>` : ""}
        </div>
        ${dir === "speak-translate" ? `<p id="translate-hint-hanzi" class="quiz-meta" lang="zh-Hans" hidden>${esc(item.hanzi)}</p>` : ""}
        ${item.pinyin ? `<p id="translate-hint-pinyin" class="quiz-meta" hidden>${esc(item.pinyin)}</p>` : ""}
        <p id="translate-hint-grammar" class="quiz-meta" hidden><span lang="zh-Hans">${esc(g.structure)}</span>${g.meaning ? ` — ${esc(g.meaning)}` : ""} (HSK ${esc(g.level)})</p>
        ${isSpeakHanzi && item.english ? `<p id="translate-hint-english" class="quiz-meta" hidden>${esc(item.english)}</p>` : ""}`
      : `<div class="quiz-hints">
          ${dir === "zh-any" && item.pinyin ? `<button type="button" data-translate-hint="pinyin">Show pinyin</button>` : ""}
          <button type="button" data-translate-hint="grammar">Show grammar</button>
          ${dir === "en-zh" ? `<button type="button" data-translate-hint="words">Show suggested words</button>` : ""}
        </div>
        ${dir === "zh-any" && item.pinyin ? `<p id="translate-hint-pinyin" class="quiz-meta" hidden>${esc(item.pinyin)}</p>` : ""}
        <p id="translate-hint-grammar" class="quiz-meta" hidden><span lang="zh-Hans">${esc(g.structure)}</span>${g.meaning ? ` — ${esc(g.meaning)}` : ""} (HSK ${esc(g.level)})</p>
        ${dir === "en-zh" ? `<p id="translate-hint-words" class="translate-words" hidden>${words}</p>` : ""}`;
    translateBody.innerHTML = `
      <p class="quiz-prompt-label">${esc(instruction)}</p>
      ${promptBlock}
      ${hintsHtml}
      <label class="translate-answer-label" for="translate-answer">${isSpeakHanzi ? "Your Chinese (Hanzi)" : "Your translation"}</label>
      <textarea id="translate-answer" class="translate-answer" rows="3" ${isHanziAnswer ? 'lang="zh-Hans" data-pinyin-picker="1" autocapitalize="none" autocorrect="off" spellcheck="false"' : ""} placeholder="${isSpeakHanzi ? "听一听，用中文写 (or toneless pinyin)…" : isHanziAnswer ? "用中文写 (or toneless pinyin)…" : "Type your translation in any language…"}">${esc(translateAnswers[translateIndex])}</textarea>
      <div class="translate-dots" role="navigation" aria-label="Questions">${dots}</div>
      <div class="translate-nav">
        <button type="button" data-translate="prev" ${translateIndex === 0 ? "disabled" : ""}>← Previous</button>
        ${last ? "" : `<button type="button" data-translate="next">Next →</button>`}
        <button type="button" class="${last ? "translate-primary" : "translate-secondary"}" data-translate="check">Check answers${blanks ? ` (${blanks} blank)` : ""}</button>
      </div>
      <p class="quiz-meta">${isSpeakHanzi ? "Answers are checked directly against the Chinese sentence when you finish." : "Answers are marked together by AI when you finish."} Ctrl+Enter goes to the next question.</p>`;
    translateEnteredAt = Date.now();
    translateBody.querySelector("#translate-answer")?.focus();
    if (isSpoken) playTranslateAudio(translateIndex);
  }

  function goToTranslateQuestion(index) {
    if (!translateSession) return;
    stopTranslateAudio();
    flushTranslateTime();
    translateIndex = Math.max(0, Math.min(translateSession.items.length - 1, index));
    renderTranslateQuestion();
  }

  async function checkTranslationAnswers() {
    if (!translateSession) return;
    stopTranslateAudio();
    flushTranslateTime();
    const run = ++translateRun;
    const needsAI = translateSession.items.some(
      (it, i) =>
        (it.direction || translateSession.direction) !== "speak-hanzi" &&
        translateAnswers[i].trim(),
    );
    if (needsAI) {
      renderTranslateLoading("Checking your answers with AI…");
    }
    try {
      const graded = await translationModule.gradeTranslationSession({
        session: translateSession,
        answers: translateAnswers,
      });
      if (run !== translateRun) return;
      const session = translateSession;
      session.lastResults = graded.results;
      const updates = translationModule.buildSessionProgressUpdates({
        session,
        answers: translateAnswers,
        results: graded.results,
        words: data,
        timesSeconds: translateTimes.map((ms) => ms / 1000),
        hintsUsed: translateHintsUsed,
      });
      renderTranslateResults(graded, updates);
      if (!session.progressRecorded) {
        session.progressRecorded = true;
        const activeGrammarStore = grammarStore
          ? grammarStore
          : await import("./grammar-quiz.mjs")
              .then((m) => {
                grammarStore = m.createGrammarProgressStore(window.indexedDB);
                return grammarStore;
              })
              .catch(() => null);
        translationModule
          .recordSessionProgress({
            updates,
            progressStore,
            flashcardStore,
            grammarStore: activeGrammarStore,
          })
          .then(({ byQuestion, grammarByQuestion, totalWords, totalGrammar }) => {
            grammarByQuestion?.forEach((saved) => {
              if (saved) grammarProgressMap.set(saved.key, saved);
            });
            if (translateSession === session) {
              const statusEl = translateBody.querySelector(
                "#translate-progress-status",
              );
              if (statusEl) {
                const parts = [];
                if (totalWords) {
                  parts.push(`${totalWords} ${totalWords === 1 ? "word" : "words"}`);
                }
                if (totalGrammar) {
                  parts.push(
                    `${totalGrammar} ${totalGrammar === 1 ? "grammar pattern" : "grammar patterns"}`,
                  );
                }
                statusEl.textContent = parts.length
                  ? `Progress saved for ${parts.join(" and ")}.`
                  : "No matching HSK vocabulary or grammar to record for this session.";
              }
              byQuestion.forEach((saved, i) => {
                if (!saved.length) return;
                const el = translateBody.querySelector(
                  `[data-translate-word-progress="${i}"]`,
                );
                if (el) {
                  const qScore = saved[0].qScore;
                  el.innerHTML = `<strong>Word progress (q=${esc(qScore)}/5):</strong> ${saved
                    .map(
                      ({ quiz }) =>
                        `<span lang="zh-Hans">${esc(quiz.word)}</span> (${quiz.correct}✓ ${quiz.incorrect}✗)`,
                    )
                    .join(" · ")}`;
                }
              });
              grammarByQuestion?.forEach((saved, i) => {
                if (!saved) return;
                const el = translateBody.querySelector(
                  `[data-translate-grammar-progress="${i}"]`,
                );
                if (el) {
                  el.innerHTML = `<strong>Grammar progress:</strong> <span lang="zh-Hans">${esc(saved.structure)}</span> (${saved.correct}✓ ${saved.incorrect}✗)`;
                }
              });
            }
            quizDbNote.textContent =
              "Progress is saved on this device. Check Cloud sync for upload status.";
          })
          .catch(() => {
            if (translateSession === session) {
              const statusEl = translateBody.querySelector(
                "#translate-progress-status",
              );
              if (statusEl) {
                statusEl.textContent =
                  "Could not save progress for this session.";
              }
            }
            quizDbNote.textContent =
              "Progress could not be saved in this browser.";
          });
      }
    } catch (e) {
      if (run !== translateRun) return;
      renderTranslateError(translationModule.describeAIError(e), checkTranslationAnswers, {
        canGoBack: true,
      });
    }
  }

  function renderTranslateResults({ results, summary }, updates = []) {
    const session = translateSession;
    translateProgress.textContent = "Session complete";
    const verdictLabel = { correct: "Correct", partial: "Partly correct", incorrect: "Incorrect", ungraded: "Not marked" };
    const cards = session.items
      .map((item, i) => {
        const dir = item.direction || session.direction,
          isEnZh = dir === "en-zh",
          isSpoken = dir === "speak-translate" || dir === "speak-hanzi",
          isHanziAnswer = dir === "en-zh" || dir === "speak-hanzi",
          r = results[i],
          answer = translateAnswers[i].trim(),
          g = item.grammar,
          u = updates[i];
        const reference = !isEnZh
          ? `${item.pinyin ? `<span lang="zh-Latn">${esc(item.pinyin)}</span> · ` : ""}${esc(item.english)}`
          : `<span lang="zh-Hans">${esc(item.hanzi)}</span>${item.pinyin ? ` · <span lang="zh-Latn">${esc(item.pinyin)}</span>` : ""}`;
        const replayBtn = item.hanzi
          ? `<button type="button" class="translate-replay-btn" data-translate-replay="${i}">🔊 ${isSpoken ? "Replay" : "Play"}</button>`
          : "";
        const modeLabel = DIRECTION_LABELS[dir] || "";
        const wordLine = u?.entries?.length
          ? `<p class="quiz-meta" data-translate-word-progress="${i}"><strong>Word progress (q=${esc(u.scored.qScore)}/5):</strong> ${u.entries.map((e) => `<span lang="zh-Hans">${esc(e[0])}</span>`).join(" · ")}</p>`
          : "";
        const grammarLine = u?.scored && g
          ? `<p class="quiz-meta" data-translate-grammar-progress="${i}"><strong>Grammar progress:</strong> <span lang="zh-Hans">${esc(g.structure)}</span></p>`
          : "";
        return `<article class="translate-result verdict-${esc(r.verdict)}">
          <header><span class="translate-result-num">${i + 1}.${modeLabel ? ` <span class="quiz-meta">${esc(modeLabel)}</span>` : ""}</span><span class="translate-result-actions">${replayBtn}<span class="translate-result-badge">${r.score ?? "–"}/100 · ${esc(verdictLabel[r.verdict] || r.verdict)}</span></span></header>
          <p class="translate-result-source" lang="${isEnZh ? "en" : "zh-Hans"}">${esc(isEnZh ? item.english : item.hanzi)}</p>
          <p><strong>Your answer:</strong> ${answer ? `<span ${isHanziAnswer ? 'lang="zh-Hans"' : ""}>${esc(answer)}</span>` : "<em>(blank)</em>"}${r.detectedLanguage && !isHanziAnswer ? ` <span class="quiz-meta">(${esc(r.detectedLanguage)})</span>` : ""}</p>
          ${r.feedback ? `<p class="translate-result-feedback">${esc(r.feedback)}</p>` : ""}
          ${r.correction ? `<p><strong>${dir === "speak-hanzi" ? "Expected" : r.verdict === "correct" ? "Also good" : "Suggested"}:</strong> <span ${isHanziAnswer ? 'lang="zh-Hans"' : ""}>${esc(r.correction)}</span>${r.correctionPinyin ? ` <span class="quiz-meta" lang="zh-Latn">${esc(r.correctionPinyin)}</span>` : ""}</p>` : ""}
          <p class="quiz-meta"><strong>Reference:</strong> ${reference}</p>
          <p class="quiz-meta"><strong>Grammar:</strong> <span lang="zh-Hans">${esc(g.structure)}</span>${g.meaning ? ` — ${esc(g.meaning)}` : ""} (HSK ${esc(g.level)})${item.grammarNote ? `. ${esc(item.grammarNote)}` : ""}</p>
          ${grammarLine}
          ${wordLine}
          ${u?.entries?.length ? `<div class="review-connections" data-translate-connections="${i}" hidden></div>` : ""}
        </article>`;
      })
      .join("");
    const avg = summary.average === null ? "–" : summary.average;
    translateBody.innerHTML = `
      <div class="translate-summary">
        <div class="translate-summary-score">${avg}<span>/100</span></div>
        <p>${summary.correct} of ${summary.count} correct${summary.graded < summary.count ? ` · ${summary.count - summary.graded} not marked` : ""}</p>
        <p id="translate-progress-status" class="quiz-meta" role="status">Saving progress…</p>
      </div>
      <div class="translate-results">${cards}</div>
      <div class="translate-nav">
        <button type="button" data-translate="settings">Change settings</button>
        <button type="button" data-translate="retest">🔀 Retest (reshuffled)</button>
        <button type="button" class="translate-primary" data-translate="again">New session</button>
      </div>`;
    if (updates.some((u) => u?.entries?.length)) {
      ensureQuizExplorerIndex()
        .then((explorerIndex) => {
          if (translateSession !== session) return;
          updates.forEach((u, idx) => {
            if (!u?.entries?.length) return;
            const connEl = translateBody.querySelector?.(
              `[data-translate-connections="${idx}"]`,
            );
            if (!connEl) return;
            renderWordConnectionsReview(connEl, {
              data,
              explorerIndex,
              primaryEntries: u.entries,
              defaultOpen: false,
              onExploreWord,
            });
          });
        })
        .catch(() => {});
    }
    translateBody.querySelector("[data-translate='again']")?.focus();
  }

  function retestTranslationSession() {
    if (!translateSession || !translationModule) return;
    stopTranslateAudio();
    translateSession = translationModule.reshuffleTranslationSession(
      translateSession,
      { results: translateSession.lastResults },
    );
    translateAnswers = translateSession.items.map(() => "");
    translateTimes = translateSession.items.map(() => 0);
    translateHintsUsed = translateSession.items.map(() => false);
    translateEnteredAt = 0;
    translateIndex = 0;
    renderTranslateQuestion();
  }

  translateBody?.addEventListener("input", (e) => {
    if (e.target?.id === "translate-answer" && translateSession) {
      translateAnswers[translateIndex] = e.target.value;
      const answered = !!e.target.value.trim();
      translateBody
        .querySelector(`[data-translate-go="${translateIndex}"]`)
        ?.classList.toggle("answered", answered);
      const check = translateBody.querySelector("[data-translate='check']");
      const blanks = translateAnswers.filter((a) => !a.trim()).length;
      if (check) check.textContent = `Check answers${blanks ? ` (${blanks} blank)` : ""}`;
    }
  });
  translateBody?.addEventListener("keydown", (e) => {
    if (e.target?.id === "translate-answer" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      if (translateIndex < translateSession.items.length - 1)
        goToTranslateQuestion(translateIndex + 1);
      else checkTranslationAnswers();
    }
  });
  translateBody?.addEventListener("click", (e) => {
    const hint = e.target.closest?.("[data-translate-hint]");
    if (hint) {
      const el = translateBody.querySelector("#translate-hint-" + hint.dataset.translateHint);
      if (el) {
        el.hidden = !el.hidden;
        if (!el.hidden && translateHintsUsed[translateIndex] != null) {
          translateHintsUsed[translateIndex] = true;
        }
        hint.textContent = hint.textContent.replace(/^(Show|Hide)/, el.hidden ? "Show" : "Hide");
      }
      return;
    }
    const replay = e.target.closest?.("[data-translate-replay]");
    if (replay) return playTranslateAudio(+replay.dataset.translateReplay);
    const go = e.target.closest?.("[data-translate-go]");
    if (go) return goToTranslateQuestion(+go.dataset.translateGo);
    const action = e.target.closest?.("[data-translate]")?.dataset.translate;
    if (action === "play") playTranslateAudio(translateIndex);
    else if (action === "speed") {
      const idx = PLAYBACK_RATES.indexOf(translatePlaybackRate);
      translatePlaybackRate = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
      if (translateAudio) translateAudio.playbackRate = translatePlaybackRate;
      const btn = translateBody.querySelector("[data-translate='speed']");
      if (btn) btn.textContent = playbackRateLabel(translatePlaybackRate);
    } else if (action === "prev") goToTranslateQuestion(translateIndex - 1);
    else if (action === "next") goToTranslateQuestion(translateIndex + 1);
    else if (action === "check") checkTranslationAnswers();
    else if (action === "back") renderTranslateQuestion();
    else if (action === "retry") translateRetry?.();
    else if (action === "retest") retestTranslationSession();
    else if (action === "again" && lastTranslateSettings) runTranslationSession(lastTranslateSettings);
    else if (action === "settings") showQuizSetup();
  });
  document
    .querySelector("#translate-settings")
    ?.addEventListener("click", showQuizSetup);

  // ---------- New HSK Reading & Listening Comprehension Quiz ----------
  const compSpeech = createSpeechPlayer();
  let compModule = null,
    compSession = null,
    compPassageIndex = 0,
    compRun = 0,
    compPlaybackRate = 1,
    compAnswers = [],
    compPassageHints = [],
    compPassageStartTime = 0,
    compPassageRecorded = [],
    compTotalCorrect = 0,
    compTotalAnswered = 0,
    lastCompSettings = null;

  function setCompNotice(text) {
    if (!compNotice) return;
    compNotice.textContent = text || "";
    compNotice.hidden = !text;
  }

  function readComprehensionSettings() {
    const section =
      document.querySelector('input[name="comp-section"]:checked')?.value ===
      "listening"
        ? "listening"
        : "reading";
    const hskLevel =
      document.querySelector('input[name="comp-level"]:checked')?.value ||
      "HSK 2";
    const rawFormat =
      document.querySelector('input[name="comp-format"]:checked')?.value ||
      "mixed";
    const passageFormat =
      rawFormat === "dialogue" || rawFormat === "narrative"
        ? rawFormat
        : "mixed";
    const passageCount = Math.max(
      1,
      Math.min(
        5,
        parseInt(document.querySelector("#comp-passage-count")?.value, 10) || 2,
      ),
    );
    return { section, hskLevel, passageCount, passageFormat };
  }

  function updateCompProgressHeader() {
    if (!compProgress || !compSession) return;
    const totalQuestions = compSession.passages.reduce(
      (sum, p) => sum + p.questions.length,
      0,
    );
    const secLabel =
      compSession.section === "listening" ? "🎧 Listening" : "📖 Reading";
    compProgress.textContent = `${secLabel} · ${compSession.level} · Passage ${compPassageIndex + 1}/${compSession.passages.length} · Score: ${compTotalCorrect}/${totalQuestions}`;
  }

  function clearSpeakingRowHighlights() {
    compBody
      ?.querySelectorAll?.(".comp-turn-row.speaking, .comp-q-card.speaking")
      .forEach((el) => el.classList.remove("speaking"));
  }

  function playCurrentCompPassage() {
    if (!compSession || !compModule) return;
    const passageObj = compSession.passages[compPassageIndex];
    if (!passageObj) return;
    const statusEl = compBody?.querySelector?.("#comp-audio-status");
    const isListening = compSession.section === "listening";
    clearSpeakingRowHighlights();

    const sequence = compModule.buildListeningAudioSequence(passageObj, {
      includeQuestions: isListening,
    });
    if (sequence.length > 0) {
      compSpeech.playDialogue(sequence, statusEl, {
        playbackRate: compPlaybackRate,
        onTurnStart: (_, seg) => {
          clearSpeakingRowHighlights();
          if (seg?.kind === "dialogue-turn") {
            compBody
              ?.querySelector?.(`[data-comp-turn-row="${seg.turnIndex}"]`)
              ?.classList.add("speaking");
          } else if (seg?.kind === "question") {
            compBody
              ?.querySelector?.(`[data-comp-q="${seg.questionIndex}"]`)
              ?.classList.add("speaking");
          }
        },
        onTurnEnd: () => {
          clearSpeakingRowHighlights();
        },
        onFinish: () => {
          clearSpeakingRowHighlights();
        },
      });
    } else {
      compSpeech.playSpeech(passageObj.passage, statusEl, {
        playbackRate: compPlaybackRate,
      });
    }
  }

  function playSingleCompQuestion(qIdx) {
    if (!compSession || !compModule) return;
    const passageObj = compSession.passages[compPassageIndex];
    const q = passageObj?.questions?.[qIdx];
    if (!q) return;
    const spoken = compModule.formatSpokenQuestionText(
      q.question,
      qIdx,
      passageObj.questions.length,
    );
    if (!spoken) return;
    const statusEl = compBody?.querySelector?.("#comp-audio-status");
    clearSpeakingRowHighlights();
    compBody
      ?.querySelector?.(`[data-comp-q="${qIdx}"]`)
      ?.classList.add("speaking");
    compSpeech.playDialogue(
      [
        {
          kind: "question",
          questionIndex: qIdx,
          speaker: "问",
          gender: null,
          text: spoken,
          statusLabel: `Question ${qIdx + 1} playing…`,
        },
      ],
      statusEl,
      {
        playbackRate: compPlaybackRate,
        pauseMs: 0,
        onFinish: () => clearSpeakingRowHighlights(),
      },
    );
  }

  function playSingleCompTurn(turnIdx) {
    if (!compSession) return;
    const passageObj = compSession.passages[compPassageIndex];
    const turn = passageObj?.dialogueTurns?.[turnIdx];
    if (!turn) return;
    const statusEl = compBody?.querySelector?.("#comp-audio-status");
    clearSpeakingRowHighlights();
    compBody
      ?.querySelector?.(`[data-comp-turn-row="${turnIdx}"]`)
      ?.classList.add("speaking");
    compSpeech.playSpeech(turn.text, statusEl, {
      playbackRate: compPlaybackRate,
      gender: turn.gender,
    });
  }

  function renderCompPassage({ autoPlay = false } = {}) {
    if (!compSession || !compBody) return;
    compSpeech.stopSpeech();
    const pIdx = compPassageIndex;
    const passageObj = compSession.passages[pIdx];
    if (!passageObj) return;

    updateCompProgressHeader();
    compPassageStartTime = Date.now();

    const isListening = compSession.section === "listening";
    const isDialogue =
      passageObj.format === "dialogue" && passageObj.dialogueTurns?.length > 0;
    const answersForPassage = compAnswers[pIdx] || [];
    const allAnswered = passageObj.questions.every(
      (_, qi) => typeof answersForPassage[qi] === "number",
    );
    const showTranscript = !isListening || allAnswered;

    const audioBtnLabel = isListening
      ? isDialogue
        ? "🔊 Play dialogue & questions"
        : "🔊 Play passage & questions"
      : isDialogue
        ? "🔊 Play dialogue (男 & 女)"
        : "🔊 Play passage";

    const transcriptInner = isDialogue
      ? `<div class="comp-dialogue-list">${passageObj.dialogueTurns
          .map((turn, tIdx) => {
            const speakerClass = turn.gender === "male" ? "male" : "female";
            return `<div class="comp-turn-row" data-comp-turn-row="${tIdx}">
              <span class="comp-speaker-badge ${speakerClass}" lang="zh-Hans">${esc(turn.speaker)}</span>
              <div class="comp-turn-content">
                <span class="comp-turn-hanzi" lang="zh-Hans">${esc(turn.text)}</span>
                ${turn.pinyin ? `<span class="comp-turn-sub" data-comp-pinyin lang="zh-Latn" hidden>${esc(turn.pinyin)}</span>` : ""}
                ${turn.english ? `<span class="comp-turn-sub" data-comp-english hidden>${esc(turn.english)}</span>` : ""}
              </div>
              <button type="button" class="comp-turn-play" data-comp-turn="${tIdx}" aria-label="Play ${esc(turn.speaker)} line">🔊</button>
            </div>`;
          })
          .join("")}</div>`
      : `<div>
          <p class="comp-narrative-text" lang="zh-Hans">${esc(passageObj.passage)}</p>
          ${passageObj.passagePinyin ? `<p class="comp-turn-sub" data-comp-pinyin lang="zh-Latn" hidden>${esc(passageObj.passagePinyin)}</p>` : ""}
          ${passageObj.passageEnglish ? `<p class="comp-turn-sub" data-comp-english hidden>${esc(passageObj.passageEnglish)}</p>` : ""}
        </div>`;

    const questionsHtml = passageObj.questions
      .map((q, qi) => {
        const chosen = answersForPassage[qi];
        const isAnswered = typeof chosen === "number";
        const isCorrect = isAnswered && chosen === q.correctIndex;
        const trapText =
          isAnswered && !isCorrect && q.distractorRationale?.[chosen]
            ? q.distractorRationale[chosen]
            : "";
        const typeTag = q.comprehensionTypes?.length
          ? ` · ${q.comprehensionTypes.join(", ")}`
          : "";

        const showQuestionText = !isListening || isAnswered;
        return `<div class="comp-q-card" data-comp-q="${qi}">
          <div class="comp-q-head">
            <div class="comp-q-bar">
              ${
                isListening
                  ? `<button type="button" class="comp-q-audio-btn" data-comp-play-q="${qi}">🔊 Play question ${qi + 1}</button>
                     ${!isAnswered ? `<button type="button" class="comp-q-text-toggle" data-comp-toggle-q="${qi}">Show question text</button>` : ""}`
                  : `<p class="comp-q-title" data-comp-q-text="${qi}" lang="zh-Hans">${qi + 1}. ${esc(q.question)}</p>
                     <button type="button" class="comp-turn-play" data-comp-play-q="${qi}" aria-label="Play question ${qi + 1}">🔊</button>`
              }
            </div>
            ${
              isListening
                ? `<p class="comp-q-title" data-comp-q-text="${qi}" lang="zh-Hans" ${showQuestionText ? "" : "hidden"}>${qi + 1}. ${esc(q.question)}</p>`
                : ""
            }
            ${q.questionPinyin ? `<span class="comp-turn-sub" data-comp-q-sub="${qi}" lang="zh-Latn" ${isAnswered ? "" : "hidden"}>${esc(q.questionPinyin)}</span>` : ""}
            ${q.questionEnglish ? `<span class="comp-turn-sub" data-comp-q-sub="${qi}" ${isAnswered ? "" : "hidden"}>${esc(q.questionEnglish)}</span>` : ""}
          </div>
          <div class="quiz-options">${q.options
            .map((optText, oi) => {
              const letter = String.fromCharCode(65 + oi);
              const py = q.optionsPinyin?.[oi] || "";
              const en = q.optionsEnglish?.[oi] || "";
              const detail = [
                py ? `<span class="quiz-option-pinyin" lang="zh-Latn">${esc(py)}</span>` : "",
                en ? `<span class="quiz-option-meaning">${esc(en)}</span>` : "",
              ]
                .filter(Boolean)
                .join(" · ");
              const stateCls = isAnswered
                ? oi === q.correctIndex
                  ? " correct revealed"
                  : oi === chosen
                    ? " wrong revealed"
                    : " revealed"
                : "";
              return `<button type="button" class="quiz-option${stateCls}" data-comp-opt="${oi}" data-comp-q-idx="${qi}" ${isAnswered ? "disabled" : ""}>
                <span class="quiz-option-text" lang="zh-Hans">${letter}. ${esc(optText)}</span>
                ${detail ? `<span class="quiz-option-detail" ${isAnswered ? "" : "hidden"}>${detail}</span>` : ""}
              </button>`;
            })
            .join("")}</div>
          <div class="comp-explain${isAnswered && !isCorrect ? " wrong" : ""}" data-comp-explain="${qi}" ${isAnswered ? "" : "hidden"}>
            ${
              isAnswered
                ? `<p><strong>${isCorrect ? "✓ Correct!" : `✗ Not quite (Answer: ${String.fromCharCode(65 + q.correctIndex)})`}${esc(typeTag)}</strong></p>
                   ${trapText ? `<p class="comp-trap-note"><strong>Why ${String.fromCharCode(65 + chosen)} is a trap:</strong> ${esc(trapText)}</p>` : ""}
                   ${q.solution ? `<p><strong>Explanation:</strong> ${esc(q.solution)}</p>` : ""}`
                : ""
            }
          </div>
        </div>`;
      })
      .join("");

    const isLastPassage = pIdx === compSession.passages.length - 1;

    compBody.innerHTML = `
      <div class="comp-passage-card">
        <div class="comp-meta-bar">
          <span class="comp-badge">${isListening ? "🎧 Listening" : "📖 Reading"}</span>
          <span class="comp-badge">${esc(compSession.level)}</span>
          <span class="comp-badge">${isDialogue ? "💬 Dialogue (男 / 女)" : "📄 Narrative"}</span>
          ${passageObj.theme ? `<span class="comp-badge comp-badge-topic">Topic: ${esc(passageObj.theme)}</span>` : ""}
        </div>
        ${passageObj.title && !isListening ? `<h3 class="comp-passage-title" lang="zh-Hans">${esc(passageObj.title)}</h3>` : ""}
        <div class="comp-audio-bar">
          <button type="button" class="comp-audio-btn" data-comp-action="play">${audioBtnLabel}</button>
          <button type="button" class="comp-audio-secondary" data-comp-action="stop">⏹ Stop</button>
          <button type="button" class="comp-audio-secondary" data-comp-action="speed">${playbackRateLabel(compPlaybackRate)}</button>
          <span id="comp-audio-status" class="comp-audio-status" role="status" aria-live="polite"></span>
        </div>
        <div class="quiz-hints">
          ${isListening && !allAnswered ? `<button type="button" data-comp-toggle="transcript">Show transcript</button>` : ""}
          <button type="button" data-comp-toggle="pinyin">Show pinyin</button>
          <button type="button" data-comp-toggle="english">Show translation</button>
        </div>
        <div id="comp-transcript" class="comp-transcript" ${showTranscript ? "" : "hidden"}>
          ${transcriptInner}
        </div>
      </div>
      <div class="comp-questions-list">${questionsHtml}</div>
      <p id="comp-word-progress" class="quiz-meta" aria-live="polite"></p>
      <div id="comp-word-connections" class="review-connections" hidden></div>
      <div class="comp-nav-bar">
        <div>
          ${pIdx > 0 ? `<button type="button" class="comp-audio-secondary" data-comp-action="prev">← Previous passage</button>` : ""}
        </div>
        <div>
          ${
            !isLastPassage
              ? `<button type="button" class="comp-audio-btn" data-comp-action="next" ${allAnswered ? "" : "hidden"}>Next passage →</button>`
              : `<button type="button" class="comp-audio-btn" data-comp-action="new-session" ${allAnswered ? "" : "hidden"}>New random session ↻</button>`
          }
        </div>
      </div>`;

    if (allAnswered) {
      showCompPassageConnections(passageObj);
    } else if (autoPlay && isListening) {
      playCurrentCompPassage();
    }
  }

  async function showCompPassageConnections(passageObj) {
    if (!compModule || !compBody) return;
    const connEl = compBody.querySelector("#comp-word-connections");
    if (!connEl) return;
    const practiced = compModule.extractPassagePracticedWords({
      passageObj,
      words: data,
      hskLevel: compSession?.level || "HSK 2",
      maxWords: 6,
    });
    if (!practiced.length) return;
    const explorerIndex = await ensureQuizExplorerIndex();
    if (!compSession || compSession.passages[compPassageIndex] !== passageObj) {
      return;
    }
    renderWordConnectionsReview(connEl, {
      data,
      explorerIndex,
      primaryEntries: practiced,
      defaultOpen: false,
      onExploreWord,
    });
  }

  function recordCompPassageProgressIfComplete(pIdx) {
    if (!compSession || !compModule || compPassageRecorded[pIdx]) return;
    const passageObj = compSession.passages[pIdx];
    const ans = compAnswers[pIdx] || [];
    if (
      !passageObj ||
      !passageObj.questions.every((_, qi) => typeof ans[qi] === "number")
    ) {
      return;
    }
    compPassageRecorded[pIdx] = true;

    // Reveal transcript automatically once all questions for a listening passage are answered
    const transcriptEl = compBody?.querySelector?.("#comp-transcript");
    if (transcriptEl) transcriptEl.hidden = false;
    const transcriptBtn = compBody?.querySelector?.(
      '[data-comp-toggle="transcript"]',
    );
    if (transcriptBtn) transcriptBtn.hidden = true;
    compBody
      ?.querySelectorAll?.('[data-comp-action="next"], [data-comp-action="new-session"]')
      .forEach((btn) => {
        btn.hidden = false;
      });

    showCompPassageConnections(passageObj);

    const practiced = compModule.extractPassagePracticedWords({
      passageObj,
      words: data,
      hskLevel: compSession.level,
      maxWords: 6,
    });
    if (!practiced.length) return;

    const correctCount = passageObj.questions.filter(
      (q, qi) => ans[qi] === q.correctIndex,
    ).length;
    const allRight = correctCount === passageObj.questions.length;
    const elapsedSec = Math.max(
      1,
      (Date.now() - compPassageStartTime) / 1000 / passageObj.questions.length,
    );
    const qScore = quizToQ({
      correct: allRight,
      nearMiss: !allRight && correctCount > 0,
      time: elapsedSec,
      usedHint: Boolean(compPassageHints[pIdx]),
      type: "multipleChoice",
    });

    const progEl = compBody?.querySelector?.("#comp-word-progress");
    if (progEl) progEl.textContent = "Saving word progress…";
    const modeTag =
      compSession.section === "listening"
        ? "comprehension-listening"
        : "comprehension-reading";

    Promise.all([
      ...practiced.map((entry) =>
        progressStore.record(entry, modeTag, allRight, {
          qScore,
          time: elapsedSec,
          usedHint: Boolean(compPassageHints[pIdx]),
        }),
      ),
      ...practiced.map((entry) =>
        flashcardStore.record(entry, qScore, { isQuiz: true }),
      ),
    ])
      .then((saved) => {
        const quizEntries = updateCachedWordProgress(saved, practiced.length);
        if (
          compSession &&
          compSession.passages[compPassageIndex] === passageObj &&
          progEl
        ) {
          progEl.textContent =
            "Practiced words: " +
            quizEntries
              .map((v) => `${v.word} (${v.correct}✓ ${v.incorrect}✗)`)
              .join(" · ");
        }
        quizDbNote.textContent =
          "Progress is saved on this device. Check Cloud sync for upload status.";
      })
      .catch(() => {
        if (progEl) progEl.textContent = "Could not save progress.";
      });
  }

  async function runComprehensionSession(settings) {
    compSpeech.stopSpeech();
    const run = ++compRun;
    quizSetup.hidden = true;
    quizTest.hidden = true;
    if (quizGrammar) quizGrammar.hidden = true;
    if (quizTranslate) quizTranslate.hidden = true;
    if (quizComprehension) quizComprehension.hidden = false;
    setCompNotice("");
    compSession = null;
    if (compProgress) {
      compProgress.textContent = `${settings.section === "listening" ? "🎧 Listening" : "📖 Reading"} · ${settings.hskLevel}`;
    }
    if (compBody) {
      compBody.innerHTML = `<div class="translate-loading"><div class="translate-spinner" aria-hidden="true"></div><p>Generating ${esc(settings.passageCount)} ${esc(settings.hskLevel)} ${esc(settings.section)} ${settings.passageCount === 1 ? "passage" : "passages"} with random HSK topics…</p></div>`;
    }

    try {
      compModule ||= await import("./comprehension-quiz.mjs");
      await refreshPriorityMaps();
      const session = await compModule.generateComprehensionSession({
        ...settings,
        words: data,
        flashcardMap,
        wordProgressMap,
      });
      if (run !== compRun) return;
      compSession = session;
      compPassageIndex = 0;
      compTotalCorrect = 0;
      compTotalAnswered = 0;
      compAnswers = session.passages.map((p) =>
        new Array(p.questions.length).fill(null),
      );
      compPassageHints = session.passages.map(() => false);
      compPassageRecorded = session.passages.map(() => false);
      setCompNotice(session.notice || "");
      renderCompPassage({ autoPlay: true });
    } catch (err) {
      if (run !== compRun) return;
      if (compBody) {
        compBody.innerHTML = `<div class="translate-error"><p class="quiz-feedback">${esc(String(err?.message || err))}</p><div class="translate-nav"><button type="button" class="translate-primary" data-comp-action="new-session">Try again</button></div></div>`;
      }
    }
  }

  function startComprehensionQuiz() {
    const settings = readComprehensionSettings();
    lastCompSettings = settings;
    runComprehensionSession(settings);
  }

  // ---------- Learn grammar (AI English → Chinese) ----------
  let grammarLearnRun = 0,
    grammarLearnModule = null,
    grammarLearnSession = null,
    grammarLearnPinnedGrammar = null,
    grammarLearnGrades = null,
    grammarLearnBusy = false,
    grammarLearnLastKey = null,
    grammarLearnLevel = 1,
    grammarLearnSpacing = new Map(),
    grammarLearnCycleState = createCycleState(),
    grammarLearnQuestionIndex = 0;

  function setGrammarLearnStatus(text, { isError = false } = {}) {
    if (!grammarLearnStatus) return;
    grammarLearnStatus.textContent = text || "";
    grammarLearnStatus.classList.toggle("error", isError);
  }

  function renderGrammarLearnSession() {
    if (!grammarLearnBody) return;
    if (!grammarLearnSession) {
      grammarLearnBody.innerHTML = "";
      return;
    }
    const { grammar, level, items } = grammarLearnSession;
    if (grammarLearnProgress) {
      grammarLearnProgress.textContent = `📝 Learn grammar · HSK ${level} · ${grammar.code}`;
    }
    const hasGrades =
      Array.isArray(grammarLearnGrades) &&
      grammarLearnGrades.length === items.length;
    const savedAnswers = [
      ...grammarLearnBody.querySelectorAll("[data-learn-input]"),
    ].map((ta) => ta.value);

    const highlightGrammarText = (structure, line, subPattern = "", meaning = "") =>
      grammarQuizMod?.highlightGrammarInExample
        ? grammarQuizMod.highlightGrammarInExample({
            structure,
            example: line,
            subPattern,
            meaning,
          })
        : esc(line);
    const itemsHtml = items
      .map((item, idx) => {
        const g = hasGrades ? grammarLearnGrades[idx] : null;
        const itemClass = g ? ` ${g.verdict}` : "";
        const val = esc(savedAnswers[idx] || "");
        const feedbackHtml = g
          ? `<div class="grammar-learn-feedback">
              <div class="grammar-learn-badge-row">
                <span class="grammar-learn-badge ${g.verdict}">${g.verdict === "correct" ? "Correct" : g.verdict === "partial" ? "Partial" : "Incorrect"} · ${g.score}/100</span>
                <span class="grammar-learn-badge ${g.usedTargetGrammar ? "grammar-ok" : "grammar-miss"}">${g.usedTargetGrammar ? "✓ Used target grammar" : "⚠ Missing/misused target grammar"}</span>
                <button type="button" class="grammar-learn-audio-btn" data-learn-play="${idx}">🔊 Play reference</button>
              </div>
              ${g.feedback ? `<p class="grammar-learn-note">${esc(g.feedback)}</p>` : ""}
              <p class="grammar-learn-ref" lang="zh-Hans"><strong>Reference:</strong> ${highlightGrammarText(grammar.structure, item.hanzi)}</p>
              ${item.pinyin ? `<p class="grammar-learn-py" lang="zh-Latn">${esc(item.pinyin)}</p>` : ""}
              ${g.correction ? `<p class="grammar-learn-ref" lang="zh-Hans"><strong>Suggested:</strong> ${esc(g.correction)}${g.correctionPinyin ? ` <span class="grammar-learn-py" lang="zh-Latn">(${esc(g.correctionPinyin)})</span>` : ""}</p>` : ""}
              ${item.grammarNote ? `<p class="grammar-learn-note"><em>${esc(item.grammarNote)}</em></p>` : ""}
            </div>`
          : "";
        return `<article class="grammar-learn-item${itemClass}">
          <p class="grammar-learn-prompt">${idx + 1}. ${esc(item.english)}</p>
          <textarea class="grammar-learn-input" data-learn-input="${idx}" data-pinyin-picker="1" lang="zh-Hans" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Write your Chinese translation (or toneless pinyin) using ${esc(grammar.structure || grammar.meaning)}…" ${grammarLearnBusy ? "disabled" : ""}>${val}</textarea>
          ${feedbackHtml}
        </article>`;
      })
      .join("");

    let summaryHtml = "";
    if (hasGrades) {
      const correctCount = grammarLearnGrades.filter(
        (g) => g.verdict === "correct",
      ).length;
      const avg = Math.round(
        grammarLearnGrades.reduce((sum, g) => sum + g.score, 0) /
          grammarLearnGrades.length,
      );
      summaryHtml = `<span class="grammar-learn-summary">Result: ${correctCount}/${items.length} correct · Avg ${avg}/100</span>`;
    }

    const exampleLines = String(grammar.example || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const pinyinLines = String(grammar.examplePinyin || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const translationLines = String(grammar.translation || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const subPatterns = Array.isArray(grammar.subPatterns) ? grammar.subPatterns : [];
    const grammarNotes = Array.isArray(grammar.grammarNotes) ? grammar.grammarNotes : [];
    const showSubBadge = new Set(subPatterns).size > 1;
    const exampleHtml = exampleLines.length
      ? `<div class="grammar-learn-example-wrap">
          <div class="grammar-learn-example-label">Implementation examples</div>
          <div class="grammar-learn-example" lang="zh-Hans">
            ${exampleLines
              .map((line, idx) => {
                const py =
                  pinyinLines.length === exampleLines.length ? pinyinLines[idx] : "";
                const en =
                  translationLines.length === exampleLines.length
                    ? translationLines[idx]
                    : translationLines[idx] || "";
                const sub = showSubBadge && subPatterns[idx] ? subPatterns[idx] : "";
                const note = grammarNotes[idx] || "";
                return `<div class="grammar-example-line"><span class="grammar-example-content">${sub ? `<span class="grammar-sub-badge">${esc(sub)}</span>` : ""}<span class="grammar-example-text">${highlightGrammarText(grammar.structure, line, subPatterns[idx] || "", grammar.meaning)}</span>${py ? `<span class="grammar-example-py" lang="zh-Latn">${esc(py)}</span>` : ""}${en ? `<span class="grammar-example-en" lang="en">${esc(en)}</span>` : ""}${note ? `<span class="grammar-example-note" lang="en">${esc(note)}</span>` : ""}</span><button type="button" class="grammar-learn-audio-btn" data-learn-play-example-line="${idx}" aria-label="Play example ${idx + 1}">🔊</button></div>`;
              })
              .join("")}
          </div>
        </div>`
      : "";

    grammarLearnBody.innerHTML = `<div class="grammar-learn-card">
        <div class="grammar-learn-card-head">
          <span class="grammar-meta">HSK ${level} · ${esc(grammar.code)} · ${esc(grammar.lesson || "Grammar")}</span>
          ${grammar.example ? `<button type="button" class="grammar-learn-audio-btn" data-learn-play-example="1">🔊 Play all examples</button>` : ""}
        </div>
        <h3 class="grammar-learn-pattern" lang="zh-Hans">${esc(grammar.structure || grammar.meaning)}</h3>
        ${grammar.patternEnglish || grammar.structureEnglish ? `<p class="grammar-learn-py">${esc(grammar.patternEnglish || grammar.structureEnglish)}</p>` : ""}
        ${grammar.meaning ? `<p class="grammar-learn-meaning">${esc(grammar.meaning)}</p>` : ""}
        ${exampleHtml}
      </div>
      <div class="grammar-learn-items">${itemsHtml}</div>
      <div class="grammar-learn-footer">
        <div>${summaryHtml}</div>
        <div class="grammar-heading-actions">
          <button type="button" class="grammar-learn-primary" data-learn-action="grade" ${grammarLearnBusy ? "disabled" : ""}>${hasGrades ? "Re-mark with AI" : "Mark with AI"}</button>
          <button type="button" class="grammar-learn-secondary" data-learn-action="next" ${grammarLearnBusy ? "disabled" : ""}>${grammarLearnPinnedGrammar ? "Practice 5 more with this pattern →" : "Next grammar →"}</button>
          ${grammarLearnPinnedGrammar ? `<button type="button" class="grammar-learn-secondary" data-learn-action="random" ${grammarLearnBusy ? "disabled" : ""}>Random pattern</button><button type="button" class="grammar-learn-secondary" data-learn-action="back-grammar">← Grammar explore</button>` : ""}
        </div>
      </div>`;
  }

  async function runGrammarLearnSession(level, { pinnedGrammar = null } = {}) {
    grammarSpeech.stopSpeech();
    const run = ++grammarLearnRun;
    const activePinned = pinnedGrammar ?? grammarLearnPinnedGrammar;
    grammarLearnPinnedGrammar = activePinned || null;
    grammarLearnLevel = Math.max(
      1,
      Math.min(6, Number(activePinned?.level || level) || 1),
    );
    grammarLearnBusy = true;
    grammarLearnGrades = null;
    grammarLearnSession = null;

    quizSetup.hidden = true;
    quizTest.hidden = true;
    if (quizGrammar) quizGrammar.hidden = true;
    if (quizTranslate) quizTranslate.hidden = true;
    if (quizComprehension) quizComprehension.hidden = true;
    if (quizGrammarLearn) quizGrammarLearn.hidden = false;
    if (grammarLearnProgress) {
      grammarLearnProgress.textContent = activePinned
        ? `📝 Learn grammar · HSK ${grammarLearnLevel} · ${activePinned.code}`
        : `📝 Learn grammar · HSK ${grammarLearnLevel}`;
    }
    const targetLabel = activePinned
      ? `“${activePinned.structure || activePinned.meaning}” (${activePinned.code})`
      : `an HSK ${grammarLearnLevel} grammar pattern`;
    setGrammarLearnStatus(
      `Generating 5 AI sentences for ${targetLabel}…`,
    );
    if (grammarLearnBody) {
      grammarLearnBody.innerHTML = `<div class="translate-loading"><div class="translate-spinner" aria-hidden="true"></div><p>Generating 5 HSK ${esc(grammarLearnLevel)} practice sentences${activePinned ? ` for ${esc(activePinned.structure || activePinned.meaning)}` : ""}…</p></div>`;
    }

    try {
      const [{ entries: gEntries, quizMod }] = await Promise.all([
        ensureGrammarQuiz(),
        grammarLearnModule
          ? Promise.resolve(grammarLearnModule)
          : import("./grammar-learn.mjs").then((m) => {
              grammarLearnModule = m;
              return m;
            }),
      ]);
      if (run !== grammarLearnRun) return;
      if (grammarStore) {
        try {
          grammarProgressMap = await grammarStore.readAll();
        } catch {
          // keep cached map
        }
      }
      const session = await grammarLearnModule.generateGrammarLearnSession({
        level: grammarLearnLevel,
        grammarEntries: gEntries,
        targetGrammar: activePinned || null,
        words: data,
        grammarProgressMap,
        excludeKey: activePinned ? null : grammarLearnLastKey,
        wordSpacing: grammarLearnSpacing,
        questionIndex: grammarLearnQuestionIndex,
        cycleState: grammarLearnCycleState,
      });
      if (run !== grammarLearnRun) return;
      grammarLearnSession = session;
      grammarLearnSession.questionIndex = grammarLearnQuestionIndex++;
      grammarLearnLastKey = quizMod.grammarKey(session.grammar);
      if (typeof session.grammar?.id === "number") {
        recordWordShownInCycle(grammarLearnCycleState, session.grammar.id);
      }
      setGrammarLearnStatus(
        `Translate all 5 sentences into Chinese using “${session.grammar.structure || session.grammar.meaning}”, then click “Mark with AI”.`,
      );
    } catch (err) {
      if (run !== grammarLearnRun) return;
      setGrammarLearnStatus(String(err?.message || err), { isError: true });
      if (grammarLearnBody) {
        grammarLearnBody.innerHTML = `<div class="translate-error"><div class="translate-nav"><button type="button" class="translate-primary" data-learn-action="next">Try again</button></div></div>`;
      }
      grammarLearnBusy = false;
      return;
    }
    grammarLearnBusy = false;
    renderGrammarLearnSession();
  }

  function startGrammarLearnQuiz() {
    grammarLearnPinnedGrammar = null;
    const level =
      Number(
        document.querySelector('input[name="grammar-learn-level"]:checked')
          ?.value,
      ) || 1;
    runGrammarLearnSession(level);
  }

  function trainGrammar(entry) {
    if (!entry) return;
    quizOverlay.hidden = false;
    document.querySelector("#quiz-open")?.setAttribute("aria-expanded", "true");
    const tab = document.querySelector('input[name="quiz-type"][value="grammar-learn"]');
    if (tab) tab.checked = true;
    const lvl = Math.max(1, Math.min(6, Number(entry.level) || 1));
    const lvlRadio = document.querySelector(
      `input[name="grammar-learn-level"][value="${lvl}"]`,
    );
    if (lvlRadio) lvlRadio.checked = true;
    grammarLearnPinnedGrammar = entry;
    runGrammarLearnSession(lvl, { pinnedGrammar: entry });
  }

  async function gradeGrammarLearnSession() {
    if (grammarLearnBusy || !grammarLearnSession || !grammarLearnModule) return;
    const answers = [
      ...(grammarLearnBody?.querySelectorAll("[data-learn-input]") || []),
    ].map((ta) => ta.value);
    const run = grammarLearnRun;
    grammarLearnBusy = true;
    setGrammarLearnStatus("Marking your 5 Chinese translations with AI…");
    renderGrammarLearnSession();
    try {
      const grades = await grammarLearnModule.gradeGrammarLearnAnswers({
        grammar: grammarLearnSession.grammar,
        level: grammarLearnSession.level,
        items: grammarLearnSession.items,
        answers,
      });
      if (run !== grammarLearnRun) return;
      grammarLearnGrades = grades;
      const correctCount = grades.filter((g) => g.verdict === "correct").length;
      const acceptableScore =
        grammarLearnModule.GRAMMAR_ACCEPTABLE_SCORE ?? 70;
      const avg = Math.round(
        grades.reduce((sum, g) => sum + g.score, 0) / Math.max(1, grades.length),
      );
      const passed = avg >= acceptableScore;
      const gId = grammarLearnSession.grammar?.id;
      const gQIdx =
        typeof grammarLearnSession.questionIndex === "number"
          ? grammarLearnSession.questionIndex
          : Math.max(0, grammarLearnQuestionIndex - 1);
      if (typeof gId === "number") {
        recordWordOutcomeInCycle(grammarLearnCycleState, gId, passed);
        scheduleWordInQueue(grammarLearnSpacing, gId, passed, gQIdx, {
          cycleState: grammarLearnCycleState,
        });
      }
      if (grammarStore) {
        try {
          const updated = await grammarStore.record(
            grammarLearnSession.grammar,
            "ai-learn",
            passed,
          );
          if (updated?.key) grammarProgressMap.set(updated.key, updated);
        } catch {
          // ignore storage write errors
        }
      }
      setGrammarLearnStatus(
        `Marked ${grades.length} sentences: ${correctCount}/${grades.length} correct (avg ${avg}/100, pass ≥ ${acceptableScore}). Grammar progress updated.`,
      );
    } catch (err) {
      if (run !== grammarLearnRun) return;
      setGrammarLearnStatus(String(err?.message || err), { isError: true });
    } finally {
      if (run === grammarLearnRun) {
        grammarLearnBusy = false;
        renderGrammarLearnSession();
      }
    }
  }

  document
    .querySelector("#grammar-learn-settings")
    ?.addEventListener("click", showQuizSetup);

  grammarLearnBody?.addEventListener("click", (e) => {
    const playRef = e.target.closest?.("[data-learn-play]");
    if (playRef && grammarLearnSession) {
      const item = grammarLearnSession.items[Number(playRef.dataset.learnPlay)];
      if (item?.hanzi) grammarSpeech.playSpeech(item.hanzi, grammarLearnStatus);
      return;
    }
    const playExLine = e.target.closest?.("[data-learn-play-example-line]");
    if (playExLine && grammarLearnSession?.grammar?.example) {
      const lines = String(grammarLearnSession.grammar.example)
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const line = lines[Number(playExLine.dataset.learnPlayExampleLine)];
      if (line) grammarSpeech.playSpeech(line, grammarLearnStatus);
      return;
    }
    if (
      e.target.closest?.("[data-learn-play-example]") &&
      grammarLearnSession?.grammar?.example
    ) {
      grammarSpeech.playSpeech(
        grammarLearnSession.grammar.example,
        grammarLearnStatus,
      );
      return;
    }
    const actionBtn = e.target.closest?.("[data-learn-action]");
    if (!actionBtn) return;
    if (actionBtn.dataset.learnAction === "grade") {
      gradeGrammarLearnSession();
    } else if (actionBtn.dataset.learnAction === "next") {
      runGrammarLearnSession(grammarLearnLevel);
    } else if (actionBtn.dataset.learnAction === "random") {
      grammarLearnPinnedGrammar = null;
      runGrammarLearnSession(grammarLearnLevel);
    } else if (actionBtn.dataset.learnAction === "back-grammar") {
      grammarLearnPinnedGrammar = null;
      window.location.hash = "#grammar";
    }
  });

  document
    .querySelector("#comprehension-settings")
    ?.addEventListener("click", showQuizSetup);

  compBody?.addEventListener("click", (e) => {
    const playQBtn = e.target.closest?.("[data-comp-play-q]");
    if (playQBtn) {
      playSingleCompQuestion(Number(playQBtn.dataset.compPlayQ));
      return;
    }
    const toggleQBtn = e.target.closest?.("[data-comp-toggle-q]");
    if (toggleQBtn && compSession) {
      const qi = Number(toggleQBtn.dataset.compToggleQ);
      const qTextEl = compBody.querySelector(`[data-comp-q-text="${qi}"]`);
      if (qTextEl) {
        qTextEl.hidden = !qTextEl.hidden;
        if (!qTextEl.hidden) compPassageHints[compPassageIndex] = true;
        toggleQBtn.textContent = qTextEl.hidden
          ? "Show question text"
          : "Hide question text";
      }
      return;
    }
    const turnBtn = e.target.closest?.("[data-comp-turn]");
    if (turnBtn) {
      playSingleCompTurn(Number(turnBtn.dataset.compTurn));
      return;
    }
    const toggleBtn = e.target.closest?.("[data-comp-toggle]");
    if (toggleBtn && compSession) {
      const kind = toggleBtn.dataset.compToggle;
      if (kind === "transcript") {
        const tr = compBody.querySelector("#comp-transcript");
        if (tr) {
          tr.hidden = !tr.hidden;
          if (!tr.hidden) compPassageHints[compPassageIndex] = true;
          toggleBtn.textContent = tr.hidden
            ? "Show transcript"
            : "Hide transcript";
        }
      } else if (kind === "pinyin" || kind === "english") {
        const tr = compBody.querySelector("#comp-transcript");
        if (tr && tr.hidden) {
          tr.hidden = false;
          compPassageHints[compPassageIndex] = true;
          const trBtn = compBody.querySelector('[data-comp-toggle="transcript"]');
          if (trBtn) trBtn.textContent = "Hide transcript";
        }
        const attr =
          kind === "pinyin" ? "[data-comp-pinyin]" : "[data-comp-english]";
        const els = [...compBody.querySelectorAll(attr)];
        const nextHidden = els.length ? !els[0].hidden : false;
        els.forEach((el) => {
          el.hidden = nextHidden;
        });
        if (!nextHidden) compPassageHints[compPassageIndex] = true;
        toggleBtn.textContent =
          (nextHidden ? "Show " : "Hide ") +
          (kind === "pinyin" ? "pinyin" : "translation");
      }
      return;
    }
    const actionBtn = e.target.closest?.("[data-comp-action]");
    if (actionBtn) {
      const act = actionBtn.dataset.compAction;
      if (act === "play") playCurrentCompPassage();
      else if (act === "stop") {
        compSpeech.stopSpeech();
        clearSpeakingRowHighlights();
      } else if (act === "speed") {
        const idx = PLAYBACK_RATES.indexOf(compPlaybackRate);
        compPlaybackRate = PLAYBACK_RATES[(idx + 1) % PLAYBACK_RATES.length];
        actionBtn.textContent = playbackRateLabel(compPlaybackRate);
      } else if (act === "prev" && compPassageIndex > 0) {
        compPassageIndex--;
        renderCompPassage({ autoPlay: false });
      } else if (
        act === "next" &&
        compSession &&
        compPassageIndex < compSession.passages.length - 1
      ) {
        compPassageIndex++;
        renderCompPassage({ autoPlay: true });
      } else if (act === "new-session") {
        runComprehensionSession(
          lastCompSettings || readComprehensionSettings(),
        );
      }
      return;
    }
    const optBtn = e.target.closest?.("[data-comp-opt]");
    if (!optBtn || optBtn.disabled || !compSession) return;
    const qi = Number(optBtn.dataset.compQIdx);
    const oi = Number(optBtn.dataset.compOpt);
    const passageObj = compSession.passages[compPassageIndex];
    const q = passageObj?.questions?.[qi];
    if (!q || typeof compAnswers[compPassageIndex]?.[qi] === "number") return;

    compAnswers[compPassageIndex][qi] = oi;
    compTotalAnswered++;
    const isCorrect = oi === q.correctIndex;
    if (isCorrect) compTotalCorrect++;
    updateCompProgressHeader();

    const qCard = compBody.querySelector(`[data-comp-q="${qi}"]`);
    qCard?.querySelectorAll("[data-comp-opt]").forEach((btn) => {
      const bIdx = Number(btn.dataset.compOpt);
      btn.disabled = true;
      btn.classList?.add?.("revealed");
      if (bIdx === q.correctIndex) btn.classList?.add?.("correct");
      else if (bIdx === oi && !isCorrect) btn.classList?.add?.("wrong");
      const detailEl = btn.querySelector?.(".quiz-option-detail");
      if (detailEl) {
        detailEl.hidden = false;
        detailEl.removeAttribute?.("hidden");
      }
    });
    qCard?.querySelectorAll(`[data-comp-q-text="${qi}"], [data-comp-q-sub="${qi}"]`).forEach((el) => {
      el.hidden = false;
    });
    const qToggleBtn = qCard?.querySelector(`[data-comp-toggle-q="${qi}"]`);
    if (qToggleBtn) qToggleBtn.hidden = true;
    const explainEl = qCard?.querySelector(`[data-comp-explain="${qi}"]`);
    if (explainEl) {
      const trapText =
        !isCorrect && q.distractorRationale?.[oi]
          ? q.distractorRationale[oi]
          : "";
      const typeTag = q.comprehensionTypes?.length
        ? ` · ${q.comprehensionTypes.join(", ")}`
        : "";
      explainEl.hidden = false;
      if (!isCorrect) explainEl.classList?.add?.("wrong");
      explainEl.innerHTML = `<p><strong>${isCorrect ? "✓ Correct!" : `✗ Not quite (Answer: ${String.fromCharCode(65 + q.correctIndex)})`}${esc(typeTag)}</strong></p>
        ${trapText ? `<p class="comp-trap-note"><strong>Why ${String.fromCharCode(65 + oi)} is a trap:</strong> ${esc(trapText)}</p>` : ""}
        ${q.solution ? `<p><strong>Explanation:</strong> ${esc(q.solution)}</p>` : ""}`;
    }

    recordCompPassageProgressIfComplete(compPassageIndex);
  });
  document.querySelector("#translate-mode-all")?.addEventListener("click", () => {
    document
      .querySelectorAll('input[name="translate-direction"]')
      .forEach((i) => {
        i.checked = true;
      });
  });
  document
    .querySelector("#translate-mode-clear")
    ?.addEventListener("click", () => {
      document
        .querySelectorAll('input[name="translate-direction"]')
        .forEach((i) => {
          i.checked = false;
        });
    });
  document.querySelectorAll('input[name="quiz-type"]').forEach((input) => {
    input.addEventListener("change", updateQuizType);
  });
  function openQuiz() {
    quizOverlay.hidden = false;
    document.querySelector("#quiz-open").setAttribute("aria-expanded", "true");
    showQuizSetup();
    progressStore
      .open()
      .then(() => {
        quizDbNote.textContent =
          "Progress is saved on this device. Check Cloud sync for upload status.";
      })
      .catch(() => {
        quizDbNote.textContent = "Progress could not be saved in this browser.";
      });
  }
  function closeQuiz({ notify = true } = {}) {
    cleanupTranslateAudio();
    pinyinPicker.hide();
    grammarSpeech.stopSpeech();
    sentenceAISpeech.stopSpeech();
    compSpeech.stopSpeech();
    quizOverlay.hidden = true;
    document.body.classList.remove("quiz-active");
    network?.redraw();
    if (isLayoutFixed()) network?.fit();
    document.querySelector("#quiz-open").setAttribute("aria-expanded", "false");
    if (notify && onClose) onClose();
    else if (notify) document.querySelector("#quiz-open").focus();
  }
  const quizLaunch = document.querySelector("#quiz-open");
  quizLaunch.onclick = null;
  if (bindLaunch) quizLaunch.addEventListener("click", openQuiz);
  if (window.__openQuizWhenReady) {
    window.__openQuizWhenReady = false;
    openQuiz();
  }
  document.querySelector("#quiz-close").addEventListener("click", closeQuiz);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !quizOverlay.hidden) closeQuiz();
  });
  document
    .querySelector("#quiz-settings")
    .addEventListener("click", showQuizSetup);
  document.querySelectorAll(".quiz-mode-option").forEach((input) => {
    input.addEventListener("change", updateModeSelection);
  });
  document.querySelectorAll(".quiz-level").forEach((input) => {
    input.addEventListener("change", updateLevelSelection);
  });
  document.querySelector("#quiz-mode-all")?.addEventListener("click", () => {
    document.querySelectorAll(".quiz-mode-option").forEach((input) => {
      input.checked = true;
    });
    updateModeSelection();
  });
  document.querySelector("#quiz-mode-clear")?.addEventListener("click", () => {
    document.querySelectorAll(".quiz-mode-option").forEach((input) => {
      input.checked = false;
    });
    updateModeSelection();
  });
  document.querySelector("#quiz-start").addEventListener("click", async () => {
    let startButton = document.querySelector("#quiz-start");
    const quizType = getQuizType();
    if (quizType === "grammar") {
      startGrammarQuiz();
      return;
    }
    if (quizType === "translate") {
      startTranslationSession();
      return;
    }
    if (quizType === "comprehension") {
      startComprehensionQuiz();
      return;
    }
    if (quizType === "grammar-learn") {
      startGrammarLearnQuiz();
      return;
    }
    const modes = getSelectedModes();
    if (!modes.length) {
      document.querySelector("#quiz-setup-error").textContent =
        "Choose at least one quiz mode to begin.";
      return;
    }
    const levels = new Set(
      [...document.querySelectorAll(".quiz-level:checked")].map(
        (el) => el.value,
      ),
    );
    if (!levels.size) {
      document.querySelector("#quiz-setup-error").textContent =
        "Choose at least one word level to begin.";
      return;
    }
    await refreshPriorityMaps();
    if (modes.includes("pinyin") && !charShapeMap) {
      await ensureCharShapeMap();
    }
    if (
      document.querySelectorAll(".quiz-mode-option:checked").length > 0 &&
      (!wordThemeMap || !wordRadicalMap)
    ) {
      await ensureWordMetaMaps();
    }
    if (modes.includes("sentence")) {
      startButton.disabled = true;
      sentenceAIGen++;
      sentenceAIQueue = [];
      sentenceAIPrefetch = null;
      sentenceAILevels = [...levels];
      sentenceUsedBlanks = new Map();
      document.querySelector("#quiz-setup-error").textContent =
        `Generating ${SENTENCE_BATCH_SIZE} sentences with AI…`;
      try {
        await fetchSentenceAIBatch(sentenceAILevels, sentenceAIGen);
      } catch {
        // Fallback to local sentence corpus if AI + curriculum blanks failed
        try {
          await getSentenceCorpus();
        } catch {
          document.querySelector("#quiz-setup-error").textContent =
            "Could not generate sentences. Please try again.";
          startButton.disabled = false;
          return;
        }
      }
      startButton.disabled = false;
    }
    if (await quizNextQuestion()) {
      quizSetup.hidden = true;
      quizTest.hidden = false;
      (quizBody.querySelector("[data-vocab-blank='0']") ||
        quizBody.querySelector("#quiz-text-answer") ||
        quizBody.querySelector("[data-blank-idx]") ||
        quizBody.querySelector("[data-option]"))?.focus();
    }
  });
  quizNext.addEventListener("click", async () => {
    await quizNextQuestion();
  });
  quizBody.addEventListener("submit", (e) => {
    const form = e.target.closest?.("[data-vocab-text-form]");
    if (!form || !quizCurrent || !quizCurrent.isTextMode || quizCurrent.answered) return;
    e.preventDefault();
    const question = quizCurrent;
    question.answered = true;
    const submitBtn = form.querySelector(".quiz-text-submit");
    if (submitBtn) submitBtn.disabled = true;

    let isCorrect = false;
    let blankResults = null;
    if (question.mode === "sentence") {
      const inputs = [...form.querySelectorAll("[data-vocab-blank]")];
      blankResults = inputs.map((input, idx) => {
        const ok =
          normalizeHanziAnswer(input.value) ===
          normalizeHanziAnswer(question.blanks[idx]);
        input.disabled = true;
        input.classList.add(ok ? "correct" : "wrong");
        return ok;
      });
      isCorrect = blankResults.length > 0 && blankResults.every(Boolean);
    } else {
      const input = form.querySelector("#quiz-text-answer");
      if (!input || input.disabled) return;
      const d = question.entry;
      isCorrect =
        question.mode === "character"
          ? matchesCharacterTextAnswer(input.value, question.prompt, d, data)
          : matchesPinyinTextAnswer(input.value, d);
      input.disabled = true;
      input.classList.add(isCorrect ? "correct" : "wrong");
    }

    quizTotal++;
    if (isCorrect) quizCorrect++;
    quizScore.textContent = `Score: ${quizCorrect} / ${quizTotal}`;
    const responseTime = Math.max(0, (Date.now() - questionStartTime) / 1000);
    const { tFast, tSlow } = getQuizTimingThresholds(
      "typed",
      question.mode === "sentence" ? question.blanks?.length || 1 : 1,
    );
    const qQuiz = quizToQ(
      {
        correct: isCorrect,
        time: responseTime,
        usedHint: hintUsed,
        type: "typed",
      },
      tFast,
      tSlow,
    );
    const d = question.entry;
    const timeFormatted = `${responseTime.toFixed(1)}s`;
    const correctBlanks = blankResults
      ? blankResults.filter(Boolean).length
      : 0;
    const prefix = isCorrect
      ? "Correct. "
      : blankResults && correctBlanks > 0
        ? `Partly correct (${correctBlanks}/${blankResults.length}). `
        : "Not quite. ";
    quizBody.querySelector(".quiz-feedback").textContent =
      prefix +
      (question.mode === "sentence"
        ? `Answer: ${question.blanks.join(" / ")}`
        : `${d[0]} · ${d[1]} · ${d[3]}`) +
      ` (Score: ${qQuiz}/5 · ${timeFormatted}${hintUsed ? " · hint used" : ""})`;
    renderSentenceExplainCard(question);
    renderQuizWordExamples(question);
    renderQuizAnswerConnections(question);
    recordSentenceGrammarIfPresent(question, isCorrect);
    maybeReuseSentenceQuestion(question, isCorrect);
    quizNext.hidden = false;
    quizNext.focus();
    const entries = question.entries || (d ? [d] : []);
    const perEntry = scoreQuizEntries({
      entries,
      blankResults,
      isCorrect,
      responseTime,
      hintUsed,
      answerType: "typed",
    });
    recordAndFormatQuizProgress(question, perEntry, { responseTime, hintUsed });
  });
  quizBody.addEventListener("click", (e) => {
    if (e.target.closest?.("[data-vocab-speak]")) {
      const speakText =
        quizCurrent?.sentence?.[0] ||
        (quizCurrent?.entry?.[0]
          ? String(quizCurrent.entry[0]).replace(/\d+$/, "")
          : "");
      if (speakText) {
        sentenceAISpeech.playSpeech(
          speakText,
          document.querySelector("#quiz-storage-status"),
        );
      }
      return;
    }
    let hint = e.target.closest("[data-hint]");
    if (hint) {
      const hintKind = hint.dataset.hint;
      let el = quizBody.querySelector("#quiz-hint-" + hintKind);
      if (!el) return;
      if (hintKind === "example" && el.hidden && !el.dataset.loaded) {
        const question = quizCurrent;
        if (!question) return;
        const loadAndShow = async () => {
          hint.disabled = true;
          const byKey = await ensureWordExamplesMap();
          if (quizCurrent !== question) return;
          const masked = getMaskedExampleHint(byKey, question.entry);
          el.dataset.loaded = "1";
          if (!masked) {
            el.textContent = "No hint sentence available for this word.";
            el.hidden = false;
            hint.textContent = "No hint sentence";
            return;
          }
          el.textContent = masked;
          el.hidden = false;
          hintUsed = true;
          hint.disabled = false;
          hint.textContent = "Hide hint sentence";
        };
        loadAndShow();
        return;
      }
      el.hidden = !el.hidden;
      if (!el.hidden) hintUsed = true;
      const hintLabel =
        hintKind === "pinyin"
          ? "pinyin"
          : hintKind === "example"
            ? "hint sentence"
            : "translation";
      hint.textContent = (el.hidden ? "Show " : "Hide ") + hintLabel;
      return;
    }
    let blankBtn = e.target.closest?.("[data-blank-idx]");
    if (blankBtn && quizCurrent && !quizCurrent.answered && !blankBtn.disabled) {
      const question = quizCurrent;
      const bi = +blankBtn.dataset.blankIdx;
      const oi = +blankBtn.dataset.blankOpt;
      question.blankSelections[bi] = oi;
      const group = quizBody.querySelector(`[data-blank-group="${bi}"]`);
      group?.querySelectorAll("[data-blank-idx]").forEach((el) => {
        el.classList.toggle("selected", el === blankBtn);
      });
      if (question.blankSelections.every((sel) => sel !== null)) {
        question.answered = true;
        const blankResults = question.blankSelections.map((sel, idx) =>
          Boolean(question.blankOptions[idx]?.[sel]?.correct),
        );
        const isCorrect = blankResults.every(Boolean);
        quizTotal++;
        if (isCorrect) quizCorrect++;
        quizScore.textContent = `Score: ${quizCorrect} / ${quizTotal}`;
        quizBody.querySelectorAll("[data-blank-idx]").forEach((el) => {
          const bIdx = +el.dataset.blankIdx;
          const oIdx = +el.dataset.blankOpt;
          const opt = question.blankOptions[bIdx]?.[oIdx];
          el.disabled = true;
          el.classList.remove("selected");
          if (opt?.correct) el.classList.add("correct");
          else if (question.blankSelections[bIdx] === oIdx) el.classList.add("wrong");
          el.classList?.add?.("revealed");
          const detailEl = el.querySelector?.(".quiz-option-detail");
          if (detailEl) {
            detailEl.removeAttribute?.("hidden");
            if (detailEl.style) detailEl.style.display = "";
          }
        });
        const responseTime = Math.max(0, (Date.now() - questionStartTime) / 1000);
        const qQuiz = quizToQ({
          correct: isCorrect,
          time: responseTime,
          usedHint: hintUsed,
          type: "multipleChoice",
        });
        const timeFormatted = `${responseTime.toFixed(1)}s`;
        const correctBlanks = blankResults.filter(Boolean).length;
        const prefix = isCorrect
          ? "Correct. "
          : correctBlanks > 0
            ? `Partly correct (${correctBlanks}/${blankResults.length}). `
            : "Not quite. ";
        quizBody.querySelector(".quiz-feedback").textContent =
          prefix +
          question.sentence[0] +
          ` (Score: ${qQuiz}/4 · ${timeFormatted}${hintUsed ? " · hint used" : ""})`;
        const wrongChoiceEntries = question.blankSelections
          .map((sel, idx) => {
            const opt = question.blankOptions[idx]?.[sel];
            return opt && !opt.correct && opt.entry ? opt.entry : null;
          })
          .filter(Boolean);
        renderSentenceExplainCard(question);
        renderQuizWordExamples(question);
        renderQuizAnswerConnections(question, wrongChoiceEntries);
        recordSentenceGrammarIfPresent(question, isCorrect);
        maybeReuseSentenceQuestion(question, isCorrect);
        quizNext.hidden = false;
        quizNext.focus();
        const entries = question.entries || [];
        const perEntry = scoreQuizEntries({
          entries,
          blankResults,
          isCorrect,
          responseTime,
          hintUsed,
          answerType: "multipleChoice",
        });
        recordAndFormatQuizProgress(question, perEntry, {
          responseTime,
          hintUsed,
        });
      }
      return;
    }
    let button = e.target.closest("[data-option]");
    if (!button || !quizCurrent || button.disabled) return;
    let question = quizCurrent,
      chosen = question.options[+button.dataset.option];
    quizTotal++;
    if (chosen.correct) quizCorrect++;
    quizScore.textContent = `Score: ${quizCorrect} / ${quizTotal}`;
    quizBody.querySelectorAll("[data-option]").forEach((el) => {
      let item = question.options[+el.dataset.option];
      el.disabled = true;
      if (item.correct) el.classList.add("correct");
      el.classList?.add?.("revealed");
      const detailEl = el.querySelector?.(".quiz-option-detail");
      if (detailEl) {
        detailEl.removeAttribute?.("hidden");
        if (detailEl.style) detailEl.style.display = "";
      }
    });
    if (!chosen.correct) button.classList.add("wrong");
    const responseTime = Math.max(0, (Date.now() - questionStartTime) / 1000);
    const qQuiz = quizToQ({
      correct: chosen.correct,
      time: responseTime,
      usedHint: hintUsed,
      type: "multipleChoice",
    });
    let d = question.entry;
    const timeFormatted = `${responseTime.toFixed(1)}s`;
    quizBody.querySelector(".quiz-feedback").textContent =
      (chosen.correct ? "Correct. " : "Not quite. ") +
      (question.mode === "sentence"
        ? question.sentence[0]
        : d[0] + " · " + d[1] + " · " + d[3]) +
      ` (Score: ${qQuiz}/4 · ${timeFormatted}${hintUsed ? " · hint used" : ""})`;
    renderSentenceExplainCard(question);
    renderQuizWordExamples(question);
    renderQuizAnswerConnections(
      question,
      !chosen.correct && chosen.entry ? [chosen.entry] : [],
    );
    recordSentenceGrammarIfPresent(question, chosen.correct);
    maybeReuseSentenceQuestion(question, chosen.correct);
    quizNext.hidden = false;
    quizNext.focus();
    const entries = question.entries || (d ? [d] : []);
    const perEntry = scoreQuizEntries({
      entries,
      isCorrect: chosen.correct,
      responseTime,
      hintUsed,
      answerType: "multipleChoice",
    });
    recordAndFormatQuizProgress(question, perEntry, { responseTime, hintUsed });
  });
  return { open: openQuiz, close: closeQuiz, trainGrammar };
}
