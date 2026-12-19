"""Convert data/vocabs.csv and data/grammar.csv into normalized HSK TSVs and regenerate runtime datasets.

Usage:
    python src/import_hsk_csvs.py
    python src/import_hsk_csvs.py --max-level 6 --rebuild-sentences
"""

from __future__ import annotations

import argparse
import csv
import re
import unicodedata
from pathlib import Path

from regenerate_all import GRAMMAR_COLUMNS, ROOT, regenerate_all

CIXING_TO_POS = {
    "名": "noun",
    "动": "verb",
    "形": "adjective",
    "副": "adverb",
    "量": "classifier",
    "连": "conjunction",
    "代": "pronoun",
    "介": "preposition",
    "数": "number",
    "助": "auxiliary",
    "后缀": "suffix",
    "前缀": "prefix",
    "叹": "interjection",
    "数量": "numeral-classifier",
    "拟声": "onomatopoeia",
}


def parse_level_num(raw_level: str) -> int | None:
    s = (raw_level or "").strip().lower()
    if s == "hsk-7_9":
        return 7
    m = re.fullmatch(r"hsk-([1-6])", s)
    if m:
        return int(m.group(1))
    return None


def clean_single_line(text: str) -> str:
    return re.sub(r"\s+", " ", (text or "").replace("\r\n", " ").replace("\n", " ")).strip()


def convert_vocabs_csv(
    vocabs_csv: Path,
    out_tsv: Path,
    *,
    max_level: int = 6,
) -> tuple[int, dict[str, int]]:
    rows: list[tuple[int, str, str, list[str]]] = []
    counts: dict[str, int] = {}
    with vocabs_csv.open(encoding="utf-8-sig", newline="") as handle:
        for raw in csv.DictReader(handle):
            lvl_num = parse_level_num(raw.get("examLevelId", ""))
            if lvl_num is None or lvl_num > max_level:
                continue
            word = clean_single_line(raw.get("word", ""))
            pinyin = clean_single_line(raw.get("pinyin", ""))
            if not word or not pinyin:
                continue
            cixing = clean_single_line(raw.get("cixing", ""))
            pos = CIXING_TO_POS.get(cixing, cixing)
            meaning = clean_single_line(raw.get("wordExplainEn", ""))
            level_tag = f"hsk-{lvl_num}"
            counts[level_tag] = counts.get(level_tag, 0) + 1
            sort_py = unicodedata.normalize("NFC", pinyin).lower()
            rows.append((lvl_num, sort_py, word, [word, pinyin, pos, meaning, level_tag]))

    # Sort by lowest HSK level first so deduplication keeps the earliest level introduced.
    rows.sort(key=lambda item: (item[0], item[1], item[2]))
    with out_tsv.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        for _, _, _, tsv_row in rows:
            writer.writerow(tsv_row)

    return len(rows), dict(sorted(counts.items()))


def convert_grammar_csv(
    grammar_csv: Path,
    out_tsv: Path,
    *,
    max_level: int = 6,
) -> tuple[int, dict[int, int]]:
    grouped: dict[int, list[dict[str, str]]] = {}
    with grammar_csv.open(encoding="utf-8-sig", newline="") as handle:
        for raw in csv.DictReader(handle):
            lvl_num = parse_level_num(raw.get("examLevelId", ""))
            if lvl_num is None or lvl_num > max_level:
                continue
            grouped.setdefault(lvl_num, []).append(raw)

    out_rows: list[list[str]] = [GRAMMAR_COLUMNS]
    counts: dict[int, int] = {}
    for lvl_num in sorted(grouped):
        entries = grouped[lvl_num]
        counts[lvl_num] = len(entries)
        for idx, raw in enumerate(entries, 1):
            grammar_type = clean_single_line(raw.get("grammarType", ""))
            category_type = clean_single_line(raw.get("categoryType", ""))
            grammar_detail = clean_single_line(raw.get("grammarDetail", ""))
            content = clean_single_line(raw.get("content", ""))
            cases = (raw.get("cases") or "").replace("\r\n", "\n").replace("\r", "\n").strip()
            cases_en = (raw.get("casesEn") or "").replace("\r\n", "\n").replace("\r", "\n").strip()

            structure = content or grammar_detail
            label_parts = [p for p in (category_type, grammar_detail) if p]
            english_equiv = " · ".join(label_parts) if label_parts else grammar_type
            code = f"{lvl_num}.{idx:02d}"

            out_rows.append(
                [
                    str(lvl_num),
                    code,
                    grammar_type,
                    structure,
                    "",
                    english_equiv,
                    cases,
                    "",
                    cases_en,
                ]
            )

    with out_tsv.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerows(out_rows)

    return len(out_rows) - 1, counts


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data")
    parser.add_argument("--raw-dir", type=Path, default=ROOT / "data/raw")
    parser.add_argument("--vocabs-csv", type=Path, default=None)
    parser.add_argument("--grammar-csv", type=Path, default=None)
    parser.add_argument("--max-level", type=int, default=6, choices=range(1, 7))
    parser.add_argument("--rebuild-sentences", action="store_true")
    args = parser.parse_args()

    vocabs_csv = args.vocabs_csv or (args.raw_dir / "vocabs.csv")
    grammar_csv = args.grammar_csv or (args.raw_dir / "grammar.csv")
    words_tsv = args.raw_dir / "hsk-1-4-words.tsv"
    grammar_tsv = args.data_dir / "hsk-1-6-grammar.tsv"

    v_total, v_counts = convert_vocabs_csv(vocabs_csv, words_tsv, max_level=args.max_level)
    print(f"Converted vocabs.csv -> {words_tsv.name}: {v_total} rows ({v_counts})")

    g_total, g_counts = convert_grammar_csv(grammar_csv, grammar_tsv, max_level=args.max_level)
    print(f"Converted grammar.csv -> {grammar_tsv.name}: {g_total} rows ({g_counts})")

    summary = regenerate_all(
        data_dir=args.data_dir,
        raw_dir=args.raw_dir,
        rebuild_sentences=args.rebuild_sentences,
    )
    print("\n=== HSK Dataset & Index Regeneration Complete ===")
    print(
        f"  Vocabulary entries : {summary['deduplicated_words']} "
        f"(from {summary['raw_word_rows']} raw TSV rows; {summary['new_positions_assigned']} new coordinates)"
    )
    print(f"  Word links         : {summary['word_links']}")
    print(
        f"  Sentence index     : {summary['indexed_words_with_sentences']} words -> "
        f"{summary['indexed_sentences']} unique sentences ({summary['newly_indexed_words']} newly indexed)"
    )
    print(f"  Theme groups       : {summary['theme_groups']} ({summary['unclassified_theme_words']} unclassified)")
    print(f"  Radical groups     : {summary['radical_groups']}")
    if summary["grammar_entries"]:
        lvl_str = ", ".join(f"HSK {k}: {v}" for k, v in summary["grammar_by_level"].items())
        print(f"  Grammar patterns   : {summary['grammar_entries']} ({lvl_str})")


if __name__ == "__main__":
    main()
