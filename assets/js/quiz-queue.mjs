// Session-level vocabulary quiz queue, collision resolution, pair-order avoidance,
// and anti-loop cycle state.

export const BASE_CORRECT_GAP = 5;
export const WRONG_REQUEUE_GAPS = [3, 4, 5];
export const WRONG_REQUEUE_GAP = WRONG_REQUEUE_GAPS[0];
export const RECENT_COOLDOWN_WINDOW = 6;
export const UNSHOWN_CHANCE = 0.7;
export const LEARNED_IN_UNSHOWN_CHANCE = 0.97;
export const WRONG_IN_SHOWN_CHANCE = 0.8;
const MAX_PAIR_AVOID_BUMPS = 16;

/**
 * Computes how many intervening questions must pass before a word appears
 * again after being answered correctly `correctStreak` times in a row:
 * 1 -> 5, 2 -> 10, 3 -> 15, 4 -> 20, ...
 */
export function computeCorrectGap(correctStreak, baseGap = BASE_CORRECT_GAP) {
  const s = Math.max(0, Math.floor(Number(correctStreak) || 0));
  if (s === 0) return 0;
  return s * baseGap;
}

/**
 * Computes the cycling wrong-answer requeue gap:
 * 1st miss -> 3, 2nd -> 4, 3rd -> 5, 4th -> 3, 5th -> 4, 6th -> 5, ...
 */
export function computeWrongGap(missStreak, gaps = WRONG_REQUEUE_GAPS) {
  const list = Array.isArray(gaps) && gaps.length ? gaps : WRONG_REQUEUE_GAPS;
  const s = Math.max(1, Math.floor(Number(missStreak) || 1));
  return list[(s - 1) % list.length];
}

export function pairKey(prevId, nextId) {
  return `${prevId}->${nextId}`;
}

/**
 * Creates per-session tracking state for cycle order and consecutive word pairs.
 */
export function createCycleState() {
  return {
    seenIds: new Set(),
    wrongIds: new Set(),
    correctIds: new Set(),
    currentOrder: [],
    prevOrder: [],
    seenPairs: new Set(),
    lastShownId: -1,
  };
}

/**
 * Records the latest answer outcome for `wordId` inside the session state
 * so the 30% shown-before branch can split 80% wrong / 20% correct (gap-matched).
 */
export function recordWordOutcomeInCycle(cycleState, wordId, isCorrect) {
  if (!cycleState || typeof wordId !== "number" || wordId < 0) return;
  if (!(cycleState.wrongIds instanceof Set)) cycleState.wrongIds = new Set();
  if (!(cycleState.correctIds instanceof Set)) cycleState.correctIds = new Set();
  if (isCorrect) {
    cycleState.wrongIds.delete(wordId);
    cycleState.correctIds.add(wordId);
  } else {
    cycleState.correctIds.delete(wordId);
    cycleState.wrongIds.add(wordId);
  }
}

