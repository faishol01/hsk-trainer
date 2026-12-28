#!/usr/bin/env python3
"""Scan generated HSK sentence CSV files and list those with the most validation issues.

Usage:
    python find_validation_issues.py
    python find_validation_issues.py --input-dir output_sentences --min-issues 3
    python find_validation_issues.py --min-ratio 0.2 --top 50 --export-csv validation_report.csv
"""

from __future__ import annotations

import argparse
import csv
import re
from collections import Counter
from pathlib import Path

OOV_PREFIX_RE = re.compile(r"out-of-level tokens:\s*([^;]+)", re.IGNORECASE)


def parse_oov_tokens(issue_text: str) -> list[str]:
    tokens: list[str] = []
    for match in OOV_PREFIX_RE.finditer(issue_text):
        for tok in match.group(1).split(","):
            t = tok.strip()
            if t:
                tokens.append(t)
    return tokens


def scan_csv(csv_path: Path) -> dict | None:
    total_rows = 0
    issue_rows = 0
    target_word = ""
    target_pinyin = ""
    hsk_level = ""
    oov_counter: Counter[str] = Counter()

    with csv_path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames or "validation_issues" not in reader.fieldnames:
            return None
        for row in reader:
            total_rows += 1
            if not target_word:
                target_word = (row.get("target_word") or "").strip()
                target_pinyin = (row.get("target_pinyin") or "").strip()
                hsk_level = (row.get("hsk_level") or "").strip()
            issue = (row.get("validation_issues") or "").strip()
            if issue:
                issue_rows += 1
                for tok in parse_oov_tokens(issue):
                    oov_counter[tok] += 1

    ratio = (issue_rows / total_rows) if total_rows else 0.0
    return {
        "file": str(csv_path),
        "target_word": target_word,
        "target_pinyin": target_pinyin,
        "hsk_level": hsk_level,
        "issue_rows": issue_rows,
        "total_rows": total_rows,
        "issue_ratio": ratio,
        "oov_tokens": ", ".join(f"{tok}({cnt})" for tok, cnt in oov_counter.most_common(10)),
    }


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="List generated HSK sentence CSV files sorted by validation issue count."
    )
    p.add_argument(
        "--input-dir",
        type=Path,
        default=Path("output_sentences"),
        help="Directory containing generated CSV files (default: output_sentences).",
    )
    p.add_argument(
        "--min-issues",
        type=int,
        default=1,
        help="Minimum number of rows with validation issues to include (default: 1).",
    )
    p.add_argument(
        "--min-ratio",
        type=float,
        default=0.0,
        help="Minimum fraction of rows with issues, e.g. 0.2 for 20%% (default: 0.0).",
    )
    p.add_argument(
        "--top",
        type=int,
        default=None,
        help="Show only the top N worst CSV files.",
    )
    p.add_argument(
        "--export-csv",
        type=Path,
        default=None,
        help="Optional path to export the full report as a CSV file.",
    )
    return p.parse_args()


def main() -> int:
    args = parse_args()
    if not args.input_dir.exists():
        print(f"Directory not found: {args.input_dir}")
        return 1

    csv_files = sorted(args.input_dir.rglob("*.csv"))
    if not csv_files:
        print(f"No CSV files found in {args.input_dir}")
        return 0

    results: list[dict] = []
    skipped = 0
    for path in csv_files:
        info = scan_csv(path)
        if info is None:
            skipped += 1
            continue
        if info["issue_rows"] >= args.min_issues and info["issue_ratio"] >= args.min_ratio:
            results.append(info)

    results.sort(key=lambda r: (r["issue_rows"], r["issue_ratio"], r["file"]), reverse=True)
    total_flagged_files = len(results)

    if args.top is not None:
        results = results[: args.top]

    print(
        f"Scanned {len(csv_files)} CSV file(s) ({skipped} skipped without validation_issues column). "
        f"Found {total_flagged_files} file(s) matching filters "
        f"(min_issues={args.min_issues}, min_ratio={args.min_ratio:.0%})."
    )

    if results:
        print()
        print(f"{'Issues':>8}  {'Rate':>6}  {'Level':<7}  {'Word':<14}  {'File'}  |  Top OOV tokens")
        print("-" * 100)
        for r in results:
            word_label = r["target_word"]
            if r["target_pinyin"]:
                word_label += f" ({r['target_pinyin']})"
            print(
                f"{r['issue_rows']:>3}/{r['total_rows']:<4}  "
                f"{r['issue_ratio']*100:>5.1f}%  "
                f"{r['hsk_level']:<7}  "
                f"{word_label:<14}  "
                f"{r['file']}  |  {r['oov_tokens']}"
            )

    if args.export_csv:
        args.export_csv.parent.mkdir(parents=True, exist_ok=True)
        with args.export_csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    "file",
                    "target_word",
                    "target_pinyin",
                    "hsk_level",
                    "issue_rows",
                    "total_rows",
                    "issue_ratio",
                    "oov_tokens",
                ],
            )
            writer.writeheader()
            for r in results:
                out_row = dict(r)
                out_row["issue_ratio"] = f"{r['issue_ratio']:.4f}"
                writer.writerow(out_row)
        print(f"\nExported report to {args.export_csv}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
