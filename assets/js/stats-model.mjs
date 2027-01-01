import { flashcardKey } from "./flashcard-model.mjs";
import { computeWordModeScores } from "./quiz-priority.mjs";
import { norm } from "./utils.mjs";

export const QUIZ_MODES = [
  ["translation", "Hanzi → English"],
  ["character", "English → Hanzi"],
  ["pinyin", "Pinyin"],
  ["sentence", "Fill in the sentence"],
  ["zh-any", "Chinese → any language"],
  ["en-zh", "English → Chinese"],
  ["speak-translate", "Speak to translate"],
  ["speak-hanzi", "Speak to hanzi"],
];

export const GRAMMAR_MODES = [
  ["grammar-blank", "Fill in the grammar blank"],
  ["grammar-pattern", "Meaning → grammar"],
  ["ai-learn", "AI Grammar Learning"],
  ["sentence", "Sentence quiz"],
];

const grammarKeyFor = (entry) => `${entry.code}|${entry.structure}`;

const count = (value) =>
  Number.isSafeInteger(value) && value >= 0 ? value : 0;
const timestamp = (value) => {
  const parsed = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 8640000000000000
    ? parsed
    : null;
};
export const accuracy = (correct, total) =>
  total ? (correct / total) * 100 : null;

export function buildWordStats(entries, snapshot, now = Date.now()) {
  const quiz = new Map(snapshot.quiz.map((record) => [record.key, record]));
  const flashcards = new Map(
    snapshot.flashcards.map((record) => [record.key, record]),
  );
  return entries.map((entry, id) => {
    const key = flashcardKey(entry),
      q = quiz.get(key),
      f = flashcards.get(key);
    const correct = count(q?.correct),
      incorrect = count(q?.incorrect);
    const remembered = count(f?.remembered),
      again = count(f?.again);
    const reviews = Math.max(count(f?.reviews), remembered + again);
    const dueAt = f ? timestamp(f.dueAt) : null;
    const coreScores = computeWordModeScores(q);
    return {
      id,
      key,
      entry,
      practiced: correct + incorrect + reviews > 0,
      due: reviews > 0 && dueAt !== null && dueAt <= now,
      quiz: {
        correct,
        incorrect,
        total: correct + incorrect,
        accuracy: accuracy(correct, correct + incorrect),
        overallScore: coreScores.overallScore,
        coreScores,
        lastAnswered: q ? timestamp(q.lastAnswered) : null,
        lastResult: q?.lastResult || null,
        modes: QUIZ_MODES.map(([mode, label]) => {
          const right = count(q?.byMode?.[mode]?.correct),
            wrong = count(q?.byMode?.[mode]?.incorrect);
          return {
            mode,
            label,
            correct: right,
            incorrect: wrong,
            total: right + wrong,
            accuracy: accuracy(right, right + wrong),
          };
        }),
      },
      flashcards: {
        reviews,
        remembered,
        again,
        streak: count(f?.streak),
        intervalDays: count(f?.intervalDays),
        lastReviewedAt: f ? timestamp(f.lastReviewedAt) : null,
        dueAt,
        lastResult: f?.lastResult || null,
      },
    };
  });
}

export function summarizeStats(rows) {
  const summary = rows.reduce(
    (result, row) => {
      result.practiced += row.practiced ? 1 : 0;
      result.correct += row.quiz.correct;
      result.answers += row.quiz.total;
      result.reviews += row.flashcards.reviews;
      result.due += row.due ? 1 : 0;
      return result;
    },
    {
      words: rows.length,
      practiced: 0,
      correct: 0,
      answers: 0,
      reviews: 0,
      due: 0,
    },
  );
  return { ...summary, accuracy: accuracy(summary.correct, summary.answers) };
}

export function filterWordStats(
  rows,
  { query = "", level = "all", status = "all", sort = "reviewed" } = {},
) {
  const search = norm(query.trim());
  const result = rows.filter(
    (row) =>
      (level === "all" || row.entry[4] === level) &&
      (!search || norm(row.entry.join(" ")).includes(search)) &&
      (status === "all" ||
        (status === "new" && !row.practiced) ||
        (status === "practiced" && row.practiced) ||
        (status === "due" && row.due)),
  );
  const reviews = (row) => row.quiz.total + row.flashcards.reviews;
  return result.sort((a, b) => {
    if (sort === "accuracy") {
      const scoreA = a.quiz.overallScore ?? a.quiz.accuracy;
      const scoreB = b.quiz.overallScore ?? b.quiz.accuracy;
      const delta = (scoreA ?? Infinity) - (scoreB ?? Infinity);
      if (Number.isFinite(delta) && delta) return delta;
      if (scoreA === null && scoreB !== null) return 1;
      if (scoreB === null && scoreA !== null) return -1;
    } else if (sort === "due") {
      const delta = Number(b.due) - Number(a.due);
      if (delta) return delta;
      const date =
        (a.flashcards.dueAt ?? Infinity) - (b.flashcards.dueAt ?? Infinity);
      if (Number.isFinite(date) && date) return date;
      if (a.flashcards.dueAt === null && b.flashcards.dueAt !== null) return 1;
      if (b.flashcards.dueAt === null && a.flashcards.dueAt !== null) return -1;
    } else if (sort === "pinyin") {
      const delta = norm(a.entry[1]).localeCompare(norm(b.entry[1]));
      if (delta) return delta;
    } else if (reviews(a) !== reviews(b)) return reviews(b) - reviews(a);
    return a.id - b.id;
  });
}

