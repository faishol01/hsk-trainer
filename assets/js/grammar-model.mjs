import { norm } from "./utils.mjs";

export const GRAMMAR_COLUMNS = [
  "HSK",
  "Code",
  "Lesson",
  "Structure",
  "Pinyin",
  "English Equivalent",
  "Example",
  "Example Pinyin",
  "Example Translation",
];

// Ordered longest-first so compound grammatical labels translate cleanly
// while actual target Chinese grammar tokens (e.g. 着, 了, 把, 被, 比, A, B, X) stay intact.
const GRAMMAR_COMPONENT_GLOSSARY = [
  ["前后两个动词性词语具有因果、转折、条件关系", "two verb phrases with cause, contrast, or condition"],
  ["表示时间、处所的词语作状语", "time/place expression as adverbial"],
  ["简单趋向补语的趋向意义用法", "Simple directional complement (direction)"],
  ["复合趋向补语的趋向意义用法", "Compound directional complement (direction)"],
  ["趋向补语的引申用法：表示结果意义", "Extended directional complement (result)"],
  ["趋向补语的引申用法：表示动作行为的开始", "Extended directional complement (start of action)"],
  ["趋向补语的引申用法：表示动作行为的持续", "Extended directional complement (continuation)"],
  ["趋向补语的引申用法：表示状态意义", "Extended directional complement (state)"],
  ["疑问代词的非疑问用法：任指用法", "Non-interrogative question pronoun (any/every)"],
  ["疑问代词的非疑问用法：不定指用法", "Non-interrogative question pronoun (indefinite)"],
  ["由疑问代词构成的反问句", "Rhetorical question with question pronoun"],
  ["相邻数词连用表示概数", "adjacent numerals for approximation"],
  ["用反问句表示强调", "Rhetorical question for emphasis"],
  ["用“大概”表示概数", "using 大概 for approximation"],
  ["用“几”表示概数", "using 几 for approximation"],
  ["表示动作行为的持续", "continuing action"],
  ["表示动作行为的开始", "starting an action"],
  ["表示状态的持续", "continuing state"],
  ["表示动作的持续", "continuing action"],
  ["表示动作的伴随", "accompanying action"],
  ["表示存在、具有", "existence / possession"],
  ["表示结果意义", "result"],
  ["表示状态意义", "state"],
  ["的特指问句", "wh-question"],
  ["表称谓或认定义", "Naming / identifying"],
  ["表示消失", "Disappearance"],
  ["表示出现", "Appearance"],
  ["表示附着", "Attachment"],
  ["表爱憎义", "Praise / criticism"],
  ["表使令", "Causative (tell/ask someone to)"],
  ["表致使", "Causative"],
  ["序数表达法", "Ordinal expression "],
  ["序数表示法", "Ordinal expression "],
  ["概数表达法", "Approximate number "],
  ["概数表示法", "Approximate number "],
  ["动宾式离合词", "Verb-object separable word"],
  ["动补式离合词", "Verb-complement separable word"],
  ["专用名量词", "Specific noun classifier"],
  ["借用名量词", "Borrowed noun classifier"],
  ["主谓谓语句", "subject-predicate predicate sentence"],
  ["动词谓语句", "verb-predicate sentence"],
  ["形容词谓语句", "adjective-predicate sentence"],
  ["名词谓语句", "noun-predicate sentence"],
  ["非主谓句", "non-subject-predicate sentence"],
  ["主谓句", "Subject-predicate sentence "],
  ["名词性短语", "noun phrase"],
  ["动词性短语", "verb phrase"],
  ["形容词性短语", "adjective phrase"],
  ["名词性词语", "nominal expression"],
  ["动词性词语", "verbal expression"],
  ["数量短语", "quantity phrase"],
  ["数量重叠", "number-classifier reduplication"],
  ["数量补语", "quantity complement"],
  ["动量补语", "verbal measure complement"],
  ["时量补语", "duration complement"],
  ["结果补语", "result complement"],
  ["趋向补语", "directional complement"],
  ["状态补语", "state complement"],
  ["程度补语", "degree complement"],
  ["人称代词", "personal pronoun"],
  ["疑问代词", "question pronoun"],
  ["心理动词", "psychological verb"],
  ["动态助词", "aspect particle"],
  ["联合短语", "coordinate phrase"],
  ["偏正短语", "modifier-head phrase"],
  ["动宾短语", "verb-object phrase"],
  ["动补短语", "verb-complement phrase"],
  ["主谓短语", "subject-predicate phrase"],
  ["介宾短语", "preposition-object phrase"],
  ["方位短语", "locative phrase"],
  ["连谓短语", "serial-verb phrase"],
  ["兼语短语", "pivotal phrase"],
  ["同位短语", "appositive phrase"],
  ["固定短语", "fixed phrase"],
  ["动词短语", "verb phrase"],
  ["“的”字短语", "“的” phrase"],
  ["多项定语", "multiple attributives"],
  ["多项状语", "multiple adverbials"],
  ["受事主语", "patient subject"],
  ["非生物体", "inanimate"],
  ["其他成分", "other elements"],
  ["处所词", "place"],
  ["人/物", "person/thing"],
  ["宾语1", "object 1"],
  ["宾语2", "object 2"],
  ["动词1", "verb 1"],
  ["动词2", "verb 2"],
  ["作主语", " as subject"],
  ["作谓语", " as predicate"],
  ["作宾语", " as object"],
  ["作定语", " as attributive"],
  ["作状语", " as adverbial"],
  ["形容词", "adjective"],
  ["动词", "verb"],
  ["名词", "noun"],
  ["副词", "adverb"],
  ["数词", "number"],
  ["量词", "classifier"],
  ["代词", "pronoun"],
  ["主语", "subject"],
  ["谓语", "predicate"],
  ["宾语", "object"],
  ["定语", "attributive"],
  ["状语", "adverbial"],
  ["补语", "complement"],
  ["施事", "agent"],
  ["受事", "patient"],
  ["处所", "place"],
  ["所处", "place"],
];

