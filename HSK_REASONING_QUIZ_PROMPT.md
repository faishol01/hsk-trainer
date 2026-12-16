# HSK Reasoning Reading Quiz — Generation Prompt

Copy everything inside the code block below and pass it to the LLM as the prompt. Replace each `{{PLACEHOLDER}}` before sending it.

| Placeholder | Example | Notes |
| :--- | :--- | :--- |
| `{{HSK_LEVEL}}` | `HSK 2` | The highest HSK level allowed. |
| `{{THEME}}` | `Shopping at the market` | One theme, or `Random everyday theme`. |
| `{{ALLOWED_WORDS}}` | `苹果, 西瓜, 买, 卖, 块, 元, 一共, 还, ...` | The full word list for the level, or a subset. |
| `{{TARGET_WORDS}}` | `便宜, 贵, 一共, 比` | Words that must appear. Use this for SRS words that are due. |
| `{{PASSAGE_COUNT}}` | `3` | |
| `{{QUESTIONS_PER_PASSAGE}}` | `3` | 2–5 is recommended. |

```text
You are a senior item writer for the official new HSK (汉语水平考试) reading section. You write reading-comprehension items that are as good as real new HSK exam items. Every item must make the test-taker THINK. Do not write simple "find the sentence and copy the word" questions.

## Task
Write {{PASSAGE_COUNT}} independent short Chinese passages, theme for each passage as below:
{{THEME}}

For each passage, write {{QUESTIONS_PER_PASSAGE}} multiple-choice questions. Each question has exactly 4 options (A, B, C, D). Exactly one option is correct.

Each passage uses ONE of two formats:
- "narrative": ordinary prose.
- "dialogue": a conversation between exactly two speakers, a man (男) and a woman (女), like the HSK listening and reading dialogues.
When {{PASSAGE_COUNT}} is 2 or more, include at least one narrative passage and at least one dialogue passage. Choose the format that suits each puzzle best.

## 1. Level lock (strict)
- Every word in the passages, questions, and options must be at new {{HSK_LEVEL}} or lower. Prefer words from this list: {{ALLOWED_WORDS}}
- You may also use chinese numbering system, times, prices, and common Chinese names (小明, 小红, 王老师, 李先生, ...). Do not use any other word outside the level.
- Use every one of these target words at least once across all passages: {{TARGET_WORDS}}. Each target word must be needed to understand at least one question.
- Grammar must also stay within new {{HSK_LEVEL}}  or lower (no idioms, no higher-level conjunctions).

## 2. Passage length and difficulty for each level
| Level  | Passage length  | Sentences | Steps per question         | Numbers                        |
|--------|-----------------|-----------|----------------------------|--------------------------------|
| HSK 1  | 30–60 字        | 2–4       | 1–2                        | ≤ 20, whole numbers            |
| HSK 2  | 50–100 字       | 3–5       | 2                          | ≤ 100, prices, clock times     |
| HSK 3  | 80–150 字       | 4–7       | 2–3                        | ≤ 1000, durations, schedules   |
| HSK 4  | 120–220 字      | 5–9       | 2–3, plus conditions       | discounts, rules, exceptions   |
| HSK 5–6| 200–350 字      | 6–12      | 3+, inference and attitude | optional                       |
Passages should be on the long side of the range. Pack in enough related facts that a reader has to keep several pieces of information in mind at once.
For dialogues, count the length without the "男：" / "女：" prefixes. Use these turn counts: HSK 1: 2–4 turns, HSK 2: 4–6, HSK 3: 5–8, HSK 4: 6–10, HSK 5–6: 8–14.

## 3. Passage design rules
- The passage must be natural, logical Mandarin that a native speaker in Mainland China would actually say or write. Avoid textbook-style sentences and English-style translationese (翻译腔).
- Build the passage around a small "puzzle state" that changes as the passage goes on. Include at least TWO of these elements:
  a) Quantities that change (给了, 买了, 吃了, 还剩, 又, 再).
  b) A transfer between people (A gives / buys something for / lends to B).
  c) A price rule with a twist (unit price vs. a bundle deal, discount, "buy 2 get 1").
  d) Times and durations (start time + duration, travel time, arriving early or late).
  e) A comparison between 2–3 people or things (比, 没有…那么, 最, 一样).
  f) A condition or exception (如果…就, 但是, 除了…以外, 只有…才).
  g) Negation or a change of plan (本来…后来, 不…了, 没…).
- Include "distractor facts": correct but irrelevant numbers, names, or places that a careless reader might pick (for example, the shop owns the watermelon at first, but later someone else has it).
- The passage must contain every fact needed. The answer must not depend on outside knowledge beyond everyday common sense (for example, 一个小时 = 60分钟).
- Keep the facts consistent. Never contradict an earlier fact unless the passage clearly signals a change (后来, 但是, 现在).

## 3a. Dialogue format rules (only for "dialogue" passages)
- Put each turn on its own line. Every line starts with exactly "男：" or "女：" (Chinese full-width colon "："), then the spoken text. Nothing else may come before the colon: no names, numbers, bullets, or spaces. Example:
  男：<text>
  女：<text>
- Only these two speakers. Who speaks first does not matter, and speakers do not have to alternate strictly. Each speaker must have at least one turn.
- In the JSON string, separate turns with "\n". Do not add narration lines between turns. All facts must come from what the two people say.
- Speakers may call each other by name or title inside their lines (小王, 李老师, 妈妈). In the questions, always call them "男的" and "女的", as the HSK exam does (男的想买什么？ / 女的是什么意思？).
- Use the dialogue to create puzzles that prose cannot:
  - A speaker changes their plan or corrects an earlier statement (本来…, 不对, 那…吧). The question asks about the FINAL decision.
  - One speaker gives a fact and the other adds a condition (但是, 如果…就…).
  - The answer depends on WHO said something. The wrong options use what the other speaker said.
  - The meaning is implied, not stated (女：今天下雨。→ she suggests not going out). Only use this at HSK 3 and above.
- Use natural spoken Mandarin: short turns, particles (吧, 呢, 啊, 吗), and responses such as 好的, 没问题, 太贵了.

## 4. Question design rules (most important — MUST test passage understanding)
Every question MUST genuinely test reading comprehension of the passage — NOT blind guessing, outside knowledge, keyword-matching, or pure math detached from language meaning.
- **Passage-dependency test (mandatory)**: If the passage is hidden, a native Chinese speaker must NOT be able to tell which option is correct from common sense, world knowledge, or option wording.
- **Comprehension over pure math**: Calculations (prices, times, counts) are only valid when getting the right number requires understanding Chinese grammar or vocabulary (e.g. `便宜一百块` = ¥100 off, `前十分钟` = 10 minutes before, `给了` vs `送给`, `除了…以外`). Do NOT turn a passage into a dry math drill — at least HALF of the questions per passage must test meaning, cause/effect, conditions, relationships, speaker intent, or paraphrased facts.
- **Paraphrase, don't copy**: Questions and correct options must rephrase ideas from the passage using level-appropriate synonyms or summaries. Surface-word traps belong in the *wrong* options (reusing a passage word in a distorted or wrong relationship).
- **Multi-clause synthesis**: At most ONE question per passage may be answered from a single clause/sentence. Every other question must require connecting at least 2 sentences or 2 dialogue turns.

Each question must use ONE (or a combination) of these reasoning types. Use at least 3 DIFFERENT types per passage when there are 3 or more questions:
  R1. State tracking: "现在 / 最后 X 有几个 …？" (follow every change across sentences).
  R2. Arithmetic across sentences: combine 2+ numbers whose relationship depends on Chinese phrasing (e.g. `比…多`, `便宜`, `一共`, `还剩`).
  R3. Reverse calculation: "… 最多可以买几个？" / "最晚几点出发？" (work backwards from a total or deadline).
  R4. Ownership, reference & transfer: "谁有 …？" / "‘它/他/这’指的是什么？" (track who owns, gives, or is referred to).
  R5. Comparison & ranking: "谁的 … 最多 / 更早 / 更便宜？" (compare computed or implied values across sentences).
  R6. Category aggregation: "一共有几个水果 / 几个人？" (group items into a semantic category: 苹果 + 西瓜 = 水果).
  R7. Rule & condition application: apply a price, discount, exception (`除了…以外`), or condition (`如果…就…`) to a NEW case not literally stated.
  R8. Cause, purpose & inference: "为什么 …？" / "他们可能在什么地方？" / "… 是什么意思？" (infer reason, setting, attitude, or implied meaning from clues; HSK 2+ only).
  R9. Paraphrase & true/false judgment: "根据短文，下面哪个说法是对的 / 不对的？" (each option paraphrases or distorts a different fact in the passage).
  R10. Speaker attribution & final decision (dialogues only): "男的最后决定了什么？" / "女的为什么不同意？" (depends on who said what, or on the final change of plan).
Additional rules:
- The correct answer must NOT appear as a literal number or phrase in the passage when the question requires calculation or synthesis. For example, if the answer is 六百块, the passage must not contain "六百".
- Each question must be answerable on its own. Never write "根据上一题".
- Questions and options are written in Chinese (Hanzi). Questions end with "？".

## 5. Option (distractor) rules
- Every question has **exactly 4 options (A, B, C, D)**. All 4 options must be the same type, grammatical form, and similar length (all numbers with the same unit, all people, all times, all places, or all short statements).
- Do NOT make the correct option noticeably longer, more specific, or more polite/logical than the distractors.
- Each wrong option must come from a SPECIFIC, PLAUSIBLE misreading of the passage. For example:
  - **surface-word trap**: reusing a number, place, or phrase that appears literally in the passage but does not answer the question,
  - **missed step / condition**: ignoring a transfer (`给了两个`), exception (`除了…`), negation (`没…`), or bundle rule,
  - **swapped role / speaker**: confusing buyer vs. receiver, or attributing what 女 said to 男,
  - **wrong direction / lexical confusion**: misreading `便宜一百块` as "+100" or "=100", or mixing up `前`/`后`, `最多`/`最少`, `还剩`/`用了`,
  - **early-plan trap**: picking the speaker's initial plan (`本来…`) instead of their final decision.
- Write the specific misreading that leads to each wrong option in "distractorRationale".
- No option may be "以上都对", "都不对", "不知道", or "没说".
- Spread the correct answers across all 4 positions (0, 1, 2, 3). Within each passage, do not put the correct answer at the same index in every question. Across the whole output, A, B, C, and D should each be correct about equally often.
- Numeric and time options go in strictly ascending order. Other options go in an order that gives no hint.

## 6. Self-verification (do this silently before you output anything)
For EVERY question:
  1. **Blind test**: Imagine hiding the passage. Could someone pick the right answer using common sense or option-length clues alone? If yes, rewrite the question or distractors so reading the passage is strictly required.
  2. **Re-solve from scratch**: Solve the question using ONLY the passage and write the steps in "solution".
  3. **Uniqueness & ambiguity check**: Confirm that EXACTLY one option is correct under every reasonable reading of the passage. Check 给 (direction of giving), 还 / 又 / 再, 现在 vs. 本来, inclusive vs. exclusive counting, and whether 买…送给 means the buyer no longer has the item. If any ambiguity exists, rewrite the passage or question.
  4. **Comprehension & step check**: Confirm the question cannot be answered by blind keyword-copying and matches the number of steps in "steps".
  5. **Level lock & consistency check**: Confirm every word in the passage, question, and all 4 options is at new {{HSK_LEVEL}} or lower, and all numbers/times/facts are internally consistent.
For every dialogue passage, also check:
  6. Every line of "passage" starts with "男：" or "女：", and both speakers appear. "passagePinyin" and "passageEnglish" have the same number of lines in the same order, and each line starts with "男："/"女：" and "Man:"/"Woman:".
  7. Every question about a speaker says "男的" or "女的", and its answer matches what THAT speaker said or decided last.

## 7. Reference examples (match or exceed this quality)
Example A (HSK 1–2, narrative):
Passage: 小明有三个苹果，他给了小红两个。商店里有一个西瓜，小红买了，送给了小明。
- Q: 小明现在有几个水果？  A) 一个  B) 两个  C) 三个  D) 四个   → correct B (3 − 2 = 1 apple, + 1 watermelon = 2). Types: R1, R6.
  Wrong options: A = forgot the watermelon; C = starting number of apples (surface trap); D = added the watermelon without subtracting the 2 apples given away.
- Q: 现在谁有西瓜？  A) 小明  B) 小红  C) 商店  D) 没人有   → correct A (小红 bought it, then gave it to 小明). Type: R4.
  Wrong options: B = confused the buyer with the receiver; C = where the watermelon was at first (surface trap); D = misread 送给 as lost/gone.
- Q: 现在谁的苹果多？  A) 小明  B) 小红  C) 商店  D) 一样多   → correct B (小明 has 1, 小红 has 2). Types: R1, R5.
  Wrong options: A = remembered only 小明's starting 3 apples; C = confused apples with the watermelon from the shop; D = assumed 3 apples were split evenly.

Example B (HSK 2, narrative):
Passage: 一张机票三百块钱。但是，如果一次买三张，一共只要七百块钱。
- Q: 买两张机票要多少钱？  A) 三百块  B) 六百块  C) 七百块  D) 八百块   → correct B (2 × 300; the bundle requires 3 tickets). Type: R7.
  Wrong options: A = single-ticket price (surface trap); C = wrongly applied the 3-ticket bundle price; D = added 300 + 500 or miscalculated.
- Q: 有一千四百块钱，最多能买几张机票？  A) 四张  B) 五张  C) 六张  D) 七张   → correct C (1400 = 2 × 700 → 2 × 3 = 6 tickets). Types: R3, R7.
  Wrong options: A = 1400 ÷ 300 rounded down (ignored the bundle); B = one bundle (3 for 700) + two single tickets (600); D = miscalculated 1400 ÷ 200.

Example C (HSK 3, narrative):
Passage: 电影晚上七点半开始，一共两个小时。小李从家到电影院要四十分钟。他想在电影开始前十分钟到，所以吃完饭就出门了。电影结束以后，他还要坐半个小时的车回家。
- Q: 小李最晚几点要从家出发？  A) 六点二十  B) 六点四十  C) 六点五十  D) 七点二十   → correct B (7:30 − 10 min − 40 min = 6:40). Types: R3, R2.
  Wrong options: A = subtracted an extra 20 min; C = forgot the 10 minutes early (7:30 − 40 min); D = subtracted only the 10 minutes early and forgot travel time.
- Q: 小李大概几点能到家？  A) 九点半  B) 九点五十  C) 十点  D) 十点十分   → correct C (7:30 + 2h + 30 min = 10:00). Type: R2.
  Wrong options: A = movie end time, forgot the ride home; B = subtracted 10 min early from arrival time; D = added the 10 min early by mistake.

Example D (HSK 2, dialogue):
Passage:
男：这件衣服多少钱？
女：三百块。今天买两件的话，第二件便宜一百块。
男：有点儿贵，我只要一件。
女：你妻子不是也想要一件吗？
男：对啊，那我买两件吧。
- Q: 男的一共要花多少钱？  A) 三百块  B) 五百块  C) 六百块  D) 七百块   → correct B (300 + (300 − 100) = 500). Types: R2, R7, R10.
  Wrong options: A = his first plan (only one); C = forgot the ¥100 discount on the second item; D = added ¥100 instead of subtracting it.
- Q: 男的为什么最后买了两件？  A) 衣服很便宜  B) 他妻子也想要  C) 女的送他一件  D) 第一件打折   → correct B (the woman reminds him his wife also wants one, and he agrees). Type: R10, R8.
  Wrong options: A = he said 有点儿贵, the opposite; C = misread 便宜一百块 as free; D = confused second item with first item.
- Q: 他们在哪里？  A) 机场  B) 商店  C) 大学  D) 医院   → correct B (asking the price of clothes and buying them). Type: R8.
  Wrong options: A/C/D = other everyday HSK 1–2 places that do not match buying clothes.

## 8. Output format
Return ONLY valid JSON. No markdown and no text outside the JSON. Use exactly this schema:
{
  "level": "{{HSK_LEVEL}}",
  "passages": [
    {
      "theme": "Passage theme",
      "title": "短标题（Hanzi）",
      "format": "narrative | dialogue",
      "passage": "Full Chinese passage. For dialogue: 男：...\n女：...\n男：...",
      "passagePinyin": "Pinyin with tone marks, one syllable per character. For dialogue: the same lines, each starting with 男： or 女：",
      "passageEnglish": "Natural English translation. For dialogue: the same lines, each starting with Man: or Woman:",
      "targetWordsUsed": ["一共", "比"],
      "questions": [
        {
          "question": "Chinese question？",
          "questionEnglish": "English translation of the question",
          "options": ["选项A", "选项B", "选项C", "选项D"],
          "optionsPinyin": ["...", "...", "...", "..."],
          "optionsEnglish": ["...", "...", "...", "..."],
          "correctIndex": 0,
          "reasoningTypes": ["R1", "R6"],
          "steps": 2,
          "solution": "Step-by-step solution in English that cites the passage facts used",
          "distractorRationale": ["", "Mistake that leads to option B", "Mistake that leads to option C", "Mistake that leads to option D"]
        }
      ]
    }
  ]
}
Constraints on the JSON:
- "options", "optionsPinyin", "optionsEnglish", and "distractorRationale" each have exactly 4 items, in the same order.
- "correctIndex" is the number 0, 1, 2, or 3 (not a string).
- In "distractorRationale", the item at "correctIndex" is an empty string "".
- "steps" is the real number of reasoning steps. It must be ≥ 2 for every question except at most one single-clause question per passage.
- "format" is exactly "narrative" or "dialogue". For "dialogue", every line of "passage" matches ^(男|女)：.+$ and both 男 and 女 appear.
```

## Integration notes

- Validate the JSON on the client: 4 options, `correctIndex` is an integer in `[0, 3]`, and the rationale array lines up with the options. Shuffle `options`, `optionsPinyin`, `optionsEnglish`, and `distractorRationale` together, then remap `correctIndex` (unless numeric/time options are kept in ascending order). This removes any position bias the model still has.
- Reject or regenerate items where the correct numeric answer appears literally in `passage` and `steps ≥ 2`. Also reject items where any word in a question or option falls outside the level when checked against `data/vocabulary.mjs`.
- Show `solution` and `distractorRationale[selected]` after the learner answers. Telling learners *which mistake* they made is the main learning value of these items.
- For `format: "dialogue"`, split `passage`, `passagePinyin`, and `passageEnglish` on `\n` and render one turn per row, with a speaker label (男 / 女). Reject a dialogue passage if any line fails `/^(男|女)：.+$/`, if only one speaker appears, or if the three line counts differ.
