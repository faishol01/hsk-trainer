import { flashcardKey } from "./flashcard-model.mjs";

export const PRIORITY_TIER = {
  DUE_HARD: 0,
  NEW: 1,
  EASY: 2,
};

export const CORE_WORD_MODES = ["character", "translation", "pinyin"];

export const CORE_WORD_MODE_META = {
  character: { label: "English → Hanzi", shortLabel: "EN→汉" },
  translation: { label: "Hanzi → English", shortLabel: "汉→EN" },
  pinyin: { label: "Pinyin", shortLabel: "Pīnyīn" },
};

const safeCount = (value) =>
  Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const roundScore = (value) => Math.round(value * 10) / 10;

/**
 * Computes separated scores (0–100, or null when unpracticed) for:
 * - `character` (English → Hanzi)
 * - `translation` (Hanzi → English)
 * - `pinyin` (Pinyin)
 * and calculates an equal-weighted `overallScore` across the practiced core modes
 * (falling back to overall raw quiz accuracy if only non-core modes were attempted).
 */
export function computeWordModeScores(wordProgress = null) {
  const byMode = wordProgress?.byMode || {};
  const result = {
    character: null,
    translation: null,
    pinyin: null,
    practicedCoreModes: 0,
    overallScore: null,
  };
  let coreScoreSum = 0;
  for (const mode of CORE_WORD_MODES) {
    const raw = byMode[mode];
    const correct = safeCount(raw?.correct);
    const incorrect = safeCount(raw?.incorrect);
    const total = correct + incorrect;
    const score = total > 0 ? roundScore((correct / total) * 100) : null;
    if (score !== null) {
      result.practicedCoreModes += 1;
      coreScoreSum += score;
    }
    result[mode] = {
      mode,
      label: CORE_WORD_MODE_META[mode].label,
      shortLabel: CORE_WORD_MODE_META[mode].shortLabel,
      correct,
      incorrect,
      total,
      score,
      lastQScore:
        typeof raw?.lastQScore === "number" && Number.isFinite(raw.lastQScore)
          ? raw.lastQScore
          : null,
      lastResult: raw?.lastResult || null,
    };
  }
  if (result.practicedCoreModes > 0) {
    result.overallScore = roundScore(coreScoreSum / result.practicedCoreModes);
  } else {
    const totalCorrect = safeCount(wordProgress?.correct);
    const totalIncorrect = safeCount(wordProgress?.incorrect);
    const total = totalCorrect + totalIncorrect;
    result.overallScore =
      total > 0 ? roundScore((totalCorrect / total) * 100) : null;
  }
  return result;
}

/**
 * Returns true once a word has been remembered in flashcards or answered
 * correctly at least once in a quiz. Words that were only answered incorrectly
 * stay "new" and are not treated as learned words.
 */
export function isLearnedWord(
  entry,
  { flashcardMap = null, wordProgressMap = null } = {},
) {
  if (!entry) return false;
  const key = flashcardKey(entry);
  const fc = flashcardMap?.get(key) || null;
  const wp = wordProgressMap?.get(key) || null;
  if (fc && safeCount(fc.remembered) > 0) return true;
  if (wp && safeCount(wp.correct) > 0) return true;
  // Backwards compatibility with legacy/mock flashcard fixtures that omit `remembered`
  if (
    fc &&
    fc.remembered === undefined &&
    (fc.reviews > 0 || typeof fc.dueAt === "number")
  ) {
    return true;
  }
  return false;
}

export const UNFAMILIAR_DISTRACTOR_CHANCE = 0.2;
export const UNFAMILIAR_ACCURACY_THRESHOLD = 0.7;
export const UNFAMILIAR_MIN_EXPOSURE = 2;
export const UNFAMILIAR_STALE_DAYS = 14;

/**
 * Returns true when a vocabulary entry is unfamiliar to the learner based on
 * any of the following signals:
 * - Never learned yet (no remembered flashcard and no correct quiz answer)
 * - Low accuracy (< `accuracyThreshold`) in the active mode or overall
 * - Never practiced in the active quiz `mode`
 * - Missed/lapsed on the latest quiz or flashcard attempt (`incorrect`, `again`, `hard`, `lastQQuiz < 3`)
 * - Low SM-2 ease factor (`< 2.1`)
 * - Currently due for flashcard review (`dueAt <= now`)
 * - Fragile / low exposure (total reviews + quiz answers < `minExposure`)
 * - Stale (last review/answer older than `staleDays`)
 */
