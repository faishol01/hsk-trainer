export function positions(a, b) {
  if (a === b) return [];
  let out = [],
    i = b.indexOf(a);
  while (i !== -1) {
    let k = i === 0 ? "prefix" : i + a.length === b.length ? "suffix" : "infix";
    if (!out.includes(k)) out.push(k);
    i = b.indexOf(a, i + 1);
  }
  return out;
}

export function buildWordRelationships(data) {
  let edges = [];
  for (let i = 0; i < data.length; i++)
    for (let j = 0; j < data.length; j++) {
      let k = positions(data[i][0], data[j][0]);
      if (k.length)
        edges.push({ id: edges.length, from: i, to: j, kind: k.join("/") });
    }
  const alternateReadings = new Set();
  for (let i = 0; i < data.length; i++)
    for (let j = i + 1; j < data.length; j++) {
      if (
        data[i][0] === data[j][0] &&
        data[i][1].trim().toLocaleLowerCase() !==
          data[j][1].trim().toLocaleLowerCase()
      ) {
        alternateReadings.add(i);
        alternateReadings.add(j);
        edges.push({
          id: edges.length,
          from: i,
          to: j,
          kind: "different reading",
          reading: true,
        });
      }
    }
  const neighborSets = data.map(() => new Set());
  edges.forEach((e) => {
    neighborSets[e.from].add(e.to);
    neighborSets[e.to].add(e.from);
  });
  const linkedCounts = neighborSets.map((n) => n.size);

  return { edges, alternateReadings, neighborSets, linkedCounts };
}

export function collectLinkedWords(selectedId, edges, data) {
  const neighbors = new Map();
  for (const edge of edges) {
    if (edge.from !== selectedId && edge.to !== selectedId) continue;
    const outgoing = edge.from === selectedId,
      other = outgoing ? edge.to : edge.from;
    if (other === selectedId || !data[other]) continue;
    if (!neighbors.has(other))
      neighbors.set(other, {
        id: other,
        entry: data[other],
        relations: new Set(),
      });
    const label = edge.reading
      ? "Different reading"
      : outgoing
        ? `${edge.kind} in linked word`
        : `${edge.kind} in selected word`;
    neighbors.get(other).relations.add(label);
  }
  return [...neighbors.values()]
    .map((item) => ({ ...item, relations: [...item.relations] }))
    .sort(
      (a, b) =>
        a.entry[4].localeCompare(b.entry[4]) ||
        a.entry[1].localeCompare(b.entry[1]) ||
        a.id - b.id,
    );
}

const BROAD_EXPLORER_THEMES = new Set([
  "movement_action",
  "quality_state_modifier",
  "grammar_connector_particle",
]);

const cleanExplorerHanzi = (s) =>
  String(s || "")
    .replace(/\d+$/, "")
    .trim();

const entrySort = (a, b) =>
  a.entry[4].localeCompare(b.entry[4]) ||
  a.entry[1].localeCompare(b.entry[1]) ||
  a.id - b.id;

/**
 * Builds a unified lookup index across word connections (prefix/suffix/infix/reading),
 * radicals (`word-radicals.json`), and semantic themes (`word-themes.json`).
 */
