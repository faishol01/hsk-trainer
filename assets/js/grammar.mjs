import {
  parseGrammarTSV,
  loadGrammarEntries,
  loadGrammarMeta,
  attachGrammarMeta,
  filterGrammar,
  grammarCounts,
  splitGrammarExamples,
} from "./grammar-model.mjs";
import { highlightGrammarInExample } from "./grammar-quiz.mjs";
import { createSpeechPlayer } from "./audio.mjs";
import { esc } from "./utils.mjs";

export function initGrammarExplorer({ onTrainGrammar } = {}) {
  const el = (id) => document.getElementById("grammar-" + id);
  const speech = createSpeechPlayer();
  let entries = null,
    loading = null,
    page = 0,
    selected = null;
  const pageSize = 30;
  function closeDetail() {
    selected = null;
    speech.stopSpeech();
    el("view").classList.remove("grammar-detail-open");
    el("detail").hidden = true;
    el("placeholder").hidden = false;
  }
  function select(id) {
    const entry = entries?.find((row) => row.id === id);
    if (!entry) return;
    selected = entry;
    speech.stopSpeech();
    el("structure").textContent =
      entry.structure || entry.meaning || `Grammar ${entry.code}`;
    el("structure").lang = entry.structure ? "zh-Hans" : "en";
    el("meta").textContent = `HSK ${entry.level} | ${entry.code}`;
    const subtitle = entry.patternEnglish || entry.pinyin || entry.structureEnglish || "";
    el("pinyin").textContent = subtitle;
    el("pinyin").hidden = !subtitle;
    el("meaning").textContent =
      entry.meaning || "No English equivalent supplied.";
    const exampleLines = splitGrammarExamples(entry.example);
    const pinyinLines = splitGrammarExamples(entry.examplePinyin);
    const translationLines = splitGrammarExamples(entry.translation);
    const subPatterns = Array.isArray(entry.subPatterns) ? entry.subPatterns : [];
    const grammarNotes = Array.isArray(entry.grammarNotes) ? entry.grammarNotes : [];
    const showSubBadge = new Set(subPatterns).size > 1;
    if (exampleLines.length) {
      el("example").innerHTML = exampleLines
        .map((line, idx) => {
          const py =
            pinyinLines.length === exampleLines.length ? pinyinLines[idx] : "";
          const en =
            translationLines.length === exampleLines.length
              ? translationLines[idx]
              : translationLines[idx] || "";
          const sub = showSubBadge && subPatterns[idx] ? subPatterns[idx] : "";
          const note = grammarNotes[idx] || "";
          return `<span class="grammar-example-line"><span class="grammar-example-content">${sub ? `<span class="grammar-sub-badge" lang="zh-Hans">${esc(sub)}</span>` : ""}<span class="grammar-example-text" lang="zh-Hans">${highlightGrammarInExample({ structure: entry.structure, example: line, subPattern: subPatterns[idx] || "", meaning: entry.meaning })}</span>${py ? `<span class="grammar-example-py" lang="zh-Latn">${esc(py)}</span>` : ""}${en ? `<span class="grammar-example-en">${esc(en)}</span>` : ""}${note ? `<span class="grammar-example-note">${esc(note)}</span>` : ""}</span><button type="button" class="grammar-learn-audio-btn" data-grammar-play-line="${idx}" aria-label="Play example ${idx + 1}">🔊</button></span>`;
        })
        .join("");
    } else {
      el("example").textContent = "No example supplied.";
    }
    el("example-pinyin").textContent =
      pinyinLines.length && pinyinLines.length === exampleLines.length
        ? ""
        : entry.examplePinyin;
    el("translation").textContent =
      translationLines.length && translationLines.length === exampleLines.length
        ? ""
        : entry.translation;
    el("speech").textContent = "";
    el("speak").disabled = !entry.example;
    if (el("train")) el("train").disabled = false;
    el("detail").hidden = false;
    el("placeholder").hidden = true;
    el("list")
      .querySelectorAll("[data-grammar-id]")
      .forEach((button) =>
        button.setAttribute(
          "aria-current",
          String(Number(button.dataset.grammarId) === id),
        ),
      );
    el("view").classList.add("grammar-detail-open");
    el("structure").focus();
  }
  function render() {
    if (!entries) return;
    const filtered = filterGrammar(entries, {
      query: el("search").value,
      level: el("level").value,
    });
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages - 1);
    el("count").textContent =
      `${filtered.length} of ${entries.length} grammar entries`;
    el("list").innerHTML =
      filtered
        .slice(page * pageSize, (page + 1) * pageSize)
        .map(
          (entry) =>
            `<button class="grammar-item" type="button" data-grammar-id="${entry.id}" aria-current="${selected?.id === entry.id}"><span class="grammar-item-meta">HSK ${entry.level} | ${esc(entry.code)}</span><strong lang="zh-Hans">${esc(entry.structure || entry.meaning || `Grammar ${entry.code}`)}</strong><span>${esc(entry.patternEnglish || entry.pinyin || entry.structureEnglish || "")}</span><span class="grammar-item-meaning">${esc(entry.meaning)}</span></button>`,
        )
        .join("") ||
      '<p class="grammar-empty">No grammar matches. Try another level or search term.</p>';
    el("page").textContent = `Page ${page + 1} of ${pages}`;
    el("previous").disabled = page === 0;
    el("next").disabled = page + 1 >= pages;
    if (selected && !filtered.some((entry) => entry.id === selected.id))
      closeDetail();
  }
  async function activate() {
    if (entries) {
      render();
      return;
    }
    if (loading) return loading;
    el("status").textContent = "Loading grammar entries...";
    el("retry").hidden = true;
    loading = (async () => {
      try {
        const [rawEntries, meta] = await Promise.all([
          loadGrammarEntries(),
          loadGrammarMeta(),
        ]);
        entries = attachGrammarMeta(rawEntries, meta);
        const counts = grammarCounts(entries);
        for (const option of el("level").options) {
          if (option.value !== "all")
            option.textContent = `HSK ${option.value} (${counts[option.value]})`;
        }
        el("status").textContent =
          "Choose a grammar pattern to see its explanation and example.";
        el("controls").hidden = false;
        render();
      } catch (error) {
        el("status").textContent =
          "Could not load the grammar file. Check your connection and try again.";
        el("retry").hidden = false;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }
  for (const id of ["search", "level"])
    el(id).addEventListener(id === "search" ? "input" : "change", () => {
      page = 0;
      render();
    });
  el("list").addEventListener("click", (event) => {
    const button = event.target.closest("[data-grammar-id]");
    if (button) select(Number(button.dataset.grammarId));
  });
  el("back").addEventListener("click", () => {
    closeDetail();
    el("search").focus();
  });
  el("previous").addEventListener("click", () => {
    page--;
    render();
    el("list").scrollTop = 0;
  });
  el("next").addEventListener("click", () => {
    page++;
    render();
    el("list").scrollTop = 0;
  });
  el("retry").addEventListener("click", activate);
  el("speak").addEventListener("click", () => {
    if (selected?.example) speech.playSpeech(selected.example, el("speech"));
  });
  el("train")?.addEventListener("click", () => {
    if (selected && typeof onTrainGrammar === "function") {
      onTrainGrammar(selected);
    }
  });
  el("example")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-grammar-play-line]");
    if (!btn || !selected?.example) return;
    const lines = splitGrammarExamples(selected.example);
    const line = lines[Number(btn.dataset.grammarPlayLine)];
    if (line) speech.playSpeech(line, el("speech"));
  });
  el("practice-quiz")?.addEventListener("click", () => {
    const grammarTab = document.querySelector('input[name="quiz-type"][value="grammar"]');
    if (grammarTab) {
      grammarTab.checked = true;
      grammarTab.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const chosenLevel = el("level")?.value;
    if (chosenLevel && chosenLevel !== "all") {
      document.querySelectorAll(".grammar-quiz-level").forEach((cb) => {
        cb.checked = cb.value === chosenLevel;
      });
    }
    window.location.hash = "#quiz";
  });
  return { activate, deactivate: () => speech.stopSpeech() };
}
