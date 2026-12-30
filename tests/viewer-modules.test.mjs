import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, existsSync} from 'node:fs';
import {data} from '../data/vocabulary.mjs';
import {localSentenceData} from '../data/sentence-index.mjs';
import {
  positions,
  buildWordRelationships,
  collectLinkedWords,
  buildExplorerConnectionIndex,
  computeActiveExplorerGraph,
  sharedGroupLabels,
  collectAllWordConnections,
} from '../assets/js/relationships.mjs';
import {flashcardKey, updateFlashcardProgress, flashcardCandidates, prioritizeFlashcards, calculateSM2, normalizeGrade, quizToQ, combineQ} from '../assets/js/flashcard-model.mjs';
import {
  initQuiz,
  makeQuizEngine,
  makeSentenceQuiz,
  matchesCharacterTextAnswer,
  optionDetailHTML,
  scoreQuizEntries,
} from '../assets/js/quiz.mjs';
import {parseTSVLine, readIndexedSentences, validateIndexedSentences} from '../assets/js/sentences.mjs';
import {loadGrammarEntries} from '../assets/js/grammar-model.mjs';
import {buildPinyinDistractors} from '../assets/js/pinyin-utils.mjs';
import {buildAISentenceBlankQuestion} from '../assets/js/translation-quiz.mjs';
import {initFlashcards} from '../assets/js/flashcards.mjs';
import {renderWordConnectionsReview, findVocabularyIndex} from '../assets/js/word-connections-ui.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('modular extraction preserves vocabulary IDs and sentence references', () => {
  assert.equal(data.length, 5376);
  assert.equal(new Set(data.map(flashcardKey)).size, data.length);
  assert.equal(hash(data), '9652495cac247f6c37e52d7ce1b5f8e6edc505f4b0182be4f76e43f3cc2cccf2');
  assert.equal(hash(localSentenceData), 'ade552a87665e65395ef59f91827df117506c7e64e23308ac0e62b1c06a9833f');
});

test('HTML loads external styles and scripts with relative paths for GitHub Pages', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<style\b|\sstyle=|\sonclick=/i);
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  const bootstrapScript = scripts.find(([, attrs]) => attrs.includes('assets/js/bootstrap.js'));
  assert.ok(bootstrapScript, 'bootstrap.js must be present');
  assert.doesNotMatch(html, /src="[^"]*vis-network/);
  for (const [, attrs, contents] of scripts) {
    if (attrs.includes('recaptcha')) continue;
    assert.match(attrs, /\bdefer\b/);
    assert.equal(contents.trim(), '');
  }
  const links = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"?#]+)"/g)];
  assert.ok(links.length >= 6);
  for (const [, path] of links) assert.ok(existsSync(new URL('../' + path, import.meta.url)), path);
});

test('relationship extraction preserves spelling and alternate-reading links', () => {
  const words = [
    ['学', 'xué', '', '', 'hsk-1'], ['学生', 'xuéshēng', '', '', 'hsk-1'],
    ['学习', 'xuéxí', '', '', 'hsk-1'], ['行', 'xíng', '', '', 'hsk-2'], ['行', 'háng', '', '', 'hsk-2']
  ];
  const result = buildWordRelationships(words);
  assert.deepEqual(positions('学', '学生'), ['prefix']);
  assert.deepEqual(positions('生', '学生'), ['suffix']);
  assert.deepEqual(positions('学', '大学生'), ['infix']);
  assert.ok(result.neighborSets[0].has(1));
  assert.ok(result.alternateReadings.has(3));
  assert.ok(result.edges.some(edge => edge.reading && edge.from === 3 && edge.to === 4));
  assert.equal(collectLinkedWords(0, result.edges, words).length, 2);
});

test('extracted flashcard model retains level selection, scheduling, and due filtering', () => {
  const entry = data[0], now = 1000;
  let record = updateFlashcardProgress(entry, null, true, now);
  assert.equal(record.dueAt, now + 86400000);
  assert.equal(record.intervalDays, 1);
  record = updateFlashcardProgress(entry, record, true, now);
  assert.equal(record.intervalDays, 6);
  assert.equal(record.dueAt, now + 6 * 86400000);
  const history = new Map([[flashcardKey(entry), record]]);
  assert.equal(flashcardCandidates([entry], history, new Set(), 'all', now).length, 0);
  assert.equal(flashcardCandidates([entry], history, new Set([entry[4]]), 'due', now).length, 0);
  assert.equal(flashcardCandidates([entry], history, new Set([entry[4]]), 'all', now).length, 1);
});

test('SM-2 formula computes interval progression, easiness factors, and lapse resets', () => {
  const entry = data[0], now = 1000000;

  // New card rated Good (q=4)
  let p = updateFlashcardProgress(entry, null, 4, now);
  assert.equal(p.streak, 1);
  assert.equal(p.intervalDays, 1);
  assert.equal(p.easeFactor, 2.5);
  assert.equal(p.dueAt, now + 86400000);

  // Repetition 2: interval becomes 6 days
  p = updateFlashcardProgress(entry, p, 4, now);
  assert.equal(p.streak, 2);
  assert.equal(p.intervalDays, 6);
  assert.equal(p.easeFactor, 2.5);

  // Repetition 3 rated Easy (q=5): EF increases to 2.6, interval is round(6 * 2.6) = 16
  p = updateFlashcardProgress(entry, p, 5, now);
  assert.equal(p.streak, 3);
  assert.equal(p.easeFactor, 2.6);
  assert.equal(p.intervalDays, 16);

  // Repetition 4 rated Hard (q=3): EF decreases by 0.14 to 2.46, interval is round(16 * 2.46) = 39
  p = updateFlashcardProgress(entry, p, 3, now);
  assert.equal(p.streak, 4);
  assert.equal(p.easeFactor, 2.46);
  assert.equal(p.intervalDays, 39);

  // Lapse rated Again (q=1): streak resets to 0, interval resets to 0, due in 5 minutes
  p = updateFlashcardProgress(entry, p, 1, now);
  assert.equal(p.streak, 0);
  assert.equal(p.intervalDays, 0);
  assert.equal(p.dueAt, now + 300000);
  assert.equal(p.lastResult, 'again');
  assert.ok(p.easeFactor >= 1.3);

  // Re-learning: next successful rating starts from interval 1
  p = updateFlashcardProgress(entry, p, 4, now);
  assert.equal(p.streak, 1);
  assert.equal(p.intervalDays, 1);
});

