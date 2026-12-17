import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { data } from "../data/vocabulary.mjs";
import {
  parseTopicsCSV,
  pickRandomTopicsForLevel,
  pickRandomComprehensionConfig,
  buildComprehensionPrompt,
  parseDialogueTurns,
  formatSpokenQuestionText,
  buildListeningAudioSequence,
  LISTENING_QUESTION_DELAY_MS,
  normalizeComprehensionSession,
  generateComprehensionSession,
  extractPassagePracticedWords,
} from "../assets/js/comprehension-quiz.mjs";

const rawTopicsCSV = readFileSync(
  new URL("../data/topics.csv", import.meta.url),
  "utf8",
);

test("parseTopicsCSV loads all HSK 1–6 and HSK 7–9 topics and filters strictly by HSK level", () => {
  const topics = parseTopicsCSV(rawTopicsCSV);
  assert.equal(topics.length, 427);

  for (const level of [1, 2, 3, 4, 5, 6]) {
    const picked = pickRandomTopicsForLevel(topics, `HSK ${level}`, 4);
    assert.equal(picked.length, 4);
    for (const item of picked) {
      assert.equal(
        item.examLevelId,
        `hsk-${level}`,
        `picked topic ${item.label} matches hsk-${level}`,
      );
      assert.ok(item.label.includes(" > "));
    }
  }
});

test("pickRandomComprehensionConfig takes only section, hskLevel, and passageCount and randomizes remaining prompt placeholders", () => {
  const topics = parseTopicsCSV(rawTopicsCSV);
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  const seenFormats = new Set();
  const seenQCounts = new Set();
  const seenThemes = new Set();

  for (let i = 0; i < 20; i++) {
    const cfg = pickRandomComprehensionConfig({
      section: "listening",
      hskLevel: "HSK 3",
      passageCount: 2,
      topics,
      words: data,
      rng,
    });
    assert.equal(cfg.section, "listening");
    assert.equal(cfg.hskLevel, "HSK 3");
    assert.equal(cfg.passageCount, 2);
    assert.equal(cfg.topics.length, 2);
    assert.ok(cfg.topics.every((t) => t.examLevelId === "hsk-3"));
    assert.ok(["narrative", "dialogue", "mixed"].includes(cfg.passageFormat));
    assert.ok(cfg.questionsPerPassage >= 2 && cfg.questionsPerPassage <= 3);
    assert.ok(cfg.targetWords.length >= 3);

    seenFormats.add(cfg.passageFormat);
    seenQCounts.add(cfg.questionsPerPassage);
    seenThemes.add(cfg.theme);

    const prompt = buildComprehensionPrompt(cfg);
    assert.match(prompt, /Test section target: listening/);
    assert.match(prompt, /Target HSK level: New HSK 3/);
    assert.ok(prompt.includes(cfg.topics[0].label));
    assert.ok(prompt.includes(cfg.topics[1].label));
    assert.doesNotMatch(prompt, /\{\{[A-Z_]+\}\}/, "no unreplaced {{PLACEHOLDER}} tokens remain");
  }

  assert.ok(seenFormats.size >= 2, "randomizes passageFormat across runs");
  assert.ok(seenQCounts.size >= 2, "randomizes questionsPerPassage across runs");
  assert.ok(seenThemes.size >= 10, "randomizes HSK-level topics across runs");
});

test("parseDialogueTurns parses 男： and 女： dialogue lines regardless of speaker order and aligns pinyin/English", () => {
  // Female first, non-alternating 3-turn dialogue
  const parsed = parseDialogueTurns(
    "女：请先出示身份证。\n男：好的，给您。\n女：核对好了，这是您的快递。",
    "女：Qǐng xiān chūshì shēnfènzhèng.\n男：Hǎo de, gěi nín.\n女：Héduì hǎo le, zhè shì nín de kuàidì.",
    "Woman: Please show your ID card first.\nMan: Okay, here you go.\nWoman: Checked, here is your parcel.",
  );
  assert.equal(parsed.isValidDialogue, true);
  assert.equal(parsed.hasMale, true);
  assert.equal(parsed.hasFemale, true);
  assert.equal(parsed.turns.length, 3);
  assert.deepEqual(
    parsed.turns.map((t) => [t.speaker, t.gender, t.text]),
    [
      ["女", "female", "请先出示身份证。"],
      ["男", "male", "好的，给您。"],
      ["女", "female", "核对好了，这是您的快递。"],
    ],
  );
  assert.equal(parsed.turns[0].pinyin, "Qǐng xiān chūshì shēnfènzhèng.");
  assert.equal(parsed.turns[1].english, "Okay, here you go.");

  // Narrative prose is not misclassified as dialogue
  const narrative = parseDialogueTurns("电影晚上七点半开始，一共两个小时。");
  assert.equal(narrative.isValidDialogue, false);
});