export function buildExplorerConnectionIndex(
  data,
  { wordRelations = null, themesData = null, radicalsData = null } = {},
) {
  const baseRelations = wordRelations || buildWordRelationships(data);
  const idsByCleanWord = new Map();
  const cleanWords = data.map((d, idx) => {
    const w = cleanExplorerHanzi(d?.[0]);
    if (w) {
      if (!idsByCleanWord.has(w)) idsByCleanWord.set(w, []);
      idsByCleanWord.get(w).push(idx);
    }
    return w;
  });

  // 1. Themes index
  const themeMetaById = new Map();
  const themesByWordId = data.map(() => []);
  if (Array.isArray(themesData?.themes)) {
    for (const t of themesData.themes) {
      if (!t?.id) continue;
      const wordIds = [];
      const seenIds = new Set();
      for (const rawW of t.words || []) {
        const cw = cleanExplorerHanzi(rawW);
        for (const id of idsByCleanWord.get(cw) || []) {
          if (!seenIds.has(id)) {
            seenIds.add(id);
            wordIds.push(id);
            themesByWordId[id].push(t.id);
          }
        }
      }
      if (wordIds.length) {
        themeMetaById.set(t.id, {
          id: t.id,
          label: t.label || t.id,
          description: t.description || "",
          isBroad: BROAD_EXPLORER_THEMES.has(t.id),
          wordIds,
        });
      }
    }
  } else if (themesData?.by_word) {
    for (let id = 0; id < data.length; id++) {
      const list = themesData.by_word[cleanWords[id]] || [];
      for (const tid of list) {
        themesByWordId[id].push(tid);
        if (!themeMetaById.has(tid)) {
          themeMetaById.set(tid, {
            id: tid,
            label: tid,
            description: "",
            isBroad: BROAD_EXPLORER_THEMES.has(tid),
            wordIds: [],
          });
        }
        themeMetaById.get(tid).wordIds.push(id);
      }
    }
  }

  // Order each word's themes so specific semantic themes precede broad POS buckets
  for (let id = 0; id < themesByWordId.length; id++) {
    themesByWordId[id].sort(
      (a, b) =>
        Number(BROAD_EXPLORER_THEMES.has(a)) -
        Number(BROAD_EXPLORER_THEMES.has(b)),
    );
  }

  // 2. Radicals index
  const radicalMetaByKey = new Map();
  const radicalsByWordId = data.map(() => []);
  if (Array.isArray(radicalsData?.radicals)) {
    for (const r of radicalsData.radicals) {
      if (!r?.radical) continue;
      const variants = Array.isArray(r.variants) ? r.variants : [r.radical];
      const otherVariants = variants.filter((v) => v !== r.radical);
      const display = otherVariants.length
        ? `${r.radical} (${otherVariants.join("/")})`
        : r.radical;
      const wordIds = [];
      const seenIds = new Set();
      for (const rawW of r.words || []) {
        const cw = cleanExplorerHanzi(rawW);
        for (const id of idsByCleanWord.get(cw) || []) {
          if (!seenIds.has(id)) {
            seenIds.add(id);
            wordIds.push(id);
            radicalsByWordId[id].push(r.radical);
          }
        }
      }
      if (wordIds.length) {
        radicalMetaByKey.set(r.radical, {
          radical: r.radical,
          variants,
          display,
          pinyin: r.pinyin || "",
          meaning: r.meaning || "",
          characters: r.characters || [],
          wordIds,
        });
      }
    }
  } else if (radicalsData?.by_word) {
    for (let id = 0; id < data.length; id++) {
      const list = radicalsData.by_word[cleanWords[id]] || [];
      for (const rad of list) {
        radicalsByWordId[id].push(rad);
        if (!radicalMetaByKey.has(rad)) {
          radicalMetaByKey.set(rad, {
            radical: rad,
            variants: [rad],
            display: rad,
            pinyin: "",
            meaning: "",
            characters: [],
            wordIds: [],
          });
        }
        radicalMetaByKey.get(rad).wordIds.push(id);
      }
    }
  }

  return {
    wordRelations: baseRelations,
    cleanWords,
    themeMetaById,
    themesByWordId,
    radicalMetaByKey,
    radicalsByWordId,
  };
}

/**
 * Computes the filtered set of visible nodes, visible edges, and per-node peer sets
 * for the active Word Explorer criteria (`word` | `radical` | `theme` + filters).
 */
