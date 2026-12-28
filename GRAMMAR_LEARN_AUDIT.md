# Learn Grammar Question Generation Audit

Scope: AI Learn Grammar (`grammar-learn`) question generation, grading, and progress tracking across `assets/js/grammar-learn.mjs`, `assets/js/grammar-model.mjs`, `assets/js/grammar-quiz.mjs`, `assets/js/quiz-priority.mjs`, `assets/js/quiz.mjs`, `assets/js/story-ai.mjs`, and `data/hsk-1-6-grammar.tsv`.

---

## 1. Pipeline Overview

| Stage | Implementation | Behavior |
| :--- | :--- | :--- |
| **Entry selection** | `grammar-learn.mjs:33-61`, `quiz-priority.mjs:190-352` | Filters `hsk-1-6-grammar.tsv` (459 entries across HSK 1–6) by target `level`, excludes only the single previous key (`excludeKey`), and orders candidates via `orderGrammarCandidates` (`DUE_HARD` → `EASY` weakest-first → `NEW`, with 5% chance to promote `NEW` to the front). |
| **Vocabulary sampling** | `grammar-learn.mjs:69-88` | Samples up to `maxSample = 90` words from `hsk-1`..`hsk-<level>`, allocating 55% (`50`) to the target level and 45% (`40`) to lower levels. |
| **Generation prompt** | `grammar-learn.mjs:94-154` | Builds a prompt requesting 5 original English → Chinese translation items strictly using `grammar.structure` and HSK `≤ level` vocabulary, instructing the AI not to clone `grammar.example`. |
| **AI call** | `story-ai.mjs:795-916` | Calls Gemini via Firebase AI Logic / Vertex AI / REST with `generationConfig: { responseMimeType: "application/json" }`. |
| **Normalization** | `grammar-learn.mjs:156-190` | Filters out items missing non-empty `hanzi` or `english`, strips `**` from `hanzi`, and slices to at most `expectedCount` (`5`). |
| **Grading & recording** | `grammar-learn.mjs:196-272`, `quiz.mjs:3073-3118` | Grades all 5 learner Chinese translations in one AI call (returning `score`, `verdict`, `usedTargetGrammar`, `feedback`, `correction`, `correctionPinyin`), then records pass (`correctCount >= 4 \|\| avg >= 80`) in `hsk-grammar-quiz` IndexedDB. |

### Dataset Snapshot (`data/hsk-1-6-grammar.tsv`)

| Metric | Value |
| :--- | :--- |
| Total parsed entries | `459` (`HSK 1: 70`, `2: 78`, `3: 96`, `4: 95`, `5: 70`, `6: 50`) |
| Duplicate `code\|structure` keys | `0` |
| Entries with empty `pinyin` / `examplePinyin` | `459 / 459` (100%) |
| Entries with non-empty `structureEnglish` | `135 / 459` (29.4%) |
| Bundled multi-item entries containing `、` | `113 / 459` (24.6%) |
| Multi-line example entries | `424 / 459` (`0` translation line-count mismatches) |
| Entries with `> 6` example lines | `36` (up to `26` lines / `480` chars) |
| Vocabulary counts (`data/vocabulary.mjs`) | `HSK 1: 300`, `2: 198`, `3: 497`, `4: 998`, `5: 1591`, `6: 1792` |

---

## 2. Audit Findings

### High Severity

1. **Bundled `、` grammar entries and sense-numbered labels contradict the prompt** (`grammar-learn.mjs:94-154`, `data/hsk-1-6-grammar.tsv`)
   - **113 of 459 entries (24.6%)** bundle multiple distinct grammar words separated by `、` and many include sense disambiguation digits (`1`–`5`):
     - `1.26`: `吧1、了2 、吗、呢1、呢2、呢3` (9 example lines)
     - `4.13`: `才4、就5、并1、还4、竟然、究竟、正好、到底、难道、千万、确实、只好、差（一）点儿` (13 items, 26 example lines, 480 chars)
     - `5.06`: `时刻、曾经、立刻、连忙、始终、早已、即将、急忙、渐渐、尽快、早晚` (11 items, 22 example lines, 428 chars)
     - `5.11`: `毕竟、居然、反正、根本、果然、简直、绝对、的确、反而、白、刚好、可3` (12 items, 24 example lines, 431 chars)
   - The prompt instructs:
     > `EVERY single one of the 5 Chinese sentences MUST explicitly and naturally use the target grammar pattern "${grammar.structure || grammar.meaning}".`
   - For bundled rows, forcing the full string is impossible or ambiguous, and bare sense numbers like `还1` / `呢3` give no definition because `pinyin` is empty and no English glosses are supplied.
   - Furthermore, `grammar.translation` (aligned 1:1 with `grammar.example` on all 424 multi-line entries) and `grammar.structureEnglish` (populated for 135 entries) are never included in the prompt.
   - **Fix**:
     - Detect bundled `、` rows and instruct the AI to spread different sub-items across the 5 sentences (1 sub-item per sentence).
     - Include aligned `grammar.translation` lines alongside `grammar.example` so sense digits (`都1`, `还1`, `呢1/2/3`, etc.) are disambiguated.
     - Include `grammar.structureEnglish` when non-empty.

