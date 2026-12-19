import { data } from "../../data/vocabulary.mjs";
import { initialPositions } from "../../data/initial-positions.mjs";
import {
  buildExplorerConnectionIndex,
  collectAllWordConnections,
  computeActiveExplorerGraph,
  sharedGroupLabels,
} from "./relationships.mjs";
import { esc, norm } from "./utils.mjs";

export function startApp({
  features,
  relations,
  explorerIndex,
  source,
  onReady,
  onError,
}) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      try {
        function finishNetworkLoading() {
          document.querySelector("#network-loading").hidden = true;
          const sidebar = document.querySelector("#sidebar");
          sidebar.inert = false;
          sidebar.removeAttribute("aria-busy");
          document.querySelector("#quiz-open").disabled = false;
          document.querySelector("#browse-words").disabled = false;
        }

        const connIndex =
          explorerIndex ||
          buildExplorerConnectionIndex(data, { wordRelations: relations });
        const { alternateReadings } = connIndex.wordRelations;

        const search = document.querySelector("#search"),
          list = document.querySelector("#list"),
          canvas = document.querySelector("#canvas"),
          connectionModeSelect = document.querySelector("#connection-mode"),
          radicalWrap = document.querySelector("#radical-filter-wrap"),
          radicalSelect = document.querySelector("#radical-filter"),
          themeWrap = document.querySelector("#theme-filter-wrap"),
          themeSelect = document.querySelector("#theme-filter"),
          linkedOnlyCheck = document.querySelector("#linked-only-filter"),
          metaChipsEl = document.querySelector("#word-meta-chips"),
          linkedTabsEl = document.querySelector("#linked-tabs");
        let selected = -1;
        let activeDetailTab = "all";

        // Populate Radical and Theme sub-filter dropdowns from the connection index
        if (radicalSelect && connIndex.radicalMetaByKey.size > 0) {
          const radOptions = [...connIndex.radicalMetaByKey.values()]
            .sort((a, b) => b.wordIds.length - a.wordIds.length || a.radical.localeCompare(b.radical))
            .map(
              (r) =>
                `<option value="${esc(r.radical)}">${esc(r.display)}${r.meaning ? " — " + esc(r.meaning) : ""} (${r.wordIds.length})</option>`,
            )
            .join("");
          radicalSelect.innerHTML = `<option value="all">All radicals (${connIndex.radicalMetaByKey.size})</option>${radOptions}`;
        }
        if (themeSelect && connIndex.themeMetaById.size > 0) {
          const allThemes = [...connIndex.themeMetaById.values()];
          const specificOpts = allThemes
            .filter((t) => !t.isBroad)
            .map(
              (t) =>
                `<option value="${esc(t.id)}">${esc(t.label)} (${t.wordIds.length})</option>`,
            )
            .join("");
          const broadOpts = allThemes
            .filter((t) => t.isBroad)
            .map(
              (t) =>
                `<option value="${esc(t.id)}">${esc(t.label)} (${t.wordIds.length})</option>`,
            )
            .join("");
          themeSelect.innerHTML =
            `<option value="all">All semantic themes</option>` +
            (specificOpts ? `<optgroup label="Semantic themes">${specificOpts}</optgroup>` : "") +
            (broadOpts ? `<optgroup label="Broad grammatical categories">${broadOpts}</optgroup>` : "");
        }

        const wordStats = features.wordStats;
        features.setSelectedGetter(() => selected);

        function syncSubfilterVisibility() {
          const mode = connectionModeSelect?.value || "word";
          if (radicalWrap) radicalWrap.hidden = mode !== "radical";
          if (themeWrap) themeWrap.hidden = mode !== "theme";
        }
        syncSubfilterVisibility();

        function readCriteria() {
          return {
            connectionMode: connectionModeSelect?.value || "word",
            selectedRadical: radicalSelect?.value || "all",
            selectedTheme: themeSelect?.value || "all",
            allowedLevels: [
              ...document.querySelectorAll(".hsk-filter:checked"),
            ].map((e) => e.value),
            readingOnly: Boolean(
              document.querySelector("#reading-filter")?.checked,
            ),
            linkedOnly: Boolean(linkedOnlyCheck?.checked),
            query: search?.value?.trim() || "",
            normFn: norm,
          };
        }

        let activeCriteria = readCriteria();
        let activeGraph = computeActiveExplorerGraph(
          data,
          connIndex,
          activeCriteria,
        );

        function modeLinkWord(mode, count) {
          const noun = count === 1 ? "link" : "links";
          if (mode === "radical") return `radical ${noun}`;
          if (mode === "theme") return `theme ${noun}`;
          return noun;
        }

        function drawList() {
          const { visibleNodes, peerCounts, connectionMode } = activeGraph;
          let matches = data
            .map((x, i) => ({ x, i }))
            .filter((v) => visibleNodes[v.i]);
          let mode = document.querySelector("#sort").value;
          if (mode === "pinyin")
            matches.sort(
              (a, b) => norm(a.x[1]).localeCompare(norm(b.x[1])) || a.i - b.i,
            );
          else if (mode === "links-desc")
            matches.sort(
              (a, b) => peerCounts[b.i] - peerCounts[a.i] || a.i - b.i,
            );
          else if (mode === "links-asc")
            matches.sort(
              (a, b) => peerCounts[a.i] - peerCounts[b.i] || a.i - b.i,
            );
          else if (mode === "level")
            matches.sort((a, b) => a.x[4].localeCompare(b.x[4]) || a.i - b.i);
          document.querySelector("#count").textContent =
            matches.length +
            " " +
            (matches.length === 1 ? "word" : "words") +
            " · " +
            activeGraph.visibleEdges.length +
            " " +
            modeLinkWord(connectionMode, activeGraph.visibleEdges.length);
          list.innerHTML = matches
            .map(
              ({ x, i }) =>
                `<button data-i="${i}" class="${i === selected ? "active" : ""}">${esc(x[0])}${alternateReadings.has(i) ? " ◈" : ""} <small>${esc(x[1])} · HSK ${esc(x[4].slice(-1))} · ${peerCounts[i]} ${modeLinkWord(connectionMode, peerCounts[i])}</small></button>`,
            )
            .join("");
        }

        if (typeof vis === "undefined") {
          document.querySelector("#network-loading").hidden = true;
          canvas.innerHTML =
            '<p class="network-error">The network library could not be loaded. Connect to the internet and reopen this file.</p>';
          document.querySelector("#title").textContent = "Network unavailable";
          drawList();
        } else {
          const palette = {
            "hsk-1": { background: "#dff3e4", border: "#45986b" },
            "hsk-2": { background: "#e2edff", border: "#5989c9" },
            "hsk-3": { background: "#f3e3f5", border: "#ac78b4" },
            "hsk-4": { background: "#fff0de", border: "#d68c4b" },
            "hsk-5": { background: "#fde4e8", border: "#c9465b" },
            "hsk-6": { background: "#dcf2f5", border: "#1f7a8c" },
          };
          function levelColor(level) {
            let c = palette[level] || palette["hsk-1"];
            return {
              ...c,
              highlight: { background: c.background, border: "#163f32" },
              hover: { background: c.background, border: "#163f32" },
            };
          }

          function edgeColorSpec(e, { isActive = false, dimmed = false } = {}) {
            if (dimmed && !isActive) {
              return { color: "#dce8de", opacity: 0.2 };
            }
            if (e.reading) {
              return {
                color: isActive ? "#8d3e9d" : "#9b56a7",
                opacity: isActive ? 1 : 0.92,
              };
            }
            if (e.mode === "radical") {
              return {
                color: isActive ? "#1d6fa5" : "#89b7d6",
                opacity: isActive ? 1 : 0.62,
              };
            }
            if (e.mode === "theme") {
              return {
                color: isActive ? "#6a3ea1" : "#b39ddb",
                opacity: isActive ? 1 : 0.62,
              };
            }
            return {
              color: isActive ? "#32945d" : "#acc7b3",
              opacity: isActive ? 1 : 0.65,
            };
          }

          function toVisEdge(e, { isActive = false, dimmed = false } = {}) {
            return {
              id: e.id,
              from: e.from,
              to: e.to,
              arrows: {
                to: { enabled: e.mode === "word" && !e.reading },
              },
              dashes: e.reading ? [6, 4] : false,
              color: edgeColorSpec(e, { isActive, dimmed }),
              width: isActive ? 2.2 : e.reading ? 2 : 1,
              label: isActive ? e.kind : "",
            };
          }

          const nodes = new vis.DataSet(
            data.map((d, i) => ({
              id: i,
              x: initialPositions[i][0],
              y: initialPositions[i][1],
              hidden: !activeGraph.visibleNodes[i],
              label:
                d[0] + (alternateReadings.has(i) ? " ◈" : "") + "\n" + d[1],
              title:
                d[0] + " · " + d[1] + " · " + d[3] + " · HSK " + d[4].slice(-1),
              color: levelColor(d[4]),
            })),
          );
          const links = new vis.DataSet(
            activeGraph.visibleEdges.map((e) => toVisEdge(e)),
          );
          const network = new vis.Network(
            canvas,
            { nodes, edges: links },
            {
              autoResize: true,
              layout: { randomSeed: 1731, improvedLayout: false },
              nodes: {
                shape: "box",
                margin: { top: 12, bottom: 12, left: 22, right: 22 },
                widthConstraint: { minimum: 100 },
                borderWidth: 1.5,
                font: {
                  face: "Arial",
                  size: 15,
                  color: "#254b35",
                  multi: false,
                },
              },
              edges: {
                smooth: false,
                arrows: { to: { scaleFactor: 0.45 } },
                font: { size: 11, background: "white", align: "middle" },
                selectionWidth: 1,
              },
              interaction: {
                hover: true,
                dragNodes: false,
                dragView: true,
                zoomView: true,
                hideEdgesOnDrag: false,
              },
              physics: {
                solver: "forceAtlas2Based",
                forceAtlas2Based: {
                  gravitationalConstant: -85,
                  centralGravity: 0.002,
                  springLength: 145,
                  springConstant: 0.1,
                  damping: 0.25,
                  avoidOverlap: 1,
                },
                stabilization: {
                  enabled: true,
                  iterations: 600,
                  updateInterval: 50,
                  fit: true,
                },
                maxVelocity: 90,
                timestep: 0.65,
                minVelocity: 0.2,
              },
            },
          );
          // Coordinates are in vis-network's canvas coordinate system, not screen pixels.
          window.getHskNodeCoordinates = () => {
            const positions = network.getPositions();
            return data.map((word, id) => ({
              id,
              word: word[0],
              pinyin: word[1],
              hsk: word[4],
              x: positions[id].x,
              y: positions[id].y,
            }));
          };

          const speakButton = document.querySelector("#speak-word"),
            speechStatus = document.querySelector("#speech-status");
          const { stopSpeech, playSpeech } = source.speech;
          speakButton.addEventListener("click", () => {
            if (selected >= 0) playSpeech(data[selected][0], speechStatus);
          });
          const {
            examplesButton,
            examplesPanel,
            showExamples,
            invalidateExamples,
          } = source.examples;
          const linkedPanel = document.querySelector("#linked-panel"),
            linkedList = document.querySelector("#linked-list");

          function renderWordMetaChips(id) {
            if (!metaChipsEl) return;
            const entry = data[id];
            const chips = [];
            if (entry[2]) {
              chips.push(
                `<span class="meta-chip">${esc(entry[2])}</span>`,
              );
            }
            for (const rad of connIndex.radicalsByWordId[id] || []) {
              const meta = connIndex.radicalMetaByKey.get(rad);
              const label = meta
                ? `部首 ${meta.display}${meta.meaning ? " · " + meta.meaning : ""}`
                : `部首 ${rad}`;
              chips.push(
                `<button type="button" class="meta-chip meta-chip-radical" data-filter-radical="${esc(rad)}" title="Filter network by radical ${esc(rad)}">${esc(label)}</button>`,
              );
            }
            for (const tid of connIndex.themesByWordId[id] || []) {
              const meta = connIndex.themeMetaById.get(tid);
              if (!meta) continue;
              chips.push(
                `<button type="button" class="meta-chip meta-chip-theme" data-filter-theme="${esc(tid)}" title="Filter network by theme ${esc(meta.label)}">主题 · ${esc(meta.label)}</button>`,
              );
            }
            metaChipsEl.innerHTML = chips.join("");
            metaChipsEl.hidden = chips.length === 0;
          }

          function renderWordCard(item, relationText) {
            const { id, entry } = item;
            return `<button type="button" class="linked-word" data-linked-id="${id}"><span class="linked-word-title">${esc(entry[0])}</span> <span class="linked-word-pinyin">${esc(entry[1])}</span><div class="linked-word-meaning">${esc(entry[3])}</div><div class="linked-word-meta">HSK ${esc(entry[4].slice(-1))}${relationText ? " · " + esc(relationText) : ""}</div></button>`;
          }

          function renderLinkedPanel(id) {
            const word = data[id];
            const detail = collectAllWordConnections(id, data, connIndex, {
              allowedLevels: activeCriteria.allowedLevels,
            });
            const uniqueRadIds = new Set(
              detail.radicalConnections.flatMap((g) => g.items.map((x) => x.id)),
            );
            const uniqueThemeIds = new Set(
              detail.themeConnections.flatMap((g) => g.items.map((x) => x.id)),
            );
            const allUniqueIds = new Set([
              ...detail.wordConnections.map((x) => x.id),
              ...uniqueRadIds,
              ...uniqueThemeIds,
            ]);

            document.querySelector("#linked-panel-title").textContent =
              "Linked to " + word[0];
            document.querySelector("#linked-summary").textContent =
              `${detail.wordConnections.length} word · ${uniqueRadIds.size} radical · ${uniqueThemeIds.size} theme (${allUniqueIds.size} unique)`;

            if (linkedTabsEl) {
              const tabs = [
                { key: "all", label: `All (${allUniqueIds.size})` },
                { key: "word", label: `Word (${detail.wordConnections.length})` },
                { key: "radical", label: `Radical (${uniqueRadIds.size})` },
                { key: "theme", label: `Theme (${uniqueThemeIds.size})` },
              ];
              linkedTabsEl.innerHTML = tabs
                .map(
                  (t) =>
                    `<button type="button" role="tab" aria-selected="${activeDetailTab === t.key}" class="linked-tab${activeDetailTab === t.key ? " active" : ""}" data-detail-tab="${t.key}">${esc(t.label)}</button>`,
                )
                .join("");
            }

            const sections = [];

            if (activeDetailTab === "all" || activeDetailTab === "word") {
              const cards = detail.wordConnections
                .map((item) => renderWordCard(item, item.relations.join(", ")))
                .join("");
              sections.push(
                `<div class="linked-section">` +
                  `<div class="linked-group-heading"><span>Word connections (${detail.wordConnections.length})</span>` +
                  (activeCriteria.connectionMode !== "word"
                    ? `<button type="button" class="linked-group-filter" data-switch-mode="word">Show on map</button>`
                    : "") +
                  `</div>` +
                  (cards ||
                    '<p class="linked-empty">No character-containment or alternate-reading links.</p>') +
                  `</div>`,
              );
            }

            if (activeDetailTab === "all" || activeDetailTab === "radical") {
              if (!detail.radicalConnections.length) {
                sections.push(
                  `<div class="linked-section"><div class="linked-group-heading"><span>Same radical (0)</span></div><p class="linked-empty">No shared radical words in selected levels.</p></div>`,
                );
              } else {
                for (const group of detail.radicalConnections) {
                  const cards = group.items
                    .map((item) =>
                      renderWordCard(
                        item,
                        `radical ${group.display}${group.meaning ? " (" + group.meaning + ")" : ""}`,
                      ),
                    )
                    .join("");
                  sections.push(
                    `<div class="linked-section">` +
                      `<div class="linked-group-heading"><span>Radical ${esc(group.display)}${group.meaning ? " · " + esc(group.meaning) : ""} (${group.items.length})</span>` +
                      `<button type="button" class="linked-group-filter" data-filter-radical="${esc(group.radical)}">Filter map</button></div>` +
                      (cards ||
                        '<p class="linked-empty">No other words with this radical in selected levels.</p>') +
                      `</div>`,
                  );
                }
              }
            }

            if (activeDetailTab === "all" || activeDetailTab === "theme") {
              if (!detail.themeConnections.length) {
                sections.push(
                  `<div class="linked-section"><div class="linked-group-heading"><span>Same theme (0)</span></div><p class="linked-empty">No shared theme words in selected levels.</p></div>`,
                );
              } else {
                for (const group of detail.themeConnections) {
                  const cards = group.items
                    .map((item) => renderWordCard(item, `theme: ${group.label}`))
                    .join("");
                  sections.push(
                    `<div class="linked-section">` +
                      `<div class="linked-group-heading"><span>Theme · ${esc(group.label)} (${group.items.length})</span>` +
                      `<button type="button" class="linked-group-filter" data-filter-theme="${esc(group.id)}">Filter map</button></div>` +
                      (cards ||
                        '<p class="linked-empty">No other words in this theme in selected levels.</p>') +
                      `</div>`,
                  );
                }
              }
            }

            linkedList.innerHTML = sections.join("");
            linkedPanel.hidden = false;
            linkedList.scrollTop = 0;
          }

          function activateMapFilter({ mode, radical = null, theme = null, keepWordId = -1 }) {
            if (connectionModeSelect && mode) {
              connectionModeSelect.value = mode;
            }
            if (mode === "radical" && radicalSelect && radical) {
              radicalSelect.value = radical;
            }
            if (mode === "theme" && themeSelect && theme) {
              themeSelect.value = theme;
            }
            syncSubfilterVisibility();
            applyFilters({ fitView: true, preserveSelected: keepWordId });
          }

          metaChipsEl?.addEventListener("click", (e) => {
            const radBtn = e.target.closest("[data-filter-radical]");
            if (radBtn) {
              activateMapFilter({
                mode: "radical",
                radical: radBtn.dataset.filterRadical,
                keepWordId: selected,
              });
              return;
            }
            const themeBtn = e.target.closest("[data-filter-theme]");
            if (themeBtn) {
              activateMapFilter({
                mode: "theme",
                theme: themeBtn.dataset.filterTheme,
                keepWordId: selected,
              });
            }
          });

          linkedTabsEl?.addEventListener("click", (e) => {
            const tabBtn = e.target.closest("[data-detail-tab]");
            if (!tabBtn || selected < 0) return;
            activeDetailTab = tabBtn.dataset.detailTab;
            renderLinkedPanel(selected);
          });

          document
            .querySelector("#linked-close")
            .addEventListener("click", () => {
              linkedPanel.hidden = true;
            });

          linkedList.addEventListener("click", (e) => {
            const radBtn = e.target.closest("[data-filter-radical]");
            if (radBtn) {
              activateMapFilter({
                mode: "radical",
                radical: radBtn.dataset.filterRadical,
                keepWordId: selected,
              });
              return;
            }
            const themeBtn = e.target.closest("[data-filter-theme]");
            if (themeBtn) {
              activateMapFilter({
                mode: "theme",
                theme: themeBtn.dataset.filterTheme,
                keepWordId: selected,
              });
              return;
            }
            const switchBtn = e.target.closest("[data-switch-mode]");
            if (switchBtn) {
              activateMapFilter({
                mode: switchBtn.dataset.switchMode,
                keepWordId: selected,
              });
              return;
            }
            let button = e.target.closest("[data-linked-id]");
            if (!button) return;
            let id = Number(button.dataset.linkedId);
            // If current sub-filters hide the clicked word, relax sub-filters so it is visible on the map
            if (!activeGraph.visibleNodes[id]) {
              if (search && search.value.trim()) search.value = "";
              if (
                activeCriteria.connectionMode === "radical" &&
                activeCriteria.selectedRadical !== "all" &&
                !connIndex.radicalsByWordId[id]?.includes(
                  activeCriteria.selectedRadical,
                ) &&
                radicalSelect
              ) {
                radicalSelect.value = "all";
              }
              if (
                activeCriteria.connectionMode === "theme" &&
                activeCriteria.selectedTheme !== "all" &&
                !connIndex.themesByWordId[id]?.includes(
                  activeCriteria.selectedTheme,
                ) &&
                themeSelect
              ) {
                themeSelect.value = "all";
              }
              if (linkedOnlyCheck?.checked) linkedOnlyCheck.checked = false;
              const readingCheck = document.querySelector("#reading-filter");
              if (readingCheck?.checked && !alternateReadings.has(id)) {
                readingCheck.checked = false;
              }
              applyFilters({ fitView: false, preserveSelected: id });
            } else {
              network.selectNodes([id]);
              highlight(id);
            }
            network.focus(id, {
              scale: 1.15,
              animation: { duration: 450, easingFunction: "easeInOutQuad" },
            });
          });

          function highlight(i) {
            if (i < 0 || !data[i]) return;
            stopSpeech();
            selected = i;
            wordStats.setSelected(data[i]);
            renderWordMetaChips(i);
            renderLinkedPanel(i);
            speakButton.disabled = false;
            examplesButton.disabled = false;
            speechStatus.textContent = "";
            if (!examplesPanel.hidden) showExamples();

            const { visibleNodes, visibleEdges, peerSets, connectionMode } =
              activeGraph;
            const adjacent = new Set([i]);
            for (const peerId of peerSets[i] || []) {
              if (visibleNodes[peerId]) adjacent.add(peerId);
            }

            const renderedEdges = [];
            const directPeersCovered = new Set();
            for (const e of visibleEdges) {
              const touchesSelected = e.from === i || e.to === i;
              if (touchesSelected) {
                directPeersCovered.add(e.from === i ? e.to : e.from);
              }
              renderedEdges.push(
                toVisEdge(e, { isActive: touchesSelected, dimmed: true }),
              );
            }

            // In radical/theme mode, draw direct labeled star rays to every visible shared-group peer
            if (connectionMode === "radical" || connectionMode === "theme") {
              for (const peerId of adjacent) {
                if (peerId === i || directPeersCovered.has(peerId)) continue;
                const labels = sharedGroupLabels(
                  i,
                  peerId,
                  connIndex,
                  connectionMode,
                  activeCriteria,
                );
                renderedEdges.push(
                  toVisEdge(
                    {
                      id: `sel:${i}:${peerId}`,
                      from: i,
                      to: peerId,
                      kind: labels.slice(0, 2).join(", "),
                      reading: false,
                      mode: connectionMode,
                    },
                    { isActive: true, dimmed: true },
                  ),
                );
              }
            }

            nodes.update(
              data.map((d, j) => ({
                id: j,
                hidden: !visibleNodes[j],
                color: adjacent.has(j)
                  ? levelColor(d[4])
                  : { background: "#f7faf7", border: "#e2eae3" },
                borderWidth: j === i ? 4 : adjacent.has(j) ? 3 : 1,
                font: { color: adjacent.has(j) ? "#20382b" : "#b0bdb3" },
              })),
            );
            links.clear();
            links.add(renderedEdges);

            let d = data[i];
            document.querySelector("#title").textContent = d[0] + "  " + d[1];
            document.querySelector("#desc").textContent =
              d[3] +
              " · HSK " +
              d[4].slice(-1) +
              " · " +
              (adjacent.size - 1) +
              " " +
              modeLinkWord(connectionMode, adjacent.size - 1) +
              " on map";
            drawList();
          }

          function applyFilters({ fitView = false, preserveSelected = -1 } = {}) {
            syncSubfilterVisibility();
            activeCriteria = readCriteria();
            activeGraph = computeActiveExplorerGraph(
              data,
              connIndex,
              activeCriteria,
            );

            if (
              preserveSelected >= 0 &&
              activeGraph.visibleNodes[preserveSelected]
            ) {
              network.selectNodes([preserveSelected]);
              highlight(preserveSelected);
              if (fitView) {
                network.fit({
                  animation: { duration: 400, easingFunction: "easeInOutQuad" },
                });
              }
              return;
            }

            linkedPanel.hidden = true;
            if (metaChipsEl) {
              metaChipsEl.hidden = true;
              metaChipsEl.innerHTML = "";
            }
            selected = -1;
            wordStats.setSelected(null);
            speakButton.disabled = true;
            examplesButton.disabled = true;
            examplesPanel.hidden = true;
            examplesButton.setAttribute("aria-expanded", "false");
            invalidateExamples();
            stopSpeech();
            speechStatus.textContent = "";
            network.unselectAll();

            const { visibleNodes, visibleEdges, connectionMode } = activeGraph;
            nodes.update(
              data.map((d, i) => ({
                id: i,
                hidden: !visibleNodes[i],
                color: levelColor(d[4]),
                borderWidth: 1.5,
                font: { color: "#254b35" },
              })),
            );
            links.clear();
            links.add(visibleEdges.map((e) => toVisEdge(e)));

            const matchingCount = visibleNodes.filter(Boolean).length;
            const headingTitle =
              connectionMode === "radical" &&
              activeCriteria.selectedRadical !== "all"
                ? `Radical · ${connIndex.radicalMetaByKey.get(activeCriteria.selectedRadical)?.display || activeCriteria.selectedRadical}`
                : connectionMode === "theme" &&
                    activeCriteria.selectedTheme !== "all"
                  ? `Theme · ${connIndex.themeMetaById.get(activeCriteria.selectedTheme)?.label || activeCriteria.selectedTheme}`
                  : connectionMode === "radical"
                    ? "Words by radical"
                    : connectionMode === "theme"
                      ? "Words by theme"
                      : "All words";

            document.querySelector("#title").textContent = headingTitle;
            document.querySelector("#desc").textContent =
              matchingCount +
              " matching " +
              (matchingCount === 1 ? "word" : "words") +
              " · " +
              visibleEdges.length +
              " " +
              modeLinkWord(connectionMode, visibleEdges.length) +
              " · select a word to inspect connections";
            drawList();
            if (fitView && matchingCount > 0) {
              network.fit({
                animation: { duration: 400, easingFunction: "easeInOutQuad" },
              });
            }
          }

          function reset() {
            if (search) search.value = "";
            if (radicalSelect) radicalSelect.value = "all";
            if (themeSelect) themeSelect.value = "all";
            applyFilters({ fitView: true });
          }

          network.on("click", (p) => {
            if (p.nodes.length) highlight(p.nodes[0]);
          });
          search.addEventListener("input", () =>
            applyFilters({ fitView: Boolean(search.value.trim()) }),
          );
          document.querySelector("#sort").addEventListener("change", drawList);
          connectionModeSelect?.addEventListener("change", () => {
            activeDetailTab = "all";
            applyFilters({ fitView: true, preserveSelected: selected });
          });
          radicalSelect?.addEventListener("change", () =>
            applyFilters({ fitView: true, preserveSelected: selected }),
          );
          themeSelect?.addEventListener("change", () =>
            applyFilters({ fitView: true, preserveSelected: selected }),
          );
          linkedOnlyCheck?.addEventListener("change", () =>
            applyFilters({ fitView: true, preserveSelected: selected }),
          );
          document
            .querySelectorAll(".hsk-filter,#reading-filter")
            .forEach((el) =>
              el.addEventListener("change", () =>
                applyFilters({ fitView: false, preserveSelected: selected }),
              ),
            );
          list.addEventListener("click", (e) => {
            let b = e.target.closest("[data-i]");
            if (b) {
              let i = +b.dataset.i;
              network.selectNodes([i]);
              highlight(i);
              network.focus(i, {
                scale: 1.15,
                animation: { duration: 450, easingFunction: "easeInOutQuad" },
              });
            }
          });
          document.querySelector("#reset").addEventListener("click", reset);
          // After physics settles, separate any remaining bounding boxes and freeze the layout.
          let layoutFixed = false;
          const toggle = document.querySelector("#toggle-physics");
          let autoTimer;
          function freezeLayout() {
            if (layoutFixed) return;
            layoutFixed = true;
            toggle.textContent = "Resume arrangement";
            toggle.setAttribute("aria-pressed", "true");
            network.setOptions({ physics: { enabled: false } });
            const ids = nodes.getIds({ filter: (item) => !item.hidden }),
              placed = [],
              gap = 18;
            for (const id of ids) {
              let position = network.getPositions([id])[id],
                box = network.getBoundingBox(id),
                w = box.right - box.left,
                h = box.bottom - box.top,
                x = position.x,
                y = position.y,
                attempt = 0;
              function available(x, y) {
                return placed.every(
                  (q) =>
                    Math.abs(x - q.x) >= (w + q.w) / 2 + gap ||
                    Math.abs(y - q.y) >= (h + q.h) / 2 + gap,
                );
              }
              while (!available(x, y)) {
                attempt++;
                let radius = 18 * Math.sqrt(attempt),
                  angle = attempt * 2.399963229728653;
                x = position.x + radius * Math.cos(angle);
                y = position.y + radius * Math.sin(angle);
              }
              network.moveNode(id, x, y);
              placed.push({ x, y, w, h });
            }
            network.once("afterDrawing", finishNetworkLoading);
            network.fit();
            setTimeout(finishNetworkLoading, 1000);
          }
          autoTimer = setTimeout(freezeLayout, 10000);
          toggle.addEventListener("click", () => {
            clearTimeout(autoTimer);
            network.off("stabilized", freezeLayout);
            if (layoutFixed) {
              layoutFixed = false;
              toggle.textContent = "Pause arrangement";
              toggle.setAttribute("aria-pressed", "false");
              network.setOptions({ physics: { enabled: true } });
              network.startSimulation();
            } else freezeLayout();
          });
          applyFilters({ fitView: true });
          onReady?.({
            redraw() {
              network.redraw();
              network.fit();
            },
            selectWord(wordId) {
              if (
                typeof wordId !== "number" ||
                wordId < 0 ||
                wordId >= data.length
              ) {
                return;
              }
              if (!activeGraph.visibleNodes[wordId]) {
                reset();
              }
              network.selectNodes([wordId]);
              highlight(wordId);
              network.focus(wordId, {
                scale: 1.15,
                animation: { duration: 450, easingFunction: "easeInOutQuad" },
              });
            },
          });
        }
      } catch (error) {
        const loader = document.querySelector("#network-loading");
        loader.innerHTML =
          '<div class="loading-card"><strong>Could not load the network</strong><span>Refresh the page to try again.</span></div>';
        onError?.(error);
        console.error(error);
      }
    }),
  );
}
