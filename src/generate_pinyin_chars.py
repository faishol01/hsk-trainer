"""Generate compact data/pinyin-chars.json mapping exact toneless pinyin syllables
to all matching Simplified HSK 1–6 characters (sorted by Unicode codepoint).

Run from any directory (no third-party dependencies):
    python src/generate_pinyin_chars.py
"""

from __future__ import annotations

import argparse
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def normalize_toneless_pinyin(raw: str) -> str:
    """Lowercase, map ü/tone-marked-ü/u: -> v BEFORE stripping combining marks."""
    s = unicodedata.normalize("NFC", (raw or "").strip().lower())
    for ch in ("ü", "ǖ", "ǘ", "ǚ", "ǜ"):
        s = s.replace(ch, "v")
    s = s.replace("u:", "v")
    nfd = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"[^a-zv]", "", s)


def load_hsk_vocab_entries(vocab_mjs: Path) -> list[list[str]]:
    text = vocab_mjs.read_text(encoding="utf-8")
    idx = text.find("export const data")
    if idx < 0:
        raise ValueError(f"Could not find `export const data` in {vocab_mjs}")
    eq = text.find("=", idx)
    body = text[eq + 1 :].strip().rstrip(";").strip()
    return json.loads(body)


def is_cjk(ch: str) -> bool:
    return len(ch) == 1 and "\u4e00" <= ch <= "\u9fff"


def build_pinyin_chars_map(
    dictionary_jsonl: Path,
    vocab_mjs: Path,
    *,
    include_all_chars: bool = False,
) -> dict[str, object]:
    vocab = load_hsk_vocab_entries(vocab_mjs)
    hsk_chars: set[str] = set()
    by_py: dict[str, set[str]] = defaultdict(set)

    # Collect all HSK 1-6 characters and any single-character readings from vocabulary.mjs.
    for row in vocab:
        word = (row[0] or "").strip()
        pinyin = (row[1] or "").strip()
        for ch in word:
            if is_cjk(ch):
                hsk_chars.add(ch)
        if len(word) == 1 and is_cjk(word):
            key = normalize_toneless_pinyin(pinyin)
            if key:
                by_py[key].add(word)

    # Add all exact readings from Make Me a Hanzi dictionary.jsonl.
    with dictionary_jsonl.open("r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            entry = json.loads(line)
            ch = entry.get("character", "")
            pys = entry.get("pinyin") or []
            if not is_cjk(ch) or not pys:
                continue
            if not include_all_chars and ch not in hsk_chars:
                continue
            for p in pys:
                key = normalize_toneless_pinyin(p)
                if key:
                    by_py[key].add(ch)

    result: dict[str, object] = {"version": 1}
    for key in sorted(by_py.keys()):
        result[key] = "".join(sorted(by_py[key]))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dictionary",
        type=Path,
        default=ROOT / "data/raw/character-source/dictionary.jsonl",
    )
    parser.add_argument(
        "--vocab",
        type=Path,
        default=ROOT / "data/vocabulary.mjs",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=ROOT / "data/pinyin-chars.json",
    )
    parser.add_argument(
        "--all-chars",
        action="store_true",
        help="Include all Make Me a Hanzi characters instead of HSK 1-6 only.",
    )
    args = parser.parse_args()

    payload = build_pinyin_chars_map(
        args.dictionary,
        args.vocab,
        include_all_chars=args.all_chars,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    syllable_count = len(payload) - 1
    unique_chars = len({ch for k, v in payload.items() if k != "version" for ch in v})
    size_kb = args.output.stat().st_size / 1024
    print(
        f"Generated {args.output}: {syllable_count} syllables, {unique_chars} unique chars ({size_kb:.1f} KB)"
    )


if __name__ == "__main__":
    main()
