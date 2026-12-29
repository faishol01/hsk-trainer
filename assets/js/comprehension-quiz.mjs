// New HSK (3.0) Reading & Listening Comprehension Quiz engine:
// - User chooses ONLY test section ("reading" | "listening"), HSK level (1–6), and passage count.
// - Topics (from data/topics.csv for that HSK level), passage format ("narrative" | "dialogue" | "mixed"),
//   targeted SRS words, allowed lexicon sample, and questions per passage are chosen randomly.
// - Dialogue passages ("男：..." / "女：...") are parsed turn-by-turn for distinct male/female audio playback.

import { requestAIJson } from "./story-ai.mjs";
import { classifyWordPriority, orderByPriority } from "./quiz-priority.mjs";
import {
  buildAllowedVocabularyList,
  formatSilentLexiconAudit,
  formatStrictVocabularyLockSection,
} from "./hsk-lexicon.mjs";
import {
  describeAIError,
  extractPracticedWords,
} from "./translation-quiz.mjs";

const topicsCacheByFetcher = new WeakMap();
let defaultTopicsPromise = null;

function shuffled(arr, rng = Math.random) {
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const cleanHanzi = (s) =>
  String(s || "")
    .replace(/\d+$/, "")
    .trim();

export function normalizeHskLevelInfo(hskLevel) {
  const raw = String(hskLevel ?? "2").trim().toLowerCase();
  if (raw.includes("7") || raw.includes("8") || raw.includes("9")) {
    return { levelNum: 7, examLevelId: "hsk-7_9", label: "HSK 7–9" };
  }
  const m = raw.match(/([1-6])/);
  const num = m ? Number(m[1]) : 2;
  return {
    levelNum: num,
    examLevelId: `hsk-${num}`,
    label: `HSK ${num}`,
  };
}

/** Parses a single CSV line handling optional RFC-4180 double-quoted fields. */
export function parseCSVLine(line) {
  const fields = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && cur.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur.trim());
  return fields;
}

/**
 * Parses `data/topics.csv` (`examLevelId,level1Content,level2Content,level3Content`).
 */
export function parseTopicsCSV(csvText) {
  const lines = String(csvText || "")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  const startIdx = /^examlevelid\b/i.test(lines[0]) ? 1 : 0;
  const topics = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseCSVLine(lines[i]);
    if (cols.length < 4) continue;
    const [examLevelId, level1, level2, ...rest] = cols;
    const level3 = rest.join("，").trim();
    if (!examLevelId || !level1) continue;
    const parts = [level1, level2].filter(Boolean).join(" > ");
    const label = level3 ? `${parts}：${level3}` : parts;
    topics.push({
      examLevelId: examLevelId.toLowerCase(),
      level1,
      level2,
      level3,
      label,
    });
  }
  return topics;
}