export function buildGrammarStats(entries, records = [], now = Date.now()) {
  const byKey = new Map(
    (records || []).filter((r) => r && r.key).map((record) => [record.key, record]),
  );
  const knownModeLabels = new Map(GRAMMAR_MODES);
  return (entries || []).map((entry) => {
    const key = grammarKeyFor(entry);
    const rec = byKey.get(key) || null;
    const correct = count(rec?.correct);
    const incorrect = count(rec?.incorrect);
    const total = correct + incorrect;
    const streak = count(rec?.streak);
    const dueAt = rec ? timestamp(rec.dueAt) : null;
    const due = total > 0 && dueAt !== null && dueAt <= now;
    const rawByMode = rec?.byMode && typeof rec.byMode === "object" ? rec.byMode : {};
    const modeKeys = [
      ...GRAMMAR_MODES.map(([mode]) => mode),
      ...Object.keys(rawByMode).filter((mode) => !knownModeLabels.has(mode)),
    ];
    return {
      id: entry.id,
      key,
      entry,
      practiced: total > 0,
      due,
      correct,
      incorrect,
      total,
      accuracy: accuracy(correct, total),
      streak,
      dueAt,
      lastAnswered: rec ? timestamp(rec.lastAnswered) : null,
      lastResult: rec?.lastResult || null,
      modes: modeKeys.map((mode) => {
        const right = count(rawByMode[mode]?.correct);
        const wrong = count(rawByMode[mode]?.incorrect);
        const modeTotal = right + wrong;
        return {
          mode,
          label: knownModeLabels.get(mode) || mode,
          correct: right,
          incorrect: wrong,
          total: modeTotal,
          accuracy: accuracy(right, modeTotal),
        };
      }),
    };
  });
}

export function summarizeGrammarStats(rows = []) {
  const summary = rows.reduce(
    (result, row) => {
      result.practiced += row.practiced ? 1 : 0;
      result.correct += row.correct;
      result.answers += row.total;
      result.due += row.due ? 1 : 0;
      return result;
    },
    {
      patterns: rows.length,
      practiced: 0,
      correct: 0,
      answers: 0,
      due: 0,
    },
  );
  return { ...summary, accuracy: accuracy(summary.correct, summary.answers) };
}

export function filterGrammarStats(
  rows = [],
  { query = "", level = "all", status = "all", sort = "reviewed" } = {},
) {
  const search = norm(query.trim());
  const result = rows.filter((row) => {
    if (level !== "all" && String(row.entry.level) !== String(level)) return false;
    if (
      status === "new" && row.practiced ||
      status === "practiced" && !row.practiced ||
      status === "due" && !row.due
    ) {
      return false;
    }
    if (search) {
      const hay = norm(
        [
          row.entry.code,
          row.entry.structure,
          row.entry.meaning,
          row.entry.patternEnglish,
          row.entry.pinyin,
          row.entry.lesson,
        ]
          .filter(Boolean)
          .join(" "),
      );
      if (!hay.includes(search)) return false;
    }
    return true;
  });
  return result.sort((a, b) => {
    if (sort === "accuracy") {
      const delta = (a.accuracy ?? Infinity) - (b.accuracy ?? Infinity);
      if (Number.isFinite(delta) && delta) return delta;
      if (a.accuracy === null && b.accuracy !== null) return 1;
      if (b.accuracy === null && a.accuracy !== null) return -1;
    } else if (sort === "due") {
      const delta = Number(b.due) - Number(a.due);
      if (delta) return delta;
      const date = (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity);
      if (Number.isFinite(date) && date) return date;
      if (a.dueAt === null && b.dueAt !== null) return 1;
      if (b.dueAt === null && a.dueAt !== null) return -1;
    } else if (sort === "code") {
      return String(a.entry.code || "").localeCompare(String(b.entry.code || ""), undefined, {
        numeric: true,
      });
    } else if (a.total !== b.total) {
      return b.total - a.total;
    }
    return a.id - b.id;
  });
}
