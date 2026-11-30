import { esc } from "./utils.mjs";
import {
  createWordProgressStore,
  createFlashcardStore,
  readProgressSnapshot,
} from "./progress.mjs";
import { quizToQ } from "./flashcard-model.mjs";
import { createSpeechPlayer, speakWithWebSpeech } from "./audio.mjs";
import {
  buildPinyinDistractors,
  normalizePinyinInput,
  parseCharacterRelationshipsTSV,
  splitPinyinSyllables,
} from "./pinyin-utils.mjs";
import { classifyWordPriority, orderByPriority } from "./quiz-priority.mjs";

const normalizeHanziAnswer = (s) =>
  String(s || "")
    .normalize("NFKC")
    .replace(/\d+$/, "")
    .replace(/[\s\p{P}\p{S}]+/gu, "");

export function makeQuizEngine(
  data,
  neighborSets,
  { getCharShapeMap = () => null } = {},
) {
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
  const textTokens = data.map((d) => tokens(d[3]));
  const choose = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      let j = Math.floor(Math.random() * (i + 1));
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
  function score(i, j, mode) {
    let a = data[i],
      b = data[j],
      score = neighborSets[i].has(j) ? 7 : 0;
    if (a[4] === b[4]) score += 1.5;
    if (a[0] !== b[0] && [...a[0]].some((c) => b[0].includes(c))) score += 2;
    let ap = strip(a[1]),
      bp = strip(b[1]);
    if (ap && bp) {
      if (ap === bp) score += mode === "pinyin" ? 16 : 4;
      else if (ap.slice(0, 2) === bp.slice(0, 2)) score += 2;
    }
    let overlap = 0;
    for (const x of textTokens[i]) if (textTokens[j].has(x)) overlap++;
    score += Math.min(overlap, 3) * 3;
    return score + Math.random() * 1.8;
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
      now = Date.now(),
      rng = Math.random,
    } = {},
  ) {
    if (mode === "mix") mode = choose(["translation", "character", "pinyin"]);
    const pool = eligible.filter(
      (i) =>
        data[i][0] &&
        data[i][1] &&
        data[i][3] &&
        (mode === "character" || readings.get(data[i][0]).size === 1),
    );
    if (pool.length < 4) return null;
    const baseCandidates = pool.filter((i) => i !== previous);
    const candidates =
      flashcardMap || wordProgressMap
        ? orderByPriority(
            baseCandidates,
            (i) =>
              classifyWordPriority(data[i], {
                flashcardMap,
                wordProgressMap,
                now,
              }),
            rng,
          )
        : shuffle(baseCandidates);
    for (const id of candidates) {
      let correct = answer(data[id], mode),
        seen = new Set([correct.toLocaleLowerCase()]);
      let options = [{ id, text: correct, correct: true, entry: data[id] }];

      if (mode === "pinyin") {
        // Mix-and-match distractors across: different tone (even non-real word),
        // same/shared syllables from another word, and visually similar character shapes
        const targetSylCount = splitPinyinSyllables(correct).length;
        const mixed = buildPinyinDistractors(data[id], {
          poolEntries: pool.map((idx) => ({ idx, entry: data[idx] })),
          pinyinLookup,
          charShapeMap: charShapeMap || getCharShapeMap?.() || null,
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
        // Fallback: same-syllable-count real words if needed
        if (options.length < 4) {
          const sameLen = pool
            .filter(
              (j) =>
                j !== id &&
                data[j][0] !== data[id][0] &&
                splitPinyinSyllables(data[j][1]).length === targetSylCount,
            )
            .map((j) => ({ j, s: score(id, j, mode) }))
            .sort((a, b) => b.s - a.s);
          for (const item of sameLen) {
            const value = answer(data[item.j], mode),
              key = value.toLocaleLowerCase();
            if (!seen.has(key)) {
              seen.add(key);
              options.push({ id: item.j, text: value, correct: false, entry: data[item.j] });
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
              (mode !== "character" ||
                data[j][3].trim().toLowerCase() !==
                  data[id][3].trim().toLowerCase()) &&
              answer(data[j], mode).toLocaleLowerCase() !==
                correct.toLocaleLowerCase(),
          )
          .map((j) => ({ j, s: score(id, j, mode) }))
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
      }
      if (options.length === 4)
        return {
          id,
          mode,
          prompt: mode === "character" ? data[id][3] : data[id][0],
          options: shuffle(options),
          entry: data[id],
        };
    }
    return null;
  }
  return { question };
}

export function makeSentenceQuiz(data, neighborSets, sentenceData) {
  const readingCounts = new Map();
  const wordsByChar = new Map();
  data.forEach((d) => {
    if (!readingCounts.has(d[0])) readingCounts.set(d[0], new Set());
    readingCounts.get(d[0]).add(d[1].toLowerCase().trim());
    if (!wordsByChar.has(d[0])) wordsByChar.set(d[0], d);
  });
  const choose = (a) => a[Math.floor(Math.random() * a.length)];
  const shuffle = (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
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
  function pinyinHint(pinyin, entries) {
    const chars = [...pinyin],
      map = [],
      flat = [];
    chars.forEach((c, i) => {
      for (const a of norm(c)) {
        flat.push(a);
        map.push(i);
      }
    });
    let text = flat.join(""),
      spans = [];
    for (const entry of entries) {
      let term = norm(entry[1]);
      if (!term || !text.includes(term)) return null;
      let pos = 0;
      while ((pos = text.indexOf(term, pos)) !== -1) {
        spans.push([map[pos], map[pos + term.length - 1]]);
        pos += term.length;
      }
    }
    let hidden = new Set();
    for (let [a, b] of spans) for (let i = a; i <= b; i++) hidden.add(i);
    let out = "",
      was = false;
    chars.forEach((c, i) => {
      if (hidden.has(i)) {
        if (!was) out += "____";
        was = true;
      } else {
        out += c;
        was = false;
      }
    });
    return out;
  }
  function question(
    eligible,
    previous = -1,
    { flashcardMap = null, wordProgressMap = null, now = Date.now(), rng = Math.random } = {},
  ) {
    const pool = eligible.filter(
      (i) =>
        data[i][0] &&
        data[i][1] &&
        data[i][3] &&
        readingCounts.get(data[i][0]).size === 1 &&
        sentenceData.byWord[data[i][0]]?.length,
    );
    if (pool.length < 4) return null;
    const base = pool.filter((i) => i !== previous);
    const all =
      flashcardMap || wordProgressMap
        ? orderByPriority(
            base,
            (i) => classifyWordPriority(data[i], { flashcardMap, wordProgressMap, now }),
            rng,
          )
        : shuffle(base);
    for (const id of all) {
      let target = data[id],
        sentences = shuffle([...sentenceData.byWord[target[0]]]);
      for (const sid of sentences) {
        let row = sentenceData.sentences[sid],
          zh = row[0],
          at = zh.indexOf(target[0]);
        if (
          at < 0 ||
          zh.indexOf(target[0], at + target[0].length) !== -1 ||
          !pinyinHint(row[1], [target])
        )
          continue;
        let blanks = [{ id, at, end: at + target[0].length }];
        if (Math.random() < 0.5) {
          let candidates = shuffle(
            pool.filter(
              (j) =>
                j !== id && data[j][0] !== target[0] && zh.includes(data[j][0]),
            ),
          );
          for (const j of candidates) {
            let w = data[j][0],
              pos = zh.indexOf(w);
            if (
              pos < 0 ||
              zh.indexOf(w, pos + w.length) !== -1 ||
              !(pos + w.length <= at || pos >= at + target[0].length) ||
              !pinyinHint(row[1], [target, data[j]])
            )
              continue;
            blanks.push({ id: j, at: pos, end: pos + w.length });
            break;
          }
        }
        blanks.sort((a, b) => a.at - b.at);
        let entries = blanks.map((x) => data[x.id]),
          correct = entries.map((d) => d[0]);
        let alternatives = blanks.map((b) =>
          shuffle(pool.filter((j) => !correct.includes(data[j][0])))
            .map((j) => ({
              j,
              score:
                (neighborSets[b.id].has(j) ? 8 : 0) +
                (data[j][4] === data[b.id][4] ? 2 : 0) +
                (norm(data[j][1]).slice(0, 2) ===
                norm(data[b.id][1]).slice(0, 2)
                  ? 2
                  : 0) +
                Math.random(),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 12)
            .map((x) => data[x.j][0]),
        );
        if (alternatives.some((a) => new Set(a).size < 3)) continue;
        let variants = [correct];
        for (let k = 0; variants.length < 4 && k < 20; k++) {
          let copy = correct.slice(),
            idx = k % copy.length;
          copy[idx] = alternatives[idx][k % alternatives[idx].length];
          if (copy.length === 2 && k % 3 === 2)
            copy[1 - idx] =
              alternatives[1 - idx][(k + 3) % alternatives[1 - idx].length];
          if (!variants.some((v) => v.join("\u0000") === copy.join("\u0000")))
            variants.push(copy);
        }
        if (variants.length < 4) continue;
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
          return shuffle(picked);
        });
        return {
          id,
          mode: "sentence",
          prompt,
          blanks: correct,
          entry: target,
          entries,
          sentence: row,
          pinyinHint: pinyinHint(row[1], entries),
          blankOptions,
          options: shuffle(
            variants.map((v, i) => {
              const matched = v
                .map((w) => wordsByChar.get(w))
                .filter(Boolean);
              return {
                text: v.join(" / "),
                correct: i === 0,
                entry: matched[0] || null,
                entries: matched,
              };
            }),
          ),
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
  getSentenceCorpus,
  network,
  isLayoutFixed = () => false,
  bindLaunch = true,
  onClose,
}) {
  let charShapeMap = null,
    charShapePromise = null,
    wordProgressMap = new Map(),
    flashcardMap = new Map();

  function ensureCharShapeMap() {
    if (charShapeMap) return Promise.resolve(charShapeMap);
    if (!charShapePromise) {
      charShapePromise = fetch(
        new URL("../../data/character-relationships.tsv", import.meta.url),
      )
        .then((res) => (res.ok ? res.text() : ""))
        .then((text) => {
          charShapeMap = text ? parseCharacterRelationshipsTSV(text) : new Map();
          return charShapeMap;
        })
        .catch(() => {
          charShapePromise = null;
          return null;
        });
    }
    return charShapePromise;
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

  const sentenceQuiz = makeSentenceQuiz(data, neighborSets, localSentenceData);
  const quizEngine = makeQuizEngine(data, neighborSets, {
      getCharShapeMap: () => charShapeMap,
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
  const progressStore = createWordProgressStore(window.indexedDB, cloudReady);
  const flashcardStore = createFlashcardStore(window.indexedDB, cloudReady);
  let quizCurrent = null,
    quizLast = -1,
    quizCorrect = 0,
    quizTotal = 0,
    questionStartTime = Date.now(),
    hintUsed = false;

  function getSelectedModes() {
    const checked = [
      ...document.querySelectorAll(".quiz-mode-option:checked"),
    ].map((el) => el.value);
    if (checked.length > 0) return checked;
    if (quizMode?.value) {
      return quizMode.value === "mix"
        ? ["translation", "character", "pinyin", "sentence"]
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
    const mode = modes[Math.floor(Math.random() * modes.length)];
    let question = null;
    if (mode === "sentence") {
      if (!sentenceAIQueue.length) {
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
      question =
        sentenceAIQueue.shift() ||
        sentenceQuiz.question(eligible, quizLast, {
          flashcardMap,
          wordProgressMap,
        });
      if (sentenceAILevels.length) maybePrefetchSentences();
    } else {
      question = quizEngine.question(mode, eligible, quizLast, {
        flashcardMap,
        wordProgressMap,
        charShapeMap,
      });
    }
    quizNext.hidden = true;
    if (!question) {
      document.querySelector("#quiz-setup-error").textContent =
        "Not enough distinct words match these levels. Select more levels to continue.";
      return false;
    }
    document.querySelector("#quiz-setup-error").textContent = "";
    quizCurrent = question;
    quizLast = question.id ?? -1;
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
    let hints =
      question.mode === "sentence"
        ? `<div class="quiz-hints">${question.pinyinHint ? `<button type="button" data-hint="pinyin">Show pinyin</button>` : ""}${question.sentence?.[2] ? `<button type="button" data-hint="translation">Show translation</button>` : ""}</div>${question.pinyinHint ? `<p id="quiz-hint-pinyin" class="quiz-meta" hidden>${esc(question.pinyinHint)}</p>` : ""}${question.sentence?.[2] ? `<p id="quiz-hint-translation" class="quiz-meta" hidden>${esc(question.sentence[2])}</p>` : ""}`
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
                  `<div class="quiz-text-field"><label for="quiz-blank-${bi}">${question.blanks.length > 1 ? `Blank ${bi + 1}` : "Missing word"}</label><input id="quiz-blank-${bi}" class="quiz-text-input" data-vocab-blank="${bi}" type="text" lang="zh-Hans" autocomplete="off" placeholder="输入中文…" /></div>`,
              )
              .join("")}
            <button type="submit" class="quiz-text-submit">Check answer</button>
          </form>`
        : `<form class="quiz-text-form" data-vocab-text-form>
            <div class="quiz-text-field">
              <label for="quiz-text-answer">${question.mode === "character" ? "Chinese characters" : "Pinyin with tones"}</label>
              <input id="quiz-text-answer" class="quiz-text-input" type="text" autocomplete="off" ${question.mode === "character" ? 'lang="zh-Hans" placeholder="输入中文…"' : 'placeholder="e.g. xue2xi2 or xuéxí"'} />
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
    quizBody.innerHTML = `<p class="quiz-prompt-label">${label}</p><div class="quiz-prompt">${esc(question.prompt)}</div>${hints}${answerArea}<p class="quiz-feedback" aria-live="polite"></p><div id="quiz-vocab-audio" hidden><button type="button" class="grammar-speak-btn" data-vocab-speak="1">🔊 Play</button></div><div id="quiz-sentence-explain" class="grammar-quiz-card" hidden></div>`;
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
    grammarSpeech.stopSpeech();
    sentenceAISpeech.stopSpeech();
    quizSetup.hidden = false;
    quizTest.hidden = true;
    if (quizGrammar) quizGrammar.hidden = true;
    if (quizTranslate) quizTranslate.hidden = true;
    translateRun++; // cancel any pending AI translation request
    sentenceAIGen++; // cancel any pending AI sentence prefetch
    sentenceAIQueue = [];
    sentenceAIPrefetch = null;
    sentenceAILevels = [];
    sentenceUsedBlanks = new Map();
    quizCurrent = null;
    quizLast = -1;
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
        fetch(new URL("../../data/hsk-1-6-grammar.tsv", import.meta.url)).then(
          (res) => {
            if (!res.ok) throw new Error("Could not load grammar data.");
            return res.text();
          },
        ),
      ])
        .then(async ([quizMod, modelMod, tsvText]) => {
          const entries = modelMod.parseGrammarTSV(tsvText);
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
    const hints = [];
    if (q.mode === "grammar-blank" || q.mode === "grammar-example") {
      if (e.examplePinyin) hints.push(`<button type="button" data-g-hint="pinyin">Show pinyin</button>`);
      if (e.translation) hints.push(`<button type="button" data-g-hint="translation">Show translation</button>`);
      if (q.mode === "grammar-example") {
        hints.push(`<button type="button" data-g-speak="example">🔊 Listen</button>`);
      }
    } else if (q.mode === "grammar-meaning") {
      if (e.pinyin) hints.push(`<button type="button" data-g-hint="pinyin">Show pinyin</button>`);
      if (e.example) hints.push(`<button type="button" data-g-hint="example">Show example</button>`);
    } else if (q.mode === "grammar-pattern") {
      if (e.translation) hints.push(`<button type="button" data-g-hint="translation">Show example translation</button>`);
    }
    const hintPanels = `
      ${e.examplePinyin || e.pinyin ? `<p id="g-hint-pinyin" class="quiz-meta" hidden>${esc(q.mode === "grammar-meaning" ? e.pinyin : e.examplePinyin)}</p>` : ""}
      ${e.translation ? `<p id="g-hint-translation" class="quiz-meta" hidden>${esc(e.translation)}</p>` : ""}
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
    if (speakBtn && grammarCurrent?.entry?.example) {
      grammarSpeech.playSpeech(grammarCurrent.entry.example, grammarSpeechEl);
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
      explainEl.innerHTML = `
        <div class="grammar-quiz-card-head">
          <span class="grammar-quiz-card-title" lang="zh-Hans">${esc(entry.structure)}</span>
          <span class="grammar-quiz-card-meta">HSK ${esc(entry.level)} · ${esc(entry.code)}</span>
        </div>
        ${entry.pinyin ? `<p class="quiz-meta" lang="zh-Latn">${esc(entry.pinyin)}</p>` : ""}
        <p><strong>Meaning:</strong> ${esc(entry.meaning)}</p>
        <p class="grammar-quiz-example" lang="zh-Hans">${quizMod.highlightGrammarInExample(entry)}</p>
        ${entry.examplePinyin ? `<p class="quiz-meta" lang="zh-Latn">${esc(entry.examplePinyin)}</p>` : ""}
        ${entry.translation ? `<p class="quiz-meta">${esc(entry.translation)}</p>` : ""}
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
        excludeBlankKeys: used.keys,
        excludePositions: used.positions,
      },
    );
    if (!reused) return;
    // Insert spaced a few questions ahead so the same sentence isn't immediately repeated
    const minIdx = Math.min(2, sentenceAIQueue.length);
    const maxIdx = Math.min(5, sentenceAIQueue.length);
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
    if (val === "translate" || val === "grammar") return val;
    return "choice";
  }

  function updateQuizType() {
    const type = getQuizType();
    const choice = document.querySelector("#quiz-choice-settings");
    const grammar = document.querySelector("#quiz-grammar-settings");
    const translate = document.querySelector("#quiz-translate-settings");
    const wordLevels = document.querySelector("#quiz-word-levels");
    const sentenceRow = document.querySelector("#quiz-sentence-row");
    if (choice) choice.hidden = type !== "choice";
    if (grammar) grammar.hidden = type !== "grammar";
    if (translate) translate.hidden = type !== "translate";
    if (wordLevels) wordLevels.hidden = type === "grammar";
    if (sentenceRow) sentenceRow.hidden = true;
    const start = document.querySelector("#quiz-start");
    if (start) {
      start.textContent =
        type === "grammar"
          ? "Start grammar quiz"
          : type === "translate"
            ? "Start AI session"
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
      <textarea id="translate-answer" class="translate-answer" rows="3" ${isHanziAnswer ? 'lang="zh-Hans"' : ""} placeholder="${isSpeakHanzi ? "听一听，用中文写…" : isHanziAnswer ? "用中文写…" : "Type your translation in any language…"}">${esc(translateAnswers[translateIndex])}</textarea>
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
    grammarSpeech.stopSpeech();
    sentenceAISpeech.stopSpeech();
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
    if (question.mode === "sentence") {
      const inputs = [...form.querySelectorAll("[data-vocab-blank]")];
      isCorrect = true;
      inputs.forEach((input, idx) => {
        const ok =
          normalizeHanziAnswer(input.value) ===
          normalizeHanziAnswer(question.blanks[idx]);
        if (!ok) isCorrect = false;
        input.disabled = true;
        input.classList.add(ok ? "correct" : "wrong");
      });
    } else {
      const input = form.querySelector("#quiz-text-answer");
      if (!input || input.disabled) return;
      const d = question.entry;
      isCorrect =
        question.mode === "character"
          ? normalizeHanziAnswer(input.value) === normalizeHanziAnswer(d[0])
          : normalizePinyinInput(input.value) === normalizePinyinInput(d[1]);
      input.disabled = true;
      input.classList.add(isCorrect ? "correct" : "wrong");
    }

    quizTotal++;
    if (isCorrect) quizCorrect++;
    quizScore.textContent = `Score: ${quizCorrect} / ${quizTotal}`;
    const responseTime = Math.max(0, (Date.now() - questionStartTime) / 1000);
    const qQuiz = quizToQ({
      correct: isCorrect,
      time: responseTime,
      usedHint: hintUsed,
      type: "typed",
    });
    const d = question.entry;
    const timeFormatted = `${responseTime.toFixed(1)}s`;
    quizBody.querySelector(".quiz-feedback").textContent =
      (isCorrect ? "Correct. " : "Not quite. ") +
      (question.mode === "sentence"
        ? `Answer: ${question.blanks.join(" / ")}`
        : `${d[0]} · ${d[1]} · ${d[3]}`) +
      ` (Score: ${qQuiz}/5 · ${timeFormatted}${hintUsed ? " · hint used" : ""})`;
    renderSentenceExplainCard(question);
    recordSentenceGrammarIfPresent(question, isCorrect);
    maybeReuseSentenceQuestion(question, isCorrect);
    quizNext.hidden = false;
    quizNext.focus();
    quizWordProgress.textContent = "Saving word progress…";
    const entries = question.entries || (d ? [d] : []);
    Promise.all([
      ...entries.map((entry) =>
        progressStore.record(entry, question.mode, isCorrect, {
          qScore: qQuiz,
          time: responseTime,
          usedHint: hintUsed,
        }),
      ),
      ...entries.map((entry) =>
        flashcardStore.record(entry, qQuiz, { isQuiz: true }),
      ),
    ])
      .then((saved) => {
        const quizEntries = updateCachedWordProgress(saved, entries.length);
        if (quizCurrent === question) {
          quizWordProgress.textContent = quizEntries
            .map(
              (v) =>
                `${v.word}: ${v.correct} correct · ${v.incorrect} incorrect`,
            )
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
      let el = quizBody.querySelector("#quiz-hint-" + hint.dataset.hint);
      el.hidden = !el.hidden;
      if (!el.hidden) hintUsed = true;
      hint.textContent =
        (el.hidden ? "Show " : "Hide ") +
        (hint.dataset.hint === "pinyin" ? "pinyin" : "translation");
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
        const isCorrect = question.blankSelections.every(
          (sel, idx) => question.blankOptions[idx]?.[sel]?.correct,
        );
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
        quizBody.querySelector(".quiz-feedback").textContent =
          (isCorrect ? "Correct. " : "Not quite. ") +
          question.sentence[0] +
          ` (Score: ${qQuiz}/4 · ${timeFormatted}${hintUsed ? " · hint used" : ""})`;
        renderSentenceExplainCard(question);
        recordSentenceGrammarIfPresent(question, isCorrect);
        maybeReuseSentenceQuestion(question, isCorrect);
        quizNext.hidden = false;
        quizNext.focus();
        quizWordProgress.textContent = "Saving word progress…";
        const entries = question.entries || [];
        Promise.all([
          ...entries.map((entry) =>
            progressStore.record(entry, question.mode, isCorrect, {
              qScore: qQuiz,
              time: responseTime,
              usedHint: hintUsed,
            }),
          ),
          ...entries.map((entry) =>
            flashcardStore.record(entry, qQuiz, { isQuiz: true }),
          ),
        ])
          .then((saved) => {
            const quizEntries = updateCachedWordProgress(saved, entries.length);
            if (quizCurrent === question) {
              quizWordProgress.textContent = quizEntries
                .map(
                  (v) =>
                    `${v.word}: ${v.correct} correct · ${v.incorrect} incorrect`,
                )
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
    recordSentenceGrammarIfPresent(question, chosen.correct);
    maybeReuseSentenceQuestion(question, chosen.correct);
    quizNext.hidden = false;
    quizNext.focus();
    quizWordProgress.textContent = "Saving word progress…";
    const entries = question.entries || (d ? [d] : []);
    Promise.all([
      ...entries.map((entry) =>
        progressStore.record(entry, question.mode, chosen.correct, {
          qScore: qQuiz,
          time: responseTime,
          usedHint: hintUsed,
        }),
      ),
      ...entries.map((entry) =>
        flashcardStore.record(entry, qQuiz, { isQuiz: true }),
      ),
    ])
      .then((saved) => {
        const quizEntries = updateCachedWordProgress(saved, entries.length);
        if (quizCurrent === question) {
          quizWordProgress.textContent = quizEntries
            .map(
              (v) =>
                `${v.word}: ${v.correct} correct · ${v.incorrect} incorrect`,
            )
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
  });
  return { open: openQuiz, close: closeQuiz };
}
