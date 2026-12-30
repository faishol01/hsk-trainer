import { esc } from "./utils.mjs";
import { flashcardKey } from "./flashcard-model.mjs";

/**
 * Expands a vocabulary word into its matchable Hanzi forms sorted longest-first,
 * handling trailing sense digits (`还1` -> `还`) and optional parenthetical chars
 * (`有时（候）` -> `["有时候", "有时"]`, `有（一）点儿` -> `["有一点儿", "有点儿"]`).
 */
export function expandWordMatchVariants(word) {
  const cleaned = String(word || "")
    .replace(/\d+$/, "")
    .trim();
  if (!cleaned) return [];
  const parts = cleaned.split(/([（(][^）)]+[）)])/);
  let variants = [""];
  for (const part of parts) {
    if (!part) continue;
    if (
      (part.startsWith("（") && part.endsWith("）")) ||
      (part.startsWith("(") && part.endsWith(")"))
    ) {
      const inner = part.slice(1, -1);
      variants = [...variants.map((v) => v + inner), ...variants];
    } else {
      variants = variants.map((v) => v + part);
    }
  }
  return [...new Set(variants.filter(Boolean))].sort(
    (a, b) => b.length - a.length || a.localeCompare(b),
  );
}

/**
 * Maps whitespace-separated `segmentedWords` tokens onto exact `[start, end)`
 * character spans within `sentence`. Returns `[]` if any token fails to align.
 */
function alignSegmentedTokenSpans(sentence, segmentedWords) {
  const tokens = String(segmentedWords || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!tokens.length) return [];

  const spans = [];
  let cursor = 0;
  for (const token of tokens) {
    const idx = sentence.indexOf(token, cursor);
    if (idx < 0) return [];
    spans.push({ token, start: idx, end: idx + token.length });
    cursor = idx + token.length;
  }
  return spans;
}

/**
 * Finds non-overlapping `[start, end)` character spans matching `targetWord`
 * inside `sentence`. When `segmentedWords` is provided, matches against
 * aligned word-boundary tokens (avoiding partial hits like `晚` inside `晚上`,
 * while still allowing multi-token target words such as `不客气` segmented as
 * `不 客气`). Falls back to longest-first variant matching otherwise.
 */
function findWordMatchSpans(sentence, targetWord, segmentedWords = "") {
  const text = String(sentence || "");
  if (!text) return [];
  const variants = expandWordMatchVariants(targetWord);
  if (!variants.length) return [];
  const variantSet = new Set(variants);

  if (segmentedWords) {
    const spans = alignSegmentedTokenSpans(text, segmentedWords);
    if (spans.length) {
      const matches = [];
      let ti = 0;
      while (ti < spans.length) {
        let matchedEnd = -1;
        // Prefer longest exact match across 1 or more contiguous tokens.
        let joined = "";
        for (let tj = ti; tj < spans.length && tj < ti + 6; tj++) {
          if (tj > ti && spans[tj].start !== spans[tj - 1].end) break;
          joined += spans[tj].token;
          if (variantSet.has(joined)) {
            matchedEnd = tj;
          }
        }
        if (matchedEnd >= ti) {
          matches.push({
            start: spans[ti].start,
            end: spans[matchedEnd].end,
          });
          ti = matchedEnd + 1;
        } else {
          ti += 1;
        }
      }
      if (matches.length) return matches;
    }
  }

  const matches = [];
  let i = 0;
  while (i < text.length) {
    let matched = "";
    for (const v of variants) {
      if (text.startsWith(v, i)) {
        matched = v;
        break;
      }
    }
    if (matched) {
      matches.push({ start: i, end: i + matched.length });
      i += matched.length;
    } else {
      i += 1;
    }
  }
  return matches;
}

/**
 * Escapes `sentence` and wraps exact matching occurrences of `targetWord`
 * in `<mark class="example-target-highlight">`.
 */
export function highlightWordInSentence(sentence, targetWord, segmentedWords = "") {
  const text = String(sentence || "");
  if (!text) return "";
  const matches = findWordMatchSpans(text, targetWord, segmentedWords);
  if (!matches.length) return esc(text);

  let html = "";
  let cursor = 0;
  for (const m of matches) {
    html += esc(text.slice(cursor, m.start));
    html += `<mark class="example-target-highlight">${esc(text.slice(m.start, m.end))}</mark>`;
    cursor = m.end;
  }
  html += esc(text.slice(cursor));
  return html;
}