function shuffleArr(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Records that `wordId` was presented in the current session, updating both
 * the current-cycle seen set and the consecutive `(prevId -> wordId)` pair set.
 */
export function recordWordShownInCycle(cycleState, wordId) {
  if (!cycleState || typeof wordId !== "number" || wordId < 0) return;
  if (cycleState.lastShownId >= 0 && cycleState.lastShownId !== wordId) {
    cycleState.seenPairs.add(pairKey(cycleState.lastShownId, wordId));
  }
  cycleState.seenIds.add(wordId);
  if (cycleState.currentOrder[cycleState.currentOrder.length - 1] !== wordId) {
    cycleState.currentOrder.push(wordId);
  }
  cycleState.lastShownId = wordId;
}

/** Returns true when `wordId` is queued for a future question number. */
export function isWordQueuedForFuture(wordSpacing, wordId, questionIndex = 0) {
  if (!(wordSpacing instanceof Map) || typeof wordId !== "number" || wordId < 0) {
    return false;
  }
  const state = wordSpacing.get(wordId);
  return Boolean(state && state.nextAllowedAt > questionIndex);
}

/** Returns true when `wordId` is in the queue and ready to be shown now or overdue. */
export function isWordDueInQueue(wordSpacing, wordId, questionIndex = 0) {
  if (!(wordSpacing instanceof Map) || typeof wordId !== "number" || wordId < 0) {
    return false;
  }
  const state = wordSpacing.get(wordId);
  return Boolean(state && state.nextAllowedAt <= questionIndex);
}

function slotOccupantMap(wordSpacing, excludeWordId = -1) {
  const bySlot = new Map();
  if (!(wordSpacing instanceof Map)) return bySlot;
  for (const [id, state] of wordSpacing.entries()) {
    if (id === excludeWordId || !state || typeof state.nextAllowedAt !== "number") {
      continue;
    }
    bySlot.set(state.nextAllowedAt, id);
  }
  return bySlot;
}

/**
 * Finds the first queue number >= `desiredSlot` that:
 * 1. Is not already occupied by another word (collision resolution), and
 * 2. Avoids recreating a previously seen consecutive word pair (`prev->word` or `word->next`),
 *    bounded by `MAX_PAIR_AVOID_BUMPS` so words never drift too far out.
 */
export function findNextFreeSlot(
  wordSpacing,
  desiredSlot,
  excludeWordId = -1,
  { seenPairs = null, maxPairBumps = MAX_PAIR_AVOID_BUMPS } = {},
) {
  const bySlot = slotOccupantMap(wordSpacing, excludeWordId);
  const hasPairs = seenPairs instanceof Set && seenPairs.size > 0;
  let slot = Math.max(0, Math.floor(desiredSlot));
  let firstUnoccupied = null;
  let pairBumps = 0;

  while (true) {
    if (bySlot.has(slot)) {
      slot += 1;
      continue;
    }
    if (firstUnoccupied === null) firstUnoccupied = slot;
    if (!hasPairs || pairBumps >= maxPairBumps) {
      return hasPairs && pairBumps >= maxPairBumps ? firstUnoccupied : slot;
    }
    const prevId = bySlot.get(slot - 1);
    const nextId = bySlot.get(slot + 1);
    const repeatsPrevPair =
      prevId !== undefined && seenPairs.has(pairKey(prevId, excludeWordId));
    const repeatsNextPair =
      nextId !== undefined && seenPairs.has(pairKey(excludeWordId, nextId));
    if (!repeatsPrevPair && !repeatsNextPair) {
      return slot;
    }
    pairBumps += 1;
    slot += 1;
  }
}

/**
 * Schedules `wordId` into the session queue after an answer:
 * - Correct: streak++, gap = streak * baseGap (5 -> 10 -> 15 -> ...)
 * - Wrong: streak = 0, missStreak++, cycling gap (3 -> 4 -> 5 -> 3 -> 4 -> 5 ...)
 * Resolves slot collisions and avoids repeating consecutive word pairs after requeue.
 */
export function scheduleWordInQueue(
  wordSpacing,
  wordId,
  isCorrect,
  questionIndex = 0,
  {
    baseGap = BASE_CORRECT_GAP,
    wrongGaps = WRONG_REQUEUE_GAPS,
    cycleState = null,
  } = {},
) {
  if (!(wordSpacing instanceof Map) || typeof wordId !== "number" || wordId < 0) {
    return {
      streak: 0,
      missStreak: 0,
      gap: 0,
      nextAllowedAt: questionIndex + 1,
    };
  }
  const prev = wordSpacing.get(wordId);
  let streak = 0;
  let missStreak = 0;
  let gap = 0;
  if (isCorrect) {
    streak = (prev?.streak || 0) + 1;
    missStreak = 0;
    gap = computeCorrectGap(streak, baseGap);
  } else {
    streak = 0;
    missStreak = (prev?.missStreak || 0) + 1;
    gap = computeWrongGap(missStreak, wrongGaps);
  }
  const desired = questionIndex + gap + 1;
  const nextAllowedAt = findNextFreeSlot(wordSpacing, desired, wordId, {
    seenPairs: cycleState?.seenPairs || null,
  });
  const next = { streak, missStreak, gap, nextAllowedAt };
  wordSpacing.set(wordId, next);
  return next;
}

function sameSequence(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Reorders `candidates` so that:
 * - Previously seen consecutive pairs (`previous -> id`) are pushed behind unseen pairs
 * - When starting a new pass after a cycle completes, the order differs from `prevOrder`
 *   and does not begin with `previous` (when more than 1 candidate exists).
 */
export function avoidRepeatedOrder(
  candidates,
  { previous = -1, cycleState = null, avoidExactOrder = null } = {},
) {
  if (!Array.isArray(candidates) || candidates.length <= 1) {
    return candidates || [];
  }
  let out = candidates.slice();
  const seenPairs = cycleState?.seenPairs;
  if (seenPairs instanceof Set && seenPairs.size > 0 && previous >= 0) {
    const freshPairs = [];
    const repeatPairs = [];
    for (const id of out) {
      if (seenPairs.has(pairKey(previous, id))) repeatPairs.push(id);
      else freshPairs.push(id);
    }
    if (freshPairs.length > 0) {
      out = [...freshPairs, ...repeatPairs];
    }
  }
  if (previous >= 0 && out[0] === previous && out.length > 1) {
    const firstNonPrev = out.findIndex((id) => id !== previous);
    if (firstNonPrev > 0) {
      const [picked] = out.splice(firstNonPrev, 1);
      out.unshift(picked);
    }
  }
  if (avoidExactOrder && sameSequence(out, avoidExactOrder) && out.length > 1) {
    // Rotate by 1 so the new cycle never mirrors the previous cycle order
    out = [...out.slice(1), out[0]];
  }
  return out;
}

/**
 * Selects ordered candidate word IDs for the current quiz turn using the
 * probabilistic 70/30 session policy (choosing randomly within each bucket):
 * - 70% words NOT shown before in this session:
 *     - 95% already learned
 *     - 5% new words
 * - 30% words SHOWN before in this session:
 *     - 80% wrong words (not blocked by future requeue gap)
 *     - 20% correct words that match their gap (`nextAllowedAt <= questionIndex`)
 *
 * Strictly skips words queued for future turns (`nextAllowedAt > questionIndex`),
 * avoids repeating `previous` and seen consecutive pairs, and falls back cleanly
 * across non-empty buckets so the quiz never stalls or loops.
 */
export function selectSessionCandidates(
  pool,
  {
    previous = -1,
    recentIds = null,
    maxWindow = RECENT_COOLDOWN_WINDOW,
    wordSpacing = null,
    questionIndex = 0,
    cycleState = null,
    isLearnedFn = null,
    orderFn = (arr) => arr.slice(),
    rng = Math.random,
    unshownChance = UNSHOWN_CHANCE,
    learnedInUnshownChance = LEARNED_IN_UNSHOWN_CHANCE,
    wrongInShownChance = WRONG_IN_SHOWN_CHANCE,
  } = {},
) {
  if (!Array.isArray(pool) || pool.length <= 1) return pool || [];

  const hasSpacing = wordSpacing instanceof Map && wordSpacing.size > 0;

  // Probabilistic 70/30 mode when caller supplies `isLearnedFn` and `cycleState`.
  if (typeof isLearnedFn === "function" && cycleState) {
    const seenIds = cycleState.seenIds || new Set();
    const wrongIds = cycleState.wrongIds || new Set();
    const correctIds = cycleState.correctIds || new Set();

    const unshownLearned = [];
    const unshownNew = [];
    const shownWrongDue = [];
    const shownCorrectDue = [];
    const fallbackAllowed = [];

    for (const id of pool) {
      if (id === previous && pool.length > 1) continue;
      const blocked =
        hasSpacing && isWordQueuedForFuture(wordSpacing, id, questionIndex);
      if (blocked) continue;
      fallbackAllowed.push(id);

      if (!seenIds.has(id)) {
        if (isLearnedFn(id)) unshownLearned.push(id);
        else unshownNew.push(id);
      } else if (wrongIds.has(id)) {
        shownWrongDue.push(id);
      } else if (correctIds.has(id) && isWordDueInQueue(wordSpacing, id, questionIndex)) {
        shownCorrectDue.push(id);
      }
    }

    // If all non-previous words are queued in the future, rotate to earliest-scheduled word(s).
    if (!fallbackAllowed.length) {
      const nonPrev =
        previous >= 0 && pool.length > 1
          ? pool.filter((id) => id !== previous)
          : pool;
      let minAllowed = Infinity;
      for (const id of nonPrev) {
        const nextAt = wordSpacing?.get(id)?.nextAllowedAt ?? 0;
        if (nextAt < minAllowed) minAllowed = nextAt;
      }
      const earliest = nonPrev.filter(
        (id) => (wordSpacing?.get(id)?.nextAllowedAt ?? 0) === minAllowed,
      );
      return avoidRepeatedOrder(shuffleArr(earliest, rng), { previous, cycleState });
    }

    const wantUnshown = rng() < unshownChance;
    const bucketOrder = wantUnshown
      ? [
          ...(rng() < learnedInUnshownChance
            ? [unshownLearned, unshownNew]
            : [unshownNew, unshownLearned]),
          ...shuffleArr([shownWrongDue, shownCorrectDue], rng),
        ]
      : [
          ...(rng() < wrongInShownChance
            ? [shownWrongDue, shownCorrectDue]
            : [shownCorrectDue, shownWrongDue]),
          ...shuffleArr([unshownLearned, unshownNew], rng),
        ];

    const result = [];
    const added = new Set();
    for (const bucket of bucketOrder) {
      if (!bucket.length) continue;
      const randomized = avoidRepeatedOrder(shuffleArr(bucket, rng), {
        previous,
        cycleState,
      });
      for (const id of randomized) {
        if (!added.has(id)) {
          added.add(id);
          result.push(id);
        }
      }
    }
    for (const id of shuffleArr(fallbackAllowed, rng)) {
      if (!added.has(id)) {
        added.add(id);
        result.push(id);
      }
    }
    return result;
  }

  // Deterministic queue-only mode (used by direct callers/unit tests without `isLearnedFn`)
  const dueQueued = [];
  const unqueued = [];

  if (hasSpacing) {
    for (const id of pool) {
      const state = wordSpacing.get(id);
      if (!state) {
        unqueued.push(id);
      } else if (state.nextAllowedAt <= questionIndex) {
        dueQueued.push({ id, nextAllowedAt: state.nextAllowedAt });
      }
    }
  } else {
    unqueued.push(...pool);
  }

  if (hasSpacing && dueQueued.length === 0 && unqueued.length === 0) {
    const nonPrev =
      previous >= 0 && pool.length > 1
        ? pool.filter((id) => id !== previous)
        : pool;
    let minAllowed = Infinity;
    for (const id of nonPrev) {
      const nextAt = wordSpacing.get(id)?.nextAllowedAt ?? 0;
      if (nextAt < minAllowed) minAllowed = nextAt;
    }
    const earliest = nonPrev.filter(
      (id) => (wordSpacing.get(id)?.nextAllowedAt ?? 0) === minAllowed,
    );
    return avoidRepeatedOrder(earliest, { previous, cycleState });
  }

  dueQueued.sort((a, b) => {
    const aExact = a.nextAllowedAt === questionIndex ? 0 : 1;
    const bExact = b.nextAllowedAt === questionIndex ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    return a.nextAllowedAt - b.nextAllowedAt;
  });
  let orderedDue = dueQueued.map((x) => x.id);
  if (orderedDue.length > 1 && previous >= 0) {
    orderedDue = avoidRepeatedOrder(orderedDue, { previous, cycleState });
  } else if (orderedDue.length === 1 && orderedDue[0] === previous && unqueued.length > 0) {
    orderedDue = [];
  }

  let activeUnqueued = unqueued;
  let cycleResetOrder = null;
  if (cycleState && activeUnqueued.length > 1) {
    const unseen = activeUnqueued.filter((id) => !cycleState.seenIds.has(id));
    if (unseen.length > 0) {
      activeUnqueued = unseen;
    } else {
      cycleState.prevOrder = cycleState.currentOrder.slice();
      cycleState.seenIds.clear();
      cycleState.currentOrder = [];
      cycleResetOrder = cycleState.prevOrder;
    }
  }

  const activeSet = new Set(activeUnqueued);
  const orderedRecent = [];
  const seenRecent = new Set();
  const pushRecent = (id) => {
    if (typeof id === "number" && id >= 0 && activeSet.has(id) && !seenRecent.has(id)) {
      seenRecent.add(id);
      orderedRecent.push(id);
    }
  };
  pushRecent(previous);
  if (Array.isArray(recentIds)) {
    for (const id of recentIds) pushRecent(id);
  }

  let cooledUnqueued = activeUnqueued;
  if (orderedRecent.length > 0 && activeUnqueued.length > 1) {
    const cap = Math.min(
      maxWindow,
      orderedRecent.length,
      Math.max(1, activeUnqueued.length - 3),
    );
    const excluded = new Set(orderedRecent.slice(0, cap));
    const filtered = activeUnqueued.filter((id) => !excluded.has(id));
    if (filtered.length > 0) cooledUnqueued = filtered;
  }

  const orderedRest = avoidRepeatedOrder(orderFn(cooledUnqueued), {
    previous,
    cycleState,
    avoidExactOrder: cycleResetOrder,
  });

  if (orderedDue.length > 0) {
    const dueIds = new Set(orderedDue);
    const restWithoutDue = orderedRest.filter((id) => !dueIds.has(id));
    return [...orderedDue, ...restWithoutDue];
  }
  return orderedRest;
}
