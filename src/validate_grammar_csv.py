#!/usr/bin/env python3
"""Validate output_grammar/grammar-<N>-examples.csv against source grammar CSV and cumulative New HSK vocab."""

from __future__ import annotations

import argparse
import csv
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from generate_hsk_sentences import (  # noqa: E402
    COMMON_NAMES,
    NUMERAL_TIME_CHARS,
    PUNCT_RE,
    expand_optional_word,
)

EXPECTED_COLUMNS = [
    "exam_level_id",
    "grammar_code",
    "grammar_type",
    "category_type",
    "grammar_detail",
    "pattern",
    "pattern_english",
    "sub_pattern",
    "examples_hanzi",
    "examples_pinyin",
    "examples_english",
    "sentence_types",
    "grammar_notes",
    "segmented_words",
    "validation_issues",
]

ALIGNED_COLUMNS = [
    "sub_pattern",
    "examples_hanzi",
    "examples_pinyin",
    "examples_english",
    "sentence_types",
    "grammar_notes",
    "segmented_words",
]

VALID_SENTENCE_TYPES = {
    "statement",
    "negation",
    "question",
    "suggestion",
    "exclamation",
    "complex",
}

REDUPLICATION_REGEXES = {
    "AA": re.compile(r"([\u4e00-\u9fff])\1"),
    "A一A": re.compile(r"([\u4e00-\u9fff])一\1"),
    "A了A": re.compile(r"([\u4e00-\u9fff])了\1"),
    "ABAB": re.compile(r"([\u4e00-\u9fff]{2})\1"),
    "AABB": re.compile(r"([\u4e00-\u9fff])\1([\u4e00-\u9fff])\2"),
}