test("normalizeComprehensionSession validates 4 options, shuffles non-numeric options with rationale alignment, and keeps numeric order", () => {
  const cfg = {
    section: "listening",
    hskLevel: "HSK 3",
    topics: [{ label: "日常生活 > 交通出行：出行方式" }],
  };
  const raw = {
    passages: [
      {
        title: "去科技馆",
        format: "dialogue",
        passage:
          "男：周末去科技馆坐地铁方便吗？\n女：地铁站离得远，坐十二路公交车能直接到门口。",
        passagePinyin:
          "男：Zhōumò qù kējìguǎn zuò dìtiě fāngbiàn ma?\n女：Dìtiězhàn lí de yuǎn, zuò shí'èr lù gōngjiāochē néng zhíjiē dào ménkǒu.",
        passageEnglish:
          "Man: Is taking the subway to the science museum convenient?\nWoman: The subway station is far; Bus 12 goes right to the entrance.",
        targetWordsUsed: ["方便", "公交车"],
        questions: [
          {
            question: "女的建议怎么去科技馆？",
            options: ["坐十二路公交车", "坐地铁", "走路去", "开车去"],
            optionsPinyin: ["bus", "subway", "walk", "drive"],
            optionsEnglish: ["Bus 12", "Subway", "Walk", "Drive"],
            correctIndex: 0,
            comprehensionTypes: ["C2"],
            steps: 2,
            solution: "She recommends Bus 12.",
            distractorRationale: ["", "Trap: subway is far", "Trap: walk", "Trap: drive"],
          },
          {
            question: "一共要坐几路车？",
            options: ["十路", "十一路", "十二路", "十三路"],
            optionsPinyin: ["10", "11", "12", "13"],
            optionsEnglish: ["10", "11", "12", "13"],
            correctIndex: 2,
            comprehensionTypes: ["C4"],
            steps: 1,
            solution: "Bus 12.",
            distractorRationale: ["off", "off", "", "off"],
          },
        ],
      },
    ],
  };

  // Non-numeric question shuffles options & keeps correctIndex + rationale aligned; numeric question stays ascending
  const session = normalizeComprehensionSession(raw, cfg, { rng: () => 0.15 });
  const p = session.passages[0];
  assert.equal(p.format, "dialogue");
  assert.equal(p.dialogueTurns.length, 2);

  const q1 = p.questions[0];
  assert.equal(q1.options[q1.correctIndex], "坐十二路公交车");
  assert.equal(q1.optionsEnglish[q1.correctIndex], "Bus 12");
  assert.equal(q1.distractorRationale[q1.correctIndex], "");
  const subwayIdx = q1.options.indexOf("坐地铁");
  assert.equal(q1.distractorRationale[subwayIdx], "Trap: subway is far");

  const q2 = p.questions[1];
  assert.deepEqual(q2.options, ["十路", "十一路", "十二路", "十三路"]);
  assert.equal(q2.correctIndex, 2);

  const practiced = extractPassagePracticedWords({
    passageObj: p,
    words: data,
    hskLevel: "HSK 3",
  });
  assert.ok(practiced.some((w) => w[0] === "方便" || w[0] === "公交车" || w[0] === "地铁"));
});

test("generateComprehensionSession loads topics.csv, calls AI or curated fallback, and HTML exposes only the 3 user controls", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /name="quiz-type"\s+value="comprehension"/);
  assert.match(html, /id="quiz-comprehension-settings"/);
  assert.match(html, /name="comp-section"\s+value="reading"/);
  assert.match(html, /name="comp-section"\s+value="listening"/);
  assert.match(html, /name="comp-level"/);
  assert.match(html, /name="comp-format"\s+value="mixed"/);
  assert.match(html, /name="comp-format"\s+value="dialogue"/);
  assert.match(html, /name="comp-format"\s+value="narrative"/);
  assert.match(html, /id="comp-passage-count"/);
  assert.match(html, /id="quiz-comprehension"/);

  const mockFetcher = async (url) => {
    if (String(url).includes("topics.csv")) {
      return { ok: true, text: async () => rawTopicsCSV };
    }
    return { ok: false, status: 404, text: async () => "" };
  };

  const disabledAI = async () => {
    const err = new Error("AI disabled");
    err.code = "AI_DISABLED";
    throw err;
  };

  // Fallback path respects explicit passageFormat ("dialogue", "narrative", "mixed")
  const dialogueOnly = await generateComprehensionSession({
    section: "listening",
    hskLevel: "HSK 2",
    passageCount: 2,
    passageFormat: "dialogue",
    words: data,
    fetcher: mockFetcher,
    requestJson: disabledAI,
  });
  assert.equal(dialogueOnly.config.passageFormat, "dialogue");
  assert.equal(dialogueOnly.passages.length, 2);
  assert.ok(dialogueOnly.passages.every((p) => p.format === "dialogue"));

  const narrativeOnly = await generateComprehensionSession({
    section: "reading",
    hskLevel: "HSK 2",
    passageCount: 2,
    passageFormat: "narrative",
    words: data,
    fetcher: mockFetcher,
    requestJson: disabledAI,
  });
  assert.equal(narrativeOnly.config.passageFormat, "narrative");
  assert.equal(narrativeOnly.passages.length, 2);
  assert.ok(narrativeOnly.passages.every((p) => p.format === "narrative"));

  const fallbackSession = await generateComprehensionSession({
    section: "listening",
    hskLevel: "HSK 2",
    passageCount: 2,
    passageFormat: "mixed",
    words: data,
    fetcher: mockFetcher,
    requestJson: disabledAI,
  });
  assert.equal(fallbackSession.isFallback, true);
  assert.equal(fallbackSession.config.passageFormat, "mixed");
  assert.equal(fallbackSession.passages.length, 2);
  assert.ok(fallbackSession.passages.some((p) => p.format === "dialogue"));
  assert.ok(fallbackSession.passages.some((p) => p.format === "narrative"));
  assert.ok(fallbackSession.notice.includes("Showing curated New HSK passages"));
  for (const p of fallbackSession.passages) {
    assert.ok(p.questions.every((q) => q.options.length === 4));
  }
});