export function isUnfamiliarWord(
  entry,
  {
    flashcardMap = null,
    wordProgressMap = null,
    mode = null,
    now = Date.now(),
    accuracyThreshold = UNFAMILIAR_ACCURACY_THRESHOLD,
    minExposure = UNFAMILIAR_MIN_EXPOSURE,
    staleDays = UNFAMILIAR_STALE_DAYS,
  } = {},
) {
  if (!entry) return false;
  if (!isLearnedWord(entry, { flashcardMap, wordProgressMap })) {
    return true;
  }
  const key = flashcardKey(entry);
  const fc = flashcardMap?.get(key) || null;
  const wp = wordProgressMap?.get(key) || null;

  // Flashcard lapse / low confidence / due / stale signals
  if (fc) {
    if (
      fc.lastResult === "again" ||
      fc.lastResult === "hard" ||
      (typeof fc.lastQQuiz === "number" && fc.lastQQuiz < 3) ||
      (typeof fc.easeFactor === "number" && fc.easeFactor < 2.1)
    ) {
      return true;
    }
    if (typeof fc.dueAt === "number" && fc.dueAt <= now) {
      return true;
    }
  }

  // Quiz accuracy / mode-coverage / latest-result signals
  if (mode) {
    const modeStats = getWordModeStats(wp, mode);
    if (!modeStats.hasModeData) return true;
    if (modeStats.lastResult === "incorrect") return true;
    if (modeStats.accuracy < accuracyThreshold) return true;
  } else if (wp) {
    if (wp.lastResult === "incorrect") return true;
    const scores = computeWordModeScores(wp);
    if (scores.overallScore !== null && scores.overallScore / 100 < accuracyThreshold) {
      return true;
    }
  }

  // Low total exposure (fragile memory)
  const fcReviews = safeCount(fc?.reviews);
  const wpTotal = wp ? safeCount(wp.correct) + safeCount(wp.incorrect) : 0;
  if (fcReviews + wpTotal < minExposure) {
    return true;
  }

  // Stale memory: hasn't been reviewed or quizzed recently
  const lastFcTs =
    typeof fc?.lastReviewedAt === "number" && Number.isFinite(fc.lastReviewedAt)
      ? fc.lastReviewedAt
      : null;
  const lastWpTs = wp?.lastAnswered ? Date.parse(wp.lastAnswered) : NaN;
  const lastSeenTs = Math.max(
    lastFcTs ?? -Infinity,
    Number.isFinite(lastWpTs) ? lastWpTs : -Infinity,
  );
  if (
    Number.isFinite(lastSeenTs) &&
    staleDays > 0 &&
    now - lastSeenTs >= staleDays * DAY_MS
  ) {
    return true;
  }

  return false;
}

const DAY_MS = 86400000;
const GRAMMAR_LEGACY_DUE_DAYS = 7;

function grammarKeyFor(entry) {
  if (!entry) return "";
  if (entry.code && entry.structure) return `${entry.code}|${entry.structure}`;
  return String(entry.key || entry.structure || "");
}

