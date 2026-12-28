import { createSpeechPlayer } from "./audio.mjs";
import { buildExplorerConnectionIndex } from "./relationships.mjs";
import { renderWordConnectionsReview } from "./word-connections-ui.mjs";
import {
  highlightWordInSentence,
  renderWordExamplesReview,
} from "./word-examples-ui.mjs";
import { esc, norm } from "./utils.mjs";

export function filterExplorerWords(
  entries = [],
  { query = "", level = "all", sort = "level" } = {},
) {
  const search = norm(String(query || "").trim());
  const rows = [];
  for (let id = 0; id < entries.length; id++) {
    const entry = entries[id];
    if (!entry?.[0]) continue;
    if (level !== "all" && entry[4] !== level) continue;
    if (search && !norm(entry.join(" ")).includes(search)) continue;
    rows.push({ id, entry });
  }
  if (sort === "pinyin") {
    rows.sort(
      (a, b) =>
        norm(a.entry[1]).localeCompare(norm(b.entry[1])) || a.id - b.id,
    );
  } else {
    rows.sort((a, b) => a.entry[4].localeCompare(b.entry[4]) || a.id - b.id);
  }
  return rows;
}

export function initWordExplorer({
  entries = [],
  loadExplorerConnections = null,
  loadWordExamples = null,
  getSentenceCorpus = null,
  onStatistics = null,
} = {}) {
  const el = (id) => document.getElementById("explorer-" + id);
  const speech = createSpeechPlayer();
  const pageSize = 30;
  let page = 0,
    selectedId = -1,
    selectToken = 0,
    explorerIndex = null,
    wordExamplesByKey = null,
    corpusData = null,
    corpusLoading = null;

  // Populate HSK level counts in the filter dropdown
  const levelSelect = el("level");
  if (levelSelect?.options) {
    const counts = {};
    for (const entry of entries) {
      if (entry?.[4]) counts[entry[4]] = (counts[entry[4]] || 0) + 1;
    }
    for (const option of levelSelect.options) {
      if (option.value !== "all") {
        option.textContent = `HSK ${option.value.slice(-1)} (${counts[option.value] || 0})`;
      }
    }
  }

  async function ensureIndex() {
    if (explorerIndex) return explorerIndex;
    if (typeof loadExplorerConnections === "function") {
      try {
        explorerIndex = await loadExplorerConnections();
      } catch {
        explorerIndex = null;
      }
    }
    if (!explorerIndex) {
      explorerIndex = buildExplorerConnectionIndex(entries);
    }
    return explorerIndex;
  }

  async function ensureExamples() {
    if (wordExamplesByKey) return wordExamplesByKey;
    try {
      if (typeof loadWordExamples === "function") {
        wordExamplesByKey = await loadWordExamples();
      } else {
        const res = await fetch(
          new URL("../../data/word-example-sentences.json", import.meta.url),
        );
        const json = res.ok ? await res.json() : null;
        wordExamplesByKey = json?.by_key || null;
      }
    } catch {
      wordExamplesByKey = null;
    }
    return wordExamplesByKey;
  }

  function closeDetail() {
    selectToken++;
    selectedId = -1;
    speech.stopSpeech();
    el("view")?.classList?.remove?.("grammar-detail-open");
    if (el("detail")) el("detail").hidden = true;
    if (el("placeholder")) el("placeholder").hidden = false;
  }

  function renderCorpusExamples(entry) {
    const container = el("corpus-examples");
    const btn = el("load-more-examples");
    if (!container || !corpusData?.byWord || !corpusData?.sentences) return;
    const ids = (corpusData.byWord[entry[0]] || []).slice(0, 5);
    const rows = ids
      .map((sid) => corpusData.sentences[sid])
      .filter((r) => Array.isArray(r) && r[0]);
    if (btn) btn.hidden = true;
    if (!rows.length) {
      container.hidden = false;
      container.innerHTML =
        `<div class="review-examples-head"><span class="review-examples-title">More example sentences</span></div>` +
        `<p class="grammar-meta">No additional corpus sentences found for this word.</p>`;
      container._exampleSentences = [];
      return;
    }
    container._exampleSentences = rows.map((r) => r[0]);
    if (!container._hasCorpusPlayHandler) {
      Object.defineProperty(container, "_hasCorpusPlayHandler", {
        value: true,
        configurable: true,
      });
      container.addEventListener("click", (e) => {
        const playBtn = e.target.closest?.("[data-corpus-play]");
        if (!playBtn) return;
        const text = container._exampleSentences?.[Number(playBtn.dataset.corpusPlay)];
        if (text) speech.playSpeech(text, el("speech"));
      });
    }
    container.hidden = false;
    container.innerHTML =
      `<div class="review-examples-head"><span class="review-examples-title">More example sentences (${rows.length})</span></div>` +
      `<div class="review-examples-list">` +
      rows
        .map(
          ([zh, py = "", en = ""], idx) =>
            `<article class="review-example-item">` +
            `<div class="review-example-zh-row">` +
            `<p class="review-example-zh" lang="zh-Hans">${highlightWordInSentence(zh, entry[0])}</p>` +
            `<button type="button" class="review-example-play" data-corpus-play="${idx}" aria-label="Play sentence ${idx + 1}" title="Play sentence">🔊</button>` +
            `</div>` +
            (py ? `<p class="review-example-py" lang="zh-Latn">${esc(py)}</p>` : "") +
            (en ? `<p class="review-example-en">${esc(en)}</p>` : "") +
            `</article>`,
        )
        .join("") +
      `</div>`;
  }

  async function select(id) {
    const entry = entries[id];
    if (!entry) return;
    const token = ++selectToken;
    selectedId = id;
    speech.stopSpeech();

    const metaEl = el("meta");
    if (metaEl) {
      metaEl.textContent = `HSK ${entry[4].slice(-1)}${entry[2] ? " | " + entry[2] : ""}`;
    }
    if (el("word")) el("word").textContent = entry[0];
    if (el("pinyin")) el("pinyin").textContent = entry[1];
    if (el("meaning")) el("meaning").textContent = entry[3];
    if (el("speech")) el("speech").textContent = "";
    if (el("detail")) el("detail").hidden = false;
    if (el("placeholder")) el("placeholder").hidden = true;
    el("view")?.classList?.add?.("grammar-detail-open");

    el("list")
      ?.querySelectorAll?.("[data-explorer-id]")
      .forEach((button) =>
        button.setAttribute(
          "aria-current",
          String(Number(button.dataset.explorerId) === id),
        ),
      );

    // Reset sentence/connection panels while loading
    const exEl = el("examples");
    const corpusEl = el("corpus-examples");
    const moreBtn = el("load-more-examples");
    const connEl = el("connections");
    if (exEl) {
      exEl.hidden = true;
      exEl.innerHTML = "";
    }
    if (corpusEl) {
      corpusEl.hidden = true;
      corpusEl.innerHTML = "";
    }
    if (moreBtn) {
      moreBtn.hidden = typeof getSentenceCorpus !== "function";
      moreBtn.disabled = false;
      moreBtn.textContent = "Load more example sentences";
    }
    if (connEl) {
      connEl.hidden = true;
      connEl.innerHTML = "";
    }

    el("word")?.focus?.();

    const [byKey, idx] = await Promise.all([ensureExamples(), ensureIndex()]);
    if (token !== selectToken || selectedId !== id) return;

    if (exEl && byKey) {
      renderWordExamplesReview(exEl, {
        wordExamplesByKey: byKey,
        entries: [entry],
        onPlayAudio: (sentence) => speech.playSpeech(sentence, el("speech")),
      });
    }
    if (corpusData) {
      renderCorpusExamples(entry);
    }
    if (connEl) {
      renderWordConnectionsReview(connEl, {
        data: entries,
        explorerIndex: idx,
        primaryEntries: [entry],
        defaultOpen: true,
        onExploreWord: (targetId) => select(targetId),
        exploreLabel: "View word →",
      });
    }
  }

  function render() {
    const filtered = filterExplorerWords(entries, {
      query: el("search")?.value || "",
      level: el("level")?.value || "all",
      sort: el("sort")?.value || "level",
    });
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages - 1);
    if (el("count")) {
      el("count").textContent = `${filtered.length} of ${entries.length} words`;
    }
    if (el("list")) {
      el("list").innerHTML =
        filtered
          .slice(page * pageSize, (page + 1) * pageSize)
          .map(
            ({ id, entry }) =>
              `<button class="grammar-item" type="button" data-explorer-id="${id}" aria-current="${selectedId === id}"><span class="grammar-item-meta">HSK ${esc(entry[4].slice(-1))}${entry[2] ? " | " + esc(entry[2]) : ""}</span><strong lang="zh-Hans">${esc(entry[0])}</strong><span>${esc(entry[1])}</span><span class="grammar-item-meaning">${esc(entry[3])}</span></button>`,
          )
          .join("") ||
        '<p class="grammar-empty">No matching words. Try another level or search term.</p>';
    }
    if (el("page")) el("page").textContent = `Page ${page + 1} of ${pages}`;
    if (el("previous")) el("previous").disabled = page === 0;
    if (el("next")) el("next").disabled = page + 1 >= pages;
  }

  async function activate(targetWordId = null) {
    render();
    if (typeof targetWordId === "number" && entries[targetWordId]) {
      await select(targetWordId);
    }
  }

  for (const id of ["search", "level", "sort"]) {
    el(id)?.addEventListener(id === "search" ? "input" : "change", () => {
      page = 0;
      render();
    });
  }
  el("list")?.addEventListener("click", (event) => {
    const btn = event.target.closest?.("[data-explorer-id]");
    if (btn) select(Number(btn.dataset.explorerId));
  });
  el("back")?.addEventListener("click", () => {
    closeDetail();
    el("search")?.focus?.();
  });
  el("previous")?.addEventListener("click", () => {
    page--;
    render();
    if (el("list")) el("list").scrollTop = 0;
  });
  el("next")?.addEventListener("click", () => {
    page++;
    render();
    if (el("list")) el("list").scrollTop = 0;
  });
  el("speak")?.addEventListener("click", () => {
    const entry = entries[selectedId];
    if (entry?.[0]) speech.playSpeech(entry[0], el("speech"));
  });
  el("stats")?.addEventListener("click", () => {
    const entry = entries[selectedId];
    if (entry && typeof onStatistics === "function") onStatistics(entry);
  });
  el("load-more-examples")?.addEventListener("click", async () => {
    if (typeof getSentenceCorpus !== "function" || selectedId < 0) return;
    const btn = el("load-more-examples");
    const entry = entries[selectedId];
    const token = selectToken;
    btn.disabled = true;
    btn.textContent = "Loading example sentences…";
    try {
      if (!corpusData) {
        corpusLoading ||= getSentenceCorpus().finally(() => {
          corpusLoading = null;
        });
        corpusData = await corpusLoading;
      }
      if (token === selectToken && entries[selectedId] === entry) {
        renderCorpusExamples(entry);
      }
    } catch {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Could not load examples. Retry";
      }
    }
  });

  return {
    activate,
    selectWord: select,
    deactivate: () => speech.stopSpeech(),
  };
}
