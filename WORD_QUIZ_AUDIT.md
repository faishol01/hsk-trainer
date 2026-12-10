# Word Quiz Question Generation Audit

Scope: Vocabulary quiz question generation across `assets/js/quiz.mjs`, `assets/js/quiz-priority.mjs`, `assets/js/pinyin-utils.mjs`, `assets/js/translation-quiz.mjs`, `assets/js/flashcard-model.mjs`, and `assets/js/features.mjs`.

---

## 1. Pipeline Overview

| Stage | Implementation | Behavior |
| :--- | :--- | :--- |
| **Mode selection** | `quiz.mjs:548-598` | Uniformly picks 1 checked mode per turn (`translation`, `character`, `pinyin`, `sentence`). Answer format is Multiple Choice (4 options) or Text Input (`character`, `pinyin`, `sentence`). |
| **Pool filtering** | `quiz.mjs:107-114, 281-289` | Filters `data` (`1,993` HSK 1–4 rows) by checked `hsk-N` levels and non-empty `[hanzi, pinyin, _, meaning]`. Excludes polyphonic `hanzi` (`readings.size > 1`) in `translation`, `pinyin`, and local `sentence` modes. |
| **Candidate ordering** | `quiz-priority.mjs:33-69, 107-119` | Excludes `previous` (`id !== quizLast`), classifies words into strict tiers **`DUE_HARD (0)` → `NEW (1)` → `EASY (2)`**, shuffles within each tier, and picks the first candidate yielding 4 valid options. |
| **Distractors (`translation` / `character`)** | `quiz.mjs:72-88, 175-203` | Ranks pool words by graph neighbor (`+7`), meaning token overlap (`≤ +9`), toneless pinyin match (`+4`, or `+2` prefix), shared character (`+2`), same HSK level (`+1.5`), and random jitter (`0–1.8`). |
| **Distractors (`pinyin`)** | `pinyin-utils.mjs:479-612`, `quiz.mjs:134-173` | Rotates 3 anti-elimination templates: `all-tone` (35%), `tone-and-confusable-pair` 2+2 structure (40%), and `confusable-with-tones` (25%) using `character-relationships.tsv` shape weights, shared syllables, and phonetic confusables (`zh/z`, `in/ing`, etc.), prioritizing `2↔3` and `1↔4` tone swaps. |
| **Sentence blanks (`sentence`)** | `quiz.mjs:600-621, 1013-1081`, `translation-quiz.mjs:844-1078` | Prefetches batches of 10 AI sentences (`SENTENCE_PREFETCH_THRESHOLD = 5`), blanks 1–2 HSK words (`65%` 2-blank when `len ≥ 10`), generates 4 options per blank, and reuses sentences with new blanks (`25%` if correct, `40%` if wrong). Falls back to `makeSentenceQuiz` (`cmn_sen_db_2.tsv`). |

---

## 2. Audit Findings

### High Severity

1. **Infinite `DUE_HARD` ping-pong loop & pool starvation** (`quiz.mjs:115-129`, `quiz-priority.mjs:48-68`, `flashcard-model.mjs:32-36, 80`)
   - `classifyWordPriority` places a word in `DUE_HARD` whenever `fc.easeFactor < 2.1` or cumulative quiz accuracy `acc < 0.7`, **even when `fc.dueAt > now` and the last answer was correct**.
   - In Multiple Choice mode, `quizToQ` caps scores at `4`. In `calculateSM2`, `q = 4` yields `ΔEF = 0` (and `q ≤ 3` lowers `EF`), so **`easeFactor` can never recover in Multiple Choice mode**.
   - Because `orderByPriority` strictly drains `DUE_HARD` before `NEW`/`EASY` and `previous` only excludes 1 item (`i !== previous`):
     - **1 stuck word** appears on **50% of all questions** (`A → X → A → Y → A`).
     - **2 stuck words** lock the quiz into an **infinite `A ↔ B → A ↔ B` loop**, starving all other words.

2. **Compound words bisected by substring blanking in `sentence` mode** (`translation-quiz.mjs:637, 878-883`, `quiz.mjs:305, 317-331`)
   - `extractPracticedWords` matches suggested 2+ char words via `text.includes(h)` (bypassing `segmentHanzi` token boundaries), and `buildAISentenceBlankQuestion` locates blanks via raw `zh.indexOf(term)`. If `"大学"` is suggested and the sentence contains `"大学生"`, it produces `"____ 生"`.
   - Local `makeSentenceQuiz` has no segmentation check at all: secondary blanks match `zh.includes(data[j][0])`, slicing single characters out of compounds (e.g., `"车"` inside `"出租车"` → `"出租 ____"`).

3. **Local sentence corpus fallback is uninitialized and unreachable at runtime** (`features.mjs:86-98`, `quiz.mjs:601-620, 1870-1882`, `translation-quiz.mjs:367-371`)
   - `localSentenceData` initializes as `{ byWord: {}, sentences: null }` and is only populated when `getSentenceCorpus()` runs.
   - `getSentenceCorpus()` is only called inside `#quiz-start`'s `catch` block if `fetchSentenceAIBatch` throws. However, `generateTranslationSession` catches AI errors internally (returning grammar curriculum examples instead of throwing).
   - If AI sentences fail to yield valid blanks or `sentenceAIQueue` empties mid-session, `sentenceQuiz.question()` runs against `byWord = {}` and immediately returns `null` (`"Not enough distinct words match these levels"`).

---

### Medium Severity

4. **Polyphonic characters are permanently untestable across all levels** (`quiz.mjs:28-32, 112, 286`)
   - `readings` is computed globally across all 1,993 rows rather than the active `eligible` HSK levels. Any character with multiple entries/readings in `data` (e.g., `行`, `好`, `长`, `还`, `得`, `觉`) is excluded from `translation`, `pinyin`, and local `sentence` modes—even if only one reading exists in the learner's selected HSK level(s).

