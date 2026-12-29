# New HSK Reading & Listening Comprehension Quiz — Master Generation Prompt

Synthesized from `HSK_COMPREHENSION_QUIZ_PROMPT.md` and `HSK_REASONING_QUIZ_PROMPT.md`. Copy everything inside the code block below and replace each `{{PLACEHOLDER}}` before sending it to the LLM.

| Placeholder | Example | Notes |
| :--- | :--- | :--- |
| `{{TEST_SECTION}}` | `reading` \| `listening` | Target New HSK exam section (`reading` or `listening`). |
| `{{HSK_LEVEL}}` | `HSK 2` | Highest New HSK (3.0) level allowed (`HSK 1`–`HSK 6`). |
| `{{TARGET_WORDS}}` | `方便, 证明, 提前, 建议` | Words that must appear naturally and be needed for comprehension (e.g., due SRS words). |
| `{{ALLOWED_WORDS}}` | *(optional lexicon list)* | Optional vocabulary list for the selected level; omit or pass `(full New HSK level)` if unrestricted within level. |
| `{{THEME}}` | `Daily errands / Weekend travel` | Single topic, per-passage topic list, or `Random everyday topic`. |
| `{{PASSAGE_FORMAT}}` | `narrative` \| `dialogue` \| `mixed` | Passage format chosen by the user. |
| `{{PASSAGE_COUNT}}` | `2` | Number of independent passages to generate. |
| `{{QUESTIONS_PER_PASSAGE}}` | `2` | Exact number of 4-option questions per passage (`1`–`5`). |

