---
name: hsk-sentence-generator
description: >-
  Generate strict New HSK (3.0) Mandarin example sentences for target vocabulary
  entries from a CSV file and save them as one CSV per (word, reading, level),
  skipping entries whose CSV already exists. Use this skill when the user asks
  to generate HSK example sentences, fill missing sentence CSVs, or regenerate
  flagged sentence CSVs.
---

# HSK Sentence Generator

Generate natural, diverse, level-locked New HSK (新汉语水平考试, 3.0 standard) example sentences for target words from a vocabulary CSV (default: `data/raw/vocabs.csv`) and write one CSV file per `(word, reading, level)` entry into `output_sentences/` (or a user-specified directory).

## Input & Output Conventions

- **Default input CSV columns:**
  - Hanzi: `word`
  - HSK level: `examLevelId` (e.g., `hsk-1`..`hsk-6`, `hsk-7_9`)
  - Locked reading: `pinyin`
  - Part of speech: `cixing`
  - Same-level meaning(s): `wordExplainEn`
- **Default output path (collision-free for homographs/polyphones):**
  - Flat: `<output_dir>/<word>_<pinyin>_hsk-<level>.csv`
  - Grouped by level: `<output_dir>/hsk-<level>/<word>_<pinyin>.csv`
  - Replace `[<>:"/\\|?*\x00-\x1f\s]+` in filename parts with `_` and strip leading/trailing spaces, dots, and underscores.
- **Resume rule:** Skip any entry whose CSV file already exists and is non-empty unless the user explicitly asks to overwrite or regenerate it.
- **Output CSV header (UTF-8 with BOM, `utf-8-sig`):**
  ```csv
  target_word,target_pinyin,hsk_level,sentence_index,hanzi,pinyin,english,target_sense,sentence_type,segmented_words,validation_issues
  ```
  - `segmented_words` is space-separated.
  - Write atomically via a `.csv.tmp` file and rename to `.csv`.
- **Default sentences per entry:** `15` (override if the user asks for another count).

## Workflow

1. **Identify pending entries and whitelist:**
   - Load the input CSV (or use the user-specified word list / level filter).
   - Build the **cumulative vocabulary whitelist** for each target level (e.g., HSK 2 allows HSK 1 + HSK 2; HSK 3 allows HSK 1–3).
   - Filter out entries whose output CSV already exists and is non-empty (unless regenerating).
   - Group pending entries by HSK level so every batch shares one strict vocabulary ceiling.

2. **Generate sentences in batches (same HSK level per batch):**
   - Process a small batch of target entries at a time (e.g., 3 entries per batch, or 5 for short runs) using unique `entryId`s so homographs never collide.
   - Follow **all** generation rules below strictly.

3. **Validate before saving:**
   - Verify each sentence has non-empty `hanzi`, `pinyin`, and `english`, and no duplicate `hanzi` within the same entry.
   - Verify every token in `segmentedWords` (punctuation stripped) is one of:
     - the entry's `targetWord` (or any expansion of its optional parenthesized parts, e.g., `没（有）` → `没` or `没有`, `有（一）点儿` → `有点儿` or `有一点儿`, `有时（候）` → `有时` or `有时候`),
     - in the cumulative whitelist for that HSK level (likewise expanding optional parenthesized parts in whitelist entries),
     - a common simple Chinese name/title (`小明`, `小红`, `小王`, `小李`, `小张`, `王老师`, `李老师`, `张老师`, `王先生`, `李先生`, etc.), or
     - composed solely of Chinese numeral/date/time/currency characters (`零〇一二三四五六七八九十百千万亿两半点分秒刻年月日号周星期礼拜块元毛角钱岁第`).
   - Record any remaining out-of-level tokens in `validation_issues` (as `out-of-level tokens: tok1, tok2`). If tokens fail validation, rewrite those sentences before writing the CSV.

4. **Write one CSV per entry atomically** and summarize how many files were generated, skipped, and flagged.

## Strict Generation Rules

### 1. Strict Vocabulary Lock (Highest Priority)
- Every word in every sentence MUST belong to New `HSK <N>` (3.0) or lower — strictly from the cumulative whitelist for that level (plus the narrow exceptions below).
- Do NOT confuse old HSK 2.0 levels with New HSK 3.0 levels. When uncertain, replace with a simpler, unmistakably lower-level word.
- Narrow exceptions ONLY:
  1. Chinese numerals, dates, clock times, and currency written in Chinese characters (never Arabic digits).
  2. Common simple personal names/titles (e.g., `小明`, `小红`, `小王`, `李老师`, `张先生`).
  3. Standard Chinese punctuation (`，。？！、：“”《》`).
- No idioms (成语), slang, loanwords, or English letters unless present in the target entry or whitelist.
- Grammar structures must stay strictly within New `HSK <N>` or lower.

### 2. Homograph / Polyphone & Level-Specific Reading Lock (CRITICAL)
- Many Chinese characters have different readings, POS, or meanings across HSK levels (e.g., `还` *hái* "still/also" vs. *huán* "to return"; `长` *cháng* "long" vs. *zhǎng* "to grow"; `得` *de* particle vs. *dé* "obtain" vs. *děi* "must"; `只` *zhǐ* "only" vs. *zhī* classifier).
- For EACH entry, use the target word **ONLY** with its locked reading (`pinyin`) and its meaning(s)/POS at that entry's HSK level.
- NEVER use an alternate reading or meaning belonging to a different/higher HSK level.
- Check the `pinyin` field to verify the locked reading is used accurately (standard tone sandhi allowed).

### 3. Same-Level Meaning & Translation Diversity (CRITICAL)
- If an entry has multiple meanings, nuances, or parts of speech **within the same HSK level**, distribute the requested sentences roughly evenly across those different same-level meanings and POS.
- Do NOT repeat a single meaning or a template English translation with only a noun swapped.
- Feature the target word as a genuine lexical unit (never buried as a coincidental substring inside a different compound).
- For separable verbs (离合词, e.g., `见面`, `帮忙`, `洗澡`), include both intact and natural level-appropriate separated forms.

### 4. Naturalness, Diversity & Formatting
- Write authentic, idiomatic Mainland Mandarin (no textbookese or 翻译腔).
- Target length: **8–18 characters** per sentence (excluding punctuation), unless overridden.
- Spread across varied everyday topics (home, family, work/school, shopping, dining, travel, health, weather, hobbies, plans, feelings).
- Mix sentence types evenly: `statement`, `question`, `negation`, `suggestion`, `complex`.
- Vary subjects, aspects/particles (`了`, `过`, `着`, `吧`, `呢`, `吗`), and openings (do not repeatedly start with `我…`).
- `pinyin`: accurate tone-marked Hanyu Pinyin grouped by word, sentence-initial capitalization, matching punctuation; double-check all polyphones.
- `english`: natural, idiomatic translation reflecting the exact same-level sense used.
- `target_sense`: concise 1–4 word English label specifying which same-level meaning is illustrated.
- `segmented_words`: every lexical word in `hanzi` (excluding punctuation) in order.

## Verification & Helper Scripts

- **Audit validation issues in generated CSVs:**
  Run `python find_validation_issues.py --input-dir output_sentences --top 20` (supports `--min-issues`, `--min-ratio`, and `--export-csv`).
- **External API batch runner (requires user's own API key):**
  `generate_hsk_sentences.py` implements the same prompt, batching (`--batch-size 3`), parallelism (`--concurrency 5`), and rate limiting (`--rpm 13`) using `GEMINI_API_KEY` (or any OpenAI-compatible key). Run `--dry-run` to preview the exact batched prompt without calling an API.