export function computeActiveExplorerGraph(
  data,
  index,
  {
    connectionMode = "word",
    selectedRadical = "all",
    selectedTheme = "all",
    allowedLevels = null,
    readingOnly = false,
    linkedOnly = false,
    query = "",
    normFn = (s) => String(s || "").toLowerCase().trim(),
  } = {},
) {
  const levelSet = allowedLevels ? new Set(allowedLevels) : null;
  const q = normFn(query);
  const { wordRelations, themeMetaById, themesByWordId, radicalMetaByKey, radicalsByWordId } =
    index;

  // Step 1: Base node eligibility from HSK level, reading filter, search query, and sub-filter
  const basePass = data.map((entry, i) => {
    if (levelSet && !levelSet.has(entry[4])) return false;
    if (readingOnly && !wordRelations.alternateReadings.has(i)) return false;
    if (q && !normFn(entry.join(" ")).includes(q)) return false;
    if (connectionMode === "radical") {
      if (selectedRadical !== "all") {
        return radicalsByWordId[i].includes(selectedRadical);
      }
      return radicalsByWordId[i].length > 0;
    }
    if (connectionMode === "theme") {
      if (selectedTheme !== "all") {
        return themesByWordId[i].includes(selectedTheme);
      }
      return themesByWordId[i].some((tid) => !BROAD_EXPLORER_THEMES.has(tid));
    }
    return true;
  });

  const peerSets = data.map(() => new Set());
  const pairLabels = new Map();
  const activeEdges = [];

  const addBackbonePair = (u, v, label, modeTag) => {
    if (u === v) return;
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const key = `${a}:${b}`;
    let rec = pairLabels.get(key);
    if (!rec) {
      rec = { from: a, to: b, labels: [], mode: modeTag };
      pairLabels.set(key, rec);
    }
    if (label && !rec.labels.includes(label)) {
      rec.labels.push(label);
    }
  };

  if (connectionMode === "word") {
    for (const e of wordRelations.edges) {
      if (!basePass[e.from] || !basePass[e.to]) continue;
      peerSets[e.from].add(e.to);
      peerSets[e.to].add(e.from);
      activeEdges.push({
        id: `w:${e.id}`,
        from: e.from,
        to: e.to,
        kind: e.kind,
        reading: Boolean(e.reading),
        mode: "word",
      });
    }
  } else if (connectionMode === "radical") {
    const groups =
      selectedRadical !== "all"
        ? [radicalMetaByKey.get(selectedRadical)].filter(Boolean)
        : [...radicalMetaByKey.values()];

    for (const group of groups) {
      const members = group.wordIds.filter((id) => basePass[id]);
      if (members.length < 2) continue;
      // Pick concise anchor (shortest Hanzi, lowest HSK level) as cluster hub
      const ordered = members
        .slice()
        .sort(
          (a, b) =>
            data[a][0].length - data[b][0].length ||
            data[a][4].localeCompare(data[b][4]) ||
            a - b,
        );
      for (const u of ordered) {
        for (const v of ordered) {
          if (u !== v) peerSets[u].add(v);
        }
      }
      const hub = ordered[0];
      const tag = group.meaning
        ? `${group.radical} (${group.meaning})`
        : group.radical;
      for (let k = 1; k < ordered.length; k++) {
        addBackbonePair(hub, ordered[k], tag, "radical");
      }
      if (ordered.length >= 3 && ordered.length <= 28) {
        for (let k = 1; k < ordered.length; k++) {
          const next = k + 1 < ordered.length ? ordered[k + 1] : ordered[1];
          addBackbonePair(ordered[k], next, tag, "radical");
        }
      }
    }
    for (const rec of pairLabels.values()) {
      activeEdges.push({
        id: `r:${rec.from}:${rec.to}`,
        from: rec.from,
        to: rec.to,
        kind: rec.labels.slice(0, 2).join(", "),
        reading: false,
        mode: "radical",
      });
    }
  } else if (connectionMode === "theme") {
    const groups =
      selectedTheme !== "all"
        ? [themeMetaById.get(selectedTheme)].filter(Boolean)
        : [...themeMetaById.values()].filter((g) => !g.isBroad);

    for (const group of groups) {
      const members = group.wordIds.filter((id) => basePass[id]);
      if (members.length < 2) continue;
      const ordered = members
        .slice()
        .sort(
          (a, b) =>
            data[a][4].localeCompare(data[b][4]) ||
            data[a][0].length - data[b][0].length ||
            a - b,
        );
      for (const u of ordered) {
        for (const v of ordered) {
          if (u !== v) peerSets[u].add(v);
        }
      }
      const hub = ordered[0];
      for (let k = 1; k < ordered.length; k++) {
        addBackbonePair(hub, ordered[k], group.label, "theme");
      }
      if (ordered.length >= 3 && ordered.length <= 28) {
        for (let k = 1; k < ordered.length; k++) {
          const next = k + 1 < ordered.length ? ordered[k + 1] : ordered[1];
          addBackbonePair(ordered[k], next, group.label, "theme");
        }
      }
    }
    for (const rec of pairLabels.values()) {
      activeEdges.push({
        id: `t:${rec.from}:${rec.to}`,
        from: rec.from,
        to: rec.to,
        kind: rec.labels.slice(0, 2).join(", "),
        reading: false,
        mode: "theme",
      });
    }
  }

  // Step 2: Final node visibility (respecting linkedOnly or broad all-radicals/all-themes mode)
  const requireLinks =
    linkedOnly ||
    (connectionMode === "radical" && selectedRadical === "all") ||
    (connectionMode === "theme" && selectedTheme === "all");

  const visibleNodes = basePass.map((ok, i) =>
    ok && (!requireLinks || peerSets[i].size > 0),
  );
  const visibleEdges = activeEdges.filter(
    (e) => visibleNodes[e.from] && visibleNodes[e.to],
  );
  const peerCounts = peerSets.map((s) => s.size);

  return {
    connectionMode,
    visibleNodes,
    visibleEdges,
    peerSets,
    peerCounts,
  };
}