/**
 * Returns `sentence` with matching occurrences of `targetWord` replaced by
 * `placeholder` (default `" ____ "`), or `""` if the word is not found.
 * Uses word-boundary `segmentedWords` alignment when available so compound
 * words are not partially masked.
 */
export function maskWordInSentence(
  sentence,
  targetWord,
  segmentedWords = "",
  placeholder = "____",
) {
  const text = String(sentence || "");
  if (!text) return "";
  const matches = findWordMatchSpans(text, targetWord, segmentedWords);
  if (!matches.length) return "";

  let out = "";
  let cursor = 0;
  for (const m of matches) {
    out += text.slice(cursor, m.start) + placeholder;
    cursor = m.end;
  }
  out += text.slice(cursor);
  return out;
}

/**
 * Looks up sampled example sentences `[hanzi, pinyin, english, sentenceType]`
 * for a vocabulary entry `[word, pinyin, pos, meaning, level]`.
 */
export function lookupWordExamples(wordExamplesByKey, entry) {
  if (!wordExamplesByKey || !entry?.[0]) return [];
  const key = flashcardKey(entry);
  const rows =
    wordExamplesByKey instanceof Map
      ? wordExamplesByKey.get(key)
      : wordExamplesByKey[key];
  return Array.isArray(rows) ? rows.filter((r) => Array.isArray(r) && r[0]) : [];
}

/**
 * Renders the sampled example sentences for one or more reviewed vocabulary
 * entries inside `container`, marking each occurrence of the target word.
 */
export function renderWordExamplesReview(
  container,
  { wordExamplesByKey = null, entries = [], onPlayAudio = null } = {},
) {
  if (!container) return false;
  const groups = [];
  const seenKeys = new Set();
  for (const entry of entries || []) {
    if (!entry?.[0]) continue;
    const key = flashcardKey(entry);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const sentences = lookupWordExamples(wordExamplesByKey, entry);
    if (sentences.length) groups.push({ entry, sentences });
  }

  if (!groups.length) {
    container.hidden = true;
    container.innerHTML = "";
    container._exampleSentences = [];
    return false;
  }

  const flatSentences = [];
  const showWordHeader = groups.length > 1;
  const sectionsHtml = groups
    .map(({ entry, sentences }) => {
      const itemsHtml = sentences
        .map((row) => {
          const idx = flatSentences.length;
          const [
            hanzi,
            pinyin = "",
            english = "",
            sentenceType = "",
            segmentedWords = "",
          ] = row;
          flatSentences.push(hanzi);
          const playBtn =
            typeof onPlayAudio === "function"
              ? `<button type="button" class="review-example-play" data-ex-play="${idx}" aria-label="Play example sentence ${idx + 1}" title="Play sentence">🔊</button>`
              : "";
          return (
            `<article class="review-example-item">` +
            `<div class="review-example-zh-row">` +
            `<p class="review-example-zh" lang="zh-Hans">${highlightWordInSentence(hanzi, entry[0], segmentedWords)}</p>` +
            playBtn +
            `</div>` +
            (pinyin
              ? `<p class="review-example-py" lang="zh-Latn">${esc(pinyin)}</p>`
              : "") +
            (english ? `<p class="review-example-en">${esc(english)}</p>` : "") +
            (sentenceType
              ? `<span class="review-example-type">${esc(sentenceType)}</span>`
              : "") +
            `</article>`
          );
        })
        .join("");

      const heading = showWordHeader
        ? `<p class="review-example-word-label"><span lang="zh-Hans">${esc(entry[0])}</span> <span lang="zh-Latn">${esc(entry[1])}</span></p>`
        : "";
      return heading + itemsHtml;
    })
    .join("");

  container._exampleSentences = flatSentences;
  container._onPlayExampleAudio = onPlayAudio;

  if (!container._hasExPlayHandler) {
    Object.defineProperty(container, "_hasExPlayHandler", {
      value: true,
      configurable: true,
    });
    container.addEventListener("click", (e) => {
      const btn = e.target.closest?.("[data-ex-play]");
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const idx = Number(btn.dataset.exPlay);
      const sentence = container._exampleSentences?.[idx];
      if (sentence && typeof container._onPlayExampleAudio === "function") {
        container._onPlayExampleAudio(sentence);
      }
    });
  }

  const total = flatSentences.length;
  container.hidden = false;
  container.innerHTML =
    `<div class="review-examples-head">` +
    `<span class="review-examples-title">Example sentences (${total})</span>` +
    `</div>` +
    `<div class="review-examples-list">${sectionsHtml}</div>`;
  return true;
}
