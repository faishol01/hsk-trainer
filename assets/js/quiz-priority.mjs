import { flashcardKey } from "./flashcard-model.mjs";

export const PRIORITY_TIER = {
  DUE_HARD: 0,
  NEW: 1,
  EASY: 2,
};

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
 * Classifies a vocabulary word entry `[hanzi, pinyin, pos, meaning, level]` into:
 * - `PRIORITY_TIER.DUE_HARD` (0): due for SM-2 review, or missed on the most recent attempt
 *   (historical low easeFactor / cumulative accuracy only keep a word in `DUE_HARD` when due or unscheduled)
 * - `PRIORITY_TIER.NEW` (1): never reviewed or quizzed yet
 * - `PRIORITY_TIER.EASY` (2): remembered/easy and not yet due
 */
export function classifyWordPriority(
  entry,
  { flashcardMap = null, wordProgressMap = null, now = Date.now() } = {},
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

  if (hasFc) {
    if (isDue) {
      return PRIORITY_TIER.DUE_HARD;
    }
    if (
      fc.lastResult === "again" ||
      (typeof fc.lastQQuiz === "number" && fc.lastQQuiz < 3)
    ) {
      return PRIORITY_TIER.DUE_HARD;
    }
    if (
      !hasDueSchedule &&
      typeof fc.easeFactor === "number" &&
      fc.easeFactor < 2.1
    ) {
      return PRIORITY_TIER.DUE_HARD;
    }
  }

  if (hasWp) {
    if (wp.lastResult === "incorrect") {
      return PRIORITY_TIER.DUE_HARD;
    }
    const acc = (wp.correct || 0) / wpTotal;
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
  if (rec.lastResult === "incorrect" || acc < 0.75) {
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