test("listening comprehension formats and appends spoken questions after dialogue or narrative audio", () => {
  assert.equal(
    formatSpokenQuestionText("男的需要先做什么？", 0, 1),
    "问：男的需要先做什么？",
  );
  assert.equal(
    formatSpokenQuestionText("小李最晚几点要从家出发？", 0, 2),
    "第一题：小李最晚几点要从家出发？",
  );
  assert.equal(
    formatSpokenQuestionText("小李大概几点能到家？", 1, 2),
    "第二题：小李大概几点能到家？",
  );

  const parsed = parseDialogueTurns(
    "男：周末去科技馆坐地铁方便吗？\n女：地铁站离得远，坐十二路公交车能直接到门口。",
  );
  const passageObj = {
    format: "dialogue",
    passage: "男：...\n女：...",
    dialogueTurns: parsed.turns,
    questions: [
      { question: "女的建议怎么去科技馆？" },
      { question: "他们坐几路公交车？" },
    ],
  };

  const listeningSeq = buildListeningAudioSequence(passageObj, {
    includeQuestions: true,
  });
  assert.equal(LISTENING_QUESTION_DELAY_MS, 10000);
  assert.equal(listeningSeq.length, 4);
  assert.deepEqual(
    listeningSeq.map((s) => [s.kind, s.gender, s.text]),
    [
      ["dialogue-turn", "male", "周末去科技馆坐地铁方便吗？"],
      ["dialogue-turn", "female", "地铁站离得远，坐十二路公交车能直接到门口。"],
      ["question", null, "第一题：女的建议怎么去科技馆？"],
      ["question", null, "第二题：他们坐几路公交车？"],
    ],
  );
  assert.equal(listeningSeq[2].pauseBeforeMs, 1000, "short transition before first question");
  assert.equal(listeningSeq[3].pauseBeforeMs, 10000, "10-second delay between questions");

  const readingSeq = buildListeningAudioSequence(passageObj, {
    includeQuestions: false,
  });
  assert.equal(readingSeq.length, 2);
});

test("buildComprehensionPrompt adapts to narrative vs dialogue in listening mode", () => {
  const base = {
    section: "listening",
    hskLevel: "HSK 2",
    theme: "日常生活 > 交通：坐公交车",
    passageCount: 2,
    questionsPerPassage: 2,
    targetWordsText: "方便, 公交车",
    allowedWordsText: "方便, 公交车, 地铁",
  };

  const narrativePrompt = buildComprehensionPrompt({
    ...base,
    passageFormat: "narrative",
  });
  assert.match(narrativePrompt, /STRICT FORMAT REQUIREMENT — "narrative" ONLY/);
  assert.match(narrativePrompt, /"format": "narrative"/);
  assert.match(narrativePrompt, /single-speaker spoken short passage/);
  assert.doesNotMatch(narrativePrompt, /### 3b\. Dialogue Rules/);
  assert.doesNotMatch(narrativePrompt, /"format": "narrative \| dialogue"/);
  assert.doesNotMatch(narrativePrompt, /男的需要先做什么/);

  const dialoguePrompt = buildComprehensionPrompt({
    ...base,
    passageFormat: "dialogue",
  });
  assert.match(dialoguePrompt, /STRICT FORMAT REQUIREMENT — "dialogue" ONLY/);
  assert.match(dialoguePrompt, /### 3b\. Dialogue Rules/);
  assert.match(dialoguePrompt, /"format": "dialogue"/);

  const mixedPrompt = buildComprehensionPrompt({
    ...base,
    passageFormat: "mixed",
  });
  assert.match(mixedPrompt, /Format selection \("mixed"\)/);
  assert.match(mixedPrompt, /### 3b\. Dialogue Rules/);
  assert.match(mixedPrompt, /"format": "narrative \| dialogue"/);
});
