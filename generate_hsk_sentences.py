#!/usr/bin/env python3
"""Generate 15 New HSK (3.0) example sentences per (word, reading, level) into individual CSV files.

- Batches several target words of the same HSK level into each prompt (`--batch-size`).
- Runs parallel workers (`--concurrency 5`) under a shared rolling rate limit (`--rpm 13`).
- Handles homographs / polyphones (same Hanzi, different pinyin/meaning/level) with unique CSV filenames:
    - flat:           <output_dir>/<word>_<pinyin>_hsk-<level>.csv
    - grouped:        <output_dir>/hsk-<level>/<word>_<pinyin>.csv
- Automatically skips any entry whose CSV file already exists and is non-empty.
- Uses only the Python standard library and Gemini's OpenAI-compatible `/chat/completions` API.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

NUMERAL_TIME_CHARS = set("零〇一二三四五六七八九十百千万亿两半点分秒刻年月日号周星期礼拜块元毛角钱岁第")
COMMON_NAMES = {
    "小明", "小红", "小王", "小李", "小张", "小陈", "小刘", "小华", "小美", "小丽",
    "王老师", "李老师", "张老师", "陈老师", "王先生", "李先生", "张先生",
    "王小姐", "李小姐", "张小姐", "王女士", "李女士", "张女士",
}
PUNCT_RE = re.compile(r"[\s，。？！、：“”‘’；：《》（）()【】\[\]…—·,.?!;:'\"-]+")
INVALID_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f\s]+')
OPTIONAL_GROUP_RE = re.compile(r"[（(]([^（）()]+)[）)]")


def expand_optional_word(word: str) -> set[str]:
    """Expand optional parenthesized parts into all valid surface forms.

    Examples:
        '没（有）' -> {'没（有）', '没', '没有'}
        '有（一）点儿' -> {'有（一）点儿', '有点儿', '有一点儿'}
        '有时（候）' -> {'有时（候）', '有时', '有时候'}
    """
    raw = (word or "").strip()
    if not raw:
        return set()
    matches = list(OPTIONAL_GROUP_RE.finditer(raw))
    if not matches:
        return {raw}
    variants = {raw}
    current = {""}
    last = 0
    for m in matches:
        prefix = raw[last : m.start()]
        opt = m.group(1)
        next_set: set[str] = set()
        for base in current:
            next_set.add(base + prefix)
            next_set.add(base + prefix + opt)
        current = next_set
        last = m.end()
    suffix = raw[last:]
    for base in current:
        val = (base + suffix).strip()
        if val:
            variants.add(val)
    return variants

PROMPT_TEMPLATE = """You are an expert Mainland Mandarin Chinese lexicographer and New HSK (新汉语水平考试, 3.0 standard) curriculum writer. Your task is to write natural, varied, pedagogically useful Chinese example sentences for EACH target word entry listed below while obeying a STRICT vocabulary, reading, and level ceiling.

