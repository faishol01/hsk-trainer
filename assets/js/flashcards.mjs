import {
  flashcardKey,
  flashcardCandidates,
  prioritizeFlashcards,
} from "./flashcard-model.mjs";
import { createFlashcardStore } from "./progress.mjs";
import { createSpeechPlayer } from "./audio.mjs";
import { buildExplorerConnectionIndex } from "./relationships.mjs";
import { renderWordConnectionsReview } from "./word-connections-ui.mjs";
import { renderWordExamplesReview } from "./word-examples-ui.mjs";

export function initFlashcards(
  entries,
  cloudReady,
  {
    bindLaunch = true,
    onClose,
    loadExplorerConnections = null,
    loadWordExamples = null,
    onExploreWord = null,
  } = {},
) {
  const el = (id) => document.getElementById("flashcard-" + id);
  const overlay = el("overlay"),
    launch = document.getElementById("flashcard-open");
  const setup = el("setup"),
    review = el("review"),
    summary = el("summary");
  const store = createFlashcardStore(window.indexedDB, cloudReady);
  const speech = createSpeechPlayer();
  let progress = new Map(),
    queue = [],
    current = null;
  let ready = false,
    saving = false,
    revealed = false,
    attempts = 0,
    rememberedCount = 0,
    generation = 0,
    revealToken = 0,
    cachedExplorerIndex = null,
    cachedWordExamples = null,
    wordExamplesPromise = null;
  const activeMode = () =>
    el("mode")?.value === "en-hanzi" ? "en-hanzi" : "hanzi-en";

  function clearConnectionsPanel() {
    revealToken++;
    const examplesEl = el("examples");
    if (examplesEl) {
      examplesEl.hidden = true;
      examplesEl.innerHTML = "";
    }
    const connEl = el("connections");
    if (connEl) {
      connEl.hidden = true;
      connEl.innerHTML = "";
    }
  }

  function ensureWordExamplesMap() {
    if (cachedWordExamples) return Promise.resolve(cachedWordExamples);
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
          cachedWordExamples = byKey || null;
          return cachedWordExamples;
        })
        .catch(() => {
          wordExamplesPromise = null;
          return null;
        });
    }
    return wordExamplesPromise;
  }

  async function showExamplesForEntry(entry, token) {
    const examplesEl = el("examples");
    if (!examplesEl || !entry) return;
    const byKey = await ensureWordExamplesMap();
    if (token !== revealToken || !revealed || current !== entry || !byKey) return;
    renderWordExamplesReview(examplesEl, {
      wordExamplesByKey: byKey,
      entries: [entry],
      onPlayAudio: (sentence) => speech.playSpeech(sentence, el("speech")),
    });
  }

  async function showConnectionsForEntry(entry) {
    const connEl = el("connections");
    if (!entry) return;
    const token = ++revealToken;
    showExamplesForEntry(entry, token);
    if (!connEl) return;
    let explorerIndex = cachedExplorerIndex;
    if (!explorerIndex) {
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
      cachedExplorerIndex = explorerIndex;
    }
    if (token !== revealToken || !revealed || current !== entry) return;
    renderWordConnectionsReview(connEl, {
      data: entries,
      explorerIndex,
      primaryEntries: [entry],
      defaultOpen: false,
      onExploreWord,
    });
  }
  const selectedLevels = () =>
    new Set(
      [...document.querySelectorAll(".flashcard-level:checked")].map(
        (input) => input.value,
      ),
    );
  function storageStatus(message, error = false) {
    el("storage").textContent = message;
    el("storage").dataset.error = String(error);
  }
  function updateSetup() {
    const levels = selectedLevels();
    const selected = entries.filter((entry) => levels.has(entry[4]));
    const candidates = flashcardCandidates(
      entries,
      progress,
      levels,
      el("scope").value,
    );
    const newCount = selected.filter(
      (entry) => !progress.has(flashcardKey(entry)),
    ).length;
    const dueCount = selected.filter((entry) => {
      const previous = progress.get(flashcardKey(entry));
      return previous && previous.dueAt <= Date.now();
    }).length;
    el("start").disabled = !ready || candidates.length === 0;
    el("stats").textContent = !levels.size
      ? "Choose at least one HSK level to begin."
      : !ready
        ? "Loading saved progress..."
        : `${selected.length} words selected | ${newCount} new | ${dueCount} due | ${candidates.length} available for review` +
          (candidates.length
            ? ""
            : el("scope").value === "due-only" && newCount > 0
              ? ". No cards are due right now. Choose New and due cards or All cards to practice."
              : ". Nothing is due. Choose all cards to practice now.");
  }
  function showSetup() {
    clearConnectionsPanel();
    setup.hidden = false;
    review.hidden = true;
    summary.hidden = true;
    current = null;
    queue = [];
    updateSetup();
    document.querySelector(".flashcard-level").focus();
  }
  async function open() {
    generation++;
    const token = generation;
    overlay.hidden = false;
    launch.setAttribute("aria-expanded", "true");
    ready = false;
    showSetup();
    storageStatus("Loading saved flashcard progress...");
    try {
      const records = await store.readAll();
      if (token !== generation) return;
      progress = new Map(records.map((record) => [record.key, record]));
      ready = true;
      storageStatus(
        "Progress is saved on this device. Cloud sync uploads it when you are signed in.",
      );
    } catch (error) {
      if (token !== generation) return;
      // Do not overwrite existing records with an empty in-memory history.
      ready = false;
      storageStatus(
        "Could not load browser storage. Close and reopen flashcards to retry. Progress has not been changed.",
        true,
      );
    }
    updateSetup();
  }
  function close({ force = false, notify = true } = {}) {
    if (saving && !force) return;
    if (force) setSaving(false);
    clearConnectionsPanel();
    speech.stopSpeech();
    generation++;
    overlay.hidden = true;
    document.body.classList.remove("flashcard-active");
    launch.setAttribute("aria-expanded", "false");
    if (notify && onClose) onClose();
    else if (notify) launch.focus();
    // vis-network handles the viewport change when its container becomes visible.
    window.dispatchEvent(new Event("resize"));
  }
  function finish(completed) {
    clearConnectionsPanel();
    speech.stopSpeech();
    setup.hidden = true;
    review.hidden = true;
    summary.hidden = false;
    current = null;
    el("summary-title").textContent = completed
      ? "Review complete"
      : "Review ended";
    el("summary-text").textContent =
      `${rememberedCount} cards remembered | ${attempts} ratings saved. Your next review will use your saved schedule.`;
    el("another").focus();
  }
  function showCard() {
    clearConnectionsPanel();
    speech.stopSpeech();
    const speechStatus = el("speech");
    if (speechStatus) speechStatus.textContent = "";
    current = queue[0];
    if (!current) {
      finish(true);
      return;
    }
    revealed = false;
    el("answer").hidden = true;
    el("ratings").hidden = true;
    el("reveal").hidden = false;
    el("reveal").setAttribute("aria-expanded", "false");
    const isEnToHanzi = activeMode() === "en-hanzi";
    const wordEl = el("word");
    const answerWordEl = el("answer-word");
    const meaningEl = el("meaning");
    const posEl = el("pos");
    const levelLabel = "HSK " + current[4].slice(-1);
    if (isEnToHanzi) {
      wordEl.textContent = current[3];
      wordEl.setAttribute("lang", "en");
      wordEl.classList?.add?.("flashcard-word-en");
      el("level-tag").textContent = current[2]
        ? `${levelLabel} · ${current[2]}`
        : levelLabel;
      if (answerWordEl) {
        answerWordEl.textContent = current[0];
        answerWordEl.hidden = false;
      }
      if (meaningEl) meaningEl.hidden = true;
    } else {
      wordEl.textContent = current[0];
      wordEl.setAttribute("lang", "zh-Hans");
      wordEl.classList?.remove?.("flashcard-word-en");
      el("level-tag").textContent = levelLabel;
      if (answerWordEl) {
        answerWordEl.textContent = "";
        answerWordEl.hidden = true;
      }
      if (meaningEl) meaningEl.hidden = false;
    }
    el("pinyin").textContent = current[1];
    if (meaningEl) meaningEl.textContent = current[3];
    if (posEl) posEl.textContent = current[2];
    el("session-count").textContent =
      `${queue.length} cards remaining | ${rememberedCount} remembered`;
    const saved = progress.get(flashcardKey(current));
    el("word-progress").textContent = saved
      ? `${saved.reviews} previous reviews | ${saved.remembered} remembered | ${saved.again} review again`
      : "New card";
    el("reveal").focus();
  }
  function reveal() {
    if (!current || saving || revealed) return;
    revealed = true;
    el("answer").hidden = false;
    el("ratings").hidden = false;
    el("reveal").hidden = true;
    el("reveal").setAttribute("aria-expanded", "true");
    showConnectionsForEntry(current);
    el("again").focus();
  }
  function setSaving(next) {
    saving = next;
    ["again", "hard", "remembered", "easy", "speak", "close", "end"].forEach(
      (id) => {
        const button = el(id);
        if (button) button.disabled = next;
      },
    );
    review.setAttribute("aria-busy", String(next));
  }
  async function rate(grade) {
    if (!current || !revealed || saving) return;
    const isRemembered =
      typeof grade === "number" ? grade >= 3 : Boolean(grade);
    const entry = current,
      token = generation;
    setSaving(true);
    storageStatus("Saving flashcard progress...");
    try {
      const updated = await store.record(entry, grade);
      if (token !== generation) return;
      progress.set(updated.key, updated);
      attempts++;
      queue.shift();
      if (isRemembered) rememberedCount++;
      else queue.push(entry);
      setSaving(false);
      storageStatus(
        "Progress saved. " +
          (isRemembered
            ? `Next review in ${updated.intervalDays} ${updated.intervalDays === 1 ? "day" : "days"}.`
            : "This card will appear again in this session."),
      );
      showCard();
    } catch (error) {
      if (token !== generation) return;
      setSaving(false);
      storageStatus(
        "Could not save this rating. Your card has not advanced. Please try again.",
        true,
      );
    }
  }

  window.addEventListener("hsk-progress-changed", async (event) => {
    if (overlay.hidden) return;
    if (event.detail?.accountChanged) {
      setSaving(false);
      open();
      return;
    }
    const token = generation;
    try {
      const records = await store.readAll();
      if (token !== generation) return;
      progress = new Map(records.map((record) => [record.key, record]));
      if (!setup.hidden) updateSetup();
    } catch {
      storageStatus(
        "Could not refresh progress. Close and reopen flashcards to retry.",
        true,
      );
    }
  });

  launch.disabled = false;
  if (bindLaunch) launch.addEventListener("click", open);
  el("close").addEventListener("click", close);
  document
    .querySelectorAll(".flashcard-level")
    .forEach((input) => input.addEventListener("change", updateSetup));
  el("scope").addEventListener("change", updateSetup);
  el("start").addEventListener("click", () => {
    if (!ready) return;
    const candidates = flashcardCandidates(
      entries,
      progress,
      selectedLevels(),
      el("scope").value,
    );
    // Prioritize due cards first (sorted by overdueness), with new cards shuffled
    queue = prioritizeFlashcards(candidates, progress, Date.now(), {
      shuffleNew: true,
    });
    const limit = el("limit").value;
    if (limit !== "all") queue = queue.slice(0, Number(limit));
    if (!queue.length) {
      updateSetup();
      return;
    }
    attempts = rememberedCount = 0;
    setup.hidden = true;
    summary.hidden = true;
    review.hidden = false;
    showCard();
  });
  el("reveal").addEventListener("click", reveal);
  el("speak")?.addEventListener("click", () => {
    if (current?.[0]) speech.playSpeech(current[0], el("speech"));
  });
  el("again").addEventListener("click", () => rate(1));
  el("hard")?.addEventListener("click", () => rate(3));
  el("remembered").addEventListener("click", () => rate(4));
  el("easy")?.addEventListener("click", () => rate(5));
  el("end").addEventListener("click", () => {
    if (!saving) finish(false);
  });
  el("another").addEventListener("click", showSetup);
  document.addEventListener("keydown", (event) => {
    if (overlay.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (review.hidden || saving) return;
    if (!revealed) {
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        reveal();
      }
    } else {
      const inConnections = Boolean(
        event.target?.closest?.("#flashcard-connections, #flashcard-examples"),
      );
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        if (current?.[0]) speech.playSpeech(current[0], el("speech"));
      } else if (event.key === "1") {
        event.preventDefault();
        rate(1);
      } else if (event.key === "2") {
        event.preventDefault();
        rate(3);
      } else if (
        event.key === "3" ||
        (!inConnections && (event.key === " " || event.key === "Enter"))
      ) {
        event.preventDefault();
        rate(4);
      } else if (event.key === "4") {
        event.preventDefault();
        rate(5);
      }
    }
  });
  return { open, close, stopSpeech: () => speech.stopSpeech() };
}
