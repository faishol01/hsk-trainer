#!/usr/bin/env python3
"""Import output_grammar/grammar-{1..6}-examples.csv into data/hsk-1-6-grammar.tsv
and data/grammar-examples-meta.json.

Keeps data/hsk-1-6-grammar.tsv strictly on the 9-column GRAMMAR_COLUMNS schema
expected by grammar-model.mjs, regenerate_all.py, and all tests while populating
Example, Example Pinyin, and Example Translation with all 2,295 validated sentences.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = Path(__file__).resolve().parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from regenerate_all import GRAMMAR_COLUMNS  # noqa: E402


def norm_nl(text: str) -> str:
    return (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()


def split_lines(text: str) -> list[str]:
    norm = norm_nl(text)
    return [line.strip() for line in norm.split("\n")] if norm else []


def build_meaning(category_type: str, grammar_detail: str, grammar_type: str) -> str:
    parts = [p for p in (category_type, grammar_detail) if p]
    return " · ".join(parts) if parts else grammar_type


def import_grammar_examples(
    input_dir: Path,
    out_tsv: Path,
    out_meta_json: Path,
    levels: tuple[int, ...] = (1, 2, 3, 4, 5, 6),
) -> tuple[int, int, dict[int, int]]:
    tsv_rows: list[list[str]] = [GRAMMAR_COLUMNS]
    meta: dict[str, dict[str, object]] = {}
    counts: dict[int, int] = {}
    total_sentences = 0

    for lvl in levels:
        csv_path = input_dir / f"grammar-{lvl}-examples.csv"
        if not csv_path.exists():
            raise FileNotFoundError(f"Missing grammar CSV: {csv_path}")

        with csv_path.open(encoding="utf-8-sig", newline="") as handle:
            rows = list(csv.DictReader(handle))

        counts[lvl] = len(rows)
        for row in rows:
            code = norm_nl(row.get("grammar_code", ""))
            grammar_type = norm_nl(row.get("grammar_type", ""))
            category_type = norm_nl(row.get("category_type", ""))
            grammar_detail = norm_nl(row.get("grammar_detail", ""))
            pattern = norm_nl(row.get("pattern", ""))
            pattern_english = norm_nl(row.get("pattern_english", ""))

            sub_patterns = split_lines(row.get("sub_pattern", ""))
            hanzi_lines = split_lines(row.get("examples_hanzi", ""))
            pinyin_lines = split_lines(row.get("examples_pinyin", ""))
            english_lines = split_lines(row.get("examples_english", ""))
            sentence_types = split_lines(row.get("sentence_types", ""))
            grammar_notes = split_lines(row.get("grammar_notes", ""))

            n = len(hanzi_lines)
            if not n or any(
                len(arr) != n
                for arr in (sub_patterns, pinyin_lines, english_lines, sentence_types, grammar_notes)
            ):
                raise ValueError(
                    f"[{code}] misaligned example lines: "
                    f"hanzi={n}, pinyin={len(pinyin_lines)}, english={len(english_lines)}, "
                    f"sub={len(sub_patterns)}, types={len(sentence_types)}, notes={len(grammar_notes)}"
                )

            meaning = build_meaning(category_type, grammar_detail, grammar_type)
            tsv_rows.append(
                [
                    str(lvl),
                    code,
                    grammar_type,
                    pattern,
                    "",
                    meaning,
                    "\n".join(hanzi_lines),
                    "\n".join(pinyin_lines),
                    "\n".join(english_lines),
                ]
            )
            meta[code] = {
                "patternEnglish": pattern_english,
                "subPatterns": sub_patterns,
                "sentenceTypes": sentence_types,
                "grammarNotes": grammar_notes,
            }
            total_sentences += n

    out_tsv.parent.mkdir(parents=True, exist_ok=True)
    tmp_tsv = out_tsv.with_suffix(".tsv.tmp")
    with tmp_tsv.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerows(tsv_rows)
    os.replace(tmp_tsv, out_tsv)

    out_meta_json.parent.mkdir(parents=True, exist_ok=True)
    tmp_json = out_meta_json.with_suffix(".json.tmp")
    with tmp_json.open("w", encoding="utf-8", newline="\n") as handle:
        json.dump(meta, handle, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_json, out_meta_json)

    return len(tsv_rows) - 1, total_sentences, counts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, default=ROOT / "output_grammar")
    parser.add_argument("--out-tsv", type=Path, default=ROOT / "data/hsk-1-6-grammar.tsv")
    parser.add_argument("--out-meta", type=Path, default=ROOT / "data/grammar-examples-meta.json")
    args = parser.parse_args()

    total_rows, total_sentences, counts = import_grammar_examples(
        args.input_dir, args.out_tsv, args.out_meta
    )
    lvl_str = ", ".join(f"HSK {k}: {v}" for k, v in counts.items())
    print(f"Updated {args.out_tsv}: {total_rows} rows, {total_sentences} sentences ({lvl_str})")
    print(f"Wrote   {args.out_meta}: {len(json.loads(args.out_meta.read_text(encoding='utf-8')))} entries ({args.out_meta.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
