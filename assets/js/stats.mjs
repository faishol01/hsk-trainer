import { readGrammarProgress, readProgressSnapshot } from "./progress.mjs";
import { flashcardKey } from "./flashcard-model.mjs";
import {
  attachGrammarMeta,
  loadGrammarEntries,
  loadGrammarMeta,
} from "./grammar-model.mjs";
import {
  buildGrammarStats,
  buildWordStats,
  filterGrammarStats,
  filterWordStats,
  summarizeGrammarStats,
  summarizeStats,
} from "./stats-model.mjs";
import { esc } from "./utils.mjs";

const percent = (value) =>
  value === null ? "Not answered" : `${Math.round(value * 10) / 10}%`;
const compactPercent = (value) =>
  value === null ? "–" : `${Math.round(value * 10) / 10}%`;
const coreScoreLine = (coreScores) => {
  if (!coreScores) return "";
  return `EN→汉 ${compactPercent(coreScores.character?.score)} · 汉→EN ${compactPercent(coreScores.translation?.score)} · Pīnyīn ${compactPercent(coreScores.pinyin?.score)}`;
};
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const date = (value) =>
  value === null ? "Never" : dateFormatter.format(value);
const metric = (label, value) =>
  `<div class="stats-metric"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
const lastQuiz = (value) =>
  value === "correct"
    ? "Correct"
    : value === "incorrect"
      ? "Incorrect"
      : "No answer yet";
const lastFlashcard = (value) =>
  value === "remembered"
    ? "Remembered"
    : value === "again"
      ? "Review again"
      : "Not reviewed";

export function initWordStats({
  entries,
  cloudReady,
  indexedDBApi = window.indexedDB,
  bindLaunch = true,
  onNavigate,
  onTrainGrammar,
  onClose,
}) {
  const el = (id) => document.getElementById("stats-" + id);
  const view = el("view"),
    launch = el("open"),
    wordLaunch = document.getElementById("word-stats");
  const pageSize = 50;
  let rows = [],
    grammarEntries = null,
    grammarRows = [],
    selected = null,
    detailKey = null,
    grammarDetailKey = null,
    activeTab = "vocab",
    page = 0,
    grammarPage = 0,
    generation = 0;

  function nextReview(row) {
    if (!row.flashcards.reviews) return "Not reviewed";
    if (row.due) return "Due now";
    return row.flashcards.dueAt === null
      ? "Not scheduled"
      : date(row.flashcards.dueAt);
  }
  function nextGrammarReview(row) {
    if (!row.practiced) return "Not practiced";
    if (row.due) return "Due now";
    return row.dueAt === null ? "Not scheduled" : date(row.dueAt);
  }
  function setTab(tab) {
    activeTab = tab === "grammar" ? "grammar" : "vocab";
    const isGrammar = activeTab === "grammar";
    if (el("tab-vocab")) el("tab-vocab").setAttribute("aria-selected", String(!isGrammar));
    if (el("tab-grammar")) el("tab-grammar").setAttribute("aria-selected", String(isGrammar));
    if (isGrammar) {
      if (el("content")) el("content").hidden = true;
      if (el("back")) el("back").hidden = true;
    } else if (el("grammar-content")) {
      el("grammar-content").hidden = true;
      if (el("grammar-back")) el("grammar-back").hidden = true;
    }
    refresh();
  }
  function renderGrammarDetail(row) {
    el("grammar-overview").hidden = true;
    el("grammar-detail").hidden = false;
    el("grammar-back").hidden = false;
    el("grammar-structure").textContent =
      row.entry.structure || row.entry.meaning || `Grammar ${row.entry.code}`;
    el("grammar-meta").textContent = `HSK ${row.entry.level} | ${row.entry.code}${row.entry.lesson ? ` | ${row.entry.lesson}` : ""}`;
    el("grammar-meaning").textContent =
      row.entry.patternEnglish || row.entry.meaning || "";
    el("grammar-metrics").innerHTML =
      metric("Accuracy", percent(row.accuracy)) +
      metric("Correct / answers", `${row.correct} / ${row.total}`) +
      metric("Streak", row.streak) +
      metric("Next review", nextGrammarReview(row));
    el("grammar-last").textContent =
      `Correct: ${row.correct} | Incorrect: ${row.incorrect} | Last answer: ${lastQuiz(row.lastResult)} | ${date(row.lastAnswered)}`;
    el("grammar-modes").innerHTML = row.modes
      .map(
        (mode) =>
          `<tr><th scope="row">${esc(mode.label)}</th><td>${mode.correct} / ${mode.total}</td><td>${esc(percent(mode.accuracy))}</td></tr>`,
      )
      .join("");
    el("grammar-empty").hidden = row.practiced;
    if (el("grammar-train")) el("grammar-train").disabled = false;
  }
  function renderGrammarOverview() {
    el("grammar-overview").hidden = false;
    el("grammar-detail").hidden = true;
    el("grammar-back").hidden = true;
    const filtered = filterGrammarStats(grammarRows, {
      query: el("grammar-search").value,
      level: el("grammar-level").value,
      status: el("grammar-filter").value,
      sort: el("grammar-sort").value,
    });
    const summary = summarizeGrammarStats(filtered);
    el("grammar-summary").innerHTML =
      metric("Patterns practiced", `${summary.practiced} / ${summary.patterns}`) +
      metric("Overall accuracy", percent(summary.accuracy)) +
      metric("Total answers", summary.answers) +
      metric("Due for review", summary.due);
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    grammarPage = Math.min(grammarPage, pages - 1);
    const shown = filtered.slice(grammarPage * pageSize, (grammarPage + 1) * pageSize);
    el("grammar-rows").innerHTML = shown.length
      ? shown
          .map(
            (row) =>
              `<tr><th scope="row"><button type="button" data-stats-grammar-id="${row.id}"><span lang="zh-Hans">${esc(row.entry.structure || row.entry.meaning)}</span><small>HSK ${esc(row.entry.level)} | ${esc(row.entry.code)}${row.entry.meaning ? ` · ${esc(row.entry.meaning)}` : ""}</small></button></th><td>${esc(percent(row.accuracy))}<small>${row.correct} correct / ${row.total} answers</small></td><td>${row.streak}</td><td>${esc(nextGrammarReview(row))}</td></tr>`,
          )
          .join("")
      : '<tr><td colspan="4">No grammar patterns match these filters.</td></tr>';
    el("grammar-page").textContent =
      `${filtered.length} patterns | Page ${grammarPage + 1} of ${pages}`;
    el("grammar-previous").disabled = grammarPage === 0;
    el("grammar-next").disabled = grammarPage + 1 >= pages;
  }
  function renderGrammar() {
    const row = grammarDetailKey && grammarRows.find((r) => r.key === grammarDetailKey);
    if (row) renderGrammarDetail(row);
    else renderGrammarOverview();
  }
  function renderDetail(row) {
    el("overview").hidden = true;
    el("detail").hidden = false;
    el("back").hidden = false;
    el("word").textContent = row.entry[0];
    el("reading").textContent =
      `${row.entry[1]} | HSK ${row.entry[4].slice(-1)}`;
    el("meaning").textContent = row.entry[3];
    const core = row.quiz.coreScores;
    const overallLabel =
      core?.practicedCoreModes > 0
        ? `Overall (${core.practicedCoreModes}/3)`
        : "Overall score";
    el("quiz-metrics").innerHTML =
      metric(overallLabel, percent(row.quiz.overallScore)) +
      metric("English → Hanzi", percent(core?.character?.score ?? null)) +
      metric("Hanzi → English", percent(core?.translation?.score ?? null)) +
      metric("Pinyin", percent(core?.pinyin?.score ?? null));
    el("quiz-last").textContent =
      `Correct: ${row.quiz.correct} | Incorrect: ${row.quiz.incorrect} | Last answer: ${lastQuiz(row.quiz.lastResult)} | ${date(row.quiz.lastAnswered)}`;
    el("modes").innerHTML = row.quiz.modes
      .map(
        (mode) =>
          `<tr><th scope="row">${esc(mode.label)}</th><td>${mode.correct} / ${mode.total}</td><td>${esc(percent(mode.accuracy))}</td></tr>`,
      )
      .join("");
    el("flash-metrics").innerHTML =
      metric("Reviews", row.flashcards.reviews) +
      metric("Remembered", row.flashcards.remembered) +
      metric("Review again", row.flashcards.again);
    el("flash-last").textContent =
      `Last review: ${lastFlashcard(row.flashcards.lastResult)} | ${date(row.flashcards.lastReviewedAt)}`;
    el("schedule").textContent =
      `Consecutive remembered: ${row.flashcards.streak} | Interval: ${row.flashcards.intervalDays} days | Next review: ${nextReview(row)}`;
    el("empty-word").hidden = row.practiced;
  }
  function renderOverview() {
    el("overview").hidden = false;
    el("detail").hidden = true;
    el("back").hidden = true;
    const filtered = filterWordStats(rows, {
      query: el("search").value,
      level: el("level").value,
      status: el("filter").value,
      sort: el("sort").value,
    });
    const summary = summarizeStats(filtered);
    el("summary").innerHTML =
      metric("Words practiced", `${summary.practiced} / ${summary.words}`) +
      metric("Quiz accuracy", percent(summary.accuracy)) +
      metric("Flashcard reviews", summary.reviews) +
      metric("Flashcards due", summary.due);
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages - 1);
    const shown = filtered.slice(page * pageSize, (page + 1) * pageSize);
    el("rows").innerHTML = shown.length
      ? shown
          .map(
            (row) =>
              `<tr><th scope="row"><button type="button" data-stats-id="${row.id}"><span lang="zh-Hans">${esc(row.entry[0])}</span><small>${esc(row.entry[1])} | HSK ${esc(row.entry[4].slice(-1))}</small></button></th><td>${esc(percent(row.quiz.overallScore ?? row.quiz.accuracy))}<small>${row.quiz.correct} correct / ${row.quiz.total} answers</small><small>${esc(coreScoreLine(row.quiz.coreScores))}</small></td><td>${row.flashcards.reviews} reviews<small>${row.flashcards.remembered} remembered | ${row.flashcards.again} again</small></td><td>${esc(nextReview(row))}</td></tr>`,
          )
          .join("")
      : '<tr><td colspan="4">No words match these filters.</td></tr>';
    el("page").textContent =
      `${filtered.length} words | Page ${page + 1} of ${pages}`;
    el("previous").disabled = page === 0;
    el("next").disabled = page + 1 >= pages;
  }
  function render() {
    const word = detailKey && rows.find((row) => row.key === detailKey);
    if (word) renderDetail(word);
    else renderOverview();
  }
  async function refresh() {
    if (view.hidden) return;
    const token = ++generation;
    if (activeTab === "grammar") {
      if (el("content")) el("content").hidden = true;
      if (el("back")) el("back").hidden = true;
      if (el("grammar-content")) el("grammar-content").hidden = true;
      if (el("grammar-back")) el("grammar-back").hidden = true;
      el("context").textContent = "Loading grammar progress...";
      el("message").textContent = "Loading saved grammar practice history...";
      el("message").dataset.error = "false";
      el("refresh").disabled = true;
      try {
        const [loadedEntries, records] = await Promise.all([
          grammarEntries
            ? Promise.resolve(grammarEntries)
            : Promise.all([loadGrammarEntries(), loadGrammarMeta()]).then(
                ([raw, meta]) => attachGrammarMeta(raw, meta),
              ),
          readGrammarProgress(indexedDBApi),
        ]);
        if (token !== generation || view.hidden || activeTab !== "grammar") return;
        grammarEntries = loadedEntries;
        grammarRows = buildGrammarStats(grammarEntries, records);
        el("context").textContent = "Local grammar progress on this browser";
        el("message").textContent =
          "Tracks HSK 1–6 grammar quiz and AI Grammar Learning answers saved on this device.";
        if (el("grammar-content")) el("grammar-content").hidden = false;
        renderGrammar();
      } catch {
        if (token !== generation || view.hidden || activeTab !== "grammar") return;
        grammarRows = [];
        el("context").textContent = "Grammar progress unavailable";
        el("message").textContent =
          "Could not load grammar progress. Select Refresh to try again.";
        el("message").dataset.error = "true";
      } finally {
        if (token === generation) el("refresh").disabled = false;
      }
      return;
    }
    // Hide previous account data while a new snapshot is loading.
    if (el("grammar-content")) el("grammar-content").hidden = true;
    if (el("grammar-back")) el("grammar-back").hidden = true;
    el("content").hidden = true;
    el("back").hidden = true;
    el("context").textContent = "Loading progress...";
    el("message").textContent = "Loading saved quiz and flashcard history...";
    el("message").dataset.error = "false";
    el("refresh").disabled = true;
    try {
      const snapshot = await readProgressSnapshot(indexedDBApi, cloudReady);
      if (token !== generation || view.hidden || activeTab !== "vocab") return;
      rows = buildWordStats(entries, snapshot);
      el("context").textContent = snapshot.account
        ? `Progress for ${snapshot.account.email || "your signed-in account"}`
        : "Local progress on this browser";
      el("message").textContent = snapshot.account
        ? "Includes progress available on this device. Cloud sync brings in updates from your other devices."
        : "Sign in with Cloud sync to view your account history. Local-only history stays separate until imported.";
      el("content").hidden = false;
      render();
    } catch {
      if (token !== generation || view.hidden) return;
      rows = [];
      el("context").textContent = "Progress unavailable";
      el("message").textContent =
        "Could not load progress. Select Refresh to try again. Your saved progress has not been changed.";
      el("message").dataset.error = "true";
    } finally {
      if (token === generation) el("refresh").disabled = false;
    }
  }
  function open(entry = null) {
    detailKey = entry ? flashcardKey(entry) : null;
    view.hidden = false;
    refresh();
  }
  launch.disabled = false;
  if (bindLaunch) launch.addEventListener("click", () => open());
  wordLaunch?.addEventListener("click", () => {
    if (selected) {
      if (onNavigate) onNavigate(selected);
      else open(selected);
    }
  });
  function close({ notify = false } = {}) {
    generation++;
    view.hidden = true;
    if (notify) onClose?.();
  }
  el("close").addEventListener("click", () => close({ notify: true }));
  el("refresh").addEventListener("click", refresh);
  el("back").addEventListener("click", () => {
    detailKey = null;
    renderOverview();
  });
  el("rows").addEventListener("click", (event) => {
    const button = event.target.closest("[data-stats-id]");
    const row =
      button && rows.find((row) => row.id === Number(button.dataset.statsId));
    if (row) {
      detailKey = row.key;
      renderDetail(row);
      el("back").focus();
    }
  });
  for (const id of ["search", "level", "filter", "sort"]) {
    el(id).addEventListener(id === "search" ? "input" : "change", () => {
      page = 0;
      renderOverview();
    });
  }
  el("previous").addEventListener("click", () => {
    page--;
    renderOverview();
  });
  el("next").addEventListener("click", () => {
    page++;
    renderOverview();
  });
  el("tab-vocab")?.addEventListener("click", () => setTab("vocab"));
  el("tab-grammar")?.addEventListener("click", () => setTab("grammar"));
  el("grammar-back")?.addEventListener("click", () => {
    grammarDetailKey = null;
    renderGrammarOverview();
  });
  el("grammar-rows")?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-stats-grammar-id]");
    const row =
      button &&
      grammarRows.find((r) => r.id === Number(button.dataset.statsGrammarId));
    if (row) {
      grammarDetailKey = row.key;
      renderGrammarDetail(row);
      el("grammar-back").focus();
    }
  });
  el("grammar-train")?.addEventListener("click", () => {
    const row =
      grammarDetailKey && grammarRows.find((r) => r.key === grammarDetailKey);
    if (row && typeof onTrainGrammar === "function") {
      onTrainGrammar(row.entry);
    }
  });
  for (const id of ["grammar-search", "grammar-level", "grammar-filter", "grammar-sort"]) {
    el(id)?.addEventListener(id === "grammar-search" ? "input" : "change", () => {
      grammarPage = 0;
      renderGrammarOverview();
    });
  }
  el("grammar-previous")?.addEventListener("click", () => {
    grammarPage--;
    renderGrammarOverview();
  });
  el("grammar-next")?.addEventListener("click", () => {
    grammarPage++;
    renderGrammarOverview();
  });
  window.addEventListener("hsk-progress-changed", refresh);
  window.addEventListener("hsk-progress-saved", refresh);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  return {
    open,
    close,
    setSelected(entry) {
      selected = entry;
      if (wordLaunch) wordLaunch.disabled = !entry;
    },
  };
}
