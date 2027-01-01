// Offline HSK 1–6 Grammar Quiz engine and local IndexedDB progress store.
import { esc } from "./utils.mjs";
import { classifyGrammarPriority, orderByPriority } from "./quiz-priority.mjs";
import { stripGrammarMetaLabels, splitGrammarExamples } from "./grammar-model.mjs";

export const GRAMMAR_QUIZ_MODES = [
  ["grammar-blank", "Fill in the grammar blank"],
  ["grammar-pattern", "Meaning → grammar"],
];

export const grammarKey = (entry) => `${entry.code}|${entry.structure}`;

const normKey = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const isPairedStructure = (s) => /\.{2,}|…+|，|,/.test(String(s || ""));

function expandOptionalVariants(raw) {
  const s = String(raw || "").trim();
  if (!s) return [];
  const optRe = /[（(]([^（）()]+)[）)]/g;
  const matches = [...s.matchAll(optRe)];
  if (!matches.length) return [s];
  let current = [""];
  let last = 0;
  for (const m of matches) {
    const prefix = s.slice(last, m.index);
    const opt = m[1];
    const next = [];
    for (const base of current) {
      next.push(base + prefix);
      next.push(base + prefix + opt);
    }
    current = next;
    last = m.index + m[0].length;
  }
  const suffix = s.slice(last);
  return [...new Set(current.map((b) => (b + suffix).trim()).filter(Boolean))];
}

function cleanGrammarToken(raw) {
  return String(raw || "")
    .replace(/\d+$/g, "")
    .replace(/[—–]+/g, "")
    .trim();
}