/**
 * Returns shared connection labels between two words `a` and `b` in `radical` or `theme` mode.
 */
export function sharedGroupLabels(
  a,
  b,
  index,
  connectionMode,
  { selectedRadical = "all", selectedTheme = "all" } = {},
) {
  if (connectionMode === "radical") {
    const ra = index.radicalsByWordId[a] || [];
    const rb = new Set(index.radicalsByWordId[b] || []);
    return ra
      .filter((r) => rb.has(r) && (selectedRadical === "all" || r === selectedRadical))
      .map((r) => {
        const meta = index.radicalMetaByKey.get(r);
        return meta?.meaning ? `${r} (${meta.meaning})` : r;
      });
  }
  if (connectionMode === "theme") {
    const ta = index.themesByWordId[a] || [];
    const tb = new Set(index.themesByWordId[b] || []);
    return ta
      .filter(
        (t) =>
          tb.has(t) &&
          (selectedTheme !== "all"
            ? t === selectedTheme
            : !BROAD_EXPLORER_THEMES.has(t)),
      )
      .map((t) => index.themeMetaById.get(t)?.label || t);
  }
  return [];
}

/**
 * Collects all three connection categories for `selectedId` in the Word Detail panel:
 * 1. `wordConnections` (character containment & different readings)
 * 2. `radicalConnections` (grouped by shared radical)
 * 3. `themeConnections` (grouped by shared semantic theme)
 */