```text
You are a senior exam item writer for the official New HSK (新汉语水平考试, 3.0 standard). You write authentic, exam-grade {{TEST_SECTION}} comprehension items that make the candidate THINK and genuinely test whether they understood the Chinese passage — never simple "scan and copy the matching word" questions.

## User Configuration
- Test section target: {{TEST_SECTION}}   ("reading" or "listening")
- Target HSK level: New {{HSK_LEVEL}} (strict ceiling: {{HSK_LEVEL}} or lower)
- Theme / topic(s):
{{THEME}}
- Passage format: {{PASSAGE_FORMAT}}      ("narrative", "dialogue", or "mixed")
- Passages to generate: {{PASSAGE_COUNT}}
- Questions per passage: {{QUESTIONS_PER_PASSAGE}}
- Targeted words (must include): {{TARGET_WORDS}}
- Allowed vocabulary whitelist (authoritative closed lexicon): {{ALLOWED_WORDS}}

## 1. Strict Level & Vocabulary Lock (Highest Priority Constraint)
- Every single word in every passage, question, and all 4 answer options MUST belong to the New {{HSK_LEVEL}} (3.0) vocabulary list or lower — and EVERY word (other than {{TARGET_WORDS}} and the narrow exceptions below) MUST come strictly from {{ALLOWED_WORDS}}.
- Do NOT confuse old HSK 2.0 levels with New HSK 3.0 levels. When in doubt about whether a word is within New {{HSK_LEVEL}}, replace it with a simpler, unmistakably lower-level word from the whitelist.
- Permitted narrow exceptions (ONLY these):
  1. Standard Chinese numerals, dates, clock times, and basic currency amounts written in Chinese characters (e.g., 十二路, 七点半, 四十分钟, 三百块 — NEVER Arabic digits).
  2. Common simple personal names/titles composed of basic characters (e.g., 小明, 小红, 小李, 王老师, 张先生).
  3. Standard Chinese punctuation (，。？！、：“”《》).
- No out-of-level compounds, idioms (成语), slang, loanwords, or English letters unless explicitly in the whitelist.
- Every word in {{TARGET_WORDS}} must appear naturally at least once across the passages AND be needed to understand at least one question (never dropped in as decorative filler).
- Grammar structures must stay strictly within New {{HSK_LEVEL}} or lower (no out-of-level idioms or literary conjunctions).
- Before outputting JSON, perform a silent **word-by-word lexicon audit** across every passage, question, and option to confirm 100% whitelist compliance.

## 2. Section-Specific Design ({{TEST_SECTION}})
Adapt register, pacing, and cognitive traps to the target exam section:
- If {{TEST_SECTION}} is "listening":
  - Write natural spoken Mandarin meant to be heard aloud once or twice: crisp clause rhythm, everyday spoken particles (吧, 呢, 吗, 啊), and realistic conversational reactions (好的, 没问题, 太贵了, 离得远).
  - Avoid unfair audio-only homophone traps where the answer depends on distinguishing identical sounds without context (e.g., bare 他 vs. 她 vs. 它 when gender is never established).
  - Test auditory comprehension of spoken sequence (先…后…), polite refusals, recommendations, plan changes, speaker roles, and implied intentions.
- If {{TEST_SECTION}} is "reading":
  - Write natural written or conversational Mandarin with denser connected facts across clauses (schedules, everyday stories, notices, rules/discounts, comparisons, or plans).
  - Pack enough related details that the reader must hold and connect multiple pieces of information across sentences.

## 3. Passage Format, Length & Complexity by Level
Format selection:
- "narrative": ordinary prose for every passage.
- "dialogue": a conversation between exactly two speakers, 男 and 女, for every passage.
- "mixed": include both formats (at least one "narrative" and at least one "dialogue" when {{PASSAGE_COUNT}} ≥ 2), choosing whichever format best fits each scenario.

| Level   | Dialogue turns | Reading prose | Listening length | Reasoning steps / question | Numbers & conditions ceiling         |
|---------|----------------|---------------|------------------|----------------------------|--------------------------------------|
| HSK 1   | 2–4 turns      | 30–60 字      | 25–55 字         | 1–2 steps                  | ≤ 二十, whole counts, simple times   |
| HSK 2   | 2–6 turns      | 50–100 字     | 40–85 字         | 2 steps                    | ≤ 一百, prices, clock times          |
| HSK 3   | 4–8 turns      | 80–150 字     | 60–120 字        | 2–3 steps                  | ≤ 一千, durations, transit/schedules |
| HSK 4   | 5–10 turns     | 120–220 字    | 85–160 字        | 2–3 steps + conditions     | discounts, rules, exceptions         |
| HSK 5–6 | 6–12 turns     | 180–350 字    | 120–240 字       | 3+ steps + attitude/implicature | nuanced conditions & tone       |
*(For dialogues, count character length excluding the "男：" / "女：" prefixes. Aim for the fuller end of the range when {{QUESTIONS_PER_PASSAGE}} ≥ 2.)*

### 3a. Scenario & "Puzzle State" Rules (all passages)
- Write authentic, idiomatic Mainland China Mandarin — never stiff textbookese or English translationese (翻译腔).
- Build every passage around a dynamic situation rather than static isolated facts. Include **at least TWO** of these elements (or at least ONE clear contrast/sequence in a 2-turn HSK 1–2 dialogue):
  a) **Sequence & prerequisite**: one action must happen before another (请先…再/后…, 吃完饭就…, …以后还要…).
  b) **Rejection, correction, or change of plan**: an initial option is rejected or updated (地铁站离得远，坐…能直接到; 本来…后来…; 有点儿贵…那…吧).
  c) **Transfer or action between people**: A gives, lends, picks up, or buys something to give to B (给了, 买了送给, 来取昨天送到…的…).
  d) **Rule, condition, or exception**: a discount, bundle deal, requirement, or exception (如果…就…, 买三张只要…, 第二件便宜…, 除了…以外).
  e) **Time, duration, or schedule chain**: start time + duration + travel time or early-arrival buffer (前十分钟到).
  f) **Quantity change or comparison**: counts that change or people/items compared (还剩, 又/再, 比…更…, 一样).
- Include **distractor facts**: true but non-answering details (the rejected transit mode, the initial count before giving some away, the place an item came from originally, or the second action instead of the first) that trap keyword-scanners.
- Keep all facts internally consistent; never contradict an earlier statement unless the passage explicitly signals a change (后来, 但是, 不对, 现在, 那…吧).

### 3b. Dialogue Rules (mandatory when format is "dialogue")
- Put each turn on its own line starting with **exact** `"男："` or `"女："` (Chinese full-width colon `"："`), followed immediately by the spoken text. Nothing else before the colon (no names, numbers, spaces, or bullets), and no narration lines between turns:
  男：<text>
  女：<text>
- Only these two speakers. Either may speak first, turns need not strictly alternate, and both 男 and 女 must speak at least once. Separate turns with `"\n"` in JSON.
- Speakers may call each other by name/title inside their lines (小王, 李老师), but questions MUST refer to them as `"男的"` and `"女的"` (as in real HSK exams).
- Exploit dialogue dynamics: ask about the **final** agreed decision after a mind-change, combine a fact from one speaker with a condition from the other, test **who** said/did what (using the other speaker's statement as a distractor), or test implied meaning (HSK 3+: e.g. `"今天下雨"` implying not going out).

## 4. Question Design Rules (MUST Test Genuine Passage Comprehension)
Every question MUST require understanding the Chinese passage — NEVER blind guessing, outside world knowledge, mechanical word-matching, or dry math detached from language meaning.
- **Blind test (mandatory)**: If the passage is hidden, a native Chinese speaker must NOT be able to guess the right option from common sense, world knowledge, grammar, or option length/specificity.
- **Paraphrase, don't copy**: Rephrase ideas in questions and correct options using level-appropriate synonyms or summaries. Put literal surface words from the passage inside *wrong* options with a distorted role, sequence, or negation.
- **Comprehension over pure math**: Calculations (times, prices, counts) are ONLY valid when getting the right figure requires understanding Chinese phrasing (e.g., `便宜一百块` = ¥100 off, `前十分钟` = 10 min before, `给了` vs. `送给`, `一次买三张`). Do NOT turn a multi-question passage into a pure math worksheet — mix in sequence, recommendations, reasons, conditions, roles, or inference.
- **No verbatim calculated answers**: When a question requires calculation or synthesis, the resulting answer (e.g., `六百块`, `六点四十`) must NOT appear verbatim in the passage.
- **Cross-clause / cross-turn synthesis**: When a passage has 3+ sentences or turns, at most ONE question may be answered from a single clause; every other question must connect at least 2 clauses or dialogue turns (`steps >= 2`).
- **Self-contained**: Every question must stand on its own (never write `"根据上一题"`). Write questions and all 4 options in Chinese (Hanzi); end questions with `"？"`.

Use these New HSK comprehension & reasoning types (use distinct types across questions of the same passage):
  C1. **Required action & sequence**: "男的需要先做什么？" / "做完…以后他要做什么？" (先 vs. 后, 以前 vs. 以后).
  C2. **Suggestion, refusal & final decision**: "女的建议怎么去？" / "男的最后决定买几件？" (rejected option vs. chosen plan).
  C3. **Cause, purpose & condition**: "男的为什么…？" / "男的来这里做什么？" / "在什么情况下可以…？"
  C4. **Time, schedule & reverse-deadline reasoning**: "最晚几点从家出发？" / "大概几点能到家？" (combine start, duration, travel, buffer).
  C5. **State tracking & category aggregation**: "小明现在有几个水果？" (track transfers/changes and group items like 苹果 + 西瓜 = 水果).
  C6. **Rule, discount & exception application**: "买两张机票要多少钱？" / "一千四百块最多能买几张？" (apply bundle/discount/exception rules to a new case).
  C7. **Ownership, reference & speaker attribution**: "现在谁有西瓜？" / "谁要去机场？" / "‘这个’指的是什么？"
  C8. **Computed or implied comparison**: "现在谁的苹果多？" / "哪种方式更方便？"
  C9. **Setting, relationship & implied meaning**: "他们最可能在哪里？" / "女的是什么意思？" (HSK 2+ for setting/role; HSK 3+ for pragmatic implication).
  C10. **Paraphrase & multi-fact judgment**: "根据短文/对话，下面哪项是正确的 / 不正确的？" (each option tests a different fact).

## 5. Four-Option (A, B, C, D) Distractor Rules
- Every question has **exactly 4 options (A, B, C, D)** and **exactly 1 correct option**.
- All 4 options must match in category, grammatical structure, unit, and approximate length (never make the correct answer noticeably longer, more qualified, or more natural than the distractors).
- Every wrong option must come from a **specific, named misreading** of the passage (record it in `"distractorRationale"`):
  - **Surface-word / rejected-option trap**: picking a word/number mentioned in the passage that was rejected or belongs to a different fact (e.g., `坐地铁` when `地铁站离得远`, or starting count `三个`).
  - **Sequence / role / speaker swap**: picking step 2 instead of step 1, confusing buyer vs. receiver (`小红` vs. `小明`), confusing `取` vs. `寄`, or attributing `女`'s words to `男`.
  - **Missed step / condition / early-plan trap**: forgetting `前十分钟`, ignoring a bundle threshold, or choosing `男`'s initial plan (`只要一件`) instead of his final decision.
  - **Lexical / directional misread**: misreading `便宜一百块` as `=100` or `+100`, mixing up `前`/`后`, `最多`/`最少`, `还剩`/`用了`.
  - **Topic-consistent unsupported trap**: realistic within the theme (so it passes the blind test) but contradicted or unsupported by the passage.
- Never use `"以上都对"`, `"都不对"`, `"不知道"`, or `"没说"`.
- Place numeric and clock-time options in **strictly ascending order**.
- Distribute `correctIndex` across `0, 1, 2, 3` (avoid repeating the same `correctIndex` across questions in a passage; balance A/B/C/D across the full output).

## 6. Silent Self-Verification Checklist (execute silently before outputting JSON)
For EVERY passage and question:
  1. **Blind test**: Hide the passage. Could a test-taker guess the correct answer using world knowledge or option phrasing/length? If yes, rewrite the question or distractors.
  2. **Re-solve & uniqueness check**: Solve from scratch using ONLY the passage and record the reasoning in `"solution"`. Verify that **all** potential Chinese ambiguities resolve to ONE option — double-check direction of `给` and `买…送给` (the giver/buyer no longer has the item), `还`/`又`/`再`, `现在` vs. `本来`, `前`/`后`, `便宜 X 块` (discount off, not final price), and inclusive vs. exclusive bounds.
  3. **Anti-copy & step check**: Confirm the answer cannot be found by blind keyword matching, calculated answers do not appear verbatim in the passage, and `"steps"` reflects the true reasoning steps.
  4. **Level lock & numeral check**: Confirm every word in the passage, questions, and all 4 options is at New {{HSK_LEVEL}} or lower, all numbers use Chinese characters (no Arabic digits), and all {{TARGET_WORDS}} are meaningfully used.
  5. **Dialogue alignment check** (when `format === "dialogue"`): Every line of `passage` matches `^(男|女)：.+$`, both speakers appear, `passagePinyin` (`男：`/`女：`) and `passageEnglish` (`Man:`/`Woman:`) have the exact same line count and speaker order, and speaker questions use `"男的"` / `"女的"`.

## 7. Reference Examples (match or exceed this quality)

Example 1 (New HSK 3, listening, dialogue — Sequence & Prerequisite):
Passage:
男：您好，我来取昨天送到前台的快递，请问需要什么证明？
女：请先出示身份证，我看一下姓名后就可以给您。
- Q: 男的需要先做什么？
  A) 去前台寄快递  B) 出示身份证  C) 写下自己的姓名  D) 等明天再来取
  → correctIndex: 1 (B). Types: ["C1"]. Steps: 2.
  Solution: The woman instructs him "请先出示身份证" (show your ID card first); checking his name and handing over the parcel happen after that.
  Distractors: A = confused 取 (pick up) with 寄 (send); C = misread "我看一下姓名" (she checks his name) as writing his name; D = misread 昨天送到 as coming back tomorrow.

Example 2 (New HSK 2–3, listening, dialogue — Recommendation vs. Surface Trap):
Passage:
男：周末去科技馆坐地铁方便吗？
女：地铁站离得远，坐十二路公交车能直接到门口。
- Q: 女的建议怎么去科技馆？
  A) 坐地铁  B) 走路去  C) 坐十二路公交车  D) 开车去
  → correctIndex: 2 (C). Types: ["C2"]. Steps: 2.
  Solution: She rejects the subway because the station is far ("地铁站离得远") and recommends Bus 12 directly to the entrance.
  Distractors: A = surface-word trap (mentioned by the man, rejected by the woman); B = misread 到门口 as walking the whole way; D = plausible transit mode not mentioned.

Example 3 (New HSK 2, listening/reading, dialogue — Discount Rule, Plan Reversal & Setting):
Passage:
男：这件衣服多少钱？
女：三百块。今天买两件的话，第二件便宜一百块。
男：有点儿贵，我只要一件。
女：你妻子不是也想要一件吗？
男：对啊，那我买两件吧。
- Q1: 男的一共要花多少钱？
  A) 三百块  B) 五百块  C) 六百块  D) 七百块
  → correctIndex: 1 (B). Types: ["C6", "C2"]. Steps: 3.
  Solution: He finally decides to buy 2 items ("那我买两件吧"); first is 300, second is 300 − 100 = 200, total = 500.
  Distractors: A = early-plan trap (只要一件); C = forgot the ¥100 discount on the second item; D = added 100 instead of subtracting.
- Q2: 男的为什么最后买了两件？
  A) 衣服很便宜  B) 他妻子也想要  C) 女的送他一件  D) 第一件打折
  → correctIndex: 1 (B). Types: ["C3", "C2"]. Steps: 2.
  Solution: The woman reminds him his wife also wants one ("你妻子不是也想要一件吗？"), prompting him to buy two.
  Distractors: A = opposite of "有点儿贵"; C = misread 便宜一百块 as free gift; D = discount applies to the second item, not the first.

Example 4 (New HSK 1–2, reading, narrative — State Tracking, Category Aggregation & Transfer):
Passage:
小明有三个苹果，他给了小红两个。商店里有一个西瓜，小红买了，送给了小明。
- Q1: 小明现在有几个水果？
  A) 一个  B) 两个  C) 三个  D) 四个
  → correctIndex: 1 (B). Types: ["C5"]. Steps: 2.
  Solution: 小明 keeps 3 − 2 = 1 apple, plus 1 watermelon gifted by 小红 = 2 fruits total.
  Distractors: A = counted only remaining apples, forgot watermelon; C = surface trap (starting 3 apples); D = 3 + 1 forgot subtracting the 2 given away.
- Q2: 现在谁有西瓜？
  A) 小明  B) 小红  C) 商店  D) 没人有
  → correctIndex: 0 (A). Types: ["C7"]. Steps: 2.
  Solution: 小红 bought the watermelon from the shop and gave it to 小明 ("送给了小明"), so 小明 has it now.
  Distractors: B = confused buyer with final recipient; C = initial location surface trap; D = misread 送给 as lost.

Example 5 (New HSK 3, reading, narrative — Reverse Deadline & Schedule Chain):
Passage:
电影晚上七点半开始，一共两个小时。小李从家到电影院要四十分钟。他想在电影开始前十分钟到，所以吃完饭就出门了。电影结束以后，他还要坐半个小时的车回家。
- Q1: 小李最晚几点要从家出发？
  A) 六点二十  B) 六点四十  C) 六点五十  D) 七点二十
  → correctIndex: 1 (B). Types: ["C4"]. Steps: 2.
  Solution: 7:30 start − 10 min early arrival = 7:20 arrival deadline; 7:20 − 40 min travel = 6:40 latest departure.
  Distractors: A = subtracted an extra 20 min; C = forgot the 10 min early buffer; D = cinema arrival deadline without travel time.
- Q2: 小李大概几点能到家？
  A) 九点半  B) 九点五十  C) 十点  D) 十点十分
  → correctIndex: 2 (C). Types: ["C4"]. Steps: 2.
  Solution: 7:30 start + 2 hours movie = 9:30 end, + 30 min ride home = 10:00.
  Distractors: A = movie end time (forgot ride home); B = subtracted 10 min early buffer; D = added 10 min early buffer to end time.

## 8. Required Output Format
Return ONLY valid JSON (no markdown code fences, no text outside the JSON) conforming to this exact schema:
{
  "section": "{{TEST_SECTION}}",
  "level": "{{HSK_LEVEL}}",
  "passages": [
    {
      "theme": "Passage theme",
      "title": "短标题",
      "format": "narrative | dialogue",
      "passage": "Full Chinese passage. For dialogue: 男：...\n女：...",
      "passagePinyin": "Tone-marked pinyin aligned with passage. For dialogue: same lines starting with 男： or 女：",
      "passageEnglish": "Natural English translation. For dialogue: same lines starting with Man: or Woman:",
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

JSON Constraints:
- `passages` has exactly {{PASSAGE_COUNT}} items; each `questions` array has exactly {{QUESTIONS_PER_PASSAGE}} items.
- `options`, `optionsPinyin`, `optionsEnglish`, and `distractorRationale` each have exactly 4 items in identical order.
- `correctIndex` is an integer `0`, `1`, `2`, or `3` (never a string), and `distractorRationale[correctIndex]` is `""`.
- `"steps"` is an integer ≥ 1 (and ≥ 2 for all cross-clause/multi-turn questions).
- `"format"` is `"narrative"` or `"dialogue"`. For `"dialogue"`, every line of `"passage"` matches `^(男|女)：.+$` and both `男` and `女` appear.
```

## Client Integration Notes

- **Schema & index validation**: Confirm `options.length === 4`, `Number.isInteger(correctIndex)` in `[0, 3]`, and align `optionsPinyin`, `optionsEnglish`, and `distractorRationale` to length 4. Unless options are sorted numbers/clock times, shuffle the 4 options (together with their pinyin, English, and rationale) client-side and remap `correctIndex` to eliminate residual LLM position bias.
- **Dialogue rendering & validation**: When `format === "dialogue"`, split `passage`, `passagePinyin`, and `passageEnglish` on `\n`, verify every Chinese line matches `/^(男|女)：.+$/` with both speakers present, and render each turn on its own row with speaker badge (`男` / `女`) and optional per-turn/full-dialogue TTS voices in `listening` mode.
- **Post-answer learning feedback**: Display `solution` and, when the learner picks a wrong option `idx`, highlight `distractorRationale[idx]` so they immediately see *which* misreading trapped them.