def normalize_newlines(text: str) -> str:
    return (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def split_lines(text: str) -> list[str]:
    norm = normalize_newlines(text)
    if not norm:
        return []
    return [line.strip() for line in norm.split("\n")]


def extract_sub_items(grammar_type: str, content: str) -> list[str]:
    if grammar_type not in ("语素", "词类"):
        return []
    cleaned = re.sub(
        r"^(专用名量词|借用名量词|常用名量词|动量词|复合名量词|兼类量词|名量词|时量词|动宾式离合词|动补式离合词)：",
        "",
        content.strip(),
    )
    if "、" not in cleaned:
        return [cleaned] if cleaned else []
    return [p.strip() for p in cleaned.split("、") if p.strip()]


def sub_item_match_variants(item: str) -> set[str]:
    norm = re.sub(r"\d+$", "", item.strip()).replace("—", "").strip()
    variants: set[str] = set()
    for alt in norm.split("/"):
        alt = alt.strip()
        if alt:
            variants |= expand_optional_word(alt)
    return {v for v in variants if v and "（" not in v and "(" not in v}


def matches_sub_pattern(sub: str, hanzi: str, grammar_detail: str) -> bool:
    # Handle abstract reduplication pattern codes (AA, A一A, A了A, ABAB, AABB).
    rx = REDUPLICATION_REGEXES.get(sub)
    if rx is not None:
        return bool(rx.search(hanzi))

    variants = sub_item_match_variants(sub)
    if not variants:
        return True
    if any(v in hanzi for v in variants):
        return True
    # Allow separated forms of 2-character separable verbs (离合词), e.g. 上汉语课 for 上课, 下了班 for 下班.
    if grammar_detail == "离合词":
        for v in variants:
            if len(v) == 2:
                first = hanzi.find(v[0])
                if first != -1 and hanzi.find(v[1], first + 1) != -1:
                    return True
    return False


def load_cumulative_whitelist(vocab_path: Path, max_level: int) -> set[str]:
    allowed_levels = {f"hsk-{i}" for i in range(1, max_level + 1)}
    allowed: set[str] = set()
    with vocab_path.open(encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            if (row.get("examLevelId") or "").strip().lower() not in allowed_levels:
                continue
            allowed |= expand_optional_word(row.get("word") or "")
    return allowed


def is_reduplicated_of_whitelist(token: str, whitelist: set[str]) -> bool:
    # AA (e.g. 看看, 高高)
    if len(token) == 2 and token[0] == token[1] and token[0] in whitelist:
        return True
    # A一A / A了A (e.g. 说一说, 笑了笑)
    if len(token) == 3 and token[0] == token[2] and token[1] in ("一", "了") and token[0] in whitelist:
        return True
    # ABAB (e.g. 休息休息)
    if len(token) == 4 and token[:2] == token[2:] and token[:2] in whitelist:
        return True
    # AABB (e.g. 高高兴兴, 快快乐乐)
    if (
        len(token) == 4
        and token[0] == token[1]
        and token[2] == token[3]
        and (token[0] + token[2]) in whitelist
    ):
        return True
    return False


def is_valid_token(
    token: str,
    whitelist: set[str],
    extra_tokens: set[str],
    allow_reduplication: bool = False,
) -> bool:
    if not token:
        return False
    if token in whitelist or token in extra_tokens or token in COMMON_NAMES:
        return True
    if all(ch in NUMERAL_TIME_CHARS for ch in token):
        return True
    if len(token) == 2 and token[0] in ("小", "老") and token[1] in "张王李刘陈杨黄赵周吴高明红华美丽":
        return True
    if allow_reduplication and is_reduplicated_of_whitelist(token, whitelist):
        return True
    return False


def strip_punct(text: str) -> str:
    return PUNCT_RE.sub("", text or "")


def has_cjk(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def validate_csv(
    source_path: Path,
    vocab_path: Path,
    input_path: Path,
    level: int = 1,
    expected_examples: int = 5,
) -> tuple[list[str], dict[str, int]]:
    errors: list[str] = []
    target_level_id = f"hsk-{level}"
    stats = {
        "level": level,
        "source_rows": 0,
        "output_rows": 0,
        "total_sentences": 0,
        "bundled_rows_checked": 0,
        "oob_tokens": 0,
        "duplicate_sentences": 0,
        "alignment_errors": 0,
        "sub_pattern_errors": 0,
    }

    with source_path.open(encoding="utf-8-sig", newline="") as handle:
        source_rows = [
            r
            for r in csv.DictReader(handle)
            if (r.get("examLevelId") or "").strip().lower() == target_level_id
        ]
    stats["source_rows"] = len(source_rows)

    whitelist = load_cumulative_whitelist(vocab_path, level)

    with input_path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames != EXPECTED_COLUMNS:
            errors.append(
                f"Header mismatch.\n  Expected: {EXPECTED_COLUMNS}\n  Found:    {reader.fieldnames}"
            )
            return errors, stats
        output_rows = list(reader)
    stats["output_rows"] = len(output_rows)

    if len(output_rows) != len(source_rows):
        errors.append(f"Row count mismatch: expected {len(source_rows)}, found {len(output_rows)}")

    expected_by_code: dict[str, dict[str, str]] = {}
    for idx, src in enumerate(source_rows, 1):
        code = f"{level}.{idx:02d}"
        expected_by_code[code] = {
            "exam_level_id": normalize_newlines(src.get("examLevelId", "")),
            "grammar_type": normalize_newlines(src.get("grammarType", "")),
            "category_type": normalize_newlines(src.get("categoryType", "")),
            "grammar_detail": normalize_newlines(src.get("grammarDetail", "")),
            "pattern": normalize_newlines(src.get("content", ""))
            or normalize_newlines(src.get("grammarDetail", "")),
        }

    seen_codes: set[str] = set()
    for row_num, row in enumerate(output_rows, 2):
        code = normalize_newlines(row.get("grammar_code", ""))
        if not code or code not in expected_by_code:
            errors.append(f"Row {row_num}: invalid grammar_code {code!r}")
            continue
        if code in seen_codes:
            errors.append(f"Row {row_num}: duplicate grammar_code {code}")
            continue
        seen_codes.add(code)

        exp = expected_by_code[code]
        for field, exp_val in exp.items():
            got_val = normalize_newlines(row.get(field, ""))
            if got_val != exp_val:
                errors.append(
                    f"[{code}] field '{field}' mismatch: expected {exp_val!r}, got {got_val!r}"
                )

        if not normalize_newlines(row.get("pattern_english", "")):
            errors.append(f"[{code}] empty pattern_english")

        if normalize_newlines(row.get("validation_issues", "")):
            errors.append(f"[{code}] non-empty validation_issues: {row['validation_issues']!r}")

        cols = {col: split_lines(row.get(col, "")) for col in ALIGNED_COLUMNS}
        lengths = {col: len(lines) for col, lines in cols.items()}
        if any(n != expected_examples for n in lengths.values()):
            stats["alignment_errors"] += 1
            errors.append(f"[{code}] expected {expected_examples} lines in all columns, got {lengths}")
            continue

        for col, lines in cols.items():
            for i, line in enumerate(lines, 1):
                if not line:
                    stats["alignment_errors"] += 1
                    errors.append(f"[{code} #{i}] empty line in '{col}'")

        # Target-specific extra lexical allowance (e.g. borrowed classifier 杯/包,
        # split morphemes of target separable verbs).
        extra_tokens: set[str] = set()
        sub_items = extract_sub_items(exp["grammar_type"], exp["pattern"])
        for item in sub_items:
            if item in REDUPLICATION_REGEXES:
                continue
            variants = sub_item_match_variants(item)
            extra_tokens |= variants
            if exp["grammar_detail"] == "离合词":
                for v in variants:
                    if len(v) == 2:
                        extra_tokens.update(v)

        allow_redup = level >= 2

        seen_hanzi: set[str] = set()
        for i, hanzi in enumerate(cols["examples_hanzi"], 1):
            stats["total_sentences"] += 1
            if hanzi in seen_hanzi:
                stats["duplicate_sentences"] += 1
                errors.append(f"[{code} #{i}] duplicate hanzi: {hanzi}")
            seen_hanzi.add(hanzi)

            if not has_cjk(hanzi):
                errors.append(f"[{code} #{i}] hanzi contains no CJK characters: {hanzi!r}")

            stype = cols["sentence_types"][i - 1]
            if stype not in VALID_SENTENCE_TYPES:
                errors.append(f"[{code} #{i}] invalid sentence_type: {stype!r}")

            seg_tokens = cols["segmented_words"][i - 1].split()
            rebuilt = "".join(seg_tokens)
            stripped_hanzi = strip_punct(hanzi)
            if rebuilt != stripped_hanzi:
                stats["alignment_errors"] += 1
                errors.append(
                    f"[{code} #{i}] segmentation mismatch: rebuilt={rebuilt!r} vs hanzi={stripped_hanzi!r}"
                )

            bad_tokens = [
                tok
                for tok in seg_tokens
                if not is_valid_token(tok, whitelist, extra_tokens, allow_reduplication=allow_redup)
            ]
            if bad_tokens:
                stats["oob_tokens"] += len(bad_tokens)
                errors.append(f"[{code} #{i}] out-of-HSK-{level} tokens: {bad_tokens} in '{hanzi}'")

        # Sub-pattern diversity & presence check for bundled 语素/词类 rows
        if len(sub_items) >= 2:
            stats["bundled_rows_checked"] += 1
            chosen = cols["sub_pattern"]
            invalid_subs = [s for s in chosen if s not in sub_items]
            if invalid_subs:
                stats["sub_pattern_errors"] += len(invalid_subs)
                errors.append(
                    f"[{code}] sub_pattern values not in source list {sub_items}: {invalid_subs}"
                )
            if len(sub_items) >= expected_examples:
                if len(set(chosen)) != expected_examples:
                    stats["sub_pattern_errors"] += 1
                    errors.append(
                        f"[{code}] expected {expected_examples} distinct sub_patterns, got {chosen}"
                    )
            else:
                missing = [s for s in sub_items if s not in chosen]
                if missing:
                    stats["sub_pattern_errors"] += len(missing)
                    errors.append(f"[{code}] missing sub_patterns {missing} in {chosen}")

            for i, (sub, hanzi) in enumerate(zip(chosen, cols["examples_hanzi"]), 1):
                if not matches_sub_pattern(sub, hanzi, exp["grammar_detail"]):
                    stats["sub_pattern_errors"] += 1
                    errors.append(f"[{code} #{i}] sub_pattern {sub!r} not found in '{hanzi}'")

    missing_codes = sorted(set(expected_by_code) - seen_codes)
    if missing_codes:
        errors.append(f"Missing grammar_code entries: {missing_codes}")

    return errors, stats


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--level", type=int, default=1, choices=range(1, 7))
    parser.add_argument("--source", type=Path, default=None)
    parser.add_argument("--vocab", type=Path, default=ROOT / "data/raw/vocabs.csv")
    parser.add_argument("--input", type=Path, default=None)
    parser.add_argument("--expected-examples", type=int, default=5)
    args = parser.parse_args()

    source_path = args.source or (ROOT / "data/raw/grammar.csv")
    input_path = args.input or (ROOT / f"output_grammar/grammar-{args.level}-examples.csv")

    errors, stats = validate_csv(
        source_path,
        args.vocab,
        input_path,
        level=args.level,
        expected_examples=args.expected_examples,
    )

    print(f"=== HSK {stats['level']} Grammar CSV Validation Summary ===")
    print(f"  Source patterns      : {stats['source_rows']}")
    print(f"  Output rows          : {stats['output_rows']}")
    print(f"  Total sentences      : {stats['total_sentences']}")
    print(f"  Bundled rows checked : {stats['bundled_rows_checked']}")
    print(f"  Out-of-level tokens  : {stats['oob_tokens']}")
    print(f"  Duplicate sentences  : {stats['duplicate_sentences']}")
    print(f"  Alignment errors     : {stats['alignment_errors']}")
    print(f"  Sub-pattern errors   : {stats['sub_pattern_errors']}")
    print(f"  Total errors         : {len(errors)}")

    if errors:
        print("\nErrors:")
        for err in errors:
            print(f"  - {err}")
        return 1
    print("\nPASS: All checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
