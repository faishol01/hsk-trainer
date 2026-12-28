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
 * Escapes `sentence` and wraps all non-overlapping occurrences of `targetWord`
 * (including parenthetical optional forms) in `<mark class="example-target-highlight">`.
 */
export function highlightWordInSentence(sentence, targetWord) {
  const text = String(sentence || "");
  if (!text) return "";
  const variants = expandWordMatchVariants(targetWord);
  if (!variants.length) return esc(text);

  let html = "";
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
      html += `<mark class="example-target-highlight">${esc(matched)}</mark>`;
      i += matched.length;
    } else {
      html += esc(text[i]);
      i += 1;
    }
  }
  return html;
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
          const [hanzi, pinyin = "", english = "", sentenceType = ""] = row;
          flatSentences.push(hanzi);
          const playBtn =
            typeof onPlayAudio === "function"
              ? `<button type="button" class="review-example-play" data-ex-play="${idx}" aria-label="Play example sentence ${idx + 1}" title="Play sentence">🔊</button>`
              : "";
          return (
            `<article class="review-example-item">` +
            `<div class="review-example-zh-row">` +
            `<p class="review-example-zh" lang="zh-Hans">${highlightWordInSentence(hanzi, entry[0])}</p>` +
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