/**
 * Translates grammatical meta-components inside a Chinese grammar pattern formula
 * while keeping the actual Chinese grammar words/particles intact.
 * Returns `""` when `structure` contains no meta-components to translate.
 *
 * Example:
 *   "处所+动词+着(+数量短语)+名词" -> "Place + verb + 着 (+ quantity phrase) + noun"
 */
export function translateGrammarStructure(structure) {
  const raw = String(structure || "").trim();
  if (!raw) return "";
  let out = raw;
  for (const [zh, en] of GRAMMAR_COMPONENT_GLOSSARY) {
    if (out.includes(zh)) {
      out = out.split(zh).join(en);
    }
  }
  if (out === raw) return "";
  out = out
    .replace(/\s*[+＋]\s*/g, " + ")
    .replace(/\s*([\(（])\s*\+\s*/g, " $1+ ")
    .replace(/\s{2,}/g, " ")
    .replace(/^\s+|\s+$/g, "");
  // Capitalize only the first Latin letter when the translated guide begins with a slot label.
  if (/^[a-z]/.test(out)) {
    out = out[0].toUpperCase() + out.slice(1);
  }
  return out;
}

/**
 * Strips grammatical meta-labels (like 处所, 动词, 数量短语, 主语, 宾语) from a
 * grammar formula string, leaving only the actual Chinese target grammar words/particles.
 */
export function stripGrammarMetaLabels(structure) {
  let out = String(structure || "");
  if (!out) return "";
  for (const [zh] of GRAMMAR_COMPONENT_GLOSSARY) {
    if (out.includes(zh)) {
      out = out.split(zh).join(" ");
    }
  }
  return out;
}

/** Splits multiline `cases` / `example` text into individual trimmed sentence strings. */
export function splitGrammarExamples(example) {
  return String(example || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

// Read the supplied TSV as data, including quoted tabs/newlines and escaped quotes.
export function parseGrammarTSV(text) {
  const table = [],
    row = [];
  let field = "",
    quoted = false;
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') {
        field += '"';
        i++;
      } else if (quoted || field === "") quoted = !quoted;
      else field += char;
    } else if (!quoted && (char === "\t" || char === "\n")) {
      row.push(field);
      field = "";
      if (char === "\n") {
        if (row.some((value) => value.trim())) table.push(row.slice());
        row.length = 0;
      }
    } else field += char;
  }
  if (quoted)
    throw new Error("The grammar TSV contains an unclosed quoted field.");
  if (field || row.length) {
    row.push(field);
    if (row.some((value) => value.trim())) table.push(row.slice());
  }
  if (
    !table.length ||
    GRAMMAR_COLUMNS.some((name, i) => table[0][i]?.trim() !== name) ||
    table[0].length !== 9
  ) {
    throw new Error(
      "The grammar TSV does not have the expected nine-column header.",
    );
  }
  return table.slice(1).map((fields, id) => {
    const values = fields.map((value) => value.trim());
    const level = Number(values[0]);
    if (
      values.length !== 9 ||
      !Number.isInteger(level) ||
      level < 1 ||
      level > 6 ||
      (!values[3] && !values[5])
    ) {
      throw new Error(`Invalid grammar entry on row ${id + 2}.`);
    }
    return {
      id,
      level,
      code: values[1],
      lesson: values[2],
      structure: values[3],
      structureEnglish: translateGrammarStructure(values[3]),
      pinyin: values[4],
      meaning: values[5],
      example: values[6],
      examplePinyin: values[7],
      translation: values[8],
    };
  });
}