test('prioritizeFlashcards puts due cards first ordered by overdueness before new cards', () => {
  const e1 = data[0]; // due earlier (most overdue)
  const e2 = data[1]; // due later (less overdue)
  const e3 = data[2]; // new card
  const e4 = data[3]; // future card (not due yet)

  const now = 500000;
  const progress = new Map([
    [flashcardKey(e1), { dueAt: now - 100000 }], // 100s overdue
    [flashcardKey(e2), { dueAt: now - 10000 }],  // 10s overdue
    [flashcardKey(e4), { dueAt: now + 50000 }],  // 50s in future
  ]);

  const ordered = prioritizeFlashcards([e3, e4, e2, e1], progress, now);
  // Expected order: e1 (most overdue), e2 (less overdue), e3 (new card), e4 (future card)
  assert.equal(ordered[0], e1);
  assert.equal(ordered[1], e2);
  assert.equal(ordered[2], e3);
  assert.equal(ordered[3], e4);

  // When filtered with scope 'due', flashcardCandidates returns [e1, e2, e3]
  const levels = new Set([e1[4], e2[4], e3[4], e4[4]]);
  const candidates = flashcardCandidates([e3, e4, e2, e1], progress, levels, 'due', now);
  assert.deepEqual(candidates, [e1, e2, e3]);

  // When filtered with scope 'due-only', flashcardCandidates excludes new cards (e3) and future cards (e4), returning only [e1, e2]
  const dueOnly = flashcardCandidates([e3, e4, e2, e1], progress, levels, 'due-only', now);
  assert.deepEqual(dueOnly, [e1, e2]);

  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /<option value="due-only">Only due cards<\/option>/);
});

test('quiz setup provides 3-tab menu, vocabulary modes including AI sentence blanks, and text answer toggle', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /class="quiz-modes"/);
  assert.match(html, /class="quiz-mode-option"\s+value="translation"/);
  assert.match(html, /class="quiz-mode-option"\s+value="character"/);
  assert.match(html, /class="quiz-mode-option"\s+value="pinyin"/);
  assert.match(html, /class="quiz-mode-option"\s+value="sentence"/);
  assert.match(html, /name="vocab-answer-format"\s+value="text"/);
  assert.doesNotMatch(html, /name="quiz-type"\s+value="sentence-ai"/);
  assert.match(html, /id="quiz-mode-all"/);
  assert.match(html, /id="quiz-mode-clear"/);
  assert.match(html, /id="sentence-play-btn"/);
  assert.match(html, /id="story-speech-status"/);
});

test('all vocabulary quiz modes still generate one correct answer from selected words', () => {
  const words = data.slice(0, 40), neighbors = words.map(() => new Set());
  const engine = makeQuizEngine(words, neighbors);
  for (const mode of ['translation', 'character', 'pinyin']) {
    const question = engine.question(mode, words.map((_, i) => i));
    assert.ok(question, mode);
    assert.equal(question.mode, mode);
    assert.equal(question.options.length, 4);
    assert.equal(question.options.filter(option => option.correct).length, 1);
    for (const option of question.options) {
      if (mode !== 'pinyin') {
        assert.ok(option.entry);
        const detail = optionDetailHTML(option, mode);
        assert.ok(detail.length > 0);
        if (mode === 'translation') {
          assert.match(detail, /quiz-option-hanzi/);
          assert.match(detail, /quiz-option-pinyin/);
        }
      } else if (option.correct) {
        assert.ok(option.entry);
        assert.ok(optionDetailHTML(option, mode).length > 0);
      }
    }
  }
});

test('sentence parser preserves quoted fields, indexed loading and mismatch errors', () => {
  assert.deepEqual(parseTSVLine('1\t"a\tb"\tc\t"quoted ""word"""\te'), ['1', 'a\tb', 'c', 'quoted "word"', 'e']);
  const rows = readIndexedSentences('1\t你好\t你好\tnǐ hǎo\thello\n2\t再见\t再見\tzàijiàn\tgoodbye', {'你好': [1]});
  assert.deepEqual(rows, {1: ['你好', 'nǐ hǎo', 'hello']});
  assert.throws(() => readIndexedSentences('', {'你好': [1]}), /missing/);
  const engine = makeSentenceQuiz(data.slice(0, 4), data.slice(0, 4).map(() => new Set()), {byWord: {}});
  assert.equal(engine.question([0, 1, 2, 3]), null);
});

test('quizToQ and combineQ implement the scoring and SM-2 integration rules from QUIZ_SCORE.md', () => {
  // Default thresholds tFast=2, tSlow=10
  assert.equal(quizToQ({ correct: true, time: 2, usedHint: false, type: 'typed' }), 5);
  assert.equal(quizToQ({ correct: true, time: 6, usedHint: false, type: 'typed' }), 4);
  assert.equal(quizToQ({ correct: true, time: 10, usedHint: false, type: 'typed' }), 3);
  assert.equal(quizToQ({ correct: true, time: 10, usedHint: true, type: 'typed' }), 2);
  // Hint penalty is applied after the mode cap so fast MC/TF answers still lose 1 point
  assert.equal(quizToQ({ correct: true, time: 1, usedHint: false, type: 'multipleChoice' }), 4);
  assert.equal(quizToQ({ correct: true, time: 1, usedHint: true, type: 'multipleChoice' }), 3);
  assert.equal(quizToQ({ correct: true, time: 10, usedHint: true, type: 'multipleChoice' }), 2);
  assert.equal(quizToQ({ correct: true, time: 1, usedHint: true, type: 'trueFalse' }), 2);
  assert.equal(quizToQ({ correct: true, time: 2, usedHint: true, type: 'typed' }), 4);

  // Section 1 & 5: Worked examples from QUIZ_SCORE.md using custom tFast=5, tSlow=20
  // 1. Rated Good (4), typed correct in 8s -> q_quiz = 4.6, q_final = 4
  const qTyped = quizToQ({ correct: true, time: 8, usedHint: false, type: 'typed' }, 5, 20);
  assert.equal(qTyped, 4.6);
  assert.equal(combineQ(qTyped, 4, true), 4);

  // 2. Rated Easy (5), multiple-choice correct in 3s -> capped at 4, q_final = 4
  const qMcFast = quizToQ({ correct: true, time: 3, usedHint: false, type: 'multipleChoice' }, 5, 20);
  assert.equal(qMcFast, 4);
  assert.equal(combineQ(qMcFast, 5, true), 4);

  // 3. Rated Easy (5), quiz wrong -> q_quiz = 1, q_final = 1 (failure override)
  const qWrong = quizToQ({ correct: false });
  assert.equal(qWrong, 1);
  assert.equal(combineQ(qWrong, 5, false), 1);

  // 4. Rated Hard (3), quiz correct with hint -> q_quiz = 2.5, q_final = 3
  assert.equal(combineQ(2.5, 3, true), 3);

  // Near miss when wrong gives q=2
  assert.equal(quizToQ({ correct: false, nearMiss: true }), 2);

  // Section 6: Early quiz review before due date
  const entry = data[0];
  const now = 1000000000;
  const initial = updateFlashcardProgress(entry, null, 4, now - 2 * 86400000);
  initial.intervalDays = 15;
  initial.dueAt = now + 13 * 86400000; // not due yet (due in 13 days)
  initial.lastReviewedAt = now - 2 * 86400000; // reviewed 2 days ago

  // Correct early review doesn't jump to 15 * 2.5 = 38d; it keeps max(15, round(2 * 2.5)) = 15d
  const earlyReview = updateFlashcardProgress(entry, initial, 4, now, { isQuiz: true });
  assert.equal(earlyReview.intervalDays, 15);

  // Wrong early review resets as usual (forgetting early is a real signal)
  const failedEarly = updateFlashcardProgress(entry, initial, 1, now, { isQuiz: true });
  assert.equal(failedEarly.streak, 0);
  assert.equal(failedEarly.intervalDays, 0);
  assert.equal(failedEarly.dueAt, now + 300000);
});

