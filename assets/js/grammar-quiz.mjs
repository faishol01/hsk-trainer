// Offline HSK 1–6 Grammar Quiz engine and local IndexedDB progress store.
import { esc } from "./utils.mjs";
import { classifyGrammarPriority, orderByPriority } from "./quiz-priority.mjs";
import { stripGrammarMetaLabels } from "./grammar-model.mjs";

export const GRAMMAR_QUIZ_MODES = [
  ["grammar-blank", "Fill in the grammar blank"],
  ["grammar-pattern", "Meaning → grammar"],
];

export const grammarKey = (entry) => `${entry.code}|${entry.structure}`;

const normKey = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const isPairedStructure = (s) => /\.{2,}|…+|，|,/.test(String(s || ""));

/**
 * Extracts ordered, non-overlapping Hanzi anchor spans from `entry.structure`
 * that appear inside `entry.example`. Handles paired patterns (`只有......才......`)
 * and slash alternatives (`也/还/而且`).
 */
export function extractGrammarAnchors(entry) {
  const structure = stripGrammarMetaLabels(String(entry?.structure || ""));
  const example = String(entry?.example || "");
  if (!structure || !example) return [];

  // Split structure into groups of Hanzi (allowing `/` alternatives like 也/还/而且)
  const rawGroups = structure.match(/[\u4e00-\u9fff]+(?:\/[\u4e00-\u9fff]+)*/g);
  if (!rawGroups?.length) return [];

  const spans = [];
  let cursor = 0;

  for (const group of rawGroups) {
    const alts = group
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);

    let best = null;
    for (const alt of alts) {
      const idx = example.indexOf(alt, cursor);
      if (idx >= 0 && (!best || idx < best.start || (idx === best.start && alt.length > best.text.length))) {
        best = { text: alt, start: idx, end: idx + alt.length };
      }
    }
    if (best) {
      spans.push(best);
      cursor = best.end;
    }
  }

  return spans;
}

/**
 * Replaces matched grammar anchor spans in `entry.example` with `____`.
 * Returns `null` if no anchor from `entry.structure` appears in `entry.example`.
 */
export function makeBlankedSentence(entry) {
  const spans = extractGrammarAnchors(entry);
  if (!spans.length) return null;
  const example = String(entry.example || "");
  let prompt = "";
  let cursor = 0;
  for (const span of spans) {
    prompt += example.slice(cursor, span.start) + " ____ ";
    cursor = span.end;
  }
  prompt += example.slice(cursor);
  prompt = prompt.replace(/\s{2,}/g, " ").trim();
  return { prompt, spans };
}

/** Returns escaped HTML for `entry.example` with the matched grammar anchors highlighted. */
export function highlightGrammarInExample(entry) {
  const example = String(entry?.example || "");
  const spans = extractGrammarAnchors(entry);
  if (!spans.length) return esc(example);
  let html = "";
  let cursor = 0;
  for (const span of spans) {
    html += esc(example.slice(cursor, span.start));
    html += `<mark class="grammar-highlight">${esc(example.slice(span.start, span.end))}</mark>`;
    cursor = span.end;
  }
  html += esc(example.slice(cursor));
  return html;
}

