// Shared cumulative New HSK (3.0) allowed-vocabulary whitelist & strict prompt lock,
// modeled after `generate_hsk_sentences.py`.

const OPTIONAL_GROUP_RE = /[（(]([^（）()]+)[）)]/g;

/**
 * Expands optional parenthesized segments and strips trailing sense digits:
 *   "没（有）"     -> ["没", "没有"]
 *   "有（一）点儿" -> ["有点儿", "有一点儿"]
 *   "还1"          -> ["还"]
 */
export function expandOptionalWordForms(word) {
  const cleaned = String(word || "")
    .replace(/\d+$/, "")
    .trim();
  if (!cleaned) return [];
  const matches = [...cleaned.matchAll(OPTIONAL_GROUP_RE)];
  if (!matches.length) return [cleaned];

  let current = [""];
  let last = 0;
  for (const m of matches) {
    const prefix = cleaned.slice(last, m.index);
    const opt = m[1];
    const next = [];
    for (const base of current) {
      next.push(base + prefix);
      next.push(base + prefix + opt);
    }
    current = next;
    last = m.index + m[0].length;
  }
  const suffix = cleaned.slice(last);
  const forms = new Set(current.map((base) => (base + suffix).trim()).filter(Boolean));
  return [...forms];
}

export function parseMaxHskLevel(levelOrLevels, fallback = 1) {
  const list = Array.isArray(levelOrLevels) ? levelOrLevels : [levelOrLevels];
  let maxLvl = 0;
  for (const raw of list) {
    const s = String(raw ?? "").trim().toLowerCase();
    if (!s) continue;
    if (s.includes("7") || s.includes("8") || s.includes("9")) {
      maxLvl = Math.max(maxLvl, 7);
      continue;
    }
    const matches = s.match(/[1-6]/g);
    if (matches) {
      for (const d of matches) maxLvl = Math.max(maxLvl, Number(d));
    }
  }
  return maxLvl > 0 ? maxLvl : fallback;
}

/**
 * Builds the cumulative deduplicated closed whitelist of all vocabulary words
 * at `hsk-1` through `hsk-<maxLevel>` (expanding optional parenthetical forms).
 */
export function buildAllowedVocabularyList(words = [], levelOrLevels = 1) {
  if (!Array.isArray(words) || !words.length) return [];
  const maxLevel = Math.min(parseMaxHskLevel(levelOrLevels, 1), 6);
  const allowedLevels = new Set(
    Array.from({ length: maxLevel }, (_, i) => `hsk-${i + 1}`),
  );
  const out = new Set();
  for (const entry of words) {
    if (!entry?.[0] || !allowedLevels.has(entry[4])) continue;
    for (const form of expandOptionalWordForms(entry[0])) {
      if (form) out.add(form);
    }
  }
  return [...out].sort((a, b) => a.localeCompare(b, "zh-Hans"));
}

/**
 * Renders the strict closed-lexicon vocabulary lock prompt section, matching
 * `generate_hsk_sentences.py`.
 */
export function formatStrictVocabularyLockSection({
  levelLabel = "HSK 1",
  allowedWords = [],
  targetAllowance = "",
} = {}) {
  const whitelistBlock = allowedWords.length
    ? allowedWords.join(", ")
    : `(every official New ${levelLabel} (3.0) word or lower — no higher-level words)`;
  const targetClause = targetAllowance ? `${targetAllowance}, ` : "";

  return `## Strict Vocabulary Lock (Highest Priority Constraint)
- Every single word in every sentence/passage MUST belong to the New ${levelLabel} (3.0) vocabulary list or lower — and EVERY word (${targetClause}other than the narrow exceptions below) MUST come strictly from the allowed vocabulary whitelist below.
- Do NOT confuse old HSK 2.0 levels with New HSK 3.0 levels. When in doubt about whether a word is within New ${levelLabel}, replace it with a simpler, unmistakably lower-level word from the whitelist.
- Permitted narrow exceptions (ONLY these):
  1. Standard Chinese numerals, dates, clock times, and basic currency amounts written in Chinese characters (e.g., 三, 十二, 七点半, 两百块 — NEVER Arabic digits).
  2. Common simple personal names/titles composed of basic characters (e.g., 小明, 小红, 小王, 小李, 王老师, 张先生) when needed for natural context/dialogue.
  3. Standard Chinese punctuation (，。？！、：“”《》).
- No out-of-level compounds, idioms (成语), slang, loanwords, or English letters unless they explicitly appear in the allowed whitelist.
- Grammar patterns must also stay strictly within New ${levelLabel} or lower.

Allowed vocabulary whitelist (authoritative closed lexicon for New ${levelLabel} or lower):
${whitelistBlock}`;
}

/**
 * Renders the mandatory silent word-by-word lexicon audit checklist, matching
 * `generate_hsk_sentences.py`.
 */
export function formatSilentLexiconAudit(levelLabel = "HSK 1") {
  return `- **Word-by-word lexicon audit (mandatory before outputting)**: Mentally segment every generated sentence/passage into individual Chinese words and verify EVERY word is either (a) in the allowed New ${levelLabel} whitelist above, (b) explicitly required target word/grammar, or (c) one of the narrow numeral/name/punctuation exceptions. Rewrite any sentence containing an out-of-level word.`;
}