function matchTemplateSpans(label, example) {
  const s = String(label || "").trim();
  const rules = [
    ["AA", /([\u4e00-\u9fff])\1/],
    ["A一A", /([\u4e00-\u9fff])一\1/],
    ["A了A", /([\u4e00-\u9fff])了\1/],
    ["ABAB", /([\u4e00-\u9fff]{2})\1/],
    ["AABB", /([\u4e00-\u9fff])\1([\u4e00-\u9fff])\2/],
    ["A来A去", /([\u4e00-\u9fff]{1,2})来\1去/],
    ["A着A着", /([\u4e00-\u9fff])着\1着/],
    ["不A不B", /不([\u4e00-\u9fff])不([\u4e00-\u9fff])/],
    ["一A一B", /一([\u4e00-\u9fff])一([\u4e00-\u9fff])/],
    ["无A无B", /无([\u4e00-\u9fff])无([\u4e00-\u9fff])/],
    ["有A有B", /有([\u4e00-\u9fff])有([\u4e00-\u9fff])/],
    ["没A没B", /没([\u4e00-\u9fff])没([\u4e00-\u9fff])/],
    ["说A就A", /说([\u4e00-\u9fff])就\1/],
    ["A这A那", /([\u4e00-\u9fff])这\1那/],
    ["左A右B", /左([\u4e00-\u9fff])右([\u4e00-\u9fff])/],
    ["A的A，B的B", /([\u4e00-\u9fff])的\1[，,]\s*([\u4e00-\u9fff])的\2/],
    ["不X白不X", /不([\u4e00-\u9fff])白不\1/],
    ["什么X不X（的）", /什么([\u4e00-\u9fff]{1,2})不\1(?:的)?/],
    ["X什么X", /([\u4e00-\u9fff])什么\1/],
    ["X是X，Y是Y", /([\u4e00-\u9fff]{1,2})是\1[，,]\s*([\u4e00-\u9fff]{1,2})是\2/],
    ["X归X，Y归Y", /([\u4e00-\u9fff]{1,2})归\1[，,]\s*([\u4e00-\u9fff]{1,2})归\2/],
    ["X是X", /([\u4e00-\u9fff]{1,2})是\1/],
    ["X就是了", /就是了/],
    ["还X呢", /还[\u4e00-\u9fff]{1,4}呢/],
    ["X着也是X着", /([\u4e00-\u9fff])着也是\1着/],
    ["X是它，Y也是它", /([\u4e00-\u9fff])是它[，,]\s*([\u4e00-\u9fff])也是它/],
    ["X也不是，Y也不是", /([\u4e00-\u9fff])也不是[，,]\s*([\u4e00-\u9fff])也不是/],
    ["X也X不得，Y也Y不得", /([\u4e00-\u9fff])也\1不得[，,]\s*([\u4e00-\u9fff])也\2不得/],
    ["X也得X，不X也得X", /([\u4e00-\u9fff]{1,2})也得\1[，,]\s*不\1也得\1/],
    ["X就X（点儿）吧", /([\u4e00-\u9fff])就\1(?:一点儿|点儿)?吧/],
    ["你X你的吧", /你([\u4e00-\u9fff])你的吧/],
    ["X到Y头上来了", /到[\u4e00-\u9fff]{1,3}头上(?:来)?/],
    ["好你个X", /好你个[\u4e00-\u9fff]{1,3}/],
    ["早也不X，晚也不X", /早(?:也)?不([\u4e00-\u9fff]{1,2})[，,]\s*晚(?:也)?不\1/],
    ["X了就X了", /([\u4e00-\u9fff]{1,2})了就\1了/],
    ["这也不X，那也不Y", /[这那]也不[\u4e00-\u9fff]{1,2}[，,]\s*[这那]也不[\u4e00-\u9fff]{1,2}/],
    ["东一A，西一A", /东一([\u4e00-\u9fff])[，,]\s*西一\1/],
    ["A一+量词，B一+量词", /([\u4e00-\u9fff])一[\u4e00-\u9fff][，,]\s*([\u4e00-\u9fff])一[\u4e00-\u9fff]/],
    ["一+量词+比+一+量词", /一([\u4e00-\u9fff])比一\1/],
    ["放着X不Y", /放着[\u4e00-\u9fff]{1,6}不[\u4e00-\u9fff]{1,2}/],
    ["看你X的/瞧他X的", /[看瞧][你他她][\u4e00-\u9fff]{1,2}的/],
    ["看/瞧把……X得", /[看瞧]把[\u4e00-\u9fff]{1,2}[\u4e00-\u9fff]{1,2}得/],
    ["真有你/他/她的", /真有[你他她]的/],
    ["X什么(啊)", /[\u4e00-\u9fff]{1,2}什么(?:啊)?/],
  ];
  for (const [key, re] of rules) {
    if (s === key) {
      const m = example.match(re);
      if (m && m.index !== undefined) {
        return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
      }
    }
  }
  if (s === "不X不……，一X……") {
    const m = example.match(/不([\u4e00-\u9fff])[^，,]*[，,]\s*一\1/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "动词+一X是一X") {
    const m = example.match(/([\u4e00-\u9fff])(一(?:点儿|[\u4e00-\u9fff]))是\2/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "数量重叠") {
    const m = example.match(/一([\u4e00-\u9fff])一\1/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "（没）有什么（好）X的") {
    const m = example.match(/(?:没)?有什么(?:好)?[\u4e00-\u9fff]{1,2}的/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "X来X去，都是/就是……") {
    const m = example.match(/([\u4e00-\u9fff]{1,2})来\1去[，,]\s*(?:都是|就是|还是)/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "动词+什么就是什么") {
    const m = example.match(/[\u4e00-\u9fff]什么就是什么/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "说什么/怎么也得X") {
    const m = example.match(/(?:说什么|怎么(?:着)?)也得/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "让/叫你X你就X") {
    const m = example.match(/[让叫]你([\u4e00-\u9fff]{1,2})你就\1/);
    if (m && m.index !== undefined) {
      return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
    }
  }
  if (s === "小数") {
    const m = example.match(/[零一二三四五六七八九十]+点[零一二三四五六七八九]+/);
    if (m && m.index !== undefined) return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
  }
  if (s === "分数") {
    const m = example.match(/[一二三四五六七八九十百千万]+分之[一二三四五六七八九十百千万]+/);
    if (m && m.index !== undefined) return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
  }
  if (s === "百分数") {
    const m = example.match(/百分之[零一二三四五六七八九十百]+/);
    if (m && m.index !== undefined) return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
  }
  if (s === "倍数") {
    const m = example.match(/[一二两三四五六七八九十百千万]+倍/);
    if (m && m.index !== undefined) return [{ text: m[0], start: m.index, end: m.index + m[0].length }];
  }
  if (s === "怎么都/也不/没") {
    const m = example.match(/怎么[^，。！？]*?[都也][^，。！？]*?[不没]/);
    if (m && m.index !== undefined) {
      const z = example.indexOf("怎么", m.index);
      const dy = m[0].search(/[都也]/);
      const bn = m[0].search(/[不没]/);
      const out = [{ text: "怎么", start: z, end: z + 2 }];
      if (dy > 0) out.push({ text: m[0][dy], start: m.index + dy, end: m.index + dy + 1 });
      if (bn > dy) out.push({ text: m[0][bn], start: m.index + bn, end: m.index + bn + 1 });
      return out;
    }
  }
  return null;
}

function matchSingleSubPattern(subPattern, example, meaning = "") {
  const raw = String(subPattern || "").trim();
  if (!raw || !example) return [];

  // 1. Check dedicated reduplication & colloquial frame templates first.
  const tpl = matchTemplateSpans(raw, example);
  if (tpl?.length) return tpl;

  // 2. Skip purely abstract grammatical labels (e.g., 联合短语, 陈述句, 动词作谓语).
  if (/(短语|谓语句|陈述句|是非问句|特指问句|正反问句|祈使句|感叹句|复句|主语|谓语|宾语|定语|状语|补语|表达法|表示法|表示|任指用法|不定指用法|双宾语句|连动句|存现句|反问句|双重否定句|是字句|有字句|把字句|被动句)$/.test(raw) && !/[…\.＋+\/]|^[是把被有给让叫]/.test(raw)) {
    return [];
  }

  // 3. Direct single lexical / affix / sense-numbered / optional / slash item (no ellipsis/comma).
  if (!/\.{2,}|…+|，|,|\+|＋/.test(raw)) {
    const variants = raw
      .split("/")
      .flatMap((alt) => expandOptionalVariants(cleanGrammarToken(alt)))
      .filter((v) => v && /[\u4e00-\u9fff]/.test(v) && !/[（）()]/.test(v))
      .sort((a, b) => b.length - a.length);

    for (const v of variants) {
      const idx = example.indexOf(v);
      if (idx >= 0) {
        return [{ text: v, start: idx, end: idx + v.length }];
      }
    }
    // Handle separated 2-char separable verbs (离合词), e.g., 上汉语课 for 上课, 下了班 for 下班.
    if (/离合词/.test(meaning)) {
      for (const v of variants) {
        if (v.length === 2) {
          const i1 = example.indexOf(v[0]);
          const i2 = i1 >= 0 ? example.indexOf(v[1], i1 + 1) : -1;
          if (i1 >= 0 && i2 > i1) {
            return [
              { text: v[0], start: i1, end: i1 + 1 },
              { text: v[1], start: i2, end: i2 + 1 },
            ];
          }
        }
      }
    }
  }

  return [];
}

/**
 * Extracts ordered, non-overlapping Hanzi anchor spans from `entry.subPattern` (when
 * provided from the validated CSV metadata) or `entry.structure` that appear inside
 * `entry.example`. Handles bundled `、` sub-patterns, sense digits (`呢3`, `还1`),
 * optional parts (`有（一）点儿`), separable verbs (`上课` -> `上…课`), templates (`AA`, `A来A去`),
 * paired patterns (`只有......才......`), and slash alternatives (`也/还/而且`).
 */
export function extractGrammarAnchors(entry) {
  const example = String(entry?.example || "");
  if (!example) return [];

  // Prefer the exact CSV `subPattern` when supplied.
  const subPattern = String(entry?.subPattern || "").trim();
  if (subPattern) {
    const direct = matchSingleSubPattern(subPattern, example, String(entry?.meaning || ""));
    if (direct.length) return direct;
  }

  // Fallback / paired formula scanning over `subPattern` (when it contains real Hanzi anchors) or `structure`.
  const subIsAbstractLabel =
    !subPattern ||
    /^(无关联|任指|不定指|间隔时间|动词|形容词|名词|代词|数词|数量|副词|处所|时间|强调|目的|方式|表示|表使令|表称谓|表爱憎|表致使|主语|双宾|非主谓|复合趋向|简单趋向|用“)/.test(
      subPattern,
    );
  const sourceFormula =
    !subIsAbstractLabel && (/[…\.＋+\/]/.test(subPattern) || /[\u4e00-\u9fff]/.test(subPattern))
      ? subPattern
      : String(entry?.structure || "");

  // When `subPattern` is `动词+一下` (more specific than `动词+动量补语`), prefer `一下`.
  if (subPattern === "动词+一下") {
    const idx = example.indexOf("一下");
    if (idx >= 0) return [{ text: "一下", start: idx, end: idx + 2 }];
  }

  // Handle `2.51` compound directional complements (both intact `出来` and split `进…来`, `回…去`, `上…去`).
  if (subPattern === "复合趋向补语") {
    const intact = example.match(/(出来|出去|过来|过去|回来|回去|进来|进去|起来|上来|上去|下来|下去)/);
    if (intact && intact.index !== undefined) {
      return [{ text: intact[0], start: intact.index, end: intact.index + intact[0].length }];
    }
    const split = example.match(/([上下进出回过])([^，。！？]{1,4})([来去])/);
    if (split && split.index !== undefined) {
      const i1 = split.index;
      const i2 = i1 + 1 + split[2].length;
      return [
        { text: split[1], start: i1, end: i1 + 1 },
        { text: split[3], start: i2, end: i2 + 1 },
      ];
    }
  }

  // Handle `2.60` existential `着` (`处所+动词+着(+数量短语)+名词`).
  if (subPattern === "处所+动词+着+名词") {
    const idx = example.indexOf("着");
    if (idx >= 0) return [{ text: "着", start: idx, end: idx + 1 }];
  }

  // Handle `4.28 #4` or similar `来得及`/`来不及` negative variants cleanly.
  if (subPattern === "来不及" && example.includes("没来得及")) {
    const idx = example.indexOf("没来得及");
    return [{ text: "没来得及", start: idx, end: idx + 4 }];
  }

  // Handle quoted target tokens in structures like `用“几”表示概数` / `用“大概”表示概数`.
  const quotedTargets = [...sourceFormula.matchAll(/[“"「]([\u4e00-\u9fff]+)[”"」]/g)].map(
    (m) => m[1],
  );
  if (quotedTargets.length && !/…|\.{2,}/.test(sourceFormula)) {
    const out = [];
    for (const tok of quotedTargets) {
      const idx = example.indexOf(tok);
      if (idx >= 0) out.push({ text: tok, start: idx, end: idx + tok.length });
    }
    if (out.length) return out;
  }

  const stripped = stripGrammarMetaLabels(sourceFormula).replace(/\d+/g, "").replace(/[—–]+/g, "");
  if (!stripped) return [];

  // Split paired/formula patterns into Hanzi groups (allowing `/` alternatives and paired `（...）`).
  const cleanedFormula = stripped.replace(/[()（）]/g, (ch, offset, str) => {
    // Keep parentheses only when immediately enclosing Hanzi inside a paired group
    return /\s/.test(str[offset + 1] || "") || /\s/.test(str[offset - 1] || "") ? " " : ch;
  });
  const rawGroups = cleanedFormula.match(/[\u4e00-\u9fff（）()]+(?:\/[\u4e00-\u9fff（）()]+)*/g);
  if (!rawGroups?.length) return [];

  const spans = [];
  let cursor = 0;

  // If `sourceFormula` is a bundled `、` list without a `subPattern`, pick the longest matching item!
  if (!subPattern && sourceFormula.includes("、") && !/…|\.{2,}/.test(sourceFormula)) {
    const allAlts = rawGroups
      .flatMap((g) => g.split("/"))
      .flatMap((a) => expandOptionalVariants(a.trim()))
      .filter((v) => v && /[\u4e00-\u9fff]/.test(v) && !/[（）()]/.test(v))
      .sort((a, b) => b.length - a.length);
    for (const alt of allAlts) {
      const idx = example.indexOf(alt);
      if (idx >= 0) return [{ text: alt, start: idx, end: idx + alt.length }];
    }
    return [];
  }

  // If `sourceFormula` is `动词+alt1/alt2/...` without ellipsis (e.g. `2.51` compound directional complements),
  // match the single longest alternative present in `example` instead of scanning sequentially.
  if (rawGroups.length === 1 && rawGroups[0].includes("/") && !/…|\.{2,}/.test(sourceFormula)) {
    const alts = rawGroups[0]
      .split("/")
      .flatMap((s) => expandOptionalVariants(s.trim()))
      .filter((v) => v && /[\u4e00-\u9fff]/.test(v) && !/[（）()]/.test(v))
      .sort((a, b) => b.length - a.length);
    for (const alt of alts) {
      const idx = example.indexOf(alt);
      if (idx >= 0) return [{ text: alt, start: idx, end: idx + alt.length }];
    }
  }

  for (const group of rawGroups) {
    const alts = group
      .split("/")
      .flatMap((s) => expandOptionalVariants(s.trim()))
      .filter((v) => v && /[\u4e00-\u9fff]/.test(v) && !/[（）()]/.test(v))
      .sort((a, b) => b.length - a.length);

    let best = null;
    for (const alt of alts) {
      const idx = example.indexOf(alt, cursor);
      if (idx >= 0 && (!best || idx < best.start || (idx === best.start && alt.length > best.text.length))) {
        best = { text: alt, start: idx, end: idx + alt.length };
      }
    }
    if (best) {
      spans.push(best);
      cursor = best.end;
    }
  }

  // If `subPattern` was an abstract formula that didn't match (e.g. `处所+动词+着+名词` with `着`),
  // try stripping `entry.structure` once as a final fallback.
  if (!spans.length && sourceFormula !== String(entry?.structure || "")) {
    return extractGrammarAnchors({ structure: entry.structure, example, meaning: entry?.meaning });
  }

  return spans;
}

/**
 * Replaces matched grammar anchor spans in `entry.example` with `____`.
 * Returns `null` if no anchor from `entry.structure` appears in `entry.example`.
 */
export function makeBlankedSentence(entry) {
  const spans = extractGrammarAnchors(entry);
  if (!spans.length) return null;
  const example = String(entry.example || "");
  let prompt = "";
  let cursor = 0;
  for (const span of spans) {
    prompt += example.slice(cursor, span.start) + " ____ ";
    cursor = span.end;
  }
  prompt += example.slice(cursor);
  prompt = prompt.replace(/\s{2,}/g, " ").trim();
  return { prompt, spans };
}

/** Returns escaped HTML for `entry.example` with the matched grammar anchors highlighted. */
export function highlightGrammarInExample(entry) {
  const example = String(entry?.example || "");
  const spans = extractGrammarAnchors(entry);
  if (!spans.length) return esc(example);
  let html = "";
  let cursor = 0;
  for (const span of spans) {
    html += esc(example.slice(cursor, span.start));
    html += `<mark class="grammar-highlight">${esc(example.slice(span.start, span.end))}</mark>`;
    cursor = span.end;
  }
  html += esc(example.slice(cursor));
  return html;
}

function shuffleArray(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pickPrioritized(candidates, progressMap, now, rng) {
  const ordered = orderByPriority(
    candidates,
    (e) => classifyGrammarPriority(e, { grammarProgressMap: progressMap, now }),
    rng,
  );
  return ordered[0] || candidates[0];
}

/**
 * Builds blankable single-line sentence candidates from `entry.example` so
 * multi-line grammar entries quiz one clean sentence at a time with aligned
 * pinyin and translation hints.
 */
function buildBlankCandidates(entry) {
  const exampleLines = splitGrammarExamples(entry?.example);
  const pinyinLines = splitGrammarExamples(entry?.examplePinyin);
  const translationLines = splitGrammarExamples(entry?.translation);
  const subPatterns = Array.isArray(entry?.subPatterns) ? entry.subPatterns : [];
  const candidates = [];
  for (let i = 0; i < exampleLines.length; i++) {
    const line = exampleLines[i];
    const subPattern = subPatterns[i] || "";
    const blanked = makeBlankedSentence({
      structure: entry.structure,
      example: line,
      subPattern,
      meaning: entry.meaning,
    });
    if (blanked) {
      candidates.push({
        ...blanked,
        index: i,
        exampleLine: line,
        subPattern,
        pinyinLine: pinyinLines.length === exampleLines.length ? pinyinLines[i] : "",
        translationLine:
          translationLines.length === exampleLines.length ? translationLines[i] : "",
      });
    }
  }
  return candidates;
}

/**
 * Builds an interactive Grammar Quiz engine over parsed entries from `hsk-1-6-grammar.tsv`.
 */
export function makeGrammarQuizEngine(entries = []) {
  const blankCache = new Map();
  const getBlankCandidates = (entry) => {
    if (!blankCache.has(entry.id)) {
      blankCache.set(entry.id, buildBlankCandidates(entry));
    }
    return blankCache.get(entry.id);
  };

  function distractorScore(target, candidate, rng) {
    let score = 0;
    const lvlDiff = Math.abs(target.level - candidate.level);
    if (lvlDiff === 0) score += 6;
    else if (lvlDiff === 1) score += 3;
    if (isPairedStructure(target.structure) === isPairedStructure(candidate.structure)) {
      score += 3;
    }
    const lenDiff = Math.abs(target.structure.length - candidate.structure.length);
    if (lenDiff <= 3) score += 1.5;
    return score + rng() * 2.5;
  }

  function optionTextFor(entry, mode) {
    return mode === "grammar-meaning" ? entry.meaning : entry.structure;
  }

  function question(
    mode,
    levels,
    { previousId = -1, progressMap = null, now = Date.now(), rng = Math.random } = {},
  ) {
    const levelSet = new Set(
      (Array.isArray(levels) ? levels : [...levels]).map((l) => Number(l)),
    );
    const eligible = entries.filter((e) => {
      if (!levelSet.has(e.level)) return false;
      if (!e.structure || !e.meaning || !e.example) return false;
      if (mode === "grammar-blank" && !getBlankCandidates(e).length) return false;
      return true;
    });
    if (eligible.length < 4) return null;

    const pool =
      eligible.length > 1 ? eligible.filter((e) => e.id !== previousId) : eligible;
    const target = pickPrioritized(pool, progressMap, now, rng);

    const correctText = optionTextFor(target, mode);
    const seenTexts = new Set([normKey(correctText)]);
    const seenStructs = new Set([normKey(target.structure)]);
    const seenMeanings = new Set([normKey(target.meaning)]);

    const distractorCandidates = entries
      .filter((c) => {
        if (c.id === target.id || !c.structure || !c.meaning) return false;
        if (seenStructs.has(normKey(c.structure))) return false;
        if (seenMeanings.has(normKey(c.meaning))) return false;
        if (seenTexts.has(normKey(optionTextFor(c, mode)))) return false;
        // Avoid distractors whose exact Chinese structure also appears in the prompt sentence
        if (mode === "grammar-blank" || mode === "grammar-example") {
          const anchors = extractGrammarAnchors({
            structure: c.structure,
            example: target.example,
          });
          const rawGroups = c.structure.match(/[\u4e00-\u9fff]+(?:\/[\u4e00-\u9fff]+)*/g) || [];
          if (rawGroups.length > 0 && anchors.length === rawGroups.length) {
            return false;
          }
        }
        return true;
      })
      .map((c) => ({ entry: c, s: distractorScore(target, c, rng) }))
      .sort((a, b) => b.s - a.s);

    const textLang = mode === "grammar-meaning" ? "en" : "zh-Hans";
    const options = [
      {
        id: target.id,
        text: correctText,
        textLang,
        correct: true,
        entry: target,
      },
    ];

    for (const item of distractorCandidates) {
      const c = item.entry;
      const t = optionTextFor(c, mode);
      const tKey = normKey(t);
      const sKey = normKey(c.structure);
      const mKey = normKey(c.meaning);
      if (seenTexts.has(tKey) || seenStructs.has(sKey) || seenMeanings.has(mKey)) {
        continue;
      }
      seenTexts.add(tKey);
      seenStructs.add(sKey);
      seenMeanings.add(mKey);
      options.push({
        id: c.id,
        text: t,
        textLang,
        correct: false,
        entry: c,
      });
      if (options.length === 4) break;
    }

    if (options.length < 4) return null;

    let prompt = target.structure;
    let promptLang = "zh-Hans";
    let hintPinyin = target.pinyin;
    let hintTranslation = target.translation;
    let exampleLine = target.example;
    let exampleIndex = -1;
    if (mode === "grammar-blank") {
      const candidates = getBlankCandidates(target);
      const picked = candidates[Math.floor(rng() * candidates.length)] || candidates[0];
      prompt = picked.prompt;
      promptLang = "zh-Hans";
      exampleLine = picked.exampleLine;
      exampleIndex = picked.index;
      hintPinyin = picked.pinyinLine || target.examplePinyin;
      hintTranslation = picked.translationLine || target.translation;
    } else if (mode === "grammar-pattern") {
      prompt = target.meaning;
      promptLang = "en";
    } else if (mode === "grammar-example") {
      prompt = target.example;
      promptLang = "zh-Hans";
      hintPinyin = target.examplePinyin;
    }

    return {
      id: target.id,
      key: grammarKey(target),
      mode,
      entry: target,
      prompt,
      promptLang,
      exampleLine,
      exampleIndex,
      hintPinyin,
      hintTranslation,
      options: shuffleArray(options, rng),
    };
  }

  return { question };
}

/** Post-answer option detail HTML revealing complementary grammar metadata. */
export function grammarOptionDetailHTML(option, mode) {
  const e = option?.entry;
  if (!e) return "";
  if (mode === "grammar-meaning") {
    return `<span class="quiz-option-hanzi" lang="zh-Hans">${esc(e.structure)}</span>${e.pinyin ? ` <span class="quiz-option-pinyin" lang="zh-Latn">${esc(e.pinyin)}</span>` : ""} · HSK ${esc(e.level)}`;
  }
  return `${e.pinyin ? `<span class="quiz-option-pinyin" lang="zh-Latn">${esc(e.pinyin)}</span> · ` : ""}<span class="quiz-option-meaning">${esc(e.meaning)}</span> · HSK ${esc(e.level)}`;
}

/** Local IndexedDB store (`hsk-grammar-quiz`) for per-grammar-pattern progress. */
export function createGrammarProgressStore(indexedDBApi) {
  let dbPromise;
  function open() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!indexedDBApi) {
          reject(new Error("IndexedDB unavailable"));
          return;
        }
        const request = indexedDBApi.open("hsk-grammar-quiz", 1);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains("grammarProgress")) {
            request.result.createObjectStore("grammarProgress", {
              keyPath: "key",
            });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error || new Error("Grammar progress database unavailable"));
        request.onblocked = () => reject(new Error("Grammar progress database blocked"));
      }).catch((err) => {
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  async function readAll() {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("grammarProgress", "readonly");
      const req = tx.objectStore("grammarProgress").getAll();
      tx.oncomplete = () =>
        resolve(new Map((req.result || []).map((r) => [r.key, r])));
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("Could not read grammar progress"));
    });
  }

  async function record(entry, mode, correct) {
    const db = await open();
    const key = grammarKey(entry);
    return new Promise((resolve, reject) => {
      const tx = db.transaction("grammarProgress", "readwrite");
      const store = tx.objectStore("grammarProgress");
      const get = store.get(key);
      let updated;
      get.onsuccess = () => {
        const old = get.result || {
          key,
          code: entry.code,
          structure: entry.structure,
          level: entry.level,
          correct: 0,
          incorrect: 0,
          byMode: {},
        };
        old.correct += correct ? 1 : 0;
        old.incorrect += correct ? 0 : 1;
        const by = old.byMode[mode] || { correct: 0, incorrect: 0 };
        by.correct += correct ? 1 : 0;
        by.incorrect += correct ? 0 : 1;
        old.byMode[mode] = by;
        old.lastResult = correct ? "correct" : "incorrect";
        const now = Date.now();
        old.lastAnswered = new Date(now).toISOString();
        const prevStreak = typeof old.streak === "number" ? old.streak : 0;
        if (correct) {
          const nextStreak = prevStreak + 1;
          const intervalDays =
            nextStreak === 1
              ? 1
              : nextStreak === 2
                ? 6
                : Math.min(90, 6 * 2 ** (nextStreak - 2));
          old.streak = nextStreak;
          old.dueAt = now + intervalDays * 86400000;
        } else {
          old.streak = 0;
          old.dueAt = now + 300000;
        }
        updated = old;
        store.put(old);
      };
      tx.oncomplete = () => {
        if (typeof window !== "undefined" && typeof CustomEvent === "function") {
          window.dispatchEvent(new CustomEvent("hsk-progress-saved"));
        }
        resolve(updated);
      };
      tx.onerror = tx.onabort = () =>
        reject(tx.error || new Error("Could not save grammar progress"));
    });
  }

  return { open, readAll, record };
}