5. **Sentence pinyin hint masks the wrong syllable or leaks the answer** (`translation-quiz.mjs:968-1005`)
   - `normPlain` flattens the sentence pinyin without tone or syllable boundaries and masks `text.indexOf(term)` (first match only). A blanked `十` (`shí` → `"shi"`) masks `"shi"` inside an earlier `"lǎoshī"` while leaving `"shí"` exposed; `"yi"` masks inside `"diànyǐng"`.
   - If `text.indexOf(term)` fails (`hidden.size === 0`), `pinyinHint` retains the full **unmasked** `item.pinyin`, revealing the answer when "Show pinyin" is clicked.

6. **AI sentence blank selection ignores word priority** (`translation-quiz.mjs:144, 866-893`)
   - The AI generation prompt marks priority vocabulary as `"OPTIONAL: pick 1 ... or skip them"`.
   - `buildAISentenceBlankQuestion` then ranks candidate blanks purely by character length (`term.length >= 2` first, then `1`-char words), ignoring `classifyWordPriority`. An `EASY` 2-character word is systematically blanked over a `DUE_HARD` 1-character word in the same sentence.

7. **All-or-nothing grading on 2-blank sentences penalizes correct words** (`quiz.mjs:1908-1965, 2023-2074`)
   - In 2-blank questions, `isCorrect` requires both blanks to be right, and the resulting `isCorrect = false` / `qQuiz = 1` is written to **all** `question.entries`. Answering Blank 1 correctly and Blank 2 incorrectly marks Blank 1 incorrect and resets its SM-2 streak.

8. **Unused POS (`d[2]`) and synonym/sandhi collisions** (`quiz.mjs:72-88, 181-185, 1922-1925`, `translation-quiz.mjs:1022-1035`)
   - **No POS weighting**: `d[2]` (`noun`, `verb`, `classifier`, etc.) is ignored in word and sentence distractor scoring, enabling elimination by part of speech—or unvalidated alternative fits in sentence blanks.
   - **Near-synonym distractors in `translation`**: Rewarding English gloss token overlap up to `+9` pulls multi-sense near-synonyms into the same 4 options, whereas only exact string matches are filtered out.
   - **Text-input strictness**:
     - `character` text mode checks `normalizeHanziAnswer(input) === normalizeHanziAnswer(d[0])` against only the single target index `id`, rejecting valid synonyms that share identical English `d[3]`.
     - `pinyin` text mode requires sandhi-modified tones where stored in `data` (e.g., `不客气` → `bú kèqi`, `不要` → `búyào`), rejecting dictionary citation input (`bu4 ke4qi`, `bu4yao4`).

---

### Low Severity

9. **`quizLast` repeat guard resets after every AI sentence** (`quiz.mjs:637`, `translation-quiz.mjs:1063-1077`)
   - `buildAISentenceBlankQuestion` omits `id`, so `quizLast = question.id ?? -1` becomes `-1`, allowing the immediately following word question to repeat the same vocabulary item.

10. **Global `pinyinLookup` leaks out-of-level homophones on option reveal** (`quiz.mjs:89-93`)
    - Built once over all HSK 1–4 entries (`first-seen wins`). When a synthetic tone distractor in an HSK 1 quiz collides with an HSK 4 homophone, post-answer reveal displays the HSK 4 word and gloss.

11. **Non-deterministic `rng` & unused `variants` work** (`quiz.mjs:87, 106, 128, 209, 226-233, 313, 348, 355-366`)
    - `makeQuizEngine` and `makeSentenceQuiz` accept `rng` in `.question()` but call `Math.random()` directly in `score()`, `shuffle()`, and `choose()`.
    - `makeSentenceQuiz` still builds and filters on combined `variants` (`"w1 / w2"`), even though 2-blank questions render per-blank `blankOptions`.

---

## 3. Recommended Fixes (Priority Order)

1. **Break the `DUE_HARD` lock**:
   - In `classifyWordPriority`, only treat `easeFactor < 2.1` or `acc < 0.7` as `DUE_HARD` when `dueAt <= now` (or cap `DUE_HARD` to overdue items + a decaying cooldown window of recent ` N ≥ 5` seen IDs instead of only `previous`).
2. **Enforce word boundaries for sentence blanks & pinyin hints**:
   - Restrict blank candidates to segmented token spans from `segmentHanzi(zh)` (both AI and local sentence engines).
   - Align `pinyinHint` masking by syllable tokens (`splitPinyinSyllables`) rather than raw letter substrings, and hide the pinyin hint button if masking fails.
3. **Lazy-load `getSentenceCorpus()` inside `quizNextQuestion()`**:
   - Before calling `sentenceQuiz.question(...)` as a fallback, ensure `localSentenceData.sentences` is loaded via `await getSentenceCorpus()`.
4. **Rank sentence blanks by `classifyWordPriority` and grade per blank**:
   - Prefer `DUE_HARD` → `NEW` → `EASY` before length when picking blanks, and record per-blank correctness to `progressStore` / `flashcardStore` on 2-blank questions.
5. **Improve distractor & text-input fairness**:
   - Add POS (`d[2]`) match bonus (`+2` to `+3`) in distractor scoring; penalize high English token overlap in `translation` mode to avoid near-synonym ambiguity.
   - In `character` text mode, accept any entry in `data` whose normalized `d[3]` matches `question.prompt`; in `pinyin` text mode, accept `bu4`/`yi1` citation tones alongside sandhi forms.
   - for word quiz distractor, do not use direct neighbour. For example, the question is 商店 and do not include 商 and 店 as a distractor. 
