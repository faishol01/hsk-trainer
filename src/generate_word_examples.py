"""Sample 2 example sentences per word from `output_sentences/*.csv`.

Run from any directory (uses only Python stdlib):
    python src/generate_word_examples.py
    python src/generate_word_examples.py --count 2 --seed 42

Output:
    data/word-example-sentences.json
      {
        "version": 1,
        "per_word": 2,
        "seed": 42,
        "by_key": {
          "[\"word\",\"norm_pinyin\"]": [
            ["hanzi", "pinyin", "english", "sentence_type", "segmented_words"],
            ...
          ]
        }
      }
"""

from __future__ import annotations

import argparse
import csv
import json
import random
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def flashcard_key(word: str, pinyin: str) -> str:
    norm_pinyin = unicodedata.normalize("NFC", (pinyin or "").strip()).lower()
    return json.dumps([word.strip(), norm_pinyin], ensure_ascii=False, separators=(",", ":"))


def expand_word_variants(word: str) -> list[str]:
    """Expand optional parenthetical segments, e.g. `有时（候）` -> [`有时候`, `有时`]."""
    cleaned = re.sub(r"\d+$", "", (word or "").strip())
    if not cleaned:
        return []
    parts = re.split(r"([（(][^）)]+[）)])", cleaned)
    variants = [""]
    for part in parts:
        if not part:
            continue
        if (part.startswith("（") and part.endswith("）")) or (
            part.startswith("(") and part.endswith(")")
        ):
            inner = part[1:-1]
            variants = [v + inner for v in variants] + variants
        else:
            variants = [v + part for v in variants]
    unique = sorted({v for v in variants if v}, key=lambda s: (-len(s), s))
    return unique


def contains_target_word(hanzi: str, variants: list[str]) -> bool:
    return any(v in hanzi for v in variants)


def char_jaccard(a: str, b: str) -> float:
    sa = {ch for ch in a if "\u4e00" <= ch <= "\u9fff"}
    sb = {ch for ch in b if "\u4e00" <= ch <= "\u9fff"}
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / len(sa | sb)


def select_diverse_sentences(
    candidates: list[dict[str, str]],
    variants: list[str],
    count: int,
    rng: random.Random,
) -> list[list[str]]:
    """Pick up to `count` clean, non-duplicate, diverse sentences for one word."""
    # Deduplicate by exact hanzi; prefer clean rows over rows with validation_issues.
    by_hanzi: dict[str, dict[str, str]] = {}
    for row in candidates:
        hz = row["hanzi"]
        if not hz or not row["pinyin"] or not row["english"]:
            continue
        prev = by_hanzi.get(hz)
        if prev is None or (prev["validation_issues"] and not row["validation_issues"]):
            by_hanzi[hz] = row

    all_rows = list(by_hanzi.values())
    if not all_rows:
        return []

    tier_clean_match = [
        r for r in all_rows if not r["validation_issues"] and contains_target_word(r["hanzi"], variants)
    ]
    tier_any_match = [
        r for r in all_rows if r["validation_issues"] and contains_target_word(r["hanzi"], variants)
    ]
    tier_clean_other = [
        r for r in all_rows if not r["validation_issues"] and not contains_target_word(r["hanzi"], variants)
    ]
    tier_any_other = [
        r for r in all_rows if r["validation_issues"] and not contains_target_word(r["hanzi"], variants)
    ]

    ordered_pool: list[dict[str, str]] = []
    for tier in (tier_clean_match, tier_any_match, tier_clean_other, tier_any_other):
        tier_copy = tier[:]
        rng.shuffle(tier_copy)
        ordered_pool.extend(tier_copy)

    selected: list[dict[str, str]] = []
    if ordered_pool:
        selected.append(ordered_pool[0])

    while len(selected) < count and len(selected) < len(ordered_pool):
        remaining = [r for r in ordered_pool if r not in selected]
        used_types = {r["sentence_type"] for r in selected if r["sentence_type"]}
        # Stay within the best available tier (clean + target match if enough exist).
        first_has_match = contains_target_word(selected[0]["hanzi"], variants)
        best_remaining = [
            r for r in remaining
            if (not r["validation_issues"] and contains_target_word(r["hanzi"], variants))
        ] or [
            r for r in remaining
            if (contains_target_word(r["hanzi"], variants) if first_has_match else True)
        ] or remaining

        # Prefer different sentence_type and lower character overlap for variety.
        def diversity_score(row: dict[str, str]) -> tuple[int, float]:
            same_type = 1 if (row["sentence_type"] and row["sentence_type"] in used_types) else 0
            max_sim = max(char_jaccard(row["hanzi"], s["hanzi"]) for s in selected)
            return (same_type, max_sim)

        best_row = min(best_remaining, key=diversity_score)
        selected.append(best_row)

    return [
        [r["hanzi"], r["pinyin"], r["english"], r["sentence_type"], r["segmented_words"]]
        for r in selected
    ]


def build_word_examples(
    input_dir: Path,
    *,
    count: int = 2,
    seed: int = 42,
) -> dict:
    if not input_dir.is_dir():
        raise FileNotFoundError(f"Input directory not found: {input_dir}")

    csv_files = sorted(input_dir.glob("*.csv"))
    grouped: dict[str, tuple[str, list[dict[str, str]]]] = {}

    for path in csv_files:
        with path.open("r", encoding="utf-8-sig", newline="") as handle:
            reader = csv.DictReader(handle)
            for row in reader:
                word = (row.get("target_word") or "").strip()
                pinyin = (row.get("target_pinyin") or "").strip()
                hanzi = (row.get("hanzi") or "").strip()
                if not word or not hanzi:
                    continue
                key = flashcard_key(word, pinyin)
                entry = {
                    "hanzi": hanzi,
                    "pinyin": (row.get("pinyin") or "").strip(),
                    "english": (row.get("english") or "").strip(),
                    "sentence_type": (row.get("sentence_type") or "").strip(),
                    "segmented_words": (row.get("segmented_words") or "").strip(),
                    "validation_issues": (row.get("validation_issues") or "").strip(),
                }
                if key not in grouped:
                    grouped[key] = (word, [])
                grouped[key][1].append(entry)

    by_key: dict[str, list[list[str]]] = {}
    for key in sorted(grouped.keys()):
        word, candidates = grouped[key]
        variants = expand_word_variants(word)
        rng = random.Random(f"{seed}|{key}")
        picked = select_diverse_sentences(candidates, variants, count, rng)
        if picked:
            by_key[key] = picked

    return {
        "version": 1,
        "per_word": count,
        "seed": seed,
        "by_key": by_key,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input-dir",
        type=Path,
        default=ROOT / "output_sentences",
        help="Directory containing per-word CSV files.",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=ROOT / "data" / "word-example-sentences.json",
        help="Output JSON file path.",
    )
    parser.add_argument(
        "--count",
        type=int,
        default=2,
        help="Number of example sentences to sample per word (default: 2).",
    )
    parser.add_argument(
        "--seed",
        type=int,
        default=42,
        help="Deterministic seed for reproducible sampling (default: 42).",
    )
    args = parser.parse_args()

    payload = build_word_examples(args.input_dir, count=args.count, seed=args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    total_words = len(payload["by_key"])
    total_sentences = sum(len(v) for v in payload["by_key"].values())
    size_kb = args.output.stat().st_size / 1024
    print(
        f"Generated {args.output}: {total_words} words, {total_sentences} sentences ({size_kb:.1f} KB)"
    )


if __name__ == "__main__":
    main()