/** Loads and caches parsed rows from `data/topics.csv`. */
export async function loadTopicsData(fetcher = fetch) {
  const useDefault = fetcher === fetch;
  if (useDefault && defaultTopicsPromise) return defaultTopicsPromise;
  if (typeof fetcher === "function" && topicsCacheByFetcher.has(fetcher)) {
    return topicsCacheByFetcher.get(fetcher);
  }
  const promise = (async () => {
    try {
      const url = new URL("../../data/topics.csv", import.meta.url);
      const res = await fetcher(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseTopicsCSV(await res.text());
    } catch (err) {
      console.warn("Could not load data/topics.csv:", err);
      return [];
    }
  })();
  if (useDefault) defaultTopicsPromise = promise;
  if (typeof fetcher === "function") topicsCacheByFetcher.set(fetcher, promise);
  return promise;
}

/**
 * Randomly selects `count` distinct topics from `topics` matching `hskLevel` (`hsk-1`..`hsk-6`, `hsk-7_9`).
 */
export function pickRandomTopicsForLevel(
  topics = [],
  hskLevel = "HSK 2",
  count = 1,
  rng = Math.random,
) {
  const { examLevelId, label } = normalizeHskLevelInfo(hskLevel);
  const matching = (topics || []).filter(
    (t) => t?.examLevelId === examLevelId && t?.label,
  );
  const needed = Math.max(1, Number(count) || 1);
  if (!matching.length) {
    return Array.from({ length: needed }, () => ({
      examLevelId,
      level1: "日常生活",
      level2: "日常事务",
      level3: `${label} 日常话题`,
      label: `日常生活 > 日常事务（${label}）`,
    }));
  }
  const picked = [];
  while (picked.length < needed) {
    picked.push(...shuffled(matching, rng));
  }
  return picked.slice(0, needed);
}

/**
 * Given ONLY the 3 user-chosen parameters (`section`, `hskLevel`, `passageCount`),
 * randomly chooses all other prompt placeholders (`theme`, `passageFormat`,
 * `questionsPerPassage`, `targetWords`, `allowedWords`).
 */
export function pickRandomComprehensionConfig({
  section = "reading",
  hskLevel = "HSK 2",
  passageCount = 2,
  passageFormat: requestedFormat = null,
  topics = [],
  words = [],
  flashcardMap = null,
  wordProgressMap = null,
  now = Date.now(),
  rng = Math.random,
} = {}) {
  const resolvedSection = section === "listening" ? "listening" : "reading";
  const levelInfo = normalizeHskLevelInfo(hskLevel);
  const resolvedPassageCount = Math.max(
    1,
    Math.min(5, Math.round(Number(passageCount) || 1)),
  );

  // 1. Random topics from data/topics.csv for the exact HSK level
  const chosenTopics = pickRandomTopicsForLevel(
    topics,
    levelInfo.examLevelId,
    resolvedPassageCount,
    rng,
  );
  const themePromptText =
    resolvedPassageCount === 1
      ? chosenTopics[0].label
      : chosenTopics
          .map((t, idx) => `Passage ${idx + 1}: ${t.label}`)
          .join("\n");

  // 2. Passage format ("narrative" | "dialogue" | "mixed") — honors user selection or randomizes when omitted
  const normReqFmt = String(requestedFormat || "").trim().toLowerCase();
  let passageFormat;
  if (normReqFmt === "dialogue" || normReqFmt === "narrative") {
    passageFormat = normReqFmt;
  } else if (normReqFmt === "mixed" || normReqFmt === "mix") {
    if (resolvedPassageCount === 1) {
      const dialogueProb = resolvedSection === "listening" ? 0.6 : 0.5;
      passageFormat = rng() < dialogueProb ? "dialogue" : "narrative";
    } else {
      passageFormat = "mixed";
    }
  } else if (resolvedPassageCount === 1) {
    const dialogueProb = resolvedSection === "listening" ? 0.6 : 0.5;
    passageFormat = rng() < dialogueProb ? "dialogue" : "narrative";
  } else {
    const r = rng();
    passageFormat = r < 0.5 ? "mixed" : r < 0.78 ? "dialogue" : "narrative";
  }

  // 3. Random questionsPerPassage scaled to New HSK level complexity
  const qChoices =
    levelInfo.levelNum === 1
      ? [1, 2]
      : levelInfo.levelNum <= 3
        ? [2, 3]
        : [2, 3, 4];
  const questionsPerPassage = qChoices[Math.floor(rng() * qChoices.length)];

  // 4. Random targetWords (SRS-prioritized) & allowedWords sample from vocabulary.mjs
  const cappedVocabLevel = Math.min(levelInfo.levelNum, 6);
  const allowedLevelSet = new Set(
    Array.from({ length: cappedVocabLevel }, (_, i) => `hsk-${i + 1}`),
  );
  const exactLevelTag = `hsk-${cappedVocabLevel}`;
  const eligibleWords = (words || []).filter(
    (w) => w?.[0] && w?.[1] && w?.[3] && allowedLevelSet.has(w[4]),
  );
  const exactLevelWords = eligibleWords.filter((w) => w[4] === exactLevelTag);
  const targetSourcePool = exactLevelWords.length
    ? exactLevelWords
    : eligibleWords;

  const prioritizedTargets = targetSourcePool.length
    ? orderByPriority(
        targetSourcePool,
        (w) => classifyWordPriority(w, { flashcardMap, wordProgressMap, now }),
        rng,
      )
    : [];

  const targetWordCount = Math.min(
    Math.max(3, resolvedPassageCount * 2),
    prioritizedTargets.length,
  );
  const seenTargetHanzi = new Set();
  const targetEntries = [];
  for (const w of prioritizedTargets) {
    const h = cleanHanzi(w[0]);
    if (!h || seenTargetHanzi.has(h)) continue;
    seenTargetHanzi.add(h);
    targetEntries.push(w);
    if (targetEntries.length >= targetWordCount) break;
  }
  const targetWords = targetEntries.map((w) => cleanHanzi(w[0]));

  // Full cumulative closed whitelist for New HSK 3.0 `1..cappedVocabLevel`
  const allowedWords = buildAllowedVocabularyList(words, cappedVocabLevel);
  const allowedWordsText = allowedWords.length
    ? allowedWords.join(", ")
    : `(every official New ${levelInfo.label} (3.0) word or lower)`;

  return {
    section: resolvedSection,
    hskLevel: levelInfo.label,
    levelNum: levelInfo.levelNum,
    examLevelId: levelInfo.examLevelId,
    passageCount: resolvedPassageCount,
    questionsPerPassage,
    passageFormat,
    topics: chosenTopics,
    theme: themePromptText,
    targetEntries,
    targetWords,
    targetWordsText: targetWords.length ? targetWords.join(", ") : "(any core level words)",
    allowedWords,
    allowedWordsText,
  };
}

/**
 * Builds the synthesized New HSK Reading & Listening Comprehension prompt
 * matching `HSK_COMPREHENSION_QUIZ_PROMPT.md`.
 */
export function buildComprehensionPrompt(config) {
  const {
    section,
    hskLevel,
    theme,
    passageFormat,
    passageCount,
    questionsPerPassage,
    targetWordsText,
    allowedWords = [],
    allowedWordsText,
  } = config;
  const resolvedAllowedWords =
    Array.isArray(allowedWords) && allowedWords.length
      ? allowedWords
      : allowedWordsText && !String(allowedWordsText).startsWith("(")
        ? String(allowedWordsText).split(/\s*,\s*/).filter(Boolean)
        : [];
  const vocabLockSection = formatStrictVocabularyLockSection({
    levelLabel: hskLevel,
    allowedWords: resolvedAllowedWords,
    targetAllowance: `plus Targeted words (${targetWordsText})`,
  });
  const lexiconAudit = formatSilentLexiconAudit(hskLevel);

  const isNarrativeOnly = passageFormat === "narrative";
  const isDialogueOnly = passageFormat === "dialogue";

  const sectionDesignBlock =
    section === "listening"
      ? isNarrativeOnly
        ? `- Section is "listening" (single-speaker spoken short passage / 短文):
  - Write natural spoken Mandarin meant to be heard aloud once or twice by ONE narrator or speaker (e.g., a short personal story, voice message, announcement, or everyday plan): crisp clause rhythm, everyday spoken phrasing, and clear spoken transitions (本来…, 后来…, 可是…, 所以…).
  - Avoid unfair audio-only homophone traps where the answer depends on distinguishing identical sounds without context (e.g., bare 他 vs. 她 vs. 它 when gender is never established).
  - Test auditory comprehension of spoken sequence (先…后…), plan changes, causes/reasons, schedules, rules/conditions, and implied conclusions.`
        : `- Section is "listening":
  - Write natural spoken Mandarin meant to be heard aloud once or twice: crisp clause rhythm, everyday spoken particles (吧, 呢, 吗, 啊), and realistic conversational reactions (好的, 没问题, 太贵了, 离得远).
  - Avoid unfair audio-only homophone traps where the answer depends on distinguishing identical sounds without context (e.g., bare 他 vs. 她 vs. 它 when gender is never established).
  - Test auditory comprehension of spoken sequence (先…后…), polite refusals, recommendations, plan changes, speaker roles, and implied intentions.`
      : isNarrativeOnly
        ? `- Section is "reading" (narrative prose / 短文):
  - Write natural written Mandarin prose with denser connected facts across clauses (schedules, everyday stories, notices, rules/discounts, comparisons, or plans).
  - Pack enough related details that the reader must hold and connect multiple pieces of information across sentences.`
        : `- Section is "reading":
  - Write natural written or conversational Mandarin with denser connected facts across clauses (schedules, everyday stories, notices, rules/discounts, comparisons, or plans).
  - Pack enough related details that the reader must hold and connect multiple pieces of information across sentences.`;

  const formatRuleBlock = isNarrativeOnly
    ? `STRICT FORMAT REQUIREMENT — "narrative" ONLY:
- EVERY passage MUST be a single continuous narrative prose passage (短文 / monologue / short story / spoken announcement) with "format": "narrative".
- Do NOT write a dialogue or two-speaker conversation. NEVER use speaker labels such as "男：", "女：", "A：", "B：", or turn-by-turn lines.`
    : isDialogueOnly
      ? `STRICT FORMAT REQUIREMENT — "dialogue" ONLY:
- EVERY passage MUST be a conversation between exactly two speakers, 男 and 女, with "format": "dialogue".
- Do NOT write narrative prose.`
      : `Format selection ("mixed"):
- Include BOTH formats (at least one "narrative" and at least one "dialogue" when ${passageCount} >= 2), choosing whichever format best fits each scenario.
- "narrative": continuous prose (短文) with no speaker prefixes.
- "dialogue": a conversation between exactly two speakers, 男 and 女.`;

  const dialogueSectionBlock = isNarrativeOnly
    ? ""
    : `
### 3b. Dialogue Rules (${isDialogueOnly ? "mandatory for every passage" : 'mandatory when format is "dialogue"'})
- Put each turn on its own line starting with exact "男：" or "女：" (Chinese full-width colon "："), followed immediately by the spoken text. Nothing else before the colon (no names, numbers, spaces, or bullets), and no narration lines between turns:
  男：<text>
  女：<text>
- Only these two speakers. Either may speak first, turns need not strictly alternate, and both 男 and 女 must speak at least once. Separate turns with "\\n" in JSON.
- Speakers may call each other by name/title inside their lines (小王, 李老师), but questions MUST refer to them as "男的" and "女的".
- Exploit dialogue dynamics: ask about the final agreed decision after a mind-change, combine a fact from one speaker with a condition from the other, test who said/did what, or test implied meaning (HSK 3+).
`;

  const comprehensionTypesBlock = isNarrativeOnly
    ? `  C1. Required action & sequence ("他需要先做什么？" / "做完…以后小李要做什么？")
  C2. Suggestion, refusal & final decision ("她最后决定怎么去？" / "小明最后买了几件？")
  C3. Cause, purpose & condition ("小王为什么…？" / "在什么情况下可以…？")
  C4. Time, schedule & reverse-deadline reasoning ("最晚几点从家出发？" / "大概几点能到家？")
  C5. State tracking & category aggregation ("小明现在有几个水果？")
  C6. Rule, discount & exception application ("买两张机票要多少钱？")
  C7. Ownership & reference ("现在谁有西瓜？" / "‘这个’指的是什么？")
  C8. Computed or implied comparison ("现在谁的苹果多？")
  C9. Setting, relationship & implied meaning ("这段话最可能是在哪里听到的？" / "说话人是什么意思？")
  C10. Paraphrase & multi-fact judgment ("根据短文，下面哪项是正确的？")`
    : `  C1. Required action & sequence ("男的需要先做什么？" / "做完…以后他要做什么？")
  C2. Suggestion, refusal & final decision ("女的建议怎么去？" / "男的最后决定买几件？")
  C3. Cause, purpose & condition ("男的为什么…？" / "在什么情况下可以…？")
  C4. Time, schedule & reverse-deadline reasoning ("最晚几点从家出发？" / "大概几点能到家？")
  C5. State tracking & category aggregation ("小明现在有几个水果？")
  C6. Rule, discount & exception application ("买两张机票要多少钱？")
  C7. Ownership, reference & speaker attribution ("现在谁有西瓜？" / "‘这个’指的是什么？")
  C8. Computed or implied comparison ("现在谁的苹果多？")
  C9. Setting, relationship & implied meaning ("他们最可能在哪里？" / "女的是什么意思？")
  C10. Paraphrase & multi-fact judgment ("根据短文/对话，下面哪项是正确的？")`;

  const checklistFormatItem = isNarrativeOnly
    ? `4. Format check: EVERY passage has "format": "narrative" and is continuous prose with NO "男：" / "女：" speaker prefixes and NO dialogue turns.`
    : isDialogueOnly
      ? `4. Format check: EVERY passage has "format": "dialogue", every line matches ^(男|女)：.+$, both speakers appear, and passagePinyin / passageEnglish have the exact same line count and speaker order.`
      : `4. For dialogue passages: every line matches ^(男|女)：.+$, both speakers appear, and passagePinyin / passageEnglish have the exact same line count and speaker order.`;

  const schemaFormatValue = isNarrativeOnly
    ? "narrative"
    : isDialogueOnly
      ? "dialogue"
      : "narrative | dialogue";
  const schemaPassageHint = isNarrativeOnly
    ? "Full continuous Chinese narrative prose passage (NO speaker labels, NO 男：/女：)"
    : isDialogueOnly
      ? "Dialogue lines only: 男：...\\n女：..."
      : "Full Chinese passage. For dialogue: 男：...\\n女：...";
  const schemaPinyinHint = isNarrativeOnly
    ? "Tone-marked pinyin aligned with the narrative passage"
    : isDialogueOnly
      ? "Tone-marked pinyin lines starting with 男： or 女："
      : "Tone-marked pinyin aligned with passage. For dialogue: same lines starting with 男： or 女：";
  const schemaEnglishHint = isNarrativeOnly
    ? "Natural English translation of the narrative passage"
    : isDialogueOnly
      ? "Natural English translation lines starting with Man: or Woman:"
      : "Natural English translation. For dialogue: same lines starting with Man: or Woman:";

  const formatConstraintLine = isNarrativeOnly
    ? `- EVERY passage MUST have "format": "narrative" and continuous prose text (never a dialogue, never "男：" or "女：").`
    : isDialogueOnly
      ? `- EVERY passage MUST have "format": "dialogue" with "男：" / "女：" turns.`
      : `- When passageCount >= 2, include at least one "narrative" and at least one "dialogue" passage.`;

  return `You are a senior exam item writer for the official New HSK (新汉语水平考试, 3.0 standard). You write authentic, exam-grade ${section} comprehension items that make the candidate THINK and genuinely test whether they understood the Chinese passage — never simple "scan and copy the matching word" questions.

## User Configuration
- Test section target: ${section}   ("reading" or "listening")
- Target HSK level: New ${hskLevel} (strict ceiling: ${hskLevel} or lower)
- Theme / topic(s):
${theme}
- Passage format: ${passageFormat}
- Passages to generate: ${passageCount}
- Questions per passage: ${questionsPerPassage}
- Targeted words (must include): ${targetWordsText}

${vocabLockSection}

## 1. Strict Level & Target Word Lock
- Every word in every passage, question, and all 4 answer options MUST come strictly from the allowed New ${hskLevel} whitelist above (or the narrow numeral/name/punctuation exceptions).
- Always write numbers in Chinese characters (十二路, 七点半, 四十分钟, 三百块), NEVER Arabic digits, so pinyin aligns character-by-character and TTS audio reads naturally.
- Every word in Targeted words (${targetWordsText}) must appear naturally at least once across the passages AND be needed to understand at least one question (never dropped in as decorative filler).
- Grammar structures must stay strictly within New ${hskLevel} or lower (no out-of-level idioms or literary conjunctions).

## 2. Section-Specific Design (${section})
Adapt register, pacing, and cognitive traps to the target exam section:
${sectionDesignBlock}

## 3. Passage Format, Length & Complexity by Level
${formatRuleBlock}

| Level   | Dialogue turns | Reading prose | Listening length | Reasoning steps / question | Numbers & conditions ceiling         |
|---------|----------------|---------------|------------------|----------------------------|--------------------------------------|
| HSK 1   | 2–4 turns      | 30–60 字      | 25–55 字         | 1–2 steps                  | ≤ 二十, whole counts, simple times   |
| HSK 2   | 2–6 turns      | 50–100 字     | 40–85 字         | 2 steps                    | ≤ 一百, prices, clock times          |
| HSK 3   | 4–8 turns      | 80–150 字     | 60–120 字        | 2–3 steps                  | ≤ 一千, durations, transit/schedules |
| HSK 4   | 5–10 turns     | 120–220 字    | 85–160 字        | 2–3 steps + conditions     | discounts, rules, exceptions         |
| HSK 5–6 | 6–12 turns     | 180–350 字    | 120–240 字       | 3+ steps + attitude/implicature | nuanced conditions & tone       |
${isNarrativeOnly ? "" : '(For dialogues, count character length excluding the "男：" / "女：" prefixes.)\n'}
### 3a. Scenario & "Puzzle State" Rules (all passages)
- Write authentic, idiomatic Mainland China Mandarin — never stiff textbookese or English translationese (翻译腔).
- Build every passage around a dynamic situation rather than static isolated facts. Include at least TWO of these elements${isNarrativeOnly ? "" : " (or at least ONE clear contrast/sequence in a 2-turn HSK 1–2 dialogue)"}:
  a) Sequence & prerequisite: one action must happen before another (请先…再/后…, 吃完饭就…, …以后还要…).
  b) Rejection, correction, or change of plan: an initial option is rejected or updated (地铁站离得远，坐…能直接到; 本来…后来…; 有点儿贵…那…吧).
  c) Transfer or action between people: A gives, lends, picks up, or buys something to give to B (给了, 买了送给, 来取昨天送到…的…).
  d) Rule, condition, or exception: a discount, bundle deal, requirement, or exception (如果…就…, 买三张只要…, 第二件便宜…, 除了…以外).
  e) Time, duration, or schedule chain: start time + duration + travel time or early-arrival buffer (前十分钟到).
  f) Quantity change or comparison: counts that change or people/items compared (还剩, 又/再, 比…更…, 一样).
- Include distractor facts: true but non-answering details (the rejected transit mode, the initial count before giving some away, the place an item came from originally, or the second action instead of the first) that trap keyword-scanners.
- Keep all facts internally consistent; never contradict an earlier statement unless the passage explicitly signals a change (后来, 但是, 不对, 现在, 那…吧).
${dialogueSectionBlock}
## 4. Question Design Rules (MUST Test Genuine Passage Comprehension)
Every question MUST require understanding the Chinese passage — NEVER blind guessing, outside world knowledge, mechanical word-matching, or dry math detached from language meaning.
- Blind test (mandatory): If the passage is hidden, a native Chinese speaker must NOT be able to guess the right option from common sense, world knowledge, grammar, or option length/specificity.
- Paraphrase, don't copy: Rephrase ideas in questions and correct options using level-appropriate synonyms or summaries. Put literal surface words from the passage inside wrong options with a distorted role, sequence, or negation.
- Comprehension over pure math: Calculations (times, prices, counts) are ONLY valid when getting the right figure requires understanding Chinese phrasing (e.g., 便宜一百块 = ¥100 off, 前十分钟 = 10 min before, 给了 vs. 送给). Mix in sequence, recommendations, reasons, conditions, roles, or inference.
- No verbatim calculated answers: When a question requires calculation or synthesis, the resulting answer must NOT appear verbatim in the passage.
- Cross-clause synthesis: When a passage has 3+ sentences${isNarrativeOnly ? "" : " or turns"}, at most ONE question may be answered from a single clause; every other question must connect at least 2 clauses${isNarrativeOnly ? "" : " or dialogue turns"} (steps >= 2).
- Self-contained: Every question must stand on its own (never write "根据上一题"). Write questions and all 4 options in Chinese (Hanzi); end questions with "？".

Use distinct comprehension types across questions of the same passage:
${comprehensionTypesBlock}

## 5. Four-Option (A, B, C, D) Distractor Rules
- Every question has EXACTLY 4 options (A, B, C, D) and EXACTLY 1 correct option.
- All 4 options must match in category, grammatical structure, unit, and approximate length.
- Every wrong option must come from a specific, named misreading of the passage (record it in "distractorRationale"): surface-word/rejected-option trap, sequence/role swap, missed step/early-plan trap, lexical/directional misread, or topic-consistent unsupported trap.
- Never use "以上都对", "都不对", "不知道", or "没说".
- Place numeric and clock-time options in strictly ascending order.
- Distribute correctIndex across 0, 1, 2, 3.

## 6. Silent Self-Verification Checklist
Before outputting JSON, verify silently for every question:
1. Passes the blind test (unanswerable if passage is hidden).
2. Re-solved from scratch using ONLY the passage; unambiguous under Chinese phrasing (给 / 买…送给, 还/又/再, 现在 vs. 本来, 前/后, 便宜 X 块).
3. Strict New ${hskLevel} level lock, Chinese character numerals only (no Arabic digits), all targeted words naturally used.
${lexiconAudit}
${checklistFormatItem}

## 7. Required Output Format
Return ONLY valid JSON (no markdown fences, no commentary outside JSON) conforming to this exact schema:
{
  "section": "${section}",
  "level": "${hskLevel}",
  "passages": [
    {
      "theme": "Passage theme",
      "title": "短标题",
      "format": "${schemaFormatValue}",
      "passage": "${schemaPassageHint}",
      "passagePinyin": "${schemaPinyinHint}",
      "passageEnglish": "${schemaEnglishHint}",
      "targetWordsUsed": ["词一", "词二"],
      "questions": [
        {
          "question": "Chinese question？",
          "questionPinyin": "Tone-marked pinyin of the question",
          "questionEnglish": "English translation of the question",
          "options": ["选项A", "选项B", "选项C", "选项D"],
          "optionsPinyin": ["...", "...", "...", "..."],
          "optionsEnglish": ["...", "...", "...", "..."],
          "correctIndex": 1,
          "comprehensionTypes": ["C1"],
          "steps": 2,
          "solution": "Step-by-step English explanation citing the exact passage facts",
          "distractorRationale": [
            "Specific misreading leading to option A",
            "",
            "Specific misreading leading to option C",
            "Specific misreading leading to option D"
          ]
        }
      ]
    }
  ]
}
Constraints:
- "passages" has exactly ${passageCount} items; each "questions" array has exactly ${questionsPerPassage} items.
${formatConstraintLine}
- "options", "optionsPinyin", "optionsEnglish", and "distractorRationale" each have exactly 4 items.
- "correctIndex" is an integer 0, 1, 2, or 3, and distractorRationale[correctIndex] is "".`;
}

const DIALOGUE_TURN_RE = /^\s*(男|女)\s*[：:]\s*(.+)$/;
const PINYIN_PREFIX_RE = /^\s*(?:男|女|nán|nǚ|nan|nv)\s*[：:]\s*/i;
const ENGLISH_PREFIX_RE = /^\s*(?:man|woman|male|female|男|女|m|w)\s*[：:]\s*/i;

/**
 * Parses a `"男：...\n女：..."` dialogue passage (along with aligned pinyin and English lines)
 * into structured speaker turns with `"male"` / `"female"` voice gender tags.
 */
export function parseDialogueTurns(
  passage = "",
  passagePinyin = "",
  passageEnglish = "",
) {
  const rawLines = String(passage || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!rawLines.length) {
    return { isValidDialogue: false, hasMale: false, hasFemale: false, turns: [] };
  }

  const pinyinLines = String(passagePinyin || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const englishLines = String(passageEnglish || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const turns = [];
  let hasMale = false;
  let hasFemale = false;

  for (let i = 0; i < rawLines.length; i++) {
    const match = rawLines[i].match(DIALOGUE_TURN_RE);
    if (!match) {
      return {
        isValidDialogue: false,
        hasMale,
        hasFemale,
        turns: [],
      };
    }
    const speaker = match[1];
    const text = match[2].trim();
    if (!text) {
      return { isValidDialogue: false, hasMale, hasFemale, turns: [] };
    }
    const gender = speaker === "男" ? "male" : "female";
    if (gender === "male") hasMale = true;
    else hasFemale = true;

    const rawPy = pinyinLines.length === rawLines.length ? pinyinLines[i] : "";
    const rawEn = englishLines.length === rawLines.length ? englishLines[i] : "";

    turns.push({
      index: i,
      speaker,
      gender,
      text,
      pinyin: rawPy.replace(PINYIN_PREFIX_RE, "").trim(),
      english: rawEn.replace(ENGLISH_PREFIX_RE, "").trim(),
    });
  }

  return {
    isValidDialogue: turns.length >= 2 && hasMale && hasFemale,
    hasMale,
    hasFemale,
    turns,
  };
}

const CHINESE_QUESTION_NUMERALS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/**
 * Formats a question string as spoken HSK Listening exam audio
 * (e.g. `"问：男的需要先做什么？"` for 1 question, or `"第一题：..."`, `"第二题：..."` for 2+).
 */
export function formatSpokenQuestionText(
  questionText = "",
  questionIndex = 0,
  totalQuestions = 1,
) {
  const clean = String(questionText || "")
    .replace(/^\s*(?:问|问题|第[一二三四五六七八九十\d]+题)\s*[：:]\s*/, "")
    .trim();
  if (!clean) return "";
  if (totalQuestions <= 1) return `问：${clean}`;
  const ord =
    CHINESE_QUESTION_NUMERALS[questionIndex] || String(questionIndex + 1);
  return `第${ord}题：${clean}`;
}

export const LISTENING_QUESTION_DELAY_MS = 10000;

/**
 * Builds the full ordered listening audio sequence for a passage:
 * 1. Dialogue turns (`男` in male voice, `女` in female voice) OR narrative passage,
 * 2. Followed (when `includeQuestions` is true) by each spoken question (`问：...` / `第一题：...`),
 *    with a 10-second (`LISTENING_QUESTION_DELAY_MS`) pause between questions.
 */
export function buildListeningAudioSequence(
  passageObj,
  {
    includeQuestions = true,
    beforeFirstQuestionPauseMs = 1000,
    betweenQuestionsPauseMs = LISTENING_QUESTION_DELAY_MS,
  } = {},
) {
  if (!passageObj) return [];
  const segments = [];
  const isDialogue =
    passageObj.format === "dialogue" &&
    Array.isArray(passageObj.dialogueTurns) &&
    passageObj.dialogueTurns.length > 0;

  if (isDialogue) {
    passageObj.dialogueTurns.forEach((turn, idx) => {
      segments.push({
        kind: "dialogue-turn",
        turnIndex: idx,
        speaker: turn.speaker,
        gender: turn.gender,
        text: turn.text,
        statusLabel: `${turn.speaker} speaking…`,
      });
    });
  } else if (passageObj.passage) {
    segments.push({
      kind: "passage",
      speaker: "短文",
      gender: null,
      text: passageObj.passage,
      statusLabel: "Passage playing…",
    });
  }

  if (includeQuestions && Array.isArray(passageObj.questions)) {
    const total = passageObj.questions.length;
    passageObj.questions.forEach((q, qi) => {
      const spokenText = formatSpokenQuestionText(q?.question, qi, total);
      if (!spokenText) return;
      segments.push({
        kind: "question",
        questionIndex: qi,
        speaker: "问",
        gender: null,
        text: spokenText,
        pauseBeforeMs:
          qi === 0 ? beforeFirstQuestionPauseMs : betweenQuestionsPauseMs,
        pauseLabel: `Question ${qi + 1}`,
        statusLabel: `Question ${qi + 1} playing…`,
      });
    });
  }

  return segments;
}

const NUMERIC_OR_TIME_OPT_RE =
  /^[零一二两三四五六七八九十百千万半点分块元张个件本岁天号月年\d:：]+/;

export function isNumericOrTimeOptionSet(options = []) {
  if (!Array.isArray(options) || options.length < 2) return false;
  return options.every((opt) => NUMERIC_OR_TIME_OPT_RE.test(String(opt || "").trim()));
}

function normalizeStringArray(arr, len, fallback = "") {
  return Array.from({ length: len }, (_, i) =>
    typeof arr?.[i] === "string" ? arr[i].trim() : fallback,
  );
}

/**
 * Validates and normalizes an AI-generated comprehension response, parsing dialogue
 * turns and shuffling non-numeric 4-option sets (remapping `correctIndex`).
 */
export function normalizeComprehensionSession(
  rawJson,
  config,
  { rng = Math.random, shuffleOptions = true } = {},
) {
  const rawPassages = Array.isArray(rawJson?.passages) ? rawJson.passages : [];
  if (!rawPassages.length) {
    throw new Error("Comprehension response contained no passages");
  }

  const passages = rawPassages.map((p, pIdx) => {
    const passageText = String(p?.passage || "").trim();
    if (!passageText) {
      throw new Error(`Passage ${pIdx + 1} is empty`);
    }
    const passagePinyin = String(p?.passagePinyin || "").trim();
    const passageEnglish = String(p?.passageEnglish || "").trim();
    const parsedDialogue = parseDialogueTurns(
      passageText,
      passagePinyin,
      passageEnglish,
    );

    const declaredFormat = String(p?.format || "").toLowerCase();
    const format = parsedDialogue.isValidDialogue
      ? "dialogue"
      : declaredFormat === "dialogue" && parsedDialogue.turns.length > 0
        ? "dialogue"
        : "narrative";

    const rawQuestions = Array.isArray(p?.questions) ? p.questions : [];
    if (!rawQuestions.length) {
      throw new Error(`Passage ${pIdx + 1} has no questions`);
    }

    const questions = rawQuestions.map((q, qIdx) => {
      const qText = String(q?.question || "").trim();
      if (!qText) {
        throw new Error(`Passage ${pIdx + 1} question ${qIdx + 1} is missing text`);
      }
      if (!Array.isArray(q?.options) || q.options.length !== 4) {
        throw new Error(
          `Passage ${pIdx + 1} question ${qIdx + 1} must have exactly 4 options`,
        );
      }
      const options = q.options.map((o) => String(o || "").trim());
      if (options.some((o) => !o)) {
        throw new Error(
          `Passage ${pIdx + 1} question ${qIdx + 1} has an empty option`,
        );
      }

      let correctIndex = Number(q?.correctIndex);
      if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
        correctIndex = 0;
      }

      let optionsPinyin = normalizeStringArray(q?.optionsPinyin, 4);
      let optionsEnglish = normalizeStringArray(q?.optionsEnglish, 4);
      let distractorRationale = normalizeStringArray(q?.distractorRationale, 4);

      let finalOptions = options;
      if (shuffleOptions && !isNumericOrTimeOptionSet(options)) {
        const indices = shuffled([0, 1, 2, 3], rng);
        finalOptions = indices.map((i) => options[i]);
        optionsPinyin = indices.map((i) => optionsPinyin[i]);
        optionsEnglish = indices.map((i) => optionsEnglish[i]);
        distractorRationale = indices.map((i) => distractorRationale[i]);
        correctIndex = indices.indexOf(correctIndex);
      }
      distractorRationale[correctIndex] = "";

      const types = Array.isArray(q?.comprehensionTypes)
        ? q.comprehensionTypes.map((t) => String(t).trim()).filter(Boolean)
        : typeof q?.comprehensionType === "string" && q.comprehensionType.trim()
          ? [q.comprehensionType.trim()]
          : [];

      return {
        question: qText,
        questionPinyin: String(q?.questionPinyin || "").trim(),
        questionEnglish: String(q?.questionEnglish || "").trim(),
        options: finalOptions,
        optionsPinyin,
        optionsEnglish,
        correctIndex,
        comprehensionTypes: types,
        steps: Math.max(1, Number(q?.steps) || 1),
        solution: String(q?.solution || "").trim(),
        distractorRationale,
      };
    });

    return {
      theme:
        String(p?.theme || "").trim() ||
        config?.topics?.[pIdx]?.label ||
        config?.topics?.[0]?.label ||
        "",
      title: String(p?.title || "").trim() || `第${pIdx + 1}篇`,
      format,
      passage: passageText,
      passagePinyin,
      passageEnglish,
      dialogueTurns: format === "dialogue" ? parsedDialogue.turns : [],
      targetWordsUsed: Array.isArray(p?.targetWordsUsed)
        ? p.targetWordsUsed.map((w) => String(w).trim()).filter(Boolean)
        : [],
      questions,
    };
  });

  return {
    section: config?.section || "reading",
    level: config?.hskLevel || "HSK 2",
    config,
    passages,
    isFallback: false,
    notice: "",
  };
}

const CURATED_FALLBACK_BANK = [
  {
    minLevel: 1,
    maxLevel: 2,
    format: "narrative",
    title: "分水果",
    theme: "日常生活 > 饮食：食物饮品",
    passage: "小明有三个苹果，他给了小红两个。商店里有一个西瓜，小红买了，送给了小明。",
    passagePinyin:
      "Xiǎomíng yǒu sān gè píngguǒ, tā gěi le Xiǎohóng liǎng gè. Shāngdiàn lǐ yǒu yí gè xīguā, Xiǎohóng mǎi le, sòng gěi le Xiǎomíng.",
    passageEnglish:
      "Xiaoming had three apples and gave two to Xiaohong. There was a watermelon in the store; Xiaohong bought it and gave it to Xiaoming.",
    targetWordsUsed: ["苹果", "商店", "买", "送"],
    questions: [
      {
        question: "小明现在有几个水果？",
        questionPinyin: "Xiǎomíng xiànzài yǒu jǐ gè shuǐguǒ?",
        questionEnglish: "How many fruits does Xiaoming have now?",
        options: ["一个", "两个", "三个", "四个"],
        optionsPinyin: ["yí gè", "liǎng gè", "sān gè", "sì gè"],
        optionsEnglish: ["One", "Two", "Three", "Four"],
        correctIndex: 1,
        comprehensionTypes: ["C5"],
        steps: 2,
        solution:
          "Xiaoming kept 3 − 2 = 1 apple, plus 1 watermelon gifted by Xiaohong = 2 fruits.",
        distractorRationale: [
          "Counted only the remaining apple and forgot the watermelon.",
          "",
          "Surface trap: Xiaoming's starting number of apples before giving two away.",
          "Added 3 apples + 1 watermelon without subtracting the 2 given away.",
        ],
      },
      {
        question: "现在谁有西瓜？",
        questionPinyin: "Xiànzài shéi yǒu xīguā?",
        questionEnglish: "Who has the watermelon now?",
        options: ["小明", "小红", "商店", "没人有"],
        optionsPinyin: ["Xiǎomíng", "Xiǎohóng", "shāngdiàn", "méi rén yǒu"],
        optionsEnglish: ["Xiaoming", "Xiaohong", "The store", "Nobody"],
        correctIndex: 0,
        comprehensionTypes: ["C7"],
        steps: 2,
        solution:
          "Xiaohong bought the watermelon from the store and gave it to Xiaoming ('送给了小明').",
        distractorRationale: [
          "",
          "Confused the buyer (Xiaohong) with the final recipient (Xiaoming).",
          "Surface trap: where the watermelon was originally before purchase.",
          "Misread 送给 (gave as a gift) as lost or eaten.",
        ],
      },
    ],
  },
  {
    minLevel: 1,
    maxLevel: 3,
    format: "dialogue",
    title: "买衣服",
    theme: "日常生活 > 购物：商品价格",
    passage:
      "男：这件衣服多少钱？\n女：三百块。今天买两件的话，第二件便宜一百块。\n男：有点儿贵，我只要一件。\n女：你妻子不是也想要一件吗？\n男：对啊，那我买两件吧。",
    passagePinyin:
      "男：Zhè jiàn yīfu duōshao qián?\n女：Sānbǎi kuài. Jīntiān mǎi liǎng jiàn de huà, dì-èr jiàn piányi yìbǎi kuài.\n男：Yǒudiǎnr guì, wǒ zhǐ yào yí jiàn.\n女：Nǐ qīzi bú shì yě xiǎng yào yí jiàn ma?\n男：Duì a, nà wǒ mǎi liǎng jiàn ba.",
    passageEnglish:
      "Man: How much is this piece of clothing?\nWoman: Three hundred yuan. If you buy two today, the second one is one hundred yuan cheaper.\nMan: That's a bit expensive, I only want one.\nWoman: Didn't your wife also want one?\nMan: Right, then I'll buy two.",
    targetWordsUsed: ["衣服", "便宜", "贵", "妻子"],
    questions: [
      {
        question: "男的一共要花多少钱？",
        questionPinyin: "Nán de yígòng yào huā duōshao qián?",
        questionEnglish: "How much will the man spend in total?",
        options: ["三百块", "五百块", "六百块", "七百块"],
        optionsPinyin: ["sānbǎi kuài", "wǔbǎi kuài", "liùbǎi kuài", "qībǎi kuài"],
        optionsEnglish: ["300 yuan", "500 yuan", "600 yuan", "700 yuan"],
        correctIndex: 1,
        comprehensionTypes: ["C6", "C2"],
        steps: 3,
        solution:
          "He decides in the end to buy two ('那我买两件吧'): 300 for the first + (300 − 100) for the second = 500 yuan.",
        distractorRationale: [
          "Early-plan trap: his initial statement '我只要一件' before changing his mind.",
          "",
          "Forgot to subtract the 100-yuan discount on the second item.",
          "Added 100 yuan instead of subtracting the discount.",
        ],
      },
      {
        question: "男的为什么最后决定买两件？",
        questionPinyin: "Nán de wèishénme zuìhòu juédìng mǎi liǎng jiàn?",
        questionEnglish: "Why did the man finally decide to buy two?",
        options: ["衣服很便宜", "他妻子也想要", "女的送他一件", "第一件打折"],
        optionsPinyin: [
          "yīfu hěn piányi",
          "tā qīzi yě xiǎng yào",
          "nǚ de sòng tā yí jiàn",
          "dì-yī jiàn dǎzhé",
        ],
        optionsEnglish: [
          "The clothes are very cheap",
          "His wife also wants one",
          "The woman gives him one free",
          "The first item is discounted",
        ],
        correctIndex: 1,
        comprehensionTypes: ["C3", "C2"],
        steps: 2,
        solution:
          "The woman reminds him that his wife also wanted one ('你妻子不是也想要一件吗？'), and he agrees.",
        distractorRationale: [
          "Contradicts the man saying '有点儿贵' (a bit expensive).",
          "",
          "Misread '便宜一百块' (100 yuan off) as receiving a free item.",
          "The discount applies only to the second item, not the first.",
        ],
      },
    ],
  },
  {
    minLevel: 2,
    maxLevel: 6,
    format: "dialogue",
    title: "怎么去科技馆",
    theme: "日常生活 > 交通出行：出行方式",
    passage:
      "男：周末去科技馆坐地铁方便吗？\n女：地铁站离得远，坐十二路公交车能直接到门口。\n男：好，那我们星期六早上九点在车站见。",
    passagePinyin:
      "男：Zhōumò qù kējìguǎn zuò dìtiě fāngbiàn ma?\n女：Dìtiězhàn lí de yuǎn, zuò shí'èr lù gōngjiāochē néng zhíjiē dào ménkǒu.\n男：Hǎo, nà wǒmen xīngqīliù zǎoshang jiǔ diǎn zài chēzhàn jiàn.",
    passageEnglish:
      "Man: Is it convenient to take the subway to the science museum this weekend?\nWoman: The subway station is far away; taking Bus No. 12 goes directly to the entrance.\nMan: Okay, then let's meet at the bus stop at nine o'clock Saturday morning.",
    targetWordsUsed: ["周末", "方便", "远", "公交车"],
    questions: [
      {
        question: "女的建议怎么去科技馆？",
        questionPinyin: "Nǚ de jiànyì zěnme qù kējìguǎn?",
        questionEnglish: "How does the woman suggest getting to the science museum?",
        options: ["坐地铁", "走路去", "坐十二路公交车", "开车去"],
        optionsPinyin: [
          "zuò dìtiě",
          "zǒulù qù",
          "zuò shí'èr lù gōngjiāochē",
          "kāichē qù",
        ],
        optionsEnglish: [
          "Take the subway",
          "Walk there",
          "Take Bus No. 12",
          "Drive there",
        ],
        correctIndex: 2,
        comprehensionTypes: ["C2"],
        steps: 2,
        solution:
          "She explains the subway station is far away and recommends taking Bus 12 directly to the entrance.",
        distractorRationale: [
          "Surface-word trap: the man asked about the subway, but the woman rejected it as too far.",
          "Misread '直接到门口' as walking there.",
          "",
          "Driving is never suggested in the dialogue.",
        ],
      },
      {
        question: "他们打算什么时候见面？",
        questionPinyin: "Tāmen dǎsuàn shénme shíhou jiànmiàn?",
        questionEnglish: "When do they plan to meet?",
        options: ["星期五晚上", "星期六早上", "星期六下午", "星期天早上"],
        optionsPinyin: [
          "xīngqīwǔ wǎnshang",
          "xīngqīliù zǎoshang",
          "xīngqīliù xiàwǔ",
          "xīngqītiān zǎoshang",
        ],
        optionsEnglish: [
          "Friday evening",
          "Saturday morning",
          "Saturday afternoon",
          "Sunday morning",
        ],
        correctIndex: 1,
        comprehensionTypes: ["C1"],
        steps: 1,
        solution:
          "The man proposes meeting at 9:00 on Saturday morning ('星期六早上九点在车站见').",
        distractorRationale: [
          "Friday evening is not mentioned.",
          "",
          "Wrong time of day (he said 早上九点, morning).",
          "Confused 周末 with Sunday specifically instead of 星期六.",
        ],
      },
    ],
  },
  {
    minLevel: 3,
    maxLevel: 6,
    format: "dialogue",
    title: "前台取快递",
    theme: "日常生活 > 日常事务：业务办理",
    passage:
      "男：您好，我来取昨天送到前台的快递，请问需要什么证明？\n女：请先出示身份证，我看一下姓名后就可以给您。",
    passagePinyin:
      "男：Nín hǎo, wǒ lái qǔ zuótiān sòng dào qiántái de kuàidì, qǐngwèn xūyào shénme zhèngmíng?\n女：Qǐng xiān chūshì shēnfènzhèng, wǒ kàn yíxià xìngmíng hòu jiù kěyǐ gěi nín.",
    passageEnglish:
      "Man: Hello, I'm here to pick up the parcel delivered to the front desk yesterday. What ID do I need?\nWoman: Please show your ID card first; after I check the name, I can give it to you.",
    targetWordsUsed: ["需要", "先", "姓名"],
    questions: [
      {
        question: "男的需要先做什么？",
        questionPinyin: "Nán de xūyào xiān zuò shénme?",
        questionEnglish: "What does the man need to do first?",
        options: ["去前台寄快递", "出示身份证", "写下自己的姓名", "等明天再来取"],
        optionsPinyin: [
          "qù qiántái jì kuàidì",
          "chūshì shēnfènzhèng",
          "xiě xià zìjǐ de xìngmíng",
          "děng míngtiān zài lái qǔ",
        ],
        optionsEnglish: [
          "Send a parcel at the front desk",
          "Show his ID card",
          "Write down his name",
          "Come back tomorrow to pick it up",
        ],
        correctIndex: 1,
        comprehensionTypes: ["C1"],
        steps: 2,
        solution:
          "The woman tells him '请先出示身份证' (show your ID card first); checking his name happens after that.",
        distractorRationale: [
          "Confused 取 (pick up) with 寄 (send).",
          "",
          "Confused '我看一下姓名' (she checks the name) with writing his name down.",
          "Misread '昨天送到' (delivered yesterday) as needing to wait until tomorrow.",
        ],
      },
    ],
  },
  {
    minLevel: 2,
    maxLevel: 6,
    format: "narrative",
    title: "看电影的时间",
    theme: "日常生活 > 休闲：休闲安排",
    passage:
      "电影晚上七点半开始，一共两个小时。小李从家到电影院要四十分钟。他想在电影开始前十分钟到，所以吃完饭就出门了。电影结束以后，他还要坐半个小时的车回家。",
    passagePinyin:
      "Diànyǐng wǎnshang qī diǎn bàn kāishǐ, yígòng liǎng gè xiǎoshí. Xiǎo Lǐ cóng jiā dào diànyǐngyuàn yào sìshí fēnzhōng. Tā xiǎng zài diànyǐng kāishǐ qián shí fēnzhōng dào, suǒyǐ chī wán fàn jiù chūmén le. Diànyǐng jiéshù yǐhòu, tā hái yào zuò bàn gè xiǎoshí de chē huí jiā.",
    passageEnglish:
      "The movie starts at 7:30 p.m. and lasts two hours in total. It takes Xiao Li forty minutes to get from home to the cinema. He wants to arrive ten minutes before the movie starts, so he left right after eating. After the movie ends, he still has a half-hour ride home.",
    targetWordsUsed: ["电影", "开始", "小时", "结束"],
    questions: [
      {
        question: "小李最晚几点要从家出发？",
        questionPinyin: "Xiǎo Lǐ zuìwǎn jǐ diǎn yào cóng jiā chūfā?",
        questionEnglish: "What is the latest time Xiao Li needs to leave home?",
        options: ["六点二十", "六点四十", "六点五十", "七点二十"],
        optionsPinyin: [
          "liù diǎn èrshí",
          "liù diǎn sìshí",
          "liù diǎn wǔshí",
          "qī diǎn èrshí",
        ],
        optionsEnglish: ["6:20", "6:40", "6:50", "7:20"],
        correctIndex: 1,
        comprehensionTypes: ["C4"],
        steps: 2,
        solution:
          "7:30 start − 10 minutes early = 7:20 target arrival; minus 40 minutes travel = 6:40 departure.",
        distractorRationale: [
          "Subtracted an extra 20 minutes by mistake.",
          "",
          "Forgot the 10-minute early buffer (7:30 − 40 min = 6:50).",
          "Target arrival time at the cinema without subtracting travel time.",
        ],
      },
      {
        question: "小李大概几点能到家？",
        questionPinyin: "Xiǎo Lǐ dàgài jǐ diǎn néng dào jiā?",
        questionEnglish: "Roughly what time will Xiao Li get home?",
        options: ["九点半", "九点五十", "十点", "十点十分"],
        optionsPinyin: [
          "jiǔ diǎn bàn",
          "jiǔ diǎn wǔshí",
          "shí diǎn",
          "shí diǎn shí fēn",
        ],
        optionsEnglish: ["9:30", "9:50", "10:00", "10:10"],
        correctIndex: 2,
        comprehensionTypes: ["C4"],
        steps: 2,
        solution:
          "7:30 start + 2-hour movie = 9:30 end, plus 30-minute ride home = 10:00.",
        distractorRationale: [
          "Movie end time; forgot the half-hour ride home.",
          "Subtracted the 10-minute early arrival buffer from 10:00.",
          "",
          "Mistakenly added the 10-minute early buffer to the end time.",
        ],
      },
    ],
  },
];

export function buildFallbackComprehensionSession(
  config,
  { notice = "", rng = Math.random } = {},
) {
  const lvl = config?.levelNum || 2;
  const reqFmt = config?.passageFormat;
  const byFormat =
    reqFmt === "dialogue" || reqFmt === "narrative"
      ? CURATED_FALLBACK_BANK.filter((p) => p.format === reqFmt)
      : CURATED_FALLBACK_BANK;
  const baseBank = byFormat.length ? byFormat : CURATED_FALLBACK_BANK;
  const matching = baseBank.filter(
    (p) => lvl >= p.minLevel && lvl <= p.maxLevel,
  );
  const pool = matching.length ? matching : baseBank;
  const ordered = shuffled(pool, rng);
  const needed = config?.passageCount || 1;
  const picked = [];
  if (reqFmt === "mixed" && needed >= 2) {
    const firstDialogue = ordered.find((p) => p.format === "dialogue");
    const firstNarrative = ordered.find((p) => p.format === "narrative");
    if (firstDialogue) picked.push(firstDialogue);
    if (firstNarrative) picked.push(firstNarrative);
  }
  while (picked.length < needed) {
    const base = ordered[picked.length % ordered.length];
    picked.push(base);
  }
  const themedPassages = picked.slice(0, needed).map((base, idx) => ({
    ...base,
    theme: config?.topics?.[idx]?.label || base.theme,
  }));
  const normalized = normalizeComprehensionSession(
    { passages: themedPassages },
    config,
    { rng },
  );
  normalized.isFallback = true;
  normalized.notice = notice;
  return normalized;
}

/**
 * Generates a full New HSK Reading or Listening Comprehension quiz session.
 * User supplies `{ section, hskLevel, passageCount, passageFormat }`; topics (from `data/topics.csv`),
 * target vocabulary, and questions per passage are randomized automatically.
 */
export async function generateComprehensionSession({
  section = "reading",
  hskLevel = "HSK 2",
  passageCount = 2,
  passageFormat = null,
  words = [],
  flashcardMap = null,
  wordProgressMap = null,
  now = Date.now(),
  fetcher = fetch,
  requestJson = requestAIJson,
  aiOptions = {},
  rng = Math.random,
} = {}) {
  const topics = await loadTopicsData(fetcher);
  const config = pickRandomComprehensionConfig({
    section,
    hskLevel,
    passageCount,
    passageFormat,
    topics,
    words,
    flashcardMap,
    wordProgressMap,
    now,
    rng,
  });

  try {
    const rawJson = await requestJson({
      prompt: buildComprehensionPrompt(config),
      fetcher,
      action: "GENERATE_COMPREHENSION",
      ...aiOptions,
    });
    return normalizeComprehensionSession(rawJson, config, { rng });
  } catch (err) {
    console.warn("Comprehension quiz generation fell back to curated passages:", err);
    return buildFallbackComprehensionSession(config, {
      notice: `${describeAIError(err)} Showing curated New HSK passages instead.`,
      rng,
    });
  }
}

/**
 * Extracts HSK vocabulary entries practiced in a comprehension passage for SRS
 * progress recording and the post-answer Word Connections review widget.
 */
export function extractPassagePracticedWords({
  passageObj,
  words = [],
  hskLevel = "HSK 2",
  maxWords = 6,
} = {}) {
  if (!passageObj || !words.length) return [];
  const { levelNum } = normalizeHskLevelInfo(hskLevel);
  const capped = Math.min(levelNum, 6);
  const wordLevels = Array.from({ length: capped }, (_, i) => `hsk-${i + 1}`);
  const combinedHanzi = [
    passageObj.passage || "",
    ...(passageObj.questions || []).map((q) => q.question || ""),
  ].join(" ");
  return extractPracticedWords({
    item: {
      hanzi: combinedHanzi,
      pinyin: passageObj.passagePinyin || "",
      wordsUsed: passageObj.targetWordsUsed || [],
      words: [],
    },
    direction: "zh-any",
    correct: true,
    words,
    wordLevels,
    maxWords,
  });
}