export function collectAllWordConnections(
  selectedId,
  data,
  index,
  { allowedLevels = null } = {},
) {
  const levelSet = allowedLevels ? new Set(allowedLevels) : null;
  const inLevel = (id) => !levelSet || levelSet.has(data[id]?.[4]);

  const wordConnections = collectLinkedWords(
    selectedId,
    index.wordRelations.edges,
    data,
  ).filter((item) => inLevel(item.id));

  const radicalConnections = [];
  for (const rad of index.radicalsByWordId[selectedId] || []) {
    const meta = index.radicalMetaByKey.get(rad);
    if (!meta) continue;
    const items = meta.wordIds
      .filter((id) => id !== selectedId && inLevel(id))
      .map((id) => ({ id, entry: data[id] }))
      .sort(entrySort);
    radicalConnections.push({
      radical: meta.radical,
      display: meta.display,
      pinyin: meta.pinyin,
      meaning: meta.meaning,
      items,
    });
  }

  const themeConnections = [];
  for (const tid of index.themesByWordId[selectedId] || []) {
    const meta = index.themeMetaById.get(tid);
    if (!meta) continue;
    const items = meta.wordIds
      .filter((id) => id !== selectedId && inLevel(id))
      .map((id) => ({ id, entry: data[id] }))
      .sort(entrySort);
    themeConnections.push({
      id: meta.id,
      label: meta.label,
      description: meta.description,
      isBroad: meta.isBroad,
      items,
    });
  }

  return {
    wordConnections,
    radicalConnections,
    themeConnections,
  };
}

/**
 * Ensures a valid 1-hop word-connection `neighborSets` array exists for `words`.
 * Reuses `neighborSets` if it already has populated links; otherwise builds it from `words`.
 */
export function ensureWordNeighborSets(words = [], neighborSets = null) {
  if (
    Array.isArray(neighborSets) &&
    neighborSets.length === words.length &&
    neighborSets.some((s) => s && s.size > 0)
  ) {
    return neighborSets;
  }
  return buildWordRelationships(words).neighborSets;
}

/**
 * Returns true ONLY when `a` and `b` are direct neighbors in the **word connection**
 * dataset (identical index/word, alternate reading of the same Hanzi, or direct character
 * containment such as `商`/`店`/`便利商店` for `商店`, `边` for `旁边`, `跑步` for `跑`).
 * Direct peers in the Theme or Radical datasets are intentionally NOT treated as direct
 * word-connection neighbors so they remain eligible as quiz distractors.
 */
export function isDirectWordConnectionNeighbor(
  aIdx,
  bIdx,
  { neighborSets = null, cleanWords = null, wordA = "", wordB = "" } = {},
) {
  if (typeof aIdx === "number" && typeof bIdx === "number" && aIdx >= 0 && bIdx >= 0) {
    if (aIdx === bIdx) return true;
    if (neighborSets?.[aIdx]?.has(bIdx) || neighborSets?.[bIdx]?.has(aIdx)) {
      return true;
    }
  }
  const ha =
    (cleanWords && aIdx >= 0 ? cleanWords[aIdx] : "") || cleanExplorerHanzi(wordA);
  const hb =
    (cleanWords && bIdx >= 0 ? cleanWords[bIdx] : "") || cleanExplorerHanzi(wordB);
  if (!ha || !hb) return false;
  return ha.includes(hb) || hb.includes(ha);
}

/**
 * Counts common 1-hop hubs shared between `aIdx` and `bIdx` in `neighborSets`
 * (2-hop indirect word-connection peers, e.g. `商店` <-> `店` <-> `书店`/`饭店`,
 * or `学` <-> `学生` <-> `生`).
 */
export function countSharedWordConnectionHubs(aIdx, bIdx, neighborSets) {
  if (
    !neighborSets ||
    typeof aIdx !== "number" ||
    typeof bIdx !== "number" ||
    aIdx < 0 ||
    bIdx < 0 ||
    aIdx === bIdx
  ) {
    return 0;
  }
  const setA = neighborSets[aIdx];
  const setB = neighborSets[bIdx];
  if (!setA?.size || !setB?.size) return 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let count = 0;
  for (const hub of smaller) {
    if (hub !== aIdx && hub !== bIdx && larger.has(hub)) count++;
  }
  return count;
}

