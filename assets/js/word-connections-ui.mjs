import { esc } from "./utils.mjs";
import {
  buildExplorerConnectionIndex,
  collectAllWordConnections,
} from "./relationships.mjs";

const DEFAULT_GROUP_PREVIEW_LIMIT = 8;

const cleanWord = (s) =>
  String(s || "")
    .replace(/\d+$/, "")
    .trim();

const normReading = (s) =>
  String(s || "")
    .trim()
    .normalize("NFC")
    .toLowerCase();

/**
 * Resolves a `[word, pinyin, pos, meaning, level]` entry to its index in `data`.
 */
export function findVocabularyIndex(data, entry) {
  if (!Array.isArray(data) || !entry?.[0]) return -1;
  const targetWord = String(entry[0]).trim();
  const targetPinyin = normReading(entry[1]);
  if (targetPinyin) {
    const exact = data.findIndex(
      (d) =>
        String(d?.[0] || "").trim() === targetWord &&
        normReading(d?.[1]) === targetPinyin,
    );
    if (exact !== -1) return exact;
  }
  const byExactHanzi = data.findIndex(
    (d) => String(d?.[0] || "").trim() === targetWord,
  );
  if (byExactHanzi !== -1) return byExactHanzi;
  const cleaned = cleanWord(targetWord);
  if (!cleaned) return -1;
  return data.findIndex((d) => cleanWord(d?.[0]) === cleaned);
}

/**
 * Mounts an interactive Word Connections card inside `container` showing
 * character/reading Word connections, shared Radicals, and shared Themes
 * for one or more reviewed vocabulary entries.
 */