2. **Zero post-generation validation or retry** (`grammar-learn.mjs:156-190, 274-315`)
   - `normalizeGrammarLearnItems` only checks that `item.hanzi` and `item.english` are non-empty strings.
   - Silent failure modes:
     1. **Short sessions**: Returns 1–4 items without error even though the UI promises 5 sentences (`"Generating 5..."`, `"Translate all 5 sentences"`).
     2. **HSK vocabulary overflow**: Level lock is prompt-only — generated `hanzi` is never checked against `hsk-1`..`hsk-<level>` in `data/vocabulary.mjs`.
     3. **Copied / duplicate sentences**: No duplicate or similarity check against `grammar.example` or across the 5 generated sentences.
     4. **Missing target grammar**: No check verifying that generated `hanzi` actually uses the target pattern (or one of its sub-items).
     5. **Invalid content**: Non-Chinese text in `hanzi` or empty `pinyin` passes through unchecked.
   - **Fix**: Add post-generation validation (count, Chinese content, non-duplication against reference examples and siblings, anchor presence, and optional HSK vocabulary coverage) with one corrective retry on failure.

3. **`sampleAllowedWords` wastes 40 vocabulary slots at HSK 1 (and whenever either bucket is short)** (`grammar-learn.mjs:69-88`)
   - Allocates `Math.ceil(maxSample * 0.55)` (`50`) from `exact` and `Math.floor(maxSample * 0.45)` (`40`) from `lower` with no backfill.
   - At **HSK 1**, `lower` is empty and `exact` has 300 words, so `sampleAllowedWords` returns at most **50 words instead of 90** (44% of the prompt's lexicon budget wasted).
   - At **HSK 6**, `90` words is only **1.7%** of the 5,376 allowed words — still fine as illustrative examples, though worth keeping accurate.
   - **Fix**: Backfill `maxSample - picked.length` from whichever bucket (`exact` or `lower`) still has unused entries.

4. **Grading prompt rules are not enforced in code, and missing grades fail silently** (`grammar-learn.mjs:245-272`)
   - **Blank answers**: Prompt specifies score `0` and `usedTargetGrammar: false`, but code accepts whatever score the AI returns.
   - **Missing target grammar cap**: Prompt specifies capping score at `75` (`"partial"`), but code does not enforce `score <= 75` or prevent `verdict: "correct"` when `usedTargetGrammar === false`.
   - **Truncated / malformed `grades`**: Missing indices silently become `{ score: 0, verdict: "incorrect", usedTargetGrammar: false, feedback: "" }` instead of raising an error or retrying.
   - **Fix**: Pass `answers` into `normalizeGrammarLearnGrades`, force blank answers to `{ score: 0, verdict: "incorrect", usedTargetGrammar: false }` client-side, clamp `usedTargetGrammar === false` to `Math.min(score, 75)` with `verdict !== "correct"`, and throw if `raw.length < expectedCount`.

---

### Medium Severity

5. **"Re-mark with AI" double-records progress and accelerates SM-2 streak** (`quiz.mjs:3094-3104`)
   - `gradeGrammarLearnSession()` calls `grammarStore.record(grammarLearnSession.grammar, "ai-learn", correctCount >= 4 || avg >= 80)` on every click, including `"Re-mark with AI"` for the exact same session.
   - Clicking Re-mark on a passing session immediately advances `streak` (`1 → 2`, interval `1 → 6` days) and inflates attempt counts.
   - **Fix**: Guard with a per-session `progressRecorded` flag (matching `translateSession.progressRecorded`).

6. **Large multi-line `grammar.example` blocks bloat the prompt and anchor generation** (`grammar-learn.mjs:105-107`)
   - **36 entries** include **7–26 example lines** (up to `480` characters in `4.13`, `431` in `5.11`, `428` in `5.06`).
   - Passing all 20–26 reference sentences verbatim increases token usage and makes the LLM more likely to paraphrase those templates despite the `"Do NOT clone"` instruction.
   - **Fix**: Cap or sample reference examples (e.g., 5–6 lines paired with their aligned translations) or focus on 1–2 sub-items per session for large bundled entries.

7. **Single `excludeKey` lets two failed grammars ping-pong 95% of the time** (`grammar-learn.mjs:33-61`, `quiz.mjs:3036`)
   - `pickGrammarForLearning` only excludes the single immediately preceding key (`grammarLearnLastKey`).
   - Because `orderGrammarCandidates` puts `DUE_HARD` ahead of `NEW` 95% of the time, failing 2 HSK 1 grammars causes `"Next grammar"` to bounce almost exclusively between those 2 patterns while ~68 unseen HSK 1 patterns wait behind the 5% roll.
   - **Fix**: Replace single `excludeKey` with a short session cooldown list (e.g., last 3–5 grammar keys), matching the vocab quiz cooldown pattern.

8. **`highlightGrammarInExample` / `extractGrammarAnchors` misses bundled sub-items and sense digits** (`grammar-quiz.mjs:26-59`, `quiz.mjs:2909-2911`)
   - `extractGrammarAnchors` strips meta-labels via `stripGrammarMetaLabels`, but does not strip sense digits (`1`, `2`, `3`, etc.) and advances `cursor` monotonically.
   - If the AI uses sub-items out of listed order or repeats an anchor in a sentence, later/reordered matches are not highlighted cleanly.
   - Highlighting also depends on `grammarQuizMod` already being loaded; it silently falls back to plain `esc(line)` otherwise.

9. **AI request config lacks `temperature` and `responseSchema`** (`story-ai.mjs:851-895`)
   - `requestAIText` sends only `generationConfig: { responseMimeType: "application/json" }`.
   - Adding a `responseSchema` prevents omitted/renamed keys and short arrays; tuning `temperature` improves variety across repeated sessions of the same grammar.

---

### Low Severity / Data Hygiene

10. **Empty `pinyin` and `examplePinyin` across all 459 TSV rows** (`data/hsk-1-6-grammar.tsv`)
    - Does not break prompt generation (the AI generates pinyin per item), but UI checks for `grammar.pinyin` / `grammar.examplePinyin` never trigger.

11. **Markdown stripping limited to `hanzi`** (`grammar-learn.mjs:176`)
    - `normalizeGrammarLearnItems` strips `**` from `hanzi`, but not from `english`, `pinyin`, or `grammarNote`.

12. **Local validation errors are passed through `describeAIError`** (`grammar-learn.mjs:312-314, 340-341`)
    - Both `generateGrammarLearnSession` and `gradeGrammarLearnAnswers` catch every thrown error — including local errors such as `"AI did not return any usable practice sentences."` — and wrap them in `describeAIError(err)`.

---

## 3. Priority Summary

| Priority | Issue | Location |
| :--- | :--- | :--- |
| **High** | Bundled `、` entries (24.6%) + sense digits conflict with "use entire structure in all 5 sentences"; `translation` & `structureEnglish` omitted from prompt | `grammar-learn.mjs:94-154` |
| **High** | No post-generation validation or retry (count, HSK vocab lock, example copy, grammar presence) | `grammar-learn.mjs:156-190, 274-315` |
| **High** | `sampleAllowedWords` returns only 50/90 words at HSK 1 (no cross-bucket backfill) | `grammar-learn.mjs:69-88` |
| **High** | Grading rules (blank = 0, missing grammar cap = 75, grade count) not enforced in code | `grammar-learn.mjs:245-272` |
| **Medium** | "Re-mark with AI" double-records progress and advances SM-2 streak | `quiz.mjs:3094-3104` |
| **Medium** | 36 entries send 7–26 example lines verbatim (prompt bloat + anchoring) | `grammar-learn.mjs:105-107` |
| **Medium** | Single `excludeKey` lets 2 failed grammars ping-pong 95% of the time | `grammar-learn.mjs:33-61` |
| **Medium** | `extractGrammarAnchors` misses reordered/repeated sub-items and sense digits | `grammar-quiz.mjs:26-59` |
| **Medium** | No `responseSchema` or `temperature` in AI call config | `story-ai.mjs:851-895` |
| **Low** | All 459 TSV rows have empty `pinyin` / `examplePinyin` | `data/hsk-1-6-grammar.tsv` |
| **Low** | `**` markdown stripping only applied to `hanzi` | `grammar-learn.mjs:176` |
| **Low** | Local normalization errors wrapped by `describeAIError` | `grammar-learn.mjs:312-314, 340-341` |
