import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  GRAMMAR_COLUMNS,
  parseGrammarTSV,
  attachGrammarMeta,
  filterGrammar,
  grammarCounts,
  translateGrammarStructure,
} from "../assets/js/grammar-model.mjs";
import { featureFromHash, FEATURES } from "../assets/js/shell.mjs";

const text = readFileSync(
  new URL("../data/hsk-1-6-grammar.tsv", import.meta.url),
  "utf8",
);

test("the supplied grammar TSV loads all 459 entries and all six levels", () => {
  const entries = parseGrammarTSV(text);
  assert.equal(entries.length, 459);
  assert.deepEqual(grammarCounts(entries), {
    1: 70,
    2: 78,
    3: 96,
    4: 95,
    5: 70,
    6: 50,
  });
  assert.equal(new Set(entries.map((entry) => entry.id)).size, entries.length);
  assert.equal(entries[0].code, "1.01");
  assert.equal(entries[0].structure, "小—、第—");
  assert.equal(entries[0].meaning, "前缀");
  assert.ok(entries[0].translation.includes("Today we are studying Lesson 1."));
  assert.ok(entries.every((entry) => entry.examplePinyin.trim().length > 0));
  assert.ok(entries.every((entry) => entry.translation.trim().length > 0));
  assert.equal(
    entries.every(
      (entry) =>
        entry.example.split("\n").length === 5 &&
        entry.examplePinyin.split("\n").length === 5 &&
        entry.translation.split("\n").length === 5,
    ),
    true,
  );
  assert.equal(entries.at(-1).code, "6.50");
  assert.equal(entries.at(-1).structure, "……，以便……");
  assert.equal(entries.filter((entry) => entry.code === "1.01").length, 1);

  const meta = JSON.parse(
    readFileSync(
      new URL("../data/grammar-examples-meta.json", import.meta.url),
      "utf8",
    ),
  );
  const enriched = attachGrammarMeta(entries, meta);
  assert.ok(enriched.every((entry) => entry.patternEnglish.trim().length > 0));
  assert.ok(enriched.every((entry) => entry.subPatterns.length === 5));
  assert.ok(enriched.every((entry) => entry.grammarNotes.length === 5));
});

test("grammar search matches characters, category meaning, example and code", () => {
  const entries = parseGrammarTSV(text);
  assert.ok(
    filterGrammar(entries, { query: "小—、第—" }).some(
      (entry) => entry.code === "1.01",
    ),
  );
  assert.ok(
    filterGrammar(entries, { query: "小李在家做饭呢" }).some(
      (entry) => entry.code === "1.01",
    ),
  );
  assert.ok(
    filterGrammar(entries, { query: "目的复句" }).some(
      (entry) => entry.structure === "……，以便……",
    ),
  );
  assert.equal(filterGrammar(entries, { query: "1.01" }).length, 1);
  assert.equal(filterGrammar(entries, { level: "4" }).length, 95);
  assert.ok(
    filterGrammar(entries, { query: "能愿动词", level: "1" }).every(
      (entry) => entry.level === 1,
    ),
  );
  assert.equal(
    filterGrammar(entries, { query: "no-such-grammar-term" }).length,
    0,
  );
});

test("TSV parsing supports BOM, CRLF, quoted tabs, newlines and escaped quotes", () => {
  const header = "\uFEFF" + GRAMMAR_COLUMNS.join("\t") + "\r\n";
  const body =
    '1\t1.1\tLesson\t"说""你好"""\tshuō\t"say\thello"\t"你好\r\n再见"\tnǐ hǎo\thello\r\n\r\n';
  const [entry] = parseGrammarTSV(header + body);
  assert.equal(entry.structure, '说"你好"');
  assert.equal(entry.meaning, "say\thello");
  assert.equal(entry.example, "你好\n再见");
  assert.equal(parseGrammarTSV(header).length, 0);
});

test("bad grammar schemas and incomplete rows fail visibly instead of dropping data", () => {
  assert.throws(() => parseGrammarTSV("word\tmeaning\n你\tyou"), /header/);
  const header = GRAMMAR_COLUMNS.join("\t") + "\n";
  assert.throws(
    () => parseGrammarTSV(header + "7\tx\tLesson\t结构\tp\te\tx\tp\te"),
    /row/,
  );
  assert.throws(() => parseGrammarTSV(header + "1\tx\tLesson\t结构"), /row/);
  assert.throws(
    () => parseGrammarTSV(header + '1\tx\tLesson\t"unfinished'),
    /unclosed/,
  );
});

test("the chooser accepts only the known routes and defaults to home", () => {
  for (const feature of FEATURES) {
    assert.equal(featureFromHash("#" + feature), feature);
    assert.equal(featureFromHash("#/" + feature.toUpperCase()), feature);
  }
  for (const hash of ["", "#home", "#unknown", "#../../file", "#<script>"])
    assert.equal(featureFromHash(hash), "home");
});

test("the first page offers six features and loads no vocabulary or network code eagerly", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const bootstrap = readFileSync(
    new URL("../assets/js/bootstrap.js", import.meta.url),
    "utf8",
  );
  assert.match(html, /<body data-feature="home">/);
  for (const feature of FEATURES)
    assert.match(html, new RegExp('href="#' + feature + '"'));
  assert.doesNotMatch(html, /<script[^>]*vis-network/);
  assert.doesNotMatch(
    bootstrap,
    /vocabulary|vis-network|startApp|features\.mjs/,
  );
  assert.match(bootstrap, /shell\.mjs/);
});

test("translateGrammarStructure translates meta-components while keeping target grammar words intact", () => {
  assert.equal(
    translateGrammarStructure("处所+动词+着(+数量短语)+名词"),
    "Place + verb + 着 (+ quantity phrase) + noun",
  );
  assert.equal(
    translateGrammarStructure("主语+把+宾语+动词+在/到+处所"),
    "Subject + 把 + object + verb + 在/到 + place",
  );
  assert.equal(
    translateGrammarStructure("因为……所以……"),
    "",
    "plain patterns without meta-components return empty string",
  );
  const entries = parseGrammarTSV(text);
  assert.ok(entries.filter((e) => e.structureEnglish).length >= 130);
  assert.ok(
    filterGrammar(entries, { query: "quantity phrase" }).some(
      (e) => e.code === "2.60",
    ),
  );
});

test("index.html includes the Train this grammar button inside Grammar Explore detail view", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="grammar-train"/);
});