function shuffleArray(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pickPrioritized(candidates, progressMap, now, rng) {
  const ordered = orderByPriority(
    candidates,
    (e) => classifyGrammarPriority(e, { grammarProgressMap: progressMap, now }),
    rng,
  );
  return ordered[0] || candidates[0];
}

/**
 * Builds an interactive Grammar Quiz engine over parsed entries from `hsk-1-6-grammar.tsv`.
 */
export function makeGrammarQuizEngine(entries = []) {
  const blankCache = new Map();
  const getBlank = (entry) => {
    if (!blankCache.has(entry.id)) {
      blankCache.set(entry.id, makeBlankedSentence(entry));
    }
    return blankCache.get(entry.id);
  };

  function distractorScore(target, candidate, rng) {
    let score = 0;
    const lvlDiff = Math.abs(target.level - candidate.level);
    if (lvlDiff === 0) score += 6;
    else if (lvlDiff === 1) score += 3;
    if (isPairedStructure(target.structure) === isPairedStructure(candidate.structure)) {
      score += 3;
    }
    const lenDiff = Math.abs(target.structure.length - candidate.structure.length);
    if (lenDiff <= 3) score += 1.5;
    return score + rng() * 2.5;
  }

  function optionTextFor(entry, mode) {
    return mode === "grammar-meaning" ? entry.meaning : entry.structure;
  }

  function question(
    mode,
    levels,
    { previousId = -1, progressMap = null, now = Date.now(), rng = Math.random } = {},
  ) {
    const levelSet = new Set(
      (Array.isArray(levels) ? levels : [...levels]).map((l) => Number(l)),
    );
    const eligible = entries.filter((e) => {
      if (!levelSet.has(e.level)) return false;
      if (!e.structure || !e.meaning || !e.example) return false;
      if (mode === "grammar-blank" && !getBlank(e)) return false;
      return true;
    });
    if (eligible.length < 4) return null;

    const pool =
      eligible.length > 1 ? eligible.filter((e) => e.id !== previousId) : eligible;
    const target = pickPrioritized(pool, progressMap, now, rng);

    const correctText = optionTextFor(target, mode);
    const seenTexts = new Set([normKey(correctText)]);
    const seenStructs = new Set([normKey(target.structure)]);
    const seenMeanings = new Set([normKey(target.meaning)]);

    const distractorCandidates = entries
      .filter((c) => {
        if (c.id === target.id || !c.structure || !c.meaning) return false;
        if (seenStructs.has(normKey(c.structure))) return false;
        if (seenMeanings.has(normKey(c.meaning))) return false;
        if (seenTexts.has(normKey(optionTextFor(c, mode)))) return false;
        // Avoid distractors whose exact Chinese structure also appears in the prompt sentence
        if (mode === "grammar-blank" || mode === "grammar-example") {
          const anchors = extractGrammarAnchors({
            structure: c.structure,
            example: target.example,
          });
          const rawGroups = c.structure.match(/[\u4e00-\u9fff]+(?:\/[\u4e00-\u9fff]+)*/g) || [];
          if (rawGroups.length > 0 && anchors.length === rawGroups.length) {
            return false;
          }
        }
        return true;
      })
      .map((c) => ({ entry: c, s: distractorScore(target, c, rng) }))
      .sort((a, b) => b.s - a.s);

    const textLang = mode === "grammar-meaning" ? "en" : "zh-Hans";
    const options = [
      {
        id: target.id,
        text: correctText,
        textLang,
        correct: true,
        entry: target,
      },
    ];

    for (const item of distractorCandidates) {
      const c = item.entry;
      const t = optionTextFor(c, mode);
      const tKey = normKey(t);
      const sKey = normKey(c.structure);
      const mKey = normKey(c.meaning);
      if (seenTexts.has(tKey) || seenStructs.has(sKey) || seenMeanings.has(mKey)) {
        continue;
      }
      seenTexts.add(tKey);
      seenStructs.add(sKey);
      seenMeanings.add(mKey);
      options.push({
        id: c.id,
        text: t,
        textLang,
        correct: false,
        entry: c,
      });
      if (options.length === 4) break;
    }

    if (options.length < 4) return null;

    let prompt = target.structure;
    let promptLang = "zh-Hans";
    if (mode === "grammar-blank") {
      prompt = getBlank(target).prompt;
      promptLang = "zh-Hans";
    } else if (mode === "grammar-pattern") {
      prompt = target.meaning;
      promptLang = "en";
    } else if (mode === "grammar-example") {
      prompt = target.example;
      promptLang = "zh-Hans";
    }

    return {
      id: target.id,
      key: grammarKey(target),
      mode,
      entry: target,
      prompt,
      promptLang,
      options: shuffleArray(options, rng),
    };
  }

  return { question };
}

/** Post-answer option detail HTML revealing complementary grammar metadata. */
export function grammarOptionDetailHTML(option, mode) {
  const e = option?.entry;
  if (!e) return "";
  if (mode === "grammar-meaning") {
    return `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(e.structure)}</span>${e.pinyin ? ` <span class="quiz-option-pinyin" lang="zh-Latn">${esc(e.pinyin)}</span>` : ""} · HSK ${esc(e.level)}`;
  }
  return `${e.pinyin ? `<span class="quiz-option-pinyin" lang="zh-Latn">${esc(e.pinyin)}</span> · ` : ""}<span class="quiz-option-meaning">${esc(e.meaning)}</span> · HSK ${esc(e.level)}`;
}

/** Local IndexedDB store (`hsk-grammar-quiz`) for per-grammar-pattern progress. */
export function createGrammarProgressStore(indexedDBApi) {
  let dbPromise;
  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!indexedDBApi) {
          reject(new Error("IndexedDB unavailable"));
          return;
        }
        const request = indexedDBApi.open("hsk-grammar-quiz", 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("grammarProgress")) {
            request.result.createObjectStore("grammarProgress", {
              keyPath: "key",
            });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error || new Error("Grammar progress database unavailable"));
        request.onblocked = () => reject(new Error("Grammar progress database blocked"));
      }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  async function readAll() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("grammarProgress", "readonly");
      const req = tx.objectStore("grammarProgress").getAll();
      tx.oncomplete = () =>
        resolve(new Map((req.result || []).map((r) => [r.key, r])));
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("Could not read grammar progress"));
    });
  }

  async function record(entry, mode, correct) {
    const db = await open();
    const key = grammarKey(entry);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("grammarProgress", "readwrite");
      const store = tx.objectStore("grammarProgress");
      const get = store.get(key);
      let updated;
      get.onsuccess = () => {
        const old = get.result || {
          key,
          code: entry.code,
          structure: entry.structure,
          level: entry.level,
          correct: 0,
          incorrect: 0,
          byMode: {},
        };
        old.correct += correct ? 1 : 0;
        old.incorrect += correct ? 0 : 1;
        const by = old.byMode[mode] || { correct: 0, incorrect: 0 };
        by.correct += correct ? 1 : 0;
        by.incorrect += correct ? 0 : 1;
        old.byMode[mode] = by;
        old.lastResult = correct ? "correct" : "incorrect";
        const now = Date.now();
        old.lastAnswered = new Date(now).toISOString();
        const prevStreak = typeof old.streak === "number" ? old.streak : 0;
        if (correct) {
          const nextStreak = prevStreak + 1;
          const intervalDays =
            nextStreak === 1
              ? 1
              : nextStreak === 2
                ? 6
                : Math.min(90, 6 * 2 ** (nextStreak - 2));
          old.streak = nextStreak;
          old.dueAt = now + intervalDays * 86400000;
        } else {
          old.streak = 0;
          old.dueAt = now + 300000;
        }
        updated = old;
        store.put(old);
      };
      tx.oncomplete = () => resolve(updated);
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("Could not save grammar progress"));
    });
  }

  return { open, readAll, record };
}