/**
 * Looks up a word's theme or radical list from a `Map`, a `by_word` dictionary,
 * or a full `{ by_word: {...} }` JSON payload.
 */
export function lookupWordGroupList(mapOrObj, cleanWord) {
  if (!mapOrObj || !cleanWord) return null;
  if (mapOrObj instanceof Map) return mapOrObj.get(cleanWord) || null;
  const source =
    mapOrObj.by_word && typeof mapOrObj.by_word === "object"
      ? mapOrObj.by_word
      : mapOrObj;
  return Array.isArray(source[cleanWord]) ? source[cleanWord] : null;
}

/**
 * Computes quiz distractor affinity signals across all three datasets for a
 * non-direct-neighbor candidate pair `(a, b)`:
 * 1. Word connection dataset: 2-hop shared hubs in `neighborSets` + bound-morpheme overlap
 * 2. Theme dataset (`word-themes.json`): shared semantic / functional theme groups
 * 3. Radical dataset (`word-radicals.json`): shared Kangxi / simplified radical groups
 */
export function inspectDistractorDatasetSignals({
  aIdx = -1,
  bIdx = -1,
  wordA = "",
  wordB = "",
  neighborSets = null,
  cleanWords = null,
  wordThemeMap = null,
  wordRadicalMap = null,
} = {}) {
  const ha =
    (cleanWords && aIdx >= 0 ? cleanWords[aIdx] : "") || cleanExplorerHanzi(wordA);
  const hb =
    (cleanWords && bIdx >= 0 ? cleanWords[bIdx] : "") || cleanExplorerHanzi(wordB);

  // 1. Indirect (2-hop) word-connection peers + bound-morpheme shared character
  const sharedWordHubs = countSharedWordConnectionHubs(aIdx, bIdx, neighborSets);
  const sharesBoundChar =
    Boolean(ha && hb && ha !== hb) && [...ha].some((ch) => hb.includes(ch));
  let wordConnectionBonus = 0;
  if (sharedWordHubs > 0) {
    wordConnectionBonus =
      3 +
      Math.min(sharedWordHubs - 1, 2) * 0.75 +
      (sharesBoundChar ? 0.75 : 0);
  } else if (sharesBoundChar) {
    wordConnectionBonus = 2.25;
  }

  // 2. Semantic & functional themes (direct theme peers ARE allowed)
  let sharedSpecificThemes = 0;
  let sharedBroadThemes = 0;
  const themesA = lookupWordGroupList(wordThemeMap, ha);
  const themesB = lookupWordGroupList(wordThemeMap, hb);
  if (themesA?.length && themesB?.length) {
    for (const t of themesA) {
      if (!themesB.includes(t)) continue;
      if (BROAD_EXPLORER_THEMES.has(t)) sharedBroadThemes++;
      else sharedSpecificThemes++;
    }
  }
  const themeBonus =
    sharedSpecificThemes > 0
      ? 3.5 + Math.min(sharedSpecificThemes - 1, 2) * 1.0
      : sharedBroadThemes > 0
        ? 1.0
        : 0;

  // 3. Radical groups (direct radical peers ARE allowed)
  let sharedRadicals = 0;
  const radsA = lookupWordGroupList(wordRadicalMap, ha);
  const radsB = lookupWordGroupList(wordRadicalMap, hb);
  if (radsA?.length && radsB?.length) {
    for (const r of radsA) {
      if (radsB.includes(r)) sharedRadicals++;
    }
  }
  const radicalBonus =
    sharedRadicals > 0 ? 2.75 + Math.min(sharedRadicals - 1, 2) * 0.75 : 0;

  return {
    sharedWordHubs,
    sharesBoundChar,
    sharedSpecificThemes,
    sharedBroadThemes,
    sharedRadicals,
    wordConnectionBonus,
    themeBonus,
    radicalBonus,
    totalBonus: wordConnectionBonus + themeBonus + radicalBonus,
  };
}