export function renderWordConnectionsReview(
  container,
  {
    data = [],
    explorerIndex = null,
    primaryEntries = [],
    extraEntries = [],
    allowedLevels = null,
    defaultOpen = false,
    onExploreWord = null,
    exploreLabel = "Open in Word Explorer →",
  } = {},
) {
  if (!container) return null;
  if (!Array.isArray(data) || !data.length) {
    container.hidden = true;
    container.innerHTML = "";
    return null;
  }

  const connIndex = explorerIndex || buildExplorerConnectionIndex(data);
  const seedItems = [];
  const seenSeedIds = new Set();

  const addSeed = (entry, role) => {
    const id =
      typeof entry === "number" ? entry : findVocabularyIndex(data, entry);
    if (id < 0 || id >= data.length || seenSeedIds.has(id)) return;
    seenSeedIds.add(id);
    seedItems.push({ id, entry: data[id], role });
  };

  for (const e of primaryEntries || []) addSeed(e, "target");
  for (const e of extraEntries || []) addSeed(e, "choice");

  if (!seedItems.length) {
    container.hidden = true;
    container.innerHTML = "";
    return null;
  }

  let activeWordId = seedItems[0].id;
  let activeTab = "all";
  let isOpen = Boolean(defaultOpen);
  const expandedGroups = new Set();

  function renderChipItem(item, subtitle = "") {
    const { id, entry } = item;
    return (
      `<button type="button" class="conn-peer-chip" data-conn-word-id="${id}">` +
      `<span class="conn-peer-top"><span class="conn-peer-hanzi" lang="zh-Hans">${esc(entry[0])}</span>` +
      `<span class="conn-peer-pinyin" lang="zh-Latn">${esc(entry[1])}</span>` +
      `<span class="conn-peer-lvl">HSK ${esc(entry[4].slice(-1))}</span></span>` +
      `<span class="conn-peer-meaning">${esc(entry[3])}</span>` +
      (subtitle
        ? `<span class="conn-peer-rel">${esc(subtitle)}</span>`
        : "") +
      `</button>`
    );
  }

  function renderGroupChips(items, groupKey, subtitleFn = () => "") {
    const isExpanded = expandedGroups.has(groupKey);
    const visible = isExpanded
      ? items
      : items.slice(0, DEFAULT_GROUP_PREVIEW_LIMIT);
    const remaining = items.length - visible.length;
    return (
      `<div class="conn-peer-grid">` +
      visible.map((it) => renderChipItem(it, subtitleFn(it))).join("") +
      (remaining > 0
        ? `<button type="button" class="conn-more-btn" data-conn-expand="${esc(groupKey)}">+${remaining} more</button>`
        : isExpanded && items.length > DEFAULT_GROUP_PREVIEW_LIMIT
          ? `<button type="button" class="conn-more-btn" data-conn-collapse="${esc(groupKey)}">Show fewer</button>`
          : "") +
      `</div>`
    );
  }

  function paint() {
    const entry = data[activeWordId];
    if (!entry) return;
    const detail = collectAllWordConnections(activeWordId, data, connIndex, {
      allowedLevels,
    });

    const uniqueRadIds = new Set(
      detail.radicalConnections.flatMap((g) => g.items.map((x) => x.id)),
    );
    const specificThemes = detail.themeConnections.filter((g) => !g.isBroad);
    const broadThemes = detail.themeConnections.filter((g) => g.isBroad);
    const displayedThemes = specificThemes.length
      ? specificThemes
      : broadThemes;
    const uniqueThemeIds = new Set(
      detail.themeConnections.flatMap((g) => g.items.map((x) => x.id)),
    );
    const allUniqueIds = new Set([
      ...detail.wordConnections.map((x) => x.id),
      ...uniqueRadIds,
      ...uniqueThemeIds,
    ]);

    // Build top word-switcher pills when there are multiple reviewed words or user navigated to a peer
    const switcherItems = [...seedItems];
    if (!seenSeedIds.has(activeWordId)) {
      switcherItems.push({
        id: activeWordId,
        entry,
        role: "inspected",
      });
    }
    const switcherHtml =
      switcherItems.length > 1
        ? `<div class="conn-word-switcher" role="group" aria-label="Reviewed words">` +
          switcherItems
            .map((item) => {
              const prefix =
                item.role === "choice"
                  ? "Your choice: "
                  : item.role === "inspected"
                    ? "Inspecting: "
                    : "";
              return `<button type="button" class="conn-switch-pill${item.id === activeWordId ? " active" : ""}" data-conn-word-id="${item.id}">${esc(prefix)}<span lang="zh-Hans">${esc(item.entry[0])}</span></button>`;
            })
            .join("") +
          `</div>`
        : "";

    // Radical & theme meta chips for the active word
    const metaChips = [];
    if (entry[2]) {
      metaChips.push(`<span class="meta-chip">${esc(entry[2])}</span>`);
    }
    for (const rad of connIndex.radicalsByWordId?.[activeWordId] || []) {
      const meta = connIndex.radicalMetaByKey?.get(rad);
      const label = meta
        ? `部首 ${meta.display}${meta.meaning ? " · " + meta.meaning : ""}`
        : `部首 ${rad}`;
      metaChips.push(
        `<button type="button" class="meta-chip meta-chip-radical" data-conn-tab="radical">${esc(label)}</button>`,
      );
    }
    for (const tid of connIndex.themesByWordId?.[activeWordId] || []) {
      const meta = connIndex.themeMetaById?.get(tid);
      if (!meta) continue;
      metaChips.push(
        `<button type="button" class="meta-chip meta-chip-theme" data-conn-tab="theme">主题 · ${esc(meta.label)}</button>`,
      );
    }

    const tabs = [
      { key: "all", label: `All (${allUniqueIds.size})` },
      { key: "word", label: `Word (${detail.wordConnections.length})` },
      { key: "radical", label: `Radical (${uniqueRadIds.size})` },
      { key: "theme", label: `Theme (${uniqueThemeIds.size})` },
    ];
    const tabsHtml =
      `<div class="linked-tabs" role="tablist" aria-label="Word connection categories">` +
      tabs
        .map(
          (t) =>
            `<button type="button" role="tab" aria-selected="${activeTab === t.key}" class="linked-tab${activeTab === t.key ? " active" : ""}" data-conn-tab="${t.key}">${esc(t.label)}</button>`,
        )
        .join("") +
      `</div>`;

    const sections = [];

    if (activeTab === "all" || activeTab === "word") {
      sections.push(
        `<div class="linked-section">` +
          `<div class="linked-group-heading"><span>Word connections (${detail.wordConnections.length})</span></div>` +
          (detail.wordConnections.length
            ? renderGroupChips(
                detail.wordConnections,
                `w:${activeWordId}`,
                (it) => it.relations.join(", "),
              )
            : `<p class="linked-empty">No character-containment or alternate-reading links.</p>`) +
          `</div>`,
      );
    }

    if (activeTab === "all" || activeTab === "radical") {
      if (!detail.radicalConnections.length) {
        sections.push(
          `<div class="linked-section"><div class="linked-group-heading"><span>Same radical (0)</span></div><p class="linked-empty">No shared radical words.</p></div>`,
        );
      } else {
        for (const group of detail.radicalConnections) {
          const title = `部首 ${group.display}${group.meaning ? " · " + group.meaning : ""}${group.pinyin ? " (" + group.pinyin + ")" : ""} (${group.items.length})`;
          sections.push(
            `<div class="linked-section">` +
              `<div class="linked-group-heading"><span>${esc(title)}</span></div>` +
              (group.items.length
                ? renderGroupChips(
                    group.items,
                    `r:${activeWordId}:${group.radical}`,
                  )
                : `<p class="linked-empty">No other words share this radical.</p>`) +
              `</div>`,
          );
        }
      }
    }

    if (activeTab === "all" || activeTab === "theme") {
      const themesToShow =
        activeTab === "theme" ? detail.themeConnections : displayedThemes;
      if (!themesToShow.length) {
        sections.push(
          `<div class="linked-section"><div class="linked-group-heading"><span>Same theme (0)</span></div><p class="linked-empty">No shared theme words.</p></div>`,
        );
      } else {
        for (const group of themesToShow) {
          sections.push(
            `<div class="linked-section">` +
              `<div class="linked-group-heading"><span>主题 · ${esc(group.label)} (${group.items.length})</span></div>` +
              (group.items.length
                ? renderGroupChips(group.items, `t:${activeWordId}:${group.id}`)
                : `<p class="linked-empty">No other words share this theme.</p>`) +
              `</div>`,
          );
        }
        if (
          activeTab === "all" &&
          specificThemes.length > 0 &&
          broadThemes.length > 0
        ) {
          const broadCount = new Set(
            broadThemes.flatMap((g) => g.items.map((x) => x.id)),
          ).size;
          sections.push(
            `<div class="linked-section">` +
              `<button type="button" class="conn-more-btn" data-conn-tab="theme">View broad functional group (${broadCount} words)</button>` +
              `</div>`,
          );
        }
      }
    }

    const exploreBtnHtml =
      typeof onExploreWord === "function"
        ? `<button type="button" class="conn-explore-btn" data-conn-explore="${activeWordId}">${esc(exploreLabel)}</button>`
        : "";

    container.hidden = false;
    container.innerHTML =
      `<details class="conn-review-details"${isOpen ? " open" : ""}>` +
      `<summary class="conn-review-summary">` +
      `<span class="conn-review-summary-title">🔗 Word connections` +
      ` <span class="conn-review-badge">${allUniqueIds.size} linked</span></span>` +
      `<span class="conn-review-summary-sub">${detail.wordConnections.length} word · ${uniqueRadIds.size} radical · ${uniqueThemeIds.size} theme</span>` +
      `</summary>` +
      `<div class="conn-review-body">` +
      switcherHtml +
      `<div class="conn-active-bar">` +
      `<div class="conn-active-word">` +
      `<strong class="conn-active-hanzi" lang="zh-Hans">${esc(entry[0])}</strong>` +
      `<span class="conn-active-pinyin" lang="zh-Latn">${esc(entry[1])}</span>` +
      `<span class="conn-active-meaning">${esc(entry[3])}</span>` +
      `<span class="conn-peer-lvl">HSK ${esc(entry[4].slice(-1))}</span>` +
      `</div>` +
      exploreBtnHtml +
      `</div>` +
      (metaChips.length
        ? `<div class="word-meta-chips">${metaChips.join("")}</div>`
        : "") +
      tabsHtml +
      `<div class="conn-sections">${sections.join("")}</div>` +
      `</div>` +
      `</details>`;
  }

  if (!container._hasConnReviewHandler) {
    Object.defineProperty(container, "_hasConnReviewHandler", {
      value: true,
      configurable: true,
    });
    container.addEventListener("toggle", (e) => {
      if (e.target?.classList?.contains?.("conn-review-details")) {
        container._connState?.setOpen(Boolean(e.target.open));
      }
    }, true);
    container.addEventListener("click", (e) => {
      const state = container._connState;
      if (!state) return;
      const exploreBtn = e.target.closest?.("[data-conn-explore]");
      if (exploreBtn) {
        e.preventDefault();
        state.explore(Number(exploreBtn.dataset.connExplore));
        return;
      }
      const tabBtn = e.target.closest?.("[data-conn-tab]");
      if (tabBtn) {
        e.preventDefault();
        state.setTab(tabBtn.dataset.connTab);
        return;
      }
      const expBtn = e.target.closest?.("[data-conn-expand]");
      if (expBtn) {
        e.preventDefault();
        state.expand(expBtn.dataset.connExpand, true);
        return;
      }
      const colBtn = e.target.closest?.("[data-conn-collapse]");
      if (colBtn) {
        e.preventDefault();
        state.expand(colBtn.dataset.connCollapse, false);
        return;
      }
      const wordBtn = e.target.closest?.("[data-conn-word-id]");
      if (wordBtn) {
        e.preventDefault();
        state.selectWord(Number(wordBtn.dataset.connWordId));
      }
    });
  }

  const controller = {
    selectWord(nextId) {
      if (nextId >= 0 && nextId < data.length) {
        activeWordId = nextId;
        isOpen = true;
        paint();
      }
    },
    setTab(nextTab) {
      activeTab = nextTab;
      isOpen = true;
      paint();
    },
    expand(key, open) {
      if (open) expandedGroups.add(key);
      else expandedGroups.delete(key);
      isOpen = true;
      paint();
    },
    setOpen(open) {
      isOpen = open;
    },
    explore(id) {
      if (typeof onExploreWord === "function" && id >= 0 && id < data.length) {
        onExploreWord(id);
      }
    },
  };
  Object.defineProperty(container, "_connState", {
    value: controller,
    configurable: true,
    writable: true,
  });

  paint();
  return controller;
}