export function filterGrammar(entries, { query = "", level = "all" } = {}) {
  const search = norm(query.trim());
  return entries.filter(
    (entry) =>
      (level === "all" || entry.level === Number(level)) &&
      (!search ||
        norm(
          [
            entry.code,
            entry.structure,
            entry.structureEnglish,
            entry.patternEnglish,
            entry.pinyin,
            entry.meaning,
            entry.example,
            entry.examplePinyin,
            entry.translation,
            ...(Array.isArray(entry.subPatterns) ? entry.subPatterns : []),
            ...(Array.isArray(entry.grammarNotes) ? entry.grammarNotes : []),
          ].join(" "),
        ).includes(search)),
  );
}

export function grammarCounts(entries) {
  return Object.fromEntries(
    Array.from({ length: 6 }, (_, i) => [
      i + 1,
      entries.filter((entry) => entry.level === i + 1).length,
    ]),
  );
}

let cachedGrammarPromise = null;
let cachedGrammarFetcher = null;
let cachedGrammarMetaPromise = null;
let cachedGrammarMetaFetcher = null;

/**
 * Shared loader that fetches and parses `data/hsk-1-6-grammar.tsv` at most once
 * per active `fetch` implementation across Grammar Explorer, Grammar Quiz, and AI features.
 */
export function loadGrammarEntries(fetcher = fetch) {
  if (cachedGrammarPromise && cachedGrammarFetcher === fetcher) {
    return cachedGrammarPromise;
  }
  const url = new URL("../../data/hsk-1-6-grammar.tsv", import.meta.url);
  const promise = Promise.resolve()
    .then(() => fetcher(url))
    .then((res) => {
      if (!res?.ok) throw new Error("Could not load grammar data.");
      return res.text();
    })
    .then((text) => parseGrammarTSV(text))
    .catch((err) => {
      if (cachedGrammarPromise === promise) {
        cachedGrammarPromise = null;
        cachedGrammarFetcher = null;
      }
      throw err;
    });
  cachedGrammarFetcher = fetcher;
  cachedGrammarPromise = promise;
  return promise;
}

/**
 * Loads optional rich metadata generated from `output_grammar/grammar-{1..6}-examples.csv`
 * (`patternEnglish`, `subPatterns`, `sentenceTypes`, `grammarNotes`). Returns `{}` gracefully
 * if unavailable so core TSV usage stays self-contained.
 */
export function loadGrammarMeta(fetcher = fetch) {
  if (cachedGrammarMetaPromise && cachedGrammarMetaFetcher === fetcher) {
    return cachedGrammarMetaPromise;
  }
  const url = new URL("../../data/grammar-examples-meta.json", import.meta.url);
  const promise = Promise.resolve()
    .then(() => fetcher(url))
    .then((res) => (res?.ok ? res.json() : {}))
    .then((json) => (json && typeof json === "object" ? json : {}))
    .catch(() => ({}));
  cachedGrammarMetaFetcher = fetcher;
  cachedGrammarMetaPromise = promise;
  return promise;
}

/** Returns entries enriched with matching metadata from `data/grammar-examples-meta.json`. */
export function attachGrammarMeta(entries = [], meta = {}) {
  if (!meta || typeof meta !== "object") return entries;
  return entries.map((entry) => {
    const extra = meta[entry.code];
    if (!extra) return entry;
    return {
      ...entry,
      patternEnglish: extra.patternEnglish || entry.patternEnglish || "",
      subPatterns: Array.isArray(extra.subPatterns) ? extra.subPatterns : [],
      sentenceTypes: Array.isArray(extra.sentenceTypes) ? extra.sentenceTypes : [],
      grammarNotes: Array.isArray(extra.grammarNotes) ? extra.grammarNotes : [],
    };
  });
}