test('cloud configuration is resolved from its data directory after the module move', () => {
  const source = readFileSync(new URL('../assets/js/cloud-sync.mjs', import.meta.url), 'utf8');
  assert.match(source, /\.\.\/\.\.\/data\/firebase-config\.json/);
  assert.ok(existsSync(new URL('../data/firebase-config.json', import.meta.url)));
});

test('word quiz excludes direct neighbors (e.g. 商 and 店 for 商店), penalizes translation near-synonyms, matches character synonyms, and grades 2-blank sentences per blank', () => {
  const words = [
    ['商店', 'shāngdiàn', 'noun', 'shop, store', 'hsk-1'],
    ['商', 'shāng', 'noun', 'commerce, business', 'hsk-2'],
    ['店', 'diàn', 'noun', 'shop, inn', 'hsk-1'],
    ['便利商店', 'biànlì shāngdiàn', 'noun', 'convenience store', 'hsk-3'],
    ['小卖部', 'xiǎomàibù', 'noun', 'small shop, store', 'hsk-3'], // high English overlap with "shop, store"
    ['医院', 'yīyuàn', 'noun', 'hospital', 'hsk-1'],
    ['学校', 'xuéxiào', 'noun', 'school', 'hsk-1'],
    ['饭馆', 'fànguǎn', 'noun', 'restaurant', 'hsk-2'],
    ['吃', 'chī', 'verb', 'to eat', 'hsk-1'],
    ['大家', 'dàjiā', 'pronoun', 'everyone', 'hsk-1'],
    ['人人', 'rénrén', 'pronoun', 'everyone', 'hsk-2'],
  ];
  const rel = buildWordRelationships(words);
  const engine = makeQuizEngine(words, rel.neighborSets);
  const eligible = words.map((_, i) => i);

  // Pin target id=0 (商店) via priority map
  const flashcardMap = new Map([
    [flashcardKey(words[0]), { key: flashcardKey(words[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
  ]);

  for (const mode of ['translation', 'character', 'pinyin']) {
    const q = engine.question(mode, eligible, -1, {
      flashcardMap,
      now: 1000,
      rng: () => 0.2,
    });
    assert.ok(q, mode);
    assert.equal(q.id, 0);
    const distractorHanzi = q.options
      .filter(o => !o.correct && o.entry)
      .map(o => o.entry[0]);
    assert.ok(!distractorHanzi.includes('商'), `${mode}: excludes direct neighbor 商`);
    assert.ok(!distractorHanzi.includes('店'), `${mode}: excludes direct neighbor 店`);
    assert.ok(!distractorHanzi.includes('便利商店'), `${mode}: excludes superstring neighbor 便利商店`);
    if (mode === 'translation') {
      assert.ok(
        !distractorHanzi.includes('小卖部'),
        'translation mode penalizes overlapping English near-synonym "small shop, store"',
      );
    }
  }

  // Character text mode accepts any vocabulary entry sharing the normalized English meaning
  assert.equal(matchesCharacterTextAnswer('大家', 'everyone', words[9], words), true);
  assert.equal(matchesCharacterTextAnswer('人人', 'everyone', words[9], words), true);
  assert.equal(matchesCharacterTextAnswer('医院', 'everyone', words[9], words), false);

  // 2-blank sentence grading scores each blank independently instead of penalizing the right word
  const scored = scoreQuizEntries({
    entries: [words[0], words[5]],
    blankResults: [true, false],
    isCorrect: false,
    responseTime: 3,
    hintUsed: false,
    answerType: 'typed',
  });
  assert.equal(scored.length, 2);
  assert.equal(scored[0].correct, true);
  assert.ok(scored[0].qScore >= 3, 'correct blank receives passing SM-2 qScore');
  assert.equal(scored[1].correct, false);
  assert.equal(scored[1].qScore, 1, 'incorrect blank receives failing SM-2 qScore');

  // Local sentence quiz respects compound boundaries (does not slice 车 out of 出租车) and excludes direct neighbors
  const sentWords = [
    ['车', 'chē', 'noun', 'car', 'hsk-1'],
    ['出租车', 'chūzūchē', 'noun', 'taxi', 'hsk-1'],
    ['商店', 'shāngdiàn', 'noun', 'shop, store', 'hsk-1'],
    ['商', 'shāng', 'noun', 'commerce', 'hsk-2'],
    ['店', 'diàn', 'noun', 'shop', 'hsk-1'],
    ['医院', 'yīyuàn', 'noun', 'hospital', 'hsk-1'],
    ['学校', 'xuéxiào', 'noun', 'school', 'hsk-1'],
    ['饭馆', 'fànguǎn', 'noun', 'restaurant', 'hsk-2'],
  ];
  const sentRel = buildWordRelationships(sentWords);
  const sentEngine = makeSentenceQuiz(sentWords, sentRel.neighborSets, {
    byWord: {
      '车': [2],
      '出租车': [1],
      '商店': [1],
      '商': [3],
      '店': [4],
      '医院': [5],
      '学校': [6],
      '饭馆': [7],
    },
    sentences: {
      1: ['我坐出租车去商店。', 'Wǒ zuò chūzūchē qù shāngdiàn.', 'I take a taxi to the store.'],
    },
  });
  const sq = sentEngine.question(sentWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(sentWords[2]), { key: flashcardKey(sentWords[2]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.1,
  });
  assert.ok(sq);
  assert.doesNotMatch(sq.prompt, /出租\s*____/, 'does not slice 车 out of 出租车');
  for (const opts of sq.blankOptions) {
    const texts = opts.map(o => o.text);
    if (texts.includes('商店')) {
      assert.ok(!texts.includes('商'), 'sentence blank excludes direct neighbor 商');
      assert.ok(!texts.includes('店'), 'sentence blank excludes direct neighbor 店');
    }
  }
});

test('initQuiz lazily loads getSentenceCorpus inside quizNextQuestion when AI sentence queue is empty without throwing', async () => {
  const { IDBFactory } = await import('fake-indexeddb');
  class MockEl extends EventTarget {
    constructor(value = '') {
      super();
      this.hidden = true;
      this.disabled = false;
      this.value = value;
      this.textContent = '';
      this.innerHTML = '';
      this.dataset = {};
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    focus() {}
    setAttribute() {}
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }

  const keys = ['window', 'document', 'fetch'];
  const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const els = new Map();
  const getEl = id => {
    if (!els.has(id)) els.set(id, new MockEl());
    return els.get(id);
  };
  const levelCheck = new MockEl('hsk-1');
  const doc = new EventTarget();
  doc.body = new MockEl();
  doc.querySelector = sel => (sel.startsWith('#') ? getEl(sel.slice(1)) : null);
  doc.querySelectorAll = sel => (sel === '.quiz-level:checked' ? [levelCheck] : []);
  const win = new EventTarget();
  win.indexedDB = new IDBFactory();

  // Grammar TSV whose fallback example contains none of our vocab words -> AI queue stays empty without throwing
  const minimalGrammarTSV = 'HSK\tCode\tLesson\tStructure\tPinyin\tEnglish Equivalent\tExample\tExample Pinyin\tExample Translation\n1\t1.01\tLesson\t吗\tma\tquestion\t好吗？\thǎo ma?\tOkay?';

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'fetch', {
    value: async url => {
      if (String(url).includes('hsk-1-6-grammar.tsv')) {
        return { ok: true, text: async () => minimalGrammarTSV };
      }
      if (String(url).includes('firebase-config.json')) {
        return { ok: true, json: async () => ({ enabled: false }) };
      }
      return { ok: false, status: 404, text: async () => '' };
    },
    configurable: true,
    writable: true,
  });

  try {
    const vocab = [
      ['苹果', 'píngguǒ', 'noun', 'apple', 'hsk-1'],
      ['医院', 'yīyuàn', 'noun', 'hospital', 'hsk-1'],
      ['学校', 'xuéxiào', 'noun', 'school', 'hsk-1'],
      ['朋友', 'péngyou', 'noun', 'friend', 'hsk-1'],
      ['牛奶', 'niúnǎi', 'noun', 'milk', 'hsk-1'],
    ];
    const rel = buildWordRelationships(vocab);
    const sentenceData = { byWord: {}, sentences: null };
    let corpusLoads = 0;

    getEl('quiz-mode').value = 'sentence';
    initQuiz({
      data: vocab,
      neighborSets: rel.neighborSets,
      localSentenceData: sentenceData,
      cloudReady: Promise.resolve(null),
      async getSentenceCorpus() {
        corpusLoads++;
        sentenceData.byWord = {
          '苹果': [1],
          '医院': [2],
          '学校': [3],
          '朋友': [4],
          '牛奶': [5],
        };
        sentenceData.sentences = {
          1: ['我吃苹果。', 'Wǒ chī píngguǒ.', 'I eat apples.'],
          2: ['他去医院。', 'Tā qù yīyuàn.', 'He goes to the hospital.'],
          3: ['我去学校。', 'Wǒ qù xuéxiào.', 'I go to school.'],
          4: ['他是朋友。', 'Tā shì péngyou.', 'He is a friend.'],
          5: ['我喝牛奶。', 'Wǒ hē niúnǎi.', 'I drink milk.'],
        };
        return sentenceData.sentences;
      },
      bindLaunch: false,
    });

    getEl('quiz-start').dispatchEvent(new Event('click'));
    const deadline = Date.now() + 3000;
    while (getEl('quiz-test').hidden && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 10));
    }

    assert.equal(corpusLoads, 1, 'lazily loaded sentence corpus inside quizNextQuestion');
    assert.equal(getEl('quiz-test').hidden, false);
    assert.match(getEl('quiz-body').innerHTML, /____/);
  } finally {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('optimized runtime JSON datasets (sentences-indexed, word-themes, word-radicals) and shared grammar cache are valid and compact', async () => {
  const sentencesJsonText = readFileSync(new URL('../data/sentences-indexed.json', import.meta.url), 'utf8');
  const sentencesRows = validateIndexedSentences(JSON.parse(sentencesJsonText), localSentenceData.byWord);
  assert.equal(Object.keys(sentencesRows).length, 36537);

  const themesJson = JSON.parse(readFileSync(new URL('../data/word-themes.json', import.meta.url), 'utf8'));
  const radicalsJson = JSON.parse(readFileSync(new URL('../data/word-radicals.json', import.meta.url), 'utf8'));
  assert.ok(themesJson.by_word['猫']?.includes('animal'));
  assert.ok(themesJson.by_word['谁']?.includes('question_particle'));
  assert.ok(themesJson.by_word['旁边']?.includes('position'));
  assert.ok(radicalsJson.by_word['跑']?.includes('足'));
  assert.ok(radicalsJson.by_word['路']?.includes('足'));
  assert.ok(radicalsJson.by_word['跟']?.includes('足'));

  // Same-theme distractors are prioritized when wordThemeMap is supplied
  const themeWords = [
    ['猫', 'māo', 'noun', 'cat', 'hsk-1'],
    ['狗', 'gǒu', 'noun', 'dog', 'hsk-1'],
    ['鸟', 'niǎo', 'noun', 'bird', 'hsk-2'],
    ['鱼', 'yú', 'noun', 'fish', 'hsk-2'],
    ['桌子', 'zhuōzi', 'noun', 'table', 'hsk-1'],
    ['椅子', 'yǐzi', 'noun', 'chair', 'hsk-1'],
    ['电脑', 'diànnǎo', 'noun', 'computer', 'hsk-1'],
  ];
  const themeEngine = makeQuizEngine(themeWords, themeWords.map(() => new Set()), {
    getWordThemeMap: () => themesJson.by_word,
  });
  const qAnimal = themeEngine.question('character', themeWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(themeWords[0]), { key: flashcardKey(themeWords[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.1,
  });
  assert.equal(qAnimal.id, 0);
  const pickedAnimals = qAnimal.options.map(o => o.text).sort();
  assert.deepEqual(pickedAnimals, ['狗', '猫', '鱼', '鸟'].sort());

  // Shared loadGrammarEntries deduplicates concurrent/repeated loads for the same fetcher
  let fetchCount = 0;
  const rawGrammar = readFileSync(new URL('../data/hsk-1-6-grammar.tsv', import.meta.url), 'utf8');
  const mockFetcher = async () => {
    fetchCount++;
    return { ok: true, text: async () => rawGrammar };
  };
  const [g1, g2] = await Promise.all([loadGrammarEntries(mockFetcher), loadGrammarEntries(mockFetcher)]);
  assert.equal(fetchCount, 1);
  assert.equal(g1, g2);
  assert.equal(g1.length, 459);
});

test('Word Explorer shows examples and connections without the removed network/graph panel', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /href="#explorer"/);
  assert.match(html, /id="explorer-view"/);
  assert.match(html, /id="explorer-examples"/);
  assert.match(html, /id="explorer-corpus-examples"/);
  assert.match(html, /id="explorer-connections"/);
  assert.doesNotMatch(html, /id="word-view"/);
  assert.doesNotMatch(html, /id="canvas"/);
  assert.doesNotMatch(html, /vis-network/);

  const themesJson = JSON.parse(readFileSync(new URL('../data/word-themes.json', import.meta.url), 'utf8'));
  const radicalsJson = JSON.parse(readFileSync(new URL('../data/word-radicals.json', import.meta.url), 'utf8'));
  const wordRelations = buildWordRelationships(data);
  const explorerIndex = buildExplorerConnectionIndex(data, {
    wordRelations,
    themesData: themesJson,
    radicalsData: radicalsJson,
  });

  const findWordId = hanzi => data.findIndex(d => d[0] === hanzi);
  const paoId = findWordId('跑');
  const luId = findWordId('路');
  const genId = findWordId('跟');
  const maoId = findWordId('猫');
  const gouId = findWordId('狗');
  const shangdianId = findWordId('商店');

  // 1. Radical criteria ("足"): only 足-radical words and links are visible
  const footGraph = computeActiveExplorerGraph(data, explorerIndex, {
    connectionMode: 'radical',
    selectedRadical: '足',
  });
  const visibleFootIds = footGraph.visibleNodes
    .map((vis, id) => (vis ? id : -1))
    .filter(id => id !== -1);
  assert.ok(visibleFootIds.includes(paoId) && visibleFootIds.includes(luId) && visibleFootIds.includes(genId));
  assert.ok(!visibleFootIds.includes(maoId), 'non-matching word 猫 is hidden in 足 radical view');
  for (const id of visibleFootIds) {
    assert.ok(explorerIndex.radicalsByWordId[id].includes('足'), `${data[id][0]} has radical 足`);
  }
  assert.ok(footGraph.visibleEdges.length > 0);
  for (const edge of footGraph.visibleEdges) {
    assert.equal(edge.mode, 'radical');
    assert.ok(footGraph.visibleNodes[edge.from] && footGraph.visibleNodes[edge.to]);
  }
  assert.ok(footGraph.peerSets[paoId].has(luId) && footGraph.peerSets[paoId].has(genId));
  assert.deepEqual(
    sharedGroupLabels(paoId, luId, explorerIndex, 'radical', { selectedRadical: '足' }),
    ['足 (foot)'],
  );

  // 2. Theme criteria ("animal"): only animal words and links are visible
  const animalGraph = computeActiveExplorerGraph(data, explorerIndex, {
    connectionMode: 'theme',
    selectedTheme: 'animal',
  });
  const visibleAnimalIds = animalGraph.visibleNodes
    .map((vis, id) => (vis ? id : -1))
    .filter(id => id !== -1);
  assert.ok(visibleAnimalIds.includes(maoId) && visibleAnimalIds.includes(gouId));
  assert.ok(!visibleAnimalIds.includes(paoId), 'non-animal word 跑 is hidden in animal theme view');
  for (const id of visibleAnimalIds) {
    assert.ok(explorerIndex.themesByWordId[id].includes('animal'), `${data[id][0]} has theme animal`);
  }
  assert.ok(animalGraph.visibleEdges.length > 0);
  for (const edge of animalGraph.visibleEdges) {
    assert.equal(edge.mode, 'theme');
    assert.ok(animalGraph.visibleNodes[edge.from] && animalGraph.visibleNodes[edge.to]);
  }
  assert.deepEqual(
    sharedGroupLabels(maoId, gouId, explorerIndex, 'theme', { selectedTheme: 'animal' }),
    ['Animal'],
  );

  // 3. Word connection mode with linkedOnly hides isolated 0-link words
  const linkedWordGraph = computeActiveExplorerGraph(data, explorerIndex, {
    connectionMode: 'word',
    linkedOnly: true,
  });
  assert.ok(linkedWordGraph.visibleNodes[shangdianId], 'connected word 商店 stays visible');
  for (let i = 0; i < data.length; i++) {
    if (linkedWordGraph.visibleNodes[i]) {
      assert.ok(linkedWordGraph.peerCounts[i] > 0, 'linkedOnly hides all 0-link words');
    }
  }

  // 4. Word Detail collects Word connections, Radical peers, and Theme peers simultaneously
  const paoDetail = collectAllWordConnections(paoId, data, explorerIndex);
  assert.ok(
    paoDetail.wordConnections.some(item => item.entry[0] === '跑步'),
    '跑 word detail lists word connection 跑步',
  );
  const footRadSection = paoDetail.radicalConnections.find(r => r.radical === '足');
  assert.ok(footRadSection, '跑 word detail includes 足 radical section');
  assert.ok(footRadSection.items.some(item => item.id === luId));
  assert.ok(footRadSection.items.some(item => item.id === genId));
  assert.ok(paoDetail.themeConnections.length > 0, '跑 word detail includes theme connections');

  // Level filter on Word Detail restricts linked words to allowed HSK levels
  const hsk1OnlyDetail = collectAllWordConnections(shangdianId, data, explorerIndex, {
    allowedLevels: ['hsk-1'],
  });
  for (const item of hsk1OnlyDetail.wordConnections) {
    assert.equal(item.entry[4], 'hsk-1');
  }
  for (const group of hsk1OnlyDetail.radicalConnections) {
    for (const item of group.items) assert.equal(item.entry[4], 'hsk-1');
  }
  for (const group of hsk1OnlyDetail.themeConnections) {
    for (const item of group.items) assert.equal(item.entry[4], 'hsk-1');
  }
});

test('word quiz distractors utilize 2-hop word connections, themes, and radicals while excluding ONLY 1-hop word-connection direct neighbors', () => {
  const themesJson = JSON.parse(readFileSync(new URL('../data/word-themes.json', import.meta.url), 'utf8'));
  const radicalsJson = JSON.parse(readFileSync(new URL('../data/word-radicals.json', import.meta.url), 'utf8'));

  // 1. 2-hop Word Connection utilization (zero shared characters: 学 -> 学生/学习/学校 -> 生/习/校)
  const wcWords = [
    ['学', 'xué', 'verb', 'to study', 'hsk-1'],       // target (id 0)
    ['学生', 'xuésheng', 'noun', 'student', 'hsk-1'], // 1-hop direct neighbor (excluded)
    ['学习', 'xuéxí', 'verb', 'to learn', 'hsk-1'],   // 1-hop direct neighbor (excluded)
    ['学校', 'xuéxiào', 'noun', 'school', 'hsk-1'],   // 1-hop direct neighbor (excluded)
    ['生', 'shēng', 'verb', 'to give birth', 'hsk-1'], // 2-hop peer via 学生
    ['习', 'xí', 'verb', 'to practice', 'hsk-1'],      // 2-hop peer via 学习
    ['校', 'xiào', 'verb', 'to proofread', 'hsk-1'],   // 2-hop peer via 学校
    ['吃', 'chī', 'verb', 'to eat', 'hsk-1'],          // unrelated same-POS/same-level/same-len
    ['喝', 'hē', 'verb', 'to drink', 'hsk-1'],         // unrelated same-POS/same-level/same-len
    ['买', 'mǎi', 'verb', 'to buy', 'hsk-1'],          // unrelated same-POS/same-level/same-len
  ];
  const wcRel = buildWordRelationships(wcWords);
  const wcEngine = makeQuizEngine(wcWords, wcRel.neighborSets);
  const qWc = wcEngine.question('character', wcWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(wcWords[0]), { key: flashcardKey(wcWords[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.1,
  });
  assert.equal(qWc.id, 0);
  const wcPicked = qWc.options.map(o => o.text).sort();
  assert.deepEqual(
    wcPicked,
    ['学', '习', '校', '生'].sort(),
    'utilizes 2-hop word-connection peers (生, 习, 校) while excluding 1-hop direct neighbors (学生, 学习, 学校)',
  );

  // 2. Theme dataset: allows direct theme peers (右, 左, 面 for 旁边 in position) while excluding 1-hop word-connection neighbor (边)
  const posWords = [
    ['旁边', 'pángbiān', 'noun', 'beside', 'hsk-2'],  // target (id 0)
    ['边', 'biān', 'noun', 'side', 'hsk-2'],          // in position theme, BUT 1-hop word-connection neighbor -> excluded
    ['左边', 'zuǒbiān', 'noun', 'left side', 'hsk-2'], // in position theme + 2-hop via 边 (not 1-hop!) -> allowed
    ['右边', 'yòubiān', 'noun', 'right side', 'hsk-2'], // in position theme + 2-hop via 边 -> allowed
    ['中间', 'zhōngjiān', 'noun', 'middle', 'hsk-2'], // in position theme -> allowed
    ['苹果', 'píngguǒ', 'noun', 'apple', 'hsk-2'],    // unrelated same-POS/same-level/same-len
    ['牛奶', 'niúnǎi', 'noun', 'milk', 'hsk-2'],      // unrelated same-POS/same-level/same-len
    ['电脑', 'diànnǎo', 'noun', 'computer', 'hsk-2'], // unrelated same-POS/same-level/same-len
  ];
  const posRel = buildWordRelationships(posWords);
  const posEngine = makeQuizEngine(posWords, posRel.neighborSets, {
    getWordThemeMap: () => themesJson.by_word,
  });
  const qPos = posEngine.question('character', posWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(posWords[0]), { key: flashcardKey(posWords[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.1,
  });
  assert.equal(qPos.id, 0);
  const posPicked = qPos.options.map(o => o.text).sort();
  assert.ok(!posPicked.includes('边'), 'excludes 1-hop word-connection direct neighbor 边 even though it shares position theme');
  assert.deepEqual(posPicked, ['中间', '右边', '左边', '旁边'].sort());

  // 3. Radical dataset across character, pinyin, local sentence, and AI sentence modes:
  //    allows direct radical peers (路, 跟, 跳 for 跑 in 足 radical) while excluding 1-hop word-connection neighbor (跑步)
  const radWords = [
    ['跑', 'pǎo', 'verb', 'to run', 'hsk-2'],         // target (id 0, 足)
    ['跑步', 'pǎobù', 'verb', 'to jog', 'hsk-2'],     // 足 radical, BUT 1-hop word-connection neighbor -> excluded
    ['跳', 'tiào', 'verb', 'to jump', 'hsk-2'],       // 足 radical peer -> allowed
    ['踢', 'tī', 'verb', 'to kick', 'hsk-2'],         // 足 radical peer -> allowed
    ['跟', 'gēn', 'verb', 'to follow', 'hsk-2'],      // 足 radical peer -> allowed
    ['看', 'kàn', 'verb', 'to look', 'hsk-2'],        // unrelated same-POS/same-level/same-len
    ['听', 'tīng', 'verb', 'to listen', 'hsk-2'],     // unrelated same-POS/same-level/same-len
    ['说', 'shuō', 'verb', 'to speak', 'hsk-2'],      // unrelated same-POS/same-level/same-len
  ];
  const radRel = buildWordRelationships(radWords);
  const radEngine = makeQuizEngine(radWords, radRel.neighborSets, {
    getWordRadicalMap: () => radicalsJson.by_word,
  });
  const qRad = radEngine.question('character', radWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(radWords[0]), { key: flashcardKey(radWords[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.1,
  });
  assert.equal(qRad.id, 0);
  assert.deepEqual(
    qRad.options.map(o => o.text).sort(),
    ['跟', '跑', '跳', '踢'].sort(),
    'character quiz selects 足 radical peers while excluding direct word-connection neighbor 跑步',
  );

  // Pinyin distractors use radical/theme/2-hop peers as confusable base words while excluding direct neighbors
  const pinyinOpts = buildPinyinDistractors(radWords[0], {
    targetIdx: 0,
    poolEntries: radWords.map((entry, idx) => ({ idx, entry })),
    neighborSets: radRel.neighborSets,
    wordRadicalMap: radicalsJson.by_word,
    template: 'confusable-with-tones',
    count: 3,
    rng: () => 0.1,
  });
  assert.equal(pinyinOpts.length, 3);
  assert.ok(
    pinyinOpts.some(o => o.criterion === 'radical' || o.criterion === 'radical-tone'),
    'pinyin distractors utilize radical peers',
  );
  assert.ok(
    pinyinOpts.every(o => o.entry?.[0] !== '跑步'),
    'pinyin distractors exclude direct word-connection neighbor 跑步',
  );

  // Local sentence quiz utilizes radical dataset while excluding direct word-connection neighbor 跑步
  const localSentQuiz = makeSentenceQuiz(
    radWords,
    radRel.neighborSets,
    {
      byWord: Object.fromEntries(radWords.map((w, idx) => [w[0], [idx + 1]])),
      sentences: {
        1: ['他在公园里跑。', 'Tā zài gōngyuán lǐ pǎo.', 'He runs in the park.'],
      },
    },
    { getWordRadicalMap: () => radicalsJson.by_word },
  );
  const qLocalSent = localSentQuiz.question(radWords.map((_, i) => i), -1, {
    flashcardMap: new Map([
      [flashcardKey(radWords[0]), { key: flashcardKey(radWords[0]), reviews: 1, dueAt: 100, lastResult: 'again' }],
    ]),
    now: 1000,
    rng: () => 0.9, // single blank
  });
  assert.ok(qLocalSent);
  assert.deepEqual(
    qLocalSent.options.map(o => o.text).sort(),
    ['跟', '跑', '跳', '踢'].sort(),
    'local sentence quiz selects 足 radical peers and excludes 跑步',
  );

  // AI sentence blank builder utilizes radical dataset while excluding direct word-connection neighbor 跑步
  const qAiSent = buildAISentenceBlankQuestion(
    {
      hanzi: '他在操场跑。',
      pinyin: 'Tā zài cāochǎng pǎo.',
      english: 'He runs on the field.',
      wordsUsed: ['跑'],
    },
    {
      words: radWords,
      wordLevels: ['hsk-2'],
      neighborSets: radRel.neighborSets,
      wordRadicalMap: radicalsJson.by_word,
      rng: () => 0.9,
    },
  );
  assert.ok(qAiSent);
  assert.deepEqual(
    qAiSent.options.map(o => o.text).sort(),
    ['跟', '跑', '跳', '踢'].sort(),
    'AI sentence quiz selects 足 radical peers and excludes 跑步',
  );
});

test('word connections panel renders after Flashcard reveal and after Quiz answer review', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="flashcard-connections"/, 'index.html exposes #flashcard-connections inside #flashcard-answer');

  const themesJson = JSON.parse(readFileSync(new URL('../data/word-themes.json', import.meta.url), 'utf8'));
  const radicalsJson = JSON.parse(readFileSync(new URL('../data/word-radicals.json', import.meta.url), 'utf8'));
  const explorerIndex = buildExplorerConnectionIndex(data, {
    themesData: themesJson,
    radicalsData: radicalsJson,
  });

  const paoId = findVocabularyIndex(data, ['跑', 'pǎo']);
  const maoId = findVocabularyIndex(data, ['猫', 'māo']);
  const luId = findVocabularyIndex(data, ['路', 'lù']);
  assert.ok(paoId >= 0 && maoId >= 0 && luId >= 0);

  // 1. Direct widget controller verification (Word, Radical, Theme, wrong-choice pill, peer inspection, Explorer jump)
  const container = new EventTarget();
  container.hidden = true;
  container.innerHTML = '';
  let exploredId = -1;
  const ctrl = renderWordConnectionsReview(container, {
    data,
    explorerIndex,
    primaryEntries: [data[paoId]],
    extraEntries: [data[maoId]],
    onExploreWord: id => {
      exploredId = id;
    },
  });
  assert.equal(container.hidden, false);
  assert.match(container.innerHTML, /Word connections/);
  assert.match(container.innerHTML, /跑步/, 'shows character-containment word connection 跑步');
  assert.match(container.innerHTML, /部首 足/, 'shows 足 radical connection group');
  assert.match(container.innerHTML, /路/, 'shows 足 radical peer 路');
  assert.match(container.innerHTML, /Your choice: <span lang="zh-Hans">猫<\/span>/, 'includes switcher pill for wrong distractor choice');
  assert.match(container.innerHTML, /Open in Word Explorer/, 'renders Word Explorer jump button');

  ctrl.selectWord(luId);
  assert.match(container.innerHTML, /Inspecting: <span lang="zh-Hans">路<\/span>/, 'allows inspecting a connected peer word inline');
  ctrl.setTab('radical');
  assert.match(container.innerHTML, /aria-selected="true" class="linked-tab active" data-conn-tab="radical"/);
  ctrl.explore(paoId);
  assert.equal(exploredId, paoId);

  // 2. End-to-end Flashcard reveal & Quiz answer review verification
  const { IDBFactory } = await import('fake-indexeddb');
  class MockEl extends EventTarget {
    constructor(value = '') {
      super();
      this.hidden = true;
      this.disabled = false;
      this.value = value;
      this.textContent = '';
      this.innerHTML = '';
      this.dataset = {};
      this._children = new Map();
      this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    }
    focus() {}
    setAttribute() {}
    removeAttribute() {}
    querySelector(sel) {
      if (sel === '#quiz-word-connections' || sel === '.quiz-feedback' || sel === '#quiz-vocab-audio' || sel === '#quiz-sentence-explain') {
        if (!this._children.has(sel)) {
          const child = new MockEl();
          child.hidden = sel !== '.quiz-feedback';
          this._children.set(sel, child);
        }
        return this._children.get(sel);
      }
      return null;
    }
    querySelectorAll() { return []; }
  }

  const keys = ['window', 'document'];
  const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const els = new Map();
  const getEl = id => {
    if (!els.has(id)) els.set(id, new MockEl());
    return els.get(id);
  };
  const vocabSubset = [
    data[paoId],
    data[findVocabularyIndex(data, ['跑步', 'pǎobù'])],
    data[luId],
    data[maoId],
    data[findVocabularyIndex(data, ['狗', 'gǒu'])],
    data[findVocabularyIndex(data, ['学校', 'xuéxiào'])],
  ];
  const subsetIndex = buildExplorerConnectionIndex(vocabSubset, {
    themesData: themesJson,
    radicalsData: radicalsJson,
  });

  const flashLevelInputs = ['hsk-1', 'hsk-2'].map(v => {
    const el = new MockEl(v);
    el.checked = true;
    return el;
  });
  const quizLevelInputs = ['hsk-1', 'hsk-2'].map(v => {
    const el = new MockEl(v);
    el.checked = true;
    return el;
  });

  const doc = new EventTarget();
  doc.body = new MockEl();
  doc.getElementById = id => getEl(id);
  doc.querySelector = sel => {
    if (sel.startsWith('#')) return getEl(sel.slice(1));
    if (sel === '.flashcard-level') return flashLevelInputs[0];
    return null;
  };
  doc.querySelectorAll = sel => {
    if (sel === '.flashcard-level' || sel === '.flashcard-level:checked') return flashLevelInputs;
    if (sel === '.quiz-level' || sel === '.quiz-level:checked') return quizLevelInputs;
    return [];
  };
  const win = new EventTarget();
  win.indexedDB = new IDBFactory();

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });

  try {
    // A. Flashcards: connections hidden before reveal, shown on reveal, cleared on rating to next card
    getEl('flashcard-scope').value = 'all';
    getEl('flashcard-limit').value = '20';
    const fc = initFlashcards(vocabSubset, Promise.resolve(null), {
      bindLaunch: false,
      loadExplorerConnections: async () => subsetIndex,
    });
    await fc.open();
    getEl('flashcard-start').dispatchEvent(new Event('click'));

    assert.equal(getEl('flashcard-connections').hidden, true, 'connections stay hidden before flashcard reveal');
    assert.equal(getEl('flashcard-connections').innerHTML, '');

    getEl('flashcard-reveal').dispatchEvent(new Event('click'));
    const fcDeadline = Date.now() + 2000;
    while (getEl('flashcard-connections').hidden && Date.now() < fcDeadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(getEl('flashcard-connections').hidden, false, 'connections appear after flashcard reveal');
    assert.match(getEl('flashcard-connections').innerHTML, /Word connections/);

    getEl('flashcard-remembered').dispatchEvent(new Event('click'));
    const nextCardDeadline = Date.now() + 2000;
    while (!getEl('flashcard-connections').hidden && Date.now() < nextCardDeadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(getEl('flashcard-connections').hidden, true, 'connections hide again when advancing to next unrevealed card');

    // B. Quiz: connections hidden before answering, shown after reviewing answer
    getEl('quiz-mode').value = 'translation';
    const subsetRel = buildWordRelationships(vocabSubset);
    initQuiz({
      data: vocabSubset,
      neighborSets: subsetRel.neighborSets,
      localSentenceData: { byWord: {}, sentences: null },
      cloudReady: Promise.resolve(null),
      loadExplorerConnections: async () => subsetIndex,
      bindLaunch: false,
    });

    getEl('quiz-start').dispatchEvent(new Event('click'));
    const qStartDeadline = Date.now() + 2000;
    while (getEl('quiz-test').hidden && Date.now() < qStartDeadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.match(getEl('quiz-body').innerHTML, /id="quiz-word-connections"[^>]*hidden/);

    // Simulate clicking option 0 to review the quiz answer
    const quizBody = getEl('quiz-body');
    const optBtn = new MockEl();
    optBtn.dataset = { option: '0' };
    optBtn.closest = sel => (sel === '[data-option]' ? optBtn : null);
    const clickEvt = new Event('click');
    Object.defineProperty(clickEvt, 'target', { value: optBtn });
    quizBody.dispatchEvent(clickEvt);

    const quizConnEl = quizBody.querySelector('#quiz-word-connections');
    const qConnDeadline = Date.now() + 2000;
    while (quizConnEl.hidden && Date.now() < qConnDeadline) {
      await new Promise(r => setTimeout(r, 10));
    }
    assert.equal(quizConnEl.hidden, false, 'word connections appear after reviewing quiz answer');
    assert.match(quizConnEl.innerHTML, /Word connections/);
  } finally {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});

test('flashcards support English -> Hanzi mode and progressStore persists per-mode and overall scores', async () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="flashcard-mode"/);
  assert.match(html, /<option value="hanzi-en"[^>]*>Hanzi → English<\/option>/);
  assert.match(html, /<option value="en-hanzi"[^>]*>English → Hanzi<\/option>/);
  assert.match(html, /id="flashcard-answer-word"/);

  const { IDBFactory } = await import('fake-indexeddb');
  const { createWordProgressStore } = await import('../assets/js/progress.mjs');

  // Verify per-mode scores and overallScore in IndexedDB
  const store = createWordProgressStore(new IDBFactory(), Promise.resolve(null));
  const word = ['学习', 'xuéxí', 'verb', 'to study', 'hsk-1'];
  await store.record(word, 'translation', true, { qScore: 4, time: 2 });
  await store.record(word, 'character', false, { qScore: 1, time: 4 });
  const rec = await store.record(word, 'pinyin', true, { qScore: 4, time: 3 });
  assert.equal(rec.byMode.translation.score, 100);
  assert.equal(rec.byMode.translation.lastQScore, 4);
  assert.equal(rec.byMode.character.score, 0);
  assert.equal(rec.byMode.character.lastQScore, 1);
  assert.equal(rec.byMode.pinyin.score, 100);
  assert.equal(rec.overallScore, 66.7);

  // Verify flashcards UI in en-hanzi mode
  class MockEl extends EventTarget {
    constructor(value = '') {
      super();
      this.hidden = true;
      this.disabled = false;
      this.value = value;
      this.textContent = '';
      this.innerHTML = '';
      this.dataset = {};
      this.attrs = {};
      const classes = new Set();
      this.classList = {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
      };
    }
    focus() {}
    setAttribute(k, v) { this.attrs[k] = v; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }

  const keys = ['window', 'document'];
  const saved = Object.fromEntries(keys.map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const els = new Map();
  const getEl = id => {
    if (!els.has(id)) els.set(id, new MockEl());
    return els.get(id);
  };
  const levelInput = new MockEl('hsk-1');
  const doc = new EventTarget();
  doc.body = new MockEl();
  doc.getElementById = getEl;
  doc.querySelector = sel => (sel === '.flashcard-level' ? levelInput : null);
  doc.querySelectorAll = sel => (sel === '.flashcard-level:checked' ? [levelInput] : []);
  const win = new EventTarget();
  win.indexedDB = new IDBFactory();

  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });

  try {
    getEl('flashcard-scope').value = 'all';
    getEl('flashcard-limit').value = '20';
    getEl('flashcard-mode').value = 'en-hanzi';

    const fc = initFlashcards([word], Promise.resolve(null), { bindLaunch: false });
    await fc.open();
    getEl('flashcard-start').dispatchEvent(new Event('click'));

    // Before reveal: English meaning on front, Hanzi prepared inside hidden answer
    assert.equal(getEl('flashcard-word').textContent, 'to study');
    assert.equal(getEl('flashcard-word').attrs.lang, 'en');
    assert.equal(getEl('flashcard-word').classList.contains('flashcard-word-en'), true);
    assert.equal(getEl('flashcard-level-tag').textContent, 'HSK 1 · verb');
    assert.equal(getEl('flashcard-answer').hidden, true);
    assert.equal(getEl('flashcard-answer-word').textContent, '学习');
    assert.equal(getEl('flashcard-answer-word').hidden, false);
    assert.equal(getEl('flashcard-meaning').hidden, true);

    // Reveal shows answer block with Hanzi & pinyin while English meaning stays hidden
    getEl('flashcard-reveal').dispatchEvent(new Event('click'));
    assert.equal(getEl('flashcard-answer').hidden, false);
    assert.equal(getEl('flashcard-pinyin').textContent, 'xuéxí');

    // Switch back to hanzi-en mode and verify restoration
    getEl('flashcard-mode').value = 'hanzi-en';
    getEl('flashcard-end').dispatchEvent(new Event('click'));
    getEl('flashcard-another').dispatchEvent(new Event('click'));
    getEl('flashcard-start').dispatchEvent(new Event('click'));
    assert.equal(getEl('flashcard-word').textContent, '学习');
    assert.equal(getEl('flashcard-word').attrs.lang, 'zh-Hans');
    assert.equal(getEl('flashcard-word').classList.contains('flashcard-word-en'), false);
    assert.equal(getEl('flashcard-answer-word').hidden, true);
    assert.equal(getEl('flashcard-meaning').hidden, false);
  } finally {
    for (const [k, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, k, desc);
      else delete globalThis[k];
    }
  }
});