function shuffleWith(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Returns per-mode stats (`correct`, `incorrect`, `total`, `accuracy`, `lastResult`)
 * for a specific quiz mode (`"character"`, `"translation"`, `"pinyin"`, `"sentence"`).
 * Never falls back to other modes' scores when `mode` is specified.
 */
export function getWordModeStats(wordProgress = null, mode = null) {
  if (!mode || !wordProgress?.byMode) {
    return {
      hasModeData: false,
      correct: 0,
      incorrect: 0,
      total: 0,
      accuracy: null,
      lastResult: null,
    };
  }
  const raw = wordProgress.byMode[mode];
  const correct = safeCount(raw?.correct);
  const incorrect = safeCount(raw?.incorrect);
  const total = correct + incorrect;
  return {
    hasModeData: total > 0,
    correct,
    incorrect,
    total,
    accuracy: total > 0 ? correct / total : null,
    lastResult: raw?.lastResult || null,
  };
}

/**
 * Computes normalized selection probabilities for each quiz mode based on
 * the word's per-mode accuracy. Unpracticed modes receive `unpracticedWeight`
 * (default 1.0); practiced modes receive `(1 - accuracy) + floor` so weaker
 * modes are sampled more frequently while mastered modes stay occasionally active.
 */
export function computeModeProbabilities(
  wordProgress = null,
  modes = [],
  { floor = 0.1, unpracticedWeight = 1.0 } = {},
) {
  const unique = [...new Set((modes || []).filter(Boolean))];
  if (!unique.length) return [];
  const entries = unique.map((mode) => {
    const stats = getWordModeStats(wordProgress, mode);
    const weight = stats.hasModeData
      ? 1 - stats.accuracy + floor
      : unpracticedWeight;
    return {
      mode,
      weight,
      accuracy: stats.accuracy,
      total: stats.total,
    };
  });
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  return entries.map((e) => ({
    ...e,
    probability: totalWeight > 0 ? e.weight / totalWeight : 1 / entries.length,
  }));
}

/**
 * Selects a quiz mode probabilistically based on a word's per-mode accuracy.
 */
export function pickModeByWordAccuracy(
  wordProgress = null,
  modes = [],
  { rng = Math.random, floor = 0.1, unpracticedWeight = 1.0 } = {},
) {
  const dist = computeModeProbabilities(wordProgress, modes, {
    floor,
    unpracticedWeight,
  });
  if (!dist.length) return null;
  if (dist.length === 1) return dist[0].mode;
  let roll = rng();
  for (const item of dist) {
    roll -= item.probability;
    if (roll <= 0) return item.mode;
  }
  return dist[dist.length - 1].mode;
}

/**
 * Classifies a vocabulary word entry `[hanzi, pinyin, pos, meaning, level]` into:
 * - `PRIORITY_TIER.DUE_HARD` (0): due for SM-2 review, or missed on the most recent attempt
 *   (when `mode` is given, evaluates quiz score and lastResult strictly for that mode)
 * - `PRIORITY_TIER.NEW` (1): never reviewed or quizzed yet
 * - `PRIORITY_TIER.EASY` (2): remembered/easy and not yet due
 */
export function classifyWordPriority(
  entry,
  { flashcardMap = null, wordProgressMap = null, now = Date.now(), mode = null } = {},
) {
  if (!entry) return PRIORITY_TIER.NEW;
  const key = flashcardKey(entry);
  const fc = flashcardMap?.get(key) || null;
  const wp = wordProgressMap?.get(key) || null;

  const hasDueSchedule = Boolean(fc && typeof fc.dueAt === "number");
  const isDue = hasDueSchedule && fc.dueAt <= now;
  const hasFc = Boolean(fc && (fc.reviews > 0 || hasDueSchedule));
  const wpTotal = wp ? (wp.correct || 0) + (wp.incorrect || 0) : 0;
  const hasWp = wpTotal > 0;

  if (!hasFc && !hasWp) return PRIORITY_TIER.NEW;
  if (!isLearnedWord(entry, { flashcardMap, wordProgressMap })) {
    return PRIORITY_TIER.NEW;
  }

  const modeStats = mode ? getWordModeStats(wp, mode) : null;

  if (hasFc) {
    if (isDue) {
      return PRIORITY_TIER.DUE_HARD;
    }
    const fcLapsed =
      fc.lastResult === "again" ||
      (typeof fc.lastQQuiz === "number" && fc.lastQQuiz < 3);
    if (fcLapsed && (!modeStats?.hasModeData || modeStats.lastResult !== "correct")) {
      return PRIORITY_TIER.DUE_HARD;
    }
    if (
      !hasDueSchedule &&
      !modeStats?.hasModeData &&
      typeof fc.easeFactor === "number" &&
      fc.easeFactor < 2.1
    ) {
      return PRIORITY_TIER.DUE_HARD;
    }
  }

  if (mode) {
    if (modeStats.hasModeData) {
      if (modeStats.lastResult === "incorrect") {
        return PRIORITY_TIER.DUE_HARD;
      }
      if ((!hasDueSchedule || isDue) && modeStats.accuracy < 0.7) {
        return PRIORITY_TIER.DUE_HARD;
      }
    }
    return PRIORITY_TIER.EASY;
  }

  if (hasWp) {
    if (wp.lastResult === "incorrect") {
      return PRIORITY_TIER.DUE_HARD;
    }
    const modeScores = computeWordModeScores(wp);
    const acc =
      modeScores.overallScore !== null
        ? modeScores.overallScore / 100
        : (wp.correct || 0) / wpTotal;
    if ((!hasDueSchedule || isDue) && acc < 0.7) {
      return PRIORITY_TIER.DUE_HARD;
    }
  }

  return PRIORITY_TIER.EASY;
}

/**
 * Classifies a grammar entry into:
 * - `PRIORITY_TIER.DUE_HARD` (0): due, missed last time, or accuracy < 75%
 * - `PRIORITY_TIER.NEW` (1): never practiced yet
 * - `PRIORITY_TIER.EASY` (2): remembered/easy and not yet due
 */
export function classifyGrammarPriority(
  entry,
  { grammarProgressMap = null, now = Date.now() } = {},
) {
  if (!entry || !grammarProgressMap) return PRIORITY_TIER.NEW;
  const rec = grammarProgressMap.get(grammarKeyFor(entry));
  if (!rec) return PRIORITY_TIER.NEW;
  const total = (rec.correct || 0) + (rec.incorrect || 0);
  if (!total) return PRIORITY_TIER.NEW;

  const acc = (rec.correct || 0) / total;
  if (rec.lastResult === "incorrect" || acc < 0.7) {
    return PRIORITY_TIER.DUE_HARD;
  }
  if (typeof rec.dueAt === "number" && rec.dueAt <= now) {
    return PRIORITY_TIER.DUE_HARD;
  }
  if (rec.dueAt == null && rec.lastAnswered) {
    const ts = Date.parse(rec.lastAnswered);
    if (Number.isFinite(ts) && now - ts >= GRAMMAR_LEGACY_DUE_DAYS * DAY_MS) {
      return PRIORITY_TIER.DUE_HARD;
    }
  }
  return PRIORITY_TIER.EASY;
}

/**
 * Default probability (3%) of promoting a new (unseen) word ahead of due/learned
 * words during vocabulary quiz generation.
 */
export const NEW_WORD_CHANCE = 0.03;

function resultWeaknessRank(fc, wp, mode = null) {
  // Lower rank = weaker result = shown earlier among learned words.
  if (mode) {
    const modeStats = getWordModeStats(wp, mode);
    if (modeStats.hasModeData) {
      if (modeStats.lastResult === "incorrect") return 0;
      if (modeStats.lastResult === "correct") return 2;
    }
    // Never practiced in this specific mode yet -> show before mastered words
    if (fc?.lastResult === "again") return 0;
    if (fc?.lastResult === "hard") return 1;
    return modeStats.hasModeData ? 2 : 1;
  }
  if (wp?.lastResult === "incorrect" || fc?.lastResult === "again") return 0;
  if (typeof fc?.lastQQuiz === "number" && fc.lastQQuiz < 3) return 0;
  if (fc?.lastResult === "hard") return 1;
  if (
    wp?.lastResult === "correct" ||
    fc?.lastResult === "good" ||
    fc?.lastResult === "remembered"
  ) {
    return 2;
  }
  if (fc?.lastResult === "easy") return 3;
  return 2;
}

function combinedWeaknessScore(entry, { flashcardMap, wordProgressMap, mode = null }) {
  const key = flashcardKey(entry);
  const fc = flashcardMap?.get(key) || null;
  const wp = wordProgressMap?.get(key) || null;
  const easeFactor = typeof fc?.easeFactor === "number" ? fc.easeFactor : 2.5;
  const dueAt = typeof fc?.dueAt === "number" ? fc.dueAt : Number.POSITIVE_INFINITY;
  const resultRank = resultWeaknessRank(fc, wp, mode);

  if (mode) {
    const modeStats = getWordModeStats(wp, mode);
    const score = modeStats.hasModeData ? modeStats.accuracy : 0;
    return { resultRank, score, easeFactor, dueAt };
  }

  const wpTotal = wp ? (wp.correct || 0) + (wp.incorrect || 0) : 0;
  const modeScores = wp ? computeWordModeScores(wp) : null;
  const accuracy =
    modeScores?.overallScore !== null && modeScores?.overallScore !== undefined
      ? modeScores.overallScore / 100
      : wpTotal > 0
        ? (wp.correct || 0) / wpTotal
        : null;
  const score =
    accuracy !== null ? accuracy : Math.max(0, Math.min(1, (easeFactor - 1.3) / 1.5));
  return { resultRank, score, easeFactor, dueAt };
}

/**
 * Orders vocabulary quiz candidates by:
 * 1. Due/hard words (evaluated for `mode` when supplied)
 * 2. Learned words (sorted weakest-first by quiz score in `mode` / flashcard result)
 * 3. New words — promoted to the front with probability `newWordChance` (default 5%)
 */
export function orderVocabCandidates(
  items,
  getEntry,
  {
    flashcardMap = null,
    wordProgressMap = null,
    mode = null,
    now = Date.now(),
    rng = Math.random,
    newWordChance = NEW_WORD_CHANCE,
  } = {},
) {
  const due = [];
  const fresh = [];
  const learned = [];
  for (const item of items || []) {
    const entry = getEntry(item);
    const tier = classifyWordPriority(entry, {
      flashcardMap,
      wordProgressMap,
      now,
      mode,
    });
    if (tier === PRIORITY_TIER.DUE_HARD) due.push(item);
    else if (tier === PRIORITY_TIER.NEW) fresh.push(item);
    else learned.push(item);
  }

  const dueShuffled = shuffleWith(due, rng);
  const freshShuffled = shuffleWith(fresh, rng);
  const learnedSorted = shuffleWith(learned, rng)
    .map((item) => ({
      item,
      meta: combinedWeaknessScore(getEntry(item), {
        flashcardMap,
        wordProgressMap,
        mode,
      }),
    }))
    .sort((a, b) => {
      if (a.meta.resultRank !== b.meta.resultRank) {
        return a.meta.resultRank - b.meta.resultRank;
      }
      if (a.meta.score !== b.meta.score) {
        return a.meta.score - b.meta.score;
      }
      if (a.meta.easeFactor !== b.meta.easeFactor) {
        return a.meta.easeFactor - b.meta.easeFactor;
      }
      return a.meta.dueAt - b.meta.dueAt;
    })
    .map((x) => x.item);

  if (freshShuffled.length > 0 && rng() < newWordChance) {
    return [...freshShuffled, ...dueShuffled, ...learnedSorted];
  }
  return [...dueShuffled, ...learnedSorted, ...freshShuffled];
}

/**
 * Orders grammar candidates with the same priority policy as vocabulary quiz generation:
 * 1. Due/hard grammar
 * 2. Learned grammar (sorted weakest-first by quiz result)
 * 3. New grammar — promoted to the front with probability `newWordChance` (default 5%)
 */
export function orderGrammarCandidates(
  entries,
  {
    grammarProgressMap = null,
    now = Date.now(),
    rng = Math.random,
    newWordChance = NEW_WORD_CHANCE,
  } = {},
) {
  const due = [];
  const fresh = [];
  const learned = [];
  for (const entry of entries || []) {
    const tier = classifyGrammarPriority(entry, { grammarProgressMap, now });
    if (tier === PRIORITY_TIER.DUE_HARD) due.push(entry);
    else if (tier === PRIORITY_TIER.NEW) fresh.push(entry);
    else learned.push(entry);
  }

  const dueShuffled = shuffleWith(due, rng);
  const freshShuffled = shuffleWith(fresh, rng);
  const learnedSorted = shuffleWith(learned, rng)
    .map((entry) => {
      const rec = grammarProgressMap?.get(grammarKeyFor(entry)) || null;
      const total = rec ? (rec.correct || 0) + (rec.incorrect || 0) : 0;
      const accuracy = total > 0 ? (rec.correct || 0) / total : 1;
      const resultRank = rec?.lastResult === "incorrect" ? 0 : 1;
      const dueAt = typeof rec?.dueAt === "number" ? rec.dueAt : Number.POSITIVE_INFINITY;
      return { entry, resultRank, accuracy, dueAt };
    })
    .sort((a, b) => {
      if (a.resultRank !== b.resultRank) return a.resultRank - b.resultRank;
      if (a.accuracy !== b.accuracy) return a.accuracy - b.accuracy;
      return a.dueAt - b.dueAt;
    })
    .map((x) => x.entry);

  if (freshShuffled.length > 0 && rng() < newWordChance) {
    return [...freshShuffled, ...dueShuffled, ...learnedSorted];
  }
  return [...dueShuffled, ...learnedSorted, ...freshShuffled];
}

/**
 * Orders `items` strictly by priority tier (`DUE_HARD` -> `NEW` -> `EASY`),
 * shuffling randomly within each tier for session variety.
 */
export function orderByPriority(items, classifyFn, rng = Math.random) {
  const buckets = [[], [], []];
  for (const item of items || []) {
    const tier = classifyFn(item);
    const idx = tier === 0 || tier === 1 || tier === 2 ? tier : PRIORITY_TIER.NEW;
    buckets[idx].push(item);
  }
  return [
    ...shuffleWith(buckets[0], rng),
    ...shuffleWith(buckets[1], rng),
    ...shuffleWith(buckets[2], rng),
  ];
}
