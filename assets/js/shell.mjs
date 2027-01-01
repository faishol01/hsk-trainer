import { ensureCloudSync } from "./cloud-service.mjs";

export const FEATURES = [
  "explorer",
  "statistics",
  "flashcards",
  "quiz",
  "cloud",
  "grammar",
  "story",
];
export const PAGE_NAMES = {
  home: "HSK Study",
  explorer: "Word explorer",
  statistics: "Statistics",
  flashcards: "Flashcards",
  quiz: "Quiz",
  cloud: "Cloud sync",
  grammar: "Grammar explorer",
  story: "AI Story generator",
};
export function featureFromHash(hash) {
  const value = hash.replace(/^#\/?/, "").toLowerCase();
  return FEATURES.includes(value) ? value : "home";
}

export function initFeatureShell() {
  const views = Object.fromEntries(
    Object.entries({
      home: "feature-home",
      explorer: "explorer-view",
      statistics: "stats-view",
      flashcards: "flashcard-overlay",
      quiz: "quiz-overlay",
      cloud: "cloud-dialog",
      grammar: "grammar-view",
      story: "story-view",
    }).map(([name, id]) => [name, document.getElementById(id)]),
  );
  const status = document.getElementById("feature-status");
  const title = document.getElementById("page-title");
  let active = "home",
    generation = 0,
    common,
    commonPromise,
    quiz,
    grammar,
    explorerController,
    storyController,
    pendingStatsEntry = null,
    pendingExplorerWordId = null,
    pendingTrainGrammar = null;
  const cloudReady = ensureCloudSync();
  function navigate(feature = "home", entry = null) {
    pendingStatsEntry = feature === "statistics" ? entry : null;
    pendingExplorerWordId =
      feature === "explorer" && typeof entry === "number" ? entry : null;
    pendingTrainGrammar =
      feature === "quiz" && entry && typeof entry === "object"
        ? entry.trainGrammar || null
        : null;
    const hash = feature === "home" ? "#home" : "#" + feature;
    if (location.hash === hash) render();
    else location.hash = hash;
  }
  function ensureCommon() {
    if (!commonPromise)
      commonPromise = import("./features.mjs")
        .then((module) => {
          common = module.ensureFeatures({
            onHome: () => navigate(),
            onStatistics: (entry) => navigate("statistics", entry),
            onExploreWord: (wordId) => navigate("explorer", wordId),
            onTrainGrammar: (entry) => navigate("quiz", { trainGrammar: entry }),
          });
          return common;
        })
        .catch((error) => {
          commonPromise = null;
          throw error;
        });
    return commonPromise;
  }
  async function render() {
    const token = ++generation,
      feature = featureFromHash(location.hash);
    active = feature;
    window.dispatchEvent(new Event("hsk-feature-leaving"));
    common?.stopSpeech();
    grammar?.deactivate();
    explorerController?.deactivate?.();
    common?.flashcards.close({ force: true, notify: false });
    common?.wordStats.close();
    quiz?.close({ notify: false });
    document.body.classList.remove("quiz-active");
    document.body.classList.remove("flashcard-active");
    for (const [name, view] of Object.entries(views)) {
      view.hidden = name !== feature;
      view.inert = name === feature && feature !== "home";
      view.setAttribute(
        "aria-busy",
        String(name === feature && feature !== "home"),
      );
    }
    document.body.dataset.feature = feature;
    title.textContent = PAGE_NAMES[feature];
    document.title =
      feature === "home" ? "HSK Study" : `${PAGE_NAMES[feature]} | HSK Study`;
    document.getElementById("feature-home-link").hidden = feature === "home";
    document.getElementById("page-description").textContent =
      feature === "home" ? "Choose a study feature to get started." : "";
    status.textContent = "";
    function ready() {
      if (token !== generation) return false;
      views[feature].inert = false;
      views[feature].setAttribute("aria-busy", "false");
      status.textContent = "";
      return true;
    }
    if (feature === "home") {
      document.getElementById("feature-heading").focus();
      return;
    }
    status.textContent = `Opening ${PAGE_NAMES[feature].toLowerCase()}...`;
    try {
      if (feature === "cloud") {
        const controller = await cloudReady;
        if (!ready()) return;
        controller?.open();
      } else if (feature === "grammar") {
        if (!grammar) {
          const module = await import("./grammar.mjs");
          if (token !== generation) return;
          grammar = module.initGrammarExplorer({
            onTrainGrammar: (entry) => navigate("quiz", { trainGrammar: entry }),
          });
        }
        await grammar.activate();
        if (!ready()) return;
      } else if (feature === "story") {
        if (!storyController) {
          const module = await import("./story.mjs");
          if (token !== generation) return;
          storyController = module.initStoryView();
        }
        if (!ready()) return;
      } else {
        const shared = await ensureCommon();
        if (token !== generation) return;
        if (feature === "explorer") {
          if (!explorerController) {
            const module = await import("./word-explorer.mjs");
            if (token !== generation) return;
            explorerController = module.initWordExplorer({
              entries: shared.data,
              loadExplorerConnections: () => shared.ensureExplorerConnections(),
              loadWordExamples: () => shared.ensureWordExamples(),
              async getSentenceCorpus() {
                const source = await shared.ensureSentences();
                const rows = await source.examples.getSentenceCorpus();
                return {
                  byWord: source.localSentenceData.byWord,
                  sentences: rows,
                };
              },
              onStatistics: (entry) => navigate("statistics", entry),
            });
          }
          if (!ready()) return;
          const targetWordId = pendingExplorerWordId;
          pendingExplorerWordId = null;
          await explorerController.activate(targetWordId);
        } else if (feature === "statistics") {
          if (!ready()) return;
          shared.wordStats.open(pendingStatsEntry);
          pendingStatsEntry = null;
        } else if (feature === "flashcards") {
          if (!ready()) return;
          shared.flashcards.open();
        } else if (feature === "quiz") {
          const targetGrammar = pendingTrainGrammar;
          pendingTrainGrammar = null;
          quiz = await shared.ensureQuiz();
          if (!ready()) return;
          if (targetGrammar && typeof quiz.trainGrammar === "function") {
            quiz.trainGrammar(targetGrammar);
          } else {
            quiz.open();
          }
        }
      }
      if (token === generation) title.focus();
    } catch (error) {
      if (token !== generation) return;
      status.textContent = `Could not open ${PAGE_NAMES[feature].toLowerCase()}. Return home and try again, or refresh the page.`;
      console.error(error);
    }
  }
  for (const [id, feature] of Object.entries({
    "stats-open": "statistics",
    "flashcard-open": "flashcards",
    "quiz-open": "quiz",
    "cloud-open": "cloud",
    "story-open": "story",
  })) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.disabled = false;
    button.addEventListener("click", () => navigate(feature));
  }
  views.home.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-feature]");
    if (link && location.hash === link.getAttribute("href")) {
      event.preventDefault();
      render();
    }
  });
  window.addEventListener("hashchange", render);
  render();
  return { navigate, active: () => active };
}