## Configuration
- Target ceiling: New {hsk_level} (3.0 standard — ONLY words from New {hsk_level} or lower are allowed)
- Register: {register}
- Target length per sentence: {length_range} (excluding punctuation)
- Target word entries (READ CAREFULLY — lock each entry's reading and meaning to its exact specification):
{target_words_block}
- Allowed vocabulary whitelist (treat as the authoritative closed lexicon):
{allowed_vocabulary}

## 1. Strict Vocabulary Lock (Highest Priority Constraint)
- Every single word in every sentence MUST belong to the New {hsk_level} (3.0) vocabulary list or lower — and EVERY word (other than the entry's own target word and the narrow exceptions below) MUST come strictly from the whitelist above.
- Do NOT confuse old HSK 2.0 levels with New HSK 3.0 levels. When in doubt about whether a word is within New {hsk_level}, replace it with a simpler, unmistakably lower-level word.
- Permitted narrow exceptions (ONLY these):
  1. Standard Chinese numerals, dates, clock times, and basic currency amounts written in Chinese characters (e.g., 三, 十二, 七点半, 两百块 — never Arabic digits).
  2. Common simple personal names/titles composed of basic characters (e.g., 小明, 小红, 小王, 李老师, 张先生) when needed for natural dialogue/context.
  3. Standard Chinese punctuation (，。？！、：“”《》).
- No out-of-level compounds, idioms (成语), slang, loanwords, or English letters unless they explicitly appear in the target words or allowed whitelist.
- Grammar patterns must also stay strictly within New {hsk_level} or lower.

## 2. Homograph / Polyphone & Level-Specific Reading Lock (CRITICAL)
- Many Chinese characters have DIFFERENT pronunciations (多音字), parts of speech, or meanings across different HSK levels (e.g., 还 hái "still/also" vs. 还 huán "to return"; 长 cháng "long" vs. 长 zhǎng "to grow"; 得 de particle vs. dé "obtain" vs. děi "must"; 只 zhǐ "only" vs. zhī classifier).
- For EACH entry, its target word MUST be used ONLY with that entry's locked reading (`pinyin`) and its meaning(s)/POS at New {hsk_level}.
- NEVER use an alternate reading, pronunciation, or meaning that belongs to a different/higher HSK level, even if the characters are identical.
- In every sentence's `pinyin` field, confirm the target word is written with its locked reading (with appropriate tone sandhi only if standard).

## 3. Same-Level Meaning & Translation Diversity (CRITICAL)
- If an entry has **multiple meanings, nuances, or parts of speech within New {hsk_level}** (as listed in its `Same-level meaning(s)` or naturally taught at this same level):
  - **Distribute that entry's requested sentences roughly evenly across those different same-level meanings and parts of speech** — do NOT write all sentences using only one meaning or one English translation.
  - Ensure the English translations genuinely reflect each distinct same-level usage (do not repeat the same template translation with only a noun swapped).
- Each sentence must feature its entry's target word as a genuine lexical unit in its intended reading and meaning (never accidentally buried as a substring inside a different compound word).
- If a target word is a separable verb (离合词, e.g., 见面, 帮忙, 洗澡), include both standard intact forms and natural level-appropriate separated forms across its set.

## 4. Naturalness & Structural Diversity Rules
- Every sentence must sound like authentic, idiomatic Mainland Mandarin that a native speaker would genuinely say or write in real life. Avoid stiff "textbookese", English translationese (翻译腔), and semantically odd combinations forced just to fit the vocabulary cap.
- Use accurate measure words (量词), natural collocations, and appropriate aspect/modal particles (了, 过, 着, 吧, 呢, 吗) within {hsk_level}.
- Maximize diversity across all sentences for each entry:
  - Spread across varied everyday situations/topics (home, family, work/school, shopping, dining, travel, health, weather, hobbies, making plans, feelings).
  - Mix sentence types evenly: affirmative statements, negations, yes/no and wh-questions, requests/suggestions, and multi-clause/comparison sentences.
  - Vary subjects, tenses/aspects, and sentence openings (do NOT repeatedly start with "我…").
- Each sentence must be self-contained and clearly illustrate how its target word functions in context.
- If an entry lists `Avoid already-accepted sentences`, do NOT repeat or closely paraphrase them and prioritize under-represented same-level senses.

## 5. Pinyin & Translation Accuracy
- `pinyin`: Provide accurate Hanyu Pinyin with tone marks, properly grouped by word, with sentence-initial capitalization and punctuation matching the Chinese sentence. Check all other polyphones (多音字) in the sentence too.
- `english`: Provide a clear, natural, idiomatic English translation that accurately reflects the exact same-level sense used in that sentence.
- `targetSense`: A concise 1–4 word English label specifying WHICH same-level meaning/translation of that entry's target word is illustrated in this sentence (e.g., `"still"`, `"also; in addition"`, `"to order food"`, `"o'clock"`).

## 6. Mandatory Silent Verification (Perform Before Outputting)
For EVERY sentence you draft:
1. **Word-by-word lexicon audit**: Segment the sentence into individual Chinese words and verify that EVERY word is either (a) the entry's target word, (b) in the allowed New {hsk_level} lexicon/whitelist, or (c) one of the narrow numeral/name exceptions.
2. **Reading & level-sense audit**: Confirm the target word uses its EXACT locked reading and a meaning that belongs to New {hsk_level} — NOT a reading/meaning from a different/higher level.
3. **Same-level sense diversity audit**: Confirm each entry's sentences cover ALL applicable same-level meanings/POS with varied English translations, with no duplicate or near-duplicate sentences.
4. **Naturalness & length audit**: Read aloud mentally — would a native speaker actually say this? Check that the character count fits `{length_range}`.

## 7. Output Format
Return ONLY valid JSON (no markdown code fences, no commentary outside the JSON) matching this exact schema:
{{
  "hskLevel": "{hsk_level}",
  "results": [
    {{
      "entryId": "1",
      "targetWord": "目标词",
      "targetPinyin": "mùbiāocí",
      "sentences": [
        {{
          "hanzi": "Complete Chinese sentence.",
          "pinyin": "Tone-marked pinyin matching the sentence.",
          "english": "Natural English translation.",
          "targetSense": "Specific same-level sense/translation used here",
          "sentenceType": "statement | question | negation | suggestion | complex",
          "segmentedWords": ["词一", "词二", "目标词", "词三"]
        }}
      ]
    }}
  ]
}}

JSON Constraints:
- `results` must contain exactly {entry_count} object(s), matching every `entryId` in the exact same order.
- Each entry's `sentences` array must contain the exact number of unique sentences requested for that entry.
- `segmentedWords` must list every lexical word used in `hanzi` (excluding punctuation) in order, so each sentence can be programmatically verified against the strict New {hsk_level} vocabulary list."""


class RateLimiter:
    """Thread-safe rolling-window rate limiter (requests per 60 seconds)."""

    def __init__(self, max_per_minute: int) -> None:
        self.max_per_minute = max(0, int(max_per_minute))
        self.window_seconds = 60.0
        self._lock = threading.Lock()
        self._timestamps: deque[float] = deque()

    def acquire(self) -> None:
        if self.max_per_minute <= 0:
            return
        while True:
            wait = 0.0
            with self._lock:
                now = time.monotonic()
                while self._timestamps and (now - self._timestamps[0]) >= self.window_seconds:
                    self._timestamps.popleft()
                if len(self._timestamps) < self.max_per_minute:
                    self._timestamps.append(now)
                    return
                wait = self.window_seconds - (now - self._timestamps[0]) + 0.05
            if wait > 0:
                time.sleep(wait)


def parse_level(raw: str) -> int:
    """Normalize level strings like 'hsk-2', 'HSK 2', '2', 'hsk-7_9' -> 1..7."""
    s = (raw or "").strip().lower()
    if "7" in s and "9" in s:
        return 7
    m = re.search(r"([1-9])", s)
    if not m:
        raise ValueError(f"Could not parse HSK level from {raw!r}")
    return min(int(m.group(1)), 7)


def format_level(level_num: int) -> str:
    return "HSK 7–9" if level_num >= 7 else f"HSK {level_num}"


def clean_word(word: str) -> str:
    return (word or "").strip()


def safe_filename_part(value: str) -> str:
    name = INVALID_FILENAME_RE.sub("_", (value or "").strip()).strip(" ._")
    return name


def word_csv_path(
    output_dir: Path,
    entry: dict[str, Any],
    group_by_level: bool,
    used_paths: set[Path] | None = None,
) -> Path:
    base = output_dir / f"hsk-{entry['level']}" if group_by_level else output_dir
    word_part = safe_filename_part(entry["word"]) or "word"
    pinyin_part = safe_filename_part(entry.get("pinyin", ""))

    parts = [word_part]
    if pinyin_part:
        parts.append(pinyin_part)
    if not group_by_level:
        parts.append(f"hsk-{entry['level']}")

    stem = "_".join(parts)
    candidate = base / f"{stem}.csv"
    if used_paths is not None:
        counter = 2
        while candidate in used_paths:
            candidate = base / f"{stem}_{counter}.csv"
            counter += 1
        used_paths.add(candidate)
    return candidate


def load_words_csv(
    csv_path: Path,
    word_col: str,
    level_col: str,
    pinyin_col: str = "",
    pos_col: str = "",
    meaning_col: str = "",
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    with csv_path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames:
            raise ValueError(f"CSV file {csv_path} has no header row.")
        missing = [c for c in (word_col, level_col) if c not in reader.fieldnames]
        if missing:
            raise ValueError(
                f"Missing required column(s) {missing} in {csv_path}. "
                f"Available columns: {reader.fieldnames}"
            )
        for row in reader:
            word = clean_word(row.get(word_col, ""))
            raw_level = (row.get(level_col, "") or "").strip()
            if not word or not raw_level:
                continue
            level_num = parse_level(raw_level)
            entries.append(
                {
                    "word": word,
                    "level": level_num,
                    "levelLabel": format_level(level_num),
                    "pinyin": (row.get(pinyin_col, "") or "").strip() if pinyin_col else "",
                    "pos": (row.get(pos_col, "") or "").strip() if pos_col else "",
                    "meaning": (row.get(meaning_col, "") or "").strip() if meaning_col else "",
                }
            )
    return entries


def build_cumulative_whitelists(entries: list[dict[str, Any]]) -> dict[int, set[str]]:
    by_level: dict[int, set[str]] = defaultdict(set)
    for item in entries:
        by_level[item["level"]].update(expand_optional_word(item["word"]))
    cumulative: dict[int, set[str]] = {}
    running: set[str] = set()
    for lvl in range(1, 8):
        running = running | by_level.get(lvl, set())
        cumulative[lvl] = set(running)
    return cumulative


def build_batch_prompt(
    batch_items: list[dict[str, Any]],
    level_num: int,
    allowed_words: set[str],
    register: str,
    length_range: str,
    max_whitelist: int | None = None,
) -> str:
    """Build a prompt for one or more target word entries sharing the same HSK level."""
    wl = sorted(allowed_words)
    if max_whitelist and len(wl) > max_whitelist:
        wl_str = (
            ", ".join(wl[:max_whitelist])
            + f", ... (plus all other standard New {format_level(level_num)} and lower words)"
        )
    else:
        wl_str = ", ".join(wl)

    blocks: list[str] = []
    for item in batch_items:
        entry = item["entry"]
        needed = item["needed"]
        entry_id = item["entryId"]
        pinyin = entry["pinyin"] or f"(use standard New {format_level(level_num)} reading)"
        pos = entry["pos"] or f"(any POS valid for this word at New {format_level(level_num)})"
        meaning = entry["meaning"] or f"(all common meanings of this reading at New {format_level(level_num)})"
        lines = [
            f"  entryId: {entry_id}",
            f"    - Hanzi: {entry['word']}",
            f"    - Locked reading (pinyin): {pinyin}",
            f"    - Part of speech: {pos}",
            f"    - Same-level meaning(s): {meaning}",
            f"    - Sentences needed: {needed}",
        ]
        existing = item.get("existing") or []
        if existing:
            lines.append("    - Avoid already-accepted sentences:")
            for s in existing:
                sense = (s.get("targetSense") or "").strip()
                lines.append(f"      * {s['hanzi']}" + (f" [sense: {sense}]" if sense else ""))
        blocks.append("\n".join(lines))

    return PROMPT_TEMPLATE.format(
        hsk_level=format_level(level_num),
        register=register,
        length_range=length_range,
        target_words_block="\n".join(blocks),
        entry_count=len(batch_items),
        allowed_vocabulary=wl_str or f"Use official New {format_level(level_num)} and lower lexicon.",
    )


def call_chat_completion(
    prompt: str,
    *,
    api_key: str,
    base_url: str,
    model: str,
    temperature: float,
    max_tokens: int,
    timeout: int,
    max_http_retries: int = 3,
    rate_limiter: RateLimiter | None = None,
    log: Any = print,
) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "messages": [
            {
                "role": "system",
                "content": "You are a precise Mandarin curriculum writer. Return ONLY valid JSON.",
            },
            {"role": "user", "content": prompt},
        ],
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }

    last_err: Exception | None = None
    for attempt in range(1, max_http_retries + 1):
        if rate_limiter is not None:
            rate_limiter.acquire()
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                body = json.loads(resp.read().decode("utf-8"))
                return body["choices"][0]["message"]["content"]
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="replace")
            last_err = RuntimeError(f"HTTP {e.code}: {err_body[:400]}")
            if e.code in (429, 500, 502, 503, 504) and attempt < max_http_retries:
                wait = 2 ** attempt
                log(f"  [retryable HTTP {e.code}] waiting {wait}s...", file=sys.stderr)
                time.sleep(wait)
                continue
            raise last_err
        except Exception as e:
            last_err = e
            if attempt < max_http_retries:
                wait = 2 ** attempt
                log(f"  [network error: {e}] waiting {wait}s...", file=sys.stderr)
                time.sleep(wait)
                continue
            raise
    raise last_err or RuntimeError("LLM request failed.")


def extract_json(raw_text: str) -> dict[str, Any]:
    text = (raw_text or "").strip()
    fenced = re.match(r"^```(?:json)?\s*([\s\S]*?)\s*```$", text, flags=re.IGNORECASE)
    if fenced:
        text = fenced.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        raise ValueError("No JSON object found in LLM response.")
    return json.loads(text[start : end + 1])


def is_allowed_token(token: str, target_word: str, allowed_words: set[str]) -> bool:
    t = PUNCT_RE.sub("", token or "")
    if not t:
        return True
    if t in expand_optional_word(target_word) or t in allowed_words or t in COMMON_NAMES:
        return True
    if all(ch in NUMERAL_TIME_CHARS for ch in t):
        return True
    return False


def validate_sentence(
    s: Any,
    target_word: str,
    allowed_words: set[str],
    strict: bool,
) -> tuple[bool, list[str], dict[str, Any] | None]:
    if not isinstance(s, dict):
        return False, ["not a JSON object"], None
    hanzi = (s.get("hanzi") or "").strip()
    pinyin = (s.get("pinyin") or "").strip()
    english = (s.get("english") or "").strip()
    seg = s.get("segmentedWords")
    if not hanzi or not pinyin or not english:
        return False, ["missing hanzi/pinyin/english"], None

    issues: list[str] = []
    if strict and isinstance(seg, list):
        oov = [
            str(tok)
            for tok in seg
            if not is_allowed_token(str(tok), target_word, allowed_words)
        ]
        if oov:
            issues.append(f"out-of-level tokens: {', '.join(oov)}")

    cleaned = {
        "hanzi": hanzi,
        "pinyin": pinyin,
        "english": english,
        "targetSense": (s.get("targetSense") or "").strip(),
        "sentenceType": (s.get("sentenceType") or "").strip(),
        "segmentedWords": [str(w) for w in seg] if isinstance(seg, list) else [],
        "validationIssues": "; ".join(issues),
    }
    return len(issues) == 0, issues, cleaned


def write_word_csv_atomic(csv_path: Path, entry: dict[str, Any], sentences: list[dict[str, Any]]) -> None:
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = csv_path.with_suffix(".csv.tmp")
    with tmp_path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(
            [
                "target_word",
                "target_pinyin",
                "hsk_level",
                "sentence_index",
                "hanzi",
                "pinyin",
                "english",
                "target_sense",
                "sentence_type",
                "segmented_words",
                "validation_issues",
            ]
        )
        for idx, s in enumerate(sentences, start=1):
            writer.writerow(
                [
                    entry["word"],
                    entry.get("pinyin", ""),
                    entry["levelLabel"],
                    idx,
                    s.get("hanzi", ""),
                    s.get("pinyin", ""),
                    s.get("english", ""),
                    s.get("targetSense", ""),
                    s.get("sentenceType", ""),
                    " ".join(s.get("segmentedWords") or []),
                    s.get("validationIssues", ""),
                ]
            )
    os.replace(tmp_path, csv_path)


def generate_for_batch(
    batch: list[tuple[dict[str, Any], Path]],
    level_num: int,
    allowed_words: set[str],
    args: argparse.Namespace,
    rate_limiter: RateLimiter,
    log: Any = print,
    prefix: str = "",
) -> list[tuple[dict[str, Any], Path, list[dict[str, Any]]]]:
    strict = not args.no_strict_validate
    states: dict[str, dict[str, Any]] = {}
    for pos, (entry, out_path) in enumerate(batch, start=1):
        eid = str(pos)
        states[eid] = {
            "entryId": eid,
            "entry": entry,
            "out_path": out_path,
            "valid": [],
            "fallback": [],
            "seen_hanzi": set(),
        }

    for attempt in range(1, args.max_retries + 2):
        active_items = []
        for st in states.values():
            needed = args.sentences_per_word - len(st["valid"])
            if needed > 0:
                active_items.append(
                    {
                        "entryId": st["entryId"],
                        "entry": st["entry"],
                        "needed": needed,
                        "existing": st["valid"],
                    }
                )
        if not active_items:
            break

        total_needed = sum(item["needed"] for item in active_items)
        prompt = build_batch_prompt(
            batch_items=active_items,
            level_num=level_num,
            allowed_words=allowed_words,
            register=args.register,
            length_range=args.length_range,
            max_whitelist=args.max_whitelist,
        )
        log(f"{prefix}  -> attempt {attempt}: requesting {len(active_items)} word(s) ({total_needed} sentence(s))...")
        try:
            raw = call_chat_completion(
                prompt,
                api_key=args.api_key,
                base_url=args.base_url,
                model=args.model,
                temperature=args.temperature,
                max_tokens=args.max_tokens,
                timeout=args.timeout,
                rate_limiter=rate_limiter,
                log=log,
            )
            parsed = extract_json(raw)
        except Exception as exc:
            log(f"{prefix}     Error: {exc}", file=sys.stderr)
            continue

        raw_results = parsed.get("results") if isinstance(parsed, dict) else None
        if not isinstance(raw_results, list):
            log(f"{prefix}     Error: response JSON missing 'results' array.", file=sys.stderr)
            continue

        by_id: dict[str, dict[str, Any]] = {}
        by_word_pinyin: dict[tuple[str, str], dict[str, Any]] = {}
        for r in raw_results:
            if not isinstance(r, dict):
                continue
            rid = str(r.get("entryId", "")).strip()
            if rid:
                by_id[rid] = r
            tw = clean_word(str(r.get("targetWord", "")))
            tp = str(r.get("targetPinyin", "")).strip()
            if tw:
                by_word_pinyin[(tw, tp)] = r

        for item in active_items:
            st = states[item["entryId"]]
            entry = st["entry"]
            res_obj = by_id.get(st["entryId"]) or by_word_pinyin.get((entry["word"], entry.get("pinyin", "")))
            raw_sentences = res_obj.get("sentences") if isinstance(res_obj, dict) else None
            if not isinstance(raw_sentences, list):
                log(f"{prefix}     [{entry['word']}] missing 'sentences' array in batch response.")
                continue

            added_valid = 0
            flagged_count = 0
            for s in raw_sentences:
                ok, _issues, cleaned = validate_sentence(s, entry["word"], allowed_words, strict=strict)
                if cleaned is None or cleaned["hanzi"] in st["seen_hanzi"]:
                    continue
                if ok:
                    st["valid"].append(cleaned)
                    st["seen_hanzi"].add(cleaned["hanzi"])
                    added_valid += 1
                    if len(st["valid"]) >= args.sentences_per_word:
                        break
                else:
                    flagged_count += 1
                    st["fallback"].append(cleaned)

            log(
                f"{prefix}     [{entry['word']}] accepted={added_valid}, "
                f"flagged={flagged_count}, total_valid={len(st['valid'])}/{args.sentences_per_word}"
            )

        if args.sleep > 0 and any(len(st["valid"]) < args.sentences_per_word for st in states.values()):
            time.sleep(args.sleep)

    outputs: list[tuple[dict[str, Any], Path, list[dict[str, Any]]]] = []
    for st in states.values():
        result = list(st["valid"])
        if len(result) < args.sentences_per_word and not args.drop_invalid:
            for item in st["fallback"]:
                if item["hanzi"] in st["seen_hanzi"]:
                    continue
                result.append(item)
                st["seen_hanzi"].add(item["hanzi"])
                if len(result) >= args.sentences_per_word:
                    break
        outputs.append((st["entry"], st["out_path"], result))
    return outputs


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Generate 15 strict New HSK (3.0) sentences per (word, reading, level) into individual CSV files."
    )
    p.add_argument("--input", required=True, type=Path, help="Input CSV containing HSK words.")
    p.add_argument("--output-dir", default=Path("output_sentences"), type=Path, help="Directory for per-word CSV files.")
    p.add_argument("--group-by-level", action="store_true", help="Organize CSVs into hsk-1/, hsk-2/, ... subfolders.")
    p.add_argument("--whitelist-csv", type=Path, default=None, help="Optional separate CSV for allowed vocabulary.")

    # CSV column mapping
    p.add_argument("--word-col", default="word", help="Column name for the Chinese word (default: word).")
    p.add_argument("--level-col", default="examLevelId", help="Column name for the HSK level (default: level).")
    p.add_argument("--pinyin-col", default="pinyin", help="Column name for pinyin (recommended for homographs).")
    p.add_argument("--pos-col", default="cixing", help="Optional column name for part of speech (default: pos).")
    p.add_argument("--meaning-col", default="wordExplainEn", help="Optional column name for English meaning (default: meaning).")

    # Generation options
    p.add_argument("--levels", default="", help="Comma-separated HSK levels to generate (e.g. '1,2'). Default: all.")
    p.add_argument("--sentences-per-word", type=int, default=15, help="Sentences per target word entry (default: 15).")
    p.add_argument("--register", default="mixed", choices=["spoken", "written", "mixed"], help="Mandarin register.")
    p.add_argument("--length-range", default="8–18 characters", help="Target character count per sentence.")
    p.add_argument("--max-whitelist", type=int, default=None, help="Optional cap on whitelist words included in prompt.")
    p.add_argument("--max-retries", type=int, default=2, help="Extra retry rounds for missing/out-of-level sentences (default: 2).")
    p.add_argument("--no-strict-validate", action="store_true", help="Disable strict OOV token validation.")
    p.add_argument("--drop-invalid", action="store_true", help="Do not save sentences that still fail OOV validation after retries.")
    p.add_argument("--overwrite", action="store_true", help="Regenerate even if the entry's CSV file already exists.")
    p.add_argument("--batch-size", type=int, default=3, help="Target words per LLM prompt (default: 3).")
    p.add_argument("--concurrency", type=int, default=5, help="Number of parallel LLM requests (default: 5).")
    p.add_argument("--rpm", type=int, default=13, help="Max LLM requests per minute across all workers (default: 13; 0 disables).")
    p.add_argument("--sleep", type=float, default=0.5, help="Seconds to pause between retry rounds per worker.")
    p.add_argument("--limit", type=int, default=None, help="Process at most N missing entries (useful for testing).")

    # Gemini / OpenAI-compatible API options
    p.add_argument(
        "--base-url",
        default=os.environ.get(
            "GEMINI_BASE_URL",
            os.environ.get("LLM_BASE_URL", "https://generativelanguage.googleapis.com/v1beta/openai"),
        ),
        help="Gemini OpenAI-compatible base URL (default: https://generativelanguage.googleapis.com/v1beta/openai).",
    )
    p.add_argument(
        "--api-key",
        default=(
            os.environ.get("GEMINI_API_KEY")
            or os.environ.get("LLM_API_KEY")
            or os.environ.get("OPENAI_API_KEY", "")
        ),
        help="API key (or set GEMINI_API_KEY / LLM_API_KEY / OPENAI_API_KEY).",
    )
    p.add_argument(
        "--model",
        default=os.environ.get("GEMINI_MODEL", os.environ.get("LLM_MODEL", "gemini-2.5-flash")),
        help="Model name (default: gemini-2.5-flash).",
    )
    p.add_argument("--temperature", type=float, default=0.5, help="Sampling temperature (default: 0.5).")
    p.add_argument("--max-tokens", type=int, default=16384, help="Max output tokens per request (default: 16384).")
    p.add_argument("--timeout", type=int, default=180, help="HTTP timeout in seconds (default: 180).")
    p.add_argument("--dry-run", action="store_true", help="Print the first missing entry's prompt and exit.")
    return p.parse_args()


def main() -> int:
    args = parse_args()

    target_entries = load_words_csv(
        args.input,
        word_col=args.word_col,
        level_col=args.level_col,
        pinyin_col=args.pinyin_col,
        pos_col=args.pos_col,
        meaning_col=args.meaning_col,
    )
    whitelist_entries = (
        load_words_csv(args.whitelist_csv, word_col=args.word_col, level_col=args.level_col)
        if args.whitelist_csv
        else target_entries
    )
    cumulative_whitelists = build_cumulative_whitelists(whitelist_entries)

    if args.levels:
        wanted_levels = {parse_level(x) for x in args.levels.split(",") if x.strip()}
        target_entries = [e for e in target_entries if e["level"] in wanted_levels]

    used_paths: set[Path] = set()
    pending: list[tuple[dict[str, Any], Path]] = []
    skipped = 0
    for entry in target_entries:
        out_path = word_csv_path(args.output_dir, entry, args.group_by_level, used_paths=used_paths)
        if not args.overwrite and out_path.exists() and out_path.stat().st_size > 0:
            skipped += 1
            continue
        pending.append((entry, out_path))

    if args.limit is not None:
        pending = pending[: args.limit]

    print(f"Found {len(target_entries)} target entry/entries: {skipped} already exist (skipped), {len(pending)} to generate.")
    if not pending:
        return 0

    # Group pending entries by HSK level so every batch shares one strict vocabulary ceiling.
    by_level: dict[int, list[tuple[dict[str, Any], Path]]] = defaultdict(list)
    for pair in pending:
        by_level[pair[0]["level"]].append(pair)

    batch_size = max(1, args.batch_size)
    batches: list[tuple[int, list[tuple[dict[str, Any], Path]]]] = []
    for level_num in sorted(by_level):
        lvl_items = by_level[level_num]
        for i in range(0, len(lvl_items), batch_size):
            batches.append((level_num, lvl_items[i : i + batch_size]))

    if args.dry_run:
        first_level, first_batch = batches[0]
        print("Would write to:")
        for entry, out_path in first_batch:
            print(f"  - {entry['word']} [{entry['pinyin'] or 'no-pinyin'}] -> {out_path}")
        print()
        active_items = [
            {
                "entryId": str(pos),
                "entry": entry,
                "needed": args.sentences_per_word,
                "existing": [],
            }
            for pos, (entry, _out_path) in enumerate(first_batch, start=1)
        ]
        print(
            build_batch_prompt(
                batch_items=active_items,
                level_num=first_level,
                allowed_words=cumulative_whitelists.get(first_level, set()),
                register=args.register,
                length_range=args.length_range,
                max_whitelist=args.max_whitelist,
            )
        )
        return 0

    if not args.api_key:
        print("Error: missing API key. Pass --api-key or set GEMINI_API_KEY / LLM_API_KEY / OPENAI_API_KEY.", file=sys.stderr)
        return 1

    args.output_dir.mkdir(parents=True, exist_ok=True)
    workers = max(1, args.concurrency)
    rate_limiter = RateLimiter(args.rpm)
    print_lock = threading.Lock()

    def thread_log(*msg_args: Any, **kwargs: Any) -> None:
        with print_lock:
            print(*msg_args, **kwargs, flush=True)

    def process_batch(b_idx: int, level_num: int, batch: list[tuple[dict[str, Any], Path]]) -> int:
        allowed = cumulative_whitelists.get(level_num, set())
        labels = ", ".join(e["word"] for e, _ in batch)
        prefix = f"[batch {b_idx}/{len(batches)} {format_level(level_num)}: {labels}] "
        thread_log(f"{prefix}START ({len(batch)} word(s), whitelist={len(allowed)})")
        results = generate_for_batch(
            batch=batch,
            level_num=level_num,
            allowed_words=allowed,
            args=args,
            rate_limiter=rate_limiter,
            log=thread_log,
            prefix=prefix,
        )
        batch_saved = 0
        for entry, out_path, sentences in results:
            if not sentences:
                thread_log(f"{prefix}[SKIPPED] No sentences for {entry['word']}; CSV not written.", file=sys.stderr)
                continue
            write_word_csv_atomic(out_path, entry, sentences)
            batch_saved += 1
            flagged = sum(1 for s in sentences if s.get("validationIssues"))
            senses = len({s.get("targetSense", "") for s in sentences if s.get("targetSense")})
            thread_log(
                f"{prefix}[SAVED] {entry['word']} -> {out_path} "
                f"({len(sentences)} sentence(s), {senses} sense(s), {flagged} flagged)"
            )
        return batch_saved

    print(
        f"Starting generation: {len(batches)} batch(es) (batch_size={batch_size}), "
        f"{workers} parallel worker(s), rate_limit={args.rpm} req/min..."
    )
    saved = 0
    executor = ThreadPoolExecutor(max_workers=workers)
    try:
        futures = [
            executor.submit(process_batch, b_idx, level_num, batch)
            for b_idx, (level_num, batch) in enumerate(batches, start=1)
        ]
        for fut in as_completed(futures):
            try:
                saved += fut.result()
            except Exception as exc:
                thread_log(f"[ERROR] Batch worker failed: {exc}", file=sys.stderr)
    except KeyboardInterrupt:
        thread_log("\nInterrupted by user; cancelling pending requests...", file=sys.stderr)
        executor.shutdown(wait=False, cancel_futures=True)
        return 130
    else:
        executor.shutdown(wait=True)

    print(f"\nDone. Generated {saved}/{len(pending)} missing CSV file(s) in {args.output_dir}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
