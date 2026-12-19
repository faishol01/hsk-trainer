"""Regenerate all HSK Trainer runtime datasets and indexes from source TSVs.

Run from any directory (no third-party Python dependencies required):
    python src/regenerate_all.py
    python src/regenerate_all.py --words path/to/new-words.tsv --grammar path/to/new-grammar.tsv
    python src/regenerate_all.py --extra-words path/to/added-words.tsv --extra-grammar path/to/added-grammar.tsv
    python src/regenerate_all.py --rebuild-sentences

Outputs updated in `--data-dir` (default `data/`):
  - `vocabulary.mjs`                (deduplicated `[word, pinyin, pos, meaning, level]` rows)
  - `initial-positions.mjs`         (matched by stable `(word, lower_nfc_pinyin)` key; deterministic layout for new words)
  - `hsk-1-4-word-links.tsv`        (prefix / suffix / infix / different-reading word links)
  - `sentence-index.mjs`            (`byWord` sentence ID index; auto-indexes newly added words)
  - `sentences-indexed.json`        (compact `[hanzi, pinyin, english]` map for all indexed IDs)
  - `character-relationships.json`  (minified character decomposition & relationship graph)
  - `character-relationships.tsv`   (tabular character relationships)
  - `character-shape-weights.json`  (pre-bucketed visual similarity weights for quiz distractors)
  - `word-themes.json` & `.tsv`     (semantic & functional word theme groups)
  - `word-radicals.json` & `.tsv`   (Kangxi / simplified radical word groups)
  - `hsk-1-6-grammar.tsv`           (validated 9-column grammar patterns, merged if `--grammar` / `--extra-grammar` given)
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import re
import tempfile
import unicodedata
from collections import defaultdict
from pathlib import Path

import generate_character_relationships
import generate_word_radicals
import generate_word_themes


ROOT = Path(__file__).resolve().parents[1]

GRAMMAR_COLUMNS = [
    "HSK",
    "Code",
    "Lesson",
    "Structure",
    "Pinyin",
    "English Equivalent",
    "Example",
    "Example Pinyin",
    "Example Translation",
]


def stable_word_key(word: str, pinyin: str) -> tuple[str, str]:
    return (
        word.strip(),
        unicodedata.normalize("NFC", pinyin.strip()).lower(),
    )


def normalize_hsk_level(raw_level: str) -> str:
    s = raw_level.strip().lower()
    if re.fullmatch(r"hsk-[1-9]", s):
        return s
    m = re.search(r"([1-9])", s)
    if not m:
        raise ValueError(f"Unrecognized HSK level {raw_level!r} (expected e.g. 'hsk-1' or '1').")
    return f"hsk-{m.group(1)}"


def parse_tsv_line(line: str) -> list[str]:
    """Exact port of `parseTSVLine` from `assets/js/sentences.mjs`."""
    fields: list[str] = []
    field_chars: list[str] = []
    quoted = False
    begin = True
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if begin and ch == '"':
            quoted = True
            begin = False
            i += 1
            continue
        begin = False
        if quoted and ch == '"':
            if i + 1 < n and line[i + 1] == '"':
                field_chars.append('"')
                i += 2
                continue
            quoted = False
            i += 1
            continue
        if ch == "\t" and not quoted:
            fields.append("".join(field_chars))
            field_chars = []
            begin = True
        else:
            field_chars.append(ch)
        i += 1
    fields.append("".join(field_chars))
    return fields


def parse_mjs_json_export(mjs_path: Path, export_name: str) -> object:
    if not mjs_path.exists():
        return None
    text = mjs_path.read_text(encoding="utf-8")
    idx = text.find(f"export const {export_name}")
    if idx < 0:
        raise ValueError(f"Could not find export {export_name} in {mjs_path}")
    eq = text.find("=", idx)
    body = text[eq + 1 :].strip().rstrip(";").strip()
    body = re.sub(r"(?<=[{,\s])([^\s\"':,{}\[\]]+)\s*:", r'"\1":', body)
    body = re.sub(r",(\s*[\]}])", r"\1", body)
    return json.loads(body)


def read_raw_word_rows(tsv_path: Path) -> list[list[str]]:
    """Read 5-column (`word, pinyin, pos, meaning, level`) or 6-column numbered TSV rows."""
    rows: list[list[str]] = []
    with tsv_path.open(encoding="utf-8-sig", newline="") as handle:
        for line_num, raw in enumerate(csv.reader(handle, delimiter="\t"), 1):
            if not raw or all(not c.strip() for c in raw):
                continue
            first = raw[0].strip().lower()
            if line_num == 1 and first in {"word", "hanzi", "no", "number", "id", "#"}:
                continue
            if len(raw) >= 6 and re.fullmatch(r"\d+", raw[0].strip()):
                cells = [c.strip() for c in raw[1:6]]
            elif len(raw) >= 5:
                cells = [c.strip() for c in raw[:5]]
            else:
                raise ValueError(f"Expected 5-column vocabulary row at {tsv_path}:{line_num}, got {raw!r}")
            word, pinyin, pos, meaning, level = cells
            if not word or not pinyin:
                raise ValueError(f"Missing word or pinyin at {tsv_path}:{line_num}")
            rows.append([word, pinyin, pos, meaning, normalize_hsk_level(level)])
    return rows


def deduplicate_vocabulary(raw_rows: list[list[str]]) -> list[list[str]]:
    """Merge entries sharing identical `(word, lower_nfc_pinyin)`, numbering distinct meanings."""
    grouped: dict[tuple[str, str], list[list[str]]] = {}
    order: list[tuple[str, str]] = []
    for row in raw_rows:
        key = stable_word_key(row[0], row[1])
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append(row)

    merged: list[list[str]] = []
    for key in order:
        group = grouped[key]
        if len(group) == 1:
            merged.append(group[0])
            continue
        word, pinyin, _, _, first_level = group[0]
        pos_list = list(dict.fromkeys(r[2] for r in group if r[2]))
        meanings = list(dict.fromkeys(r[3] for r in group if r[3]))
        combined_pos = "; ".join(pos_list)
        if len(meanings) <= 1:
            combined_meaning = meanings[0] if meanings else ""
        else:
            combined_meaning = "  ".join(f"{idx}. {m}" for idx, m in enumerate(meanings, 1))
        merged.append([word, pinyin, combined_pos, combined_meaning, first_level])
    return merged


def build_positions(
    vocab: list[list[str]],
    existing_vocab: list[list[str]] | None,
    existing_positions: list[list[int]] | None,
) -> tuple[list[list[int]], int]:
    """Preserve saved `[x, y]` coordinates by `(word, lower_nfc_pinyin)` and place new words deterministically."""
    saved_by_key: dict[tuple[str, str], list[int]] = {}
    if existing_vocab and existing_positions and len(existing_vocab) == len(existing_positions):
        for entry, pos in zip(existing_vocab, existing_positions):
            saved_by_key[stable_word_key(entry[0], entry[1])] = [int(pos[0]), int(pos[1])]

    used_coords: set[tuple[int, int]] = set(
        (p[0], p[1]) for p in saved_by_key.values()
    )
    out: list[list[int]] = []
    new_count = 0
    golden_angle = 2.399963229728653

    for idx, entry in enumerate(vocab):
        key = stable_word_key(entry[0], entry[1])
        if key in saved_by_key:
            out.append(saved_by_key[key])
            continue

        new_count += 1
        # Anchor near an existing character-sharing word if available, else golden-angle spiral
        anchor_x, anchor_y = 0, 0
        for prev_entry, prev_pos in saved_by_key.items():
            if prev_entry[0] != entry[0] and (
                prev_entry[0] in entry[0] or entry[0] in prev_entry[0]
            ):
                anchor_x, anchor_y = prev_pos
                break

        digest = int(hashlib.sha256(f"{entry[0]}|{entry[1]}".encode("utf-8")).hexdigest()[:8], 16)
        step = 1 + (digest % 37) + new_count
        while True:
            radius = 260 * math.sqrt(step) if (anchor_x or anchor_y) else 420 * math.sqrt(step + idx)
            angle = step * golden_angle
            x = int(round(anchor_x + radius * math.cos(angle)))
            y = int(round(anchor_y + radius * math.sin(angle)))
            if (x, y) not in used_coords:
                used_coords.add((x, y))
                out.append([x, y])
                saved_by_key[key] = [x, y]
                break
            step += 1

    return out, new_count


def containment_positions(a: str, b: str) -> list[str]:
    if a == b or not a or not b:
        return []
    out: list[str] = []
    pos = b.find(a)
    while pos != -1:
        kind = "prefix" if pos == 0 else "suffix" if pos + len(a) == len(b) else "infix"
        if kind not in out:
            out.append(kind)
        pos = b.find(a, pos + 1)
    return out


def write_word_links_tsv(vocab: list[list[str]], out_path: Path) -> int:
    count = 0
    with out_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerow(
            [
                "word",
                "pinyin",
                "meaning",
                "hsk_level",
                "linked_word",
                "linked_pinyin",
                "linked_meaning",
                "linked_hsk_level",
                "relationship",
            ]
        )
        n = len(vocab)
        for i in range(n):
            a = vocab[i]
            for j in range(n):
                if i == j:
                    continue
                b = vocab[j]
                kinds = containment_positions(a[0], b[0])
                if kinds:
                    writer.writerow([a[0], a[1], a[3], a[4], b[0], b[1], b[3], b[4], "/".join(kinds)])
                    count += 1
        for i in range(n):
            a = vocab[i]
            for j in range(i + 1, n):
                b = vocab[j]
                if a[0] == b[0] and a[1].strip().lower() != b[1].strip().lower():
                    writer.writerow([a[0], a[1], a[3], a[4], b[0], b[1], b[3], b[4], "different reading"])
                    count += 1
    return count


def build_sentence_index_and_json(
    vocab: list[list[str]],
    sentences_tsv: Path,
    existing_index: dict | None,
    existing_vocab: list[list[str]] | None = None,
    *,
    rebuild_all: bool = False,
    max_per_word: int = 20,
) -> tuple[dict, dict[str, list[str]], int]:
    """Update `byWord` sentence index (auto-indexing newly added words) and extract referenced sentence rows."""
    unique_words = list(dict.fromkeys(row[0].strip() for row in vocab if row[0].strip()))
    existing_by_word: dict[str, list[int]] = {}
    if not rebuild_all and isinstance(existing_index, dict) and isinstance(existing_index.get("byWord"), dict):
        existing_by_word = existing_index["byWord"]

    prev_known_words = (
        {row[0].strip() for row in existing_vocab if row and row[0].strip()}
        if existing_vocab and not rebuild_all
        else set()
    )
    if existing_by_word and not rebuild_all:
        missing_words = [
            w for w in unique_words if w not in existing_by_word and w not in prev_known_words
        ]
    else:
        missing_words = unique_words

    newly_indexed_map: dict[str, list[int]] = defaultdict(list)

    # First pass if we need to discover sentence IDs for new (or all) words
    if missing_words and sentences_tsv.exists():
        pending = {w: re.sub(r"\d+$", "", w).strip() for w in missing_words}
        with sentences_tsv.open(encoding="utf-8") as handle:
            for raw_line in handle:
                if not pending:
                    break
                line = raw_line.rstrip("\r\n")
                tab = line.find("\t")
                if tab < 0:
                    continue
                try:
                    sid = int(line[:tab])
                except ValueError:
                    continue
                fields = parse_tsv_line(line)
                if len(fields) < 5:
                    continue
                zh = fields[1].strip()
                if not zh:
                    continue
                done_now = []
                for w, search_term in pending.items():
                    if search_term and search_term in zh:
                        lst = newly_indexed_map[w]
                        lst.append(sid)
                        if len(lst) >= max_per_word:
                            done_now.append(w)
                for w in done_now:
                    pending.pop(w, None)

    # Assemble final `byWord`: keep exact key order of `existing_by_word` for known words + append new words
    active_word_set = set(unique_words)
    by_word: dict[str, list[int]] = {}
    if existing_by_word and not rebuild_all:
        for w, ids in existing_by_word.items():
            if w in active_word_set and ids:
                by_word[w] = list(ids)
    for w in unique_words:
        if w not in by_word and newly_indexed_map.get(w):
            by_word[w] = newly_indexed_map[w]

    wanted: set[int] = {sid for ids in by_word.values() for sid in ids}
    rows: dict[str, list[str]] = {}
    remaining = len(wanted)

    if wanted:
        if not sentences_tsv.exists():
            raise FileNotFoundError(f"Sentence corpus TSV not found: {sentences_tsv}")
        with sentences_tsv.open(encoding="utf-8") as handle:
            for raw_line in handle:
                line = raw_line.rstrip("\r\n")
                tab = line.find("\t")
                if tab < 0:
                    continue
                try:
                    sid = int(line[:tab])
                except ValueError:
                    continue
                key = str(sid)
                if sid not in wanted or key in rows:
                    continue
                fields = parse_tsv_line(line)
                if len(fields) < 5:
                    continue
                rows[key] = [
                    fields[1].strip(),
                    fields[3].strip(),
                    " ".join(fields[4:]).strip(),
                ]
                remaining -= 1
                if remaining == 0:
                    break

    if remaining != 0:
        raise RuntimeError(f"Sentence TSV is missing {remaining} referenced sentence IDs.")

    new_words_indexed = sum(1 for w in missing_words if w in by_word)
    return {"sentences": None, "byWord": by_word}, rows, new_words_indexed


def parse_grammar_tsv_text(text: str) -> list[list[str]]:
    """Port of `parseGrammarTSV` from `assets/js/grammar-model.mjs` supporting quoted newlines/tabs."""
    table: list[list[str]] = []
    row: list[str] = []
    field_chars: list[str] = []
    quoted = False
    source = text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    i = 0
    n = len(source)
    while i < n:
        ch = source[i]
        if ch == '"':
            if quoted and i + 1 < n and source[i + 1] == '"':
                field_chars.append('"')
                i += 2
                continue
            if quoted or not field_chars:
                quoted = not quoted
            else:
                field_chars.append(ch)
        elif not quoted and (ch == "\t" or ch == "\n"):
            row.append("".join(field_chars))
            field_chars = []
            if ch == "\n":
                if any(v.strip() for v in row):
                    table.append(row[:])
                row.clear()
        else:
            field_chars.append(ch)
        i += 1
    if quoted:
        raise ValueError("Grammar TSV contains an unclosed quoted field.")
    if field_chars or row:
        row.append("".join(field_chars))
        if any(v.strip() for v in row):
            table.append(row[:])

    if not table or len(table[0]) != 9 or [c.strip() for c in table[0]] != GRAMMAR_COLUMNS:
        raise ValueError(f"Grammar TSV must have 9-column header: {GRAMMAR_COLUMNS}")

    validated: list[list[str]] = []
    for idx, fields in enumerate(table[1:], 2):
        vals = [v.strip() for v in fields]
        if len(vals) != 9:
            raise ValueError(f"Invalid grammar row {idx}: expected 9 columns, got {len(vals)}")
        try:
            lvl = int(vals[0])
        except ValueError as exc:
            raise ValueError(f"Invalid HSK level on grammar row {idx}: {vals[0]!r}") from exc
        if lvl < 1 or lvl > 9 or (not vals[3] and not vals[5]):
            raise ValueError(f"Invalid grammar entry on row {idx}: {vals!r}")
        validated.append(vals)
    return validated


def update_and_validate_grammar(
    grammar_input: Path,
    extra_grammar: Path | None,
    target_grammar_path: Path,
) -> tuple[int, dict[int, int]]:
    rows = parse_grammar_tsv_text(grammar_input.read_text(encoding="utf-8"))
    if extra_grammar:
        extra_rows = parse_grammar_tsv_text(extra_grammar.read_text(encoding="utf-8"))
        seen = {(r[0], r[1], r[3], r[6]) for r in rows}
        for er in extra_rows:
            sig = (er[0], er[1], er[3], er[6])
            if sig not in seen:
                seen.add(sig)
                rows.append(er)

    if grammar_input.resolve() != target_grammar_path.resolve() or extra_grammar:
        with target_grammar_path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, delimiter="\t")
            writer.writerow(GRAMMAR_COLUMNS)
            writer.writerows(rows)

    counts: dict[int, int] = defaultdict(int)
    for r in rows:
        counts[int(r[0])] += 1
    return len(rows), dict(sorted(counts.items()))


def regenerate_all(
    *,
    data_dir: Path = ROOT / "data",
    raw_dir: Path | None = None,
    words_input: Path | None = None,
    extra_words: Path | None = None,
    grammar_input: Path | None = None,
    extra_grammar: Path | None = None,
    sentences_input: Path | None = None,
    dictionary_input: Path | None = None,
    rebuild_sentences: bool = False,
) -> dict:
    data_dir.mkdir(parents=True, exist_ok=True)
    effective_raw_dir = raw_dir or (
        data_dir / "raw" if (data_dir / "raw").exists() else data_dir
    )
    effective_raw_dir.mkdir(parents=True, exist_ok=True)
    target_words_tsv = effective_raw_dir / "hsk-1-4-words.tsv"
    target_grammar_tsv = data_dir / "hsk-1-6-grammar.tsv"
    words_src = words_input or target_words_tsv
    grammar_src = grammar_input or target_grammar_tsv
    sentences_src = sentences_input or (effective_raw_dir / "cmn_sen_db_2.tsv")
    dict_src = dictionary_input or (
        effective_raw_dir / "character-source/dictionary.jsonl"
        if (effective_raw_dir / "character-source/dictionary.jsonl").exists()
        else ROOT / "data/raw/character-source/dictionary.jsonl"
    )

    # 1. Read & optionally merge extra word rows
    raw_word_rows = read_raw_word_rows(words_src)
    if extra_words:
        raw_word_rows.extend(read_raw_word_rows(extra_words))

    if words_src.resolve() != target_words_tsv.resolve() or extra_words:
        with target_words_tsv.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, delimiter="\t")
            writer.writerows(raw_word_rows)

    vocab = deduplicate_vocabulary(raw_word_rows)

    # 2. Match & generate initial network positions
    vocab_mjs_path = data_dir / "vocabulary.mjs"
    pos_mjs_path = data_dir / "initial-positions.mjs"
    existing_vocab = parse_mjs_json_export(vocab_mjs_path, "data")
    existing_positions = parse_mjs_json_export(pos_mjs_path, "initialPositions")
    positions, new_pos_count = build_positions(
        vocab,
        existing_vocab if isinstance(existing_vocab, list) else None,
        existing_positions if isinstance(existing_positions, list) else None,
    )

    vocab_mjs_path.write_text(
        "// Authoritative viewer data; preserve IDs and parallel coordinate alignment.\n"
        f"export const data = {json.dumps(vocab, ensure_ascii=False, separators=(',', ':'))};\n",
        encoding="utf-8",
    )
    pos_mjs_path.write_text(
        "// Authoritative viewer data; preserve IDs and parallel coordinate alignment.\n"
        f"export const initialPositions = {json.dumps(positions, ensure_ascii=False, separators=(',', ':'))};\n",
        encoding="utf-8",
    )

    # 3. Rebuild word links TSV (offline/raw artifact)
    links_count = write_word_links_tsv(vocab, effective_raw_dir / "hsk-1-4-word-links.tsv")

    # 4. Update sentence index & compact sentences-indexed.json
    idx_mjs_path = data_dir / "sentence-index.mjs"
    existing_sentence_idx = parse_mjs_json_export(idx_mjs_path, "localSentenceData")
    sentence_index_obj, sentence_rows, new_words_indexed = build_sentence_index_and_json(
        vocab,
        sentences_src,
        existing_sentence_idx if isinstance(existing_sentence_idx, dict) else None,
        existing_vocab if isinstance(existing_vocab, list) else None,
        rebuild_all=rebuild_sentences,
    )
    idx_mjs_path.write_text(
        "// Sentence IDs reference data/sentences-indexed.json (fallback: data/cmn_sen_db_2.tsv).\n"
        f"export const localSentenceData = {json.dumps(sentence_index_obj, ensure_ascii=False, separators=(',', ':'))};\n",
        encoding="utf-8",
    )
    sent_json_path = data_dir / "sentences-indexed.json"
    sent_json_path.write_text(
        json.dumps(sentence_rows, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    # 5. Regenerate character relationships, shape weights, word themes, and word radicals
    # Use a normalized 5-column source TSV (handles 6-col inputs cleanly too)
    with tempfile.NamedTemporaryFile(
        "w", encoding="utf-8", newline="", suffix=".tsv", delete=False
    ) as tmp:
        tmp_tsv = Path(tmp.name)
        csv.writer(tmp, delimiter="\t").writerows(raw_word_rows)
    try:
        active_tsv = target_words_tsv if target_words_tsv.exists() else tmp_tsv
        generate_character_relationships.generate(active_tsv, dict_src, data_dir)

        theme_records = generate_word_themes.load_vocabulary(active_tsv)
        comp_map = generate_word_themes.load_char_components(dict_src)
        themes_grouped = generate_word_themes.build_theme_groups(theme_records, comp_map)
        generate_word_themes.write_outputs(
            themes_grouped, active_tsv, data_dir, exclusive=False
        )

        rad_dict = generate_word_radicals.load_dictionary(dict_src)
        rad_records = generate_word_radicals.load_vocabulary(active_tsv)
        rad_grouped = generate_word_radicals.build_radical_groups(rad_records, rad_dict)
        generate_word_radicals.write_outputs(
            rad_grouped,
            active_tsv,
            dict_src,
            data_dir,
            match_mode="any",
            keep_variants=False,
            min_words=2,
        )
        # Keep offline/intermediate copies in raw_dir when separated from runtime data_dir
        if effective_raw_dir.resolve() != data_dir.resolve():
            for fname in ("character-relationships.json", "word-themes.tsv", "word-radicals.tsv"):
                src_file = data_dir / fname
                if src_file.exists():
                    src_file.replace(effective_raw_dir / fname)
    finally:
        tmp_tsv.unlink(missing_ok=True)

    # 6. Validate / merge grammar TSV
    grammar_total = 0
    grammar_counts: dict[int, int] = {}
    if grammar_src.exists():
        grammar_total, grammar_counts = update_and_validate_grammar(
            grammar_src, extra_grammar, target_grammar_tsv
        )

    summary = dict(
        raw_word_rows=len(raw_word_rows),
        deduplicated_words=len(vocab),
        new_positions_assigned=new_pos_count,
        word_links=links_count,
        indexed_words_with_sentences=len(sentence_index_obj["byWord"]),
        newly_indexed_words=new_words_indexed,
        indexed_sentences=len(sentence_rows),
        theme_groups=len(themes_grouped["themes"]),
        unclassified_theme_words=len(themes_grouped["unclassified"]),
        radical_groups=len(rad_grouped["radicals"]),
        grammar_entries=grammar_total,
        grammar_by_level=grammar_counts,
    )
    return summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data", help="Output runtime data directory.")
    parser.add_argument("--raw-dir", type=Path, default=None, help="Raw source/offline data directory (default: <data-dir>/raw if present).")
    parser.add_argument("--words", type=Path, default=None, help="Replacement words TSV (5-col or 6-col).")
    parser.add_argument("--extra-words", type=Path, default=None, help="Additional words TSV to append and merge.")
    parser.add_argument("--grammar", type=Path, default=None, help="Replacement 9-column grammar TSV.")
    parser.add_argument("--extra-grammar", type=Path, default=None, help="Additional 9-column grammar TSV to append.")
    parser.add_argument("--sentences", type=Path, default=None, help="Path to Tatoeba cmn_sen_db_2.tsv.")
    parser.add_argument("--dictionary", type=Path, default=None, help="Path to Make Me a Hanzi dictionary.jsonl.")
    parser.add_argument(
        "--rebuild-sentences",
        action="store_true",
        help="Rebuild all word->sentence ID mappings from scratch instead of only indexing new words.",
    )
    args = parser.parse_args()

    summary = regenerate_all(
        data_dir=args.data_dir,
        raw_dir=args.raw_dir,
        words_input=args.words,
        extra_words=args.extra_words,
        grammar_input=args.grammar,
        extra_grammar=args.extra_grammar,
        sentences_input=args.sentences,
        dictionary_input=args.dictionary,
        rebuild_sentences=args.rebuild_sentences,
    )
    print("\n=== HSK Dataset & Index Regeneration Complete ===")
    print(f"  Vocabulary entries : {summary['deduplicated_words']} (from {summary['raw_word_rows']} raw TSV rows; {summary['new_positions_assigned']} new coordinates)")
    print(f"  Word links         : {summary['word_links']}")
    print(f"  Sentence index     : {summary['indexed_words_with_sentences']} words -> {summary['indexed_sentences']} unique sentences ({summary['newly_indexed_words']} newly indexed)")
    print(f"  Theme groups       : {summary['theme_groups']} ({summary['unclassified_theme_words']} unclassified)")
    print(f"  Radical groups     : {summary['radical_groups']}")
    if summary["grammar_entries"]:
        lvl_str = ", ".join(f"HSK {k}: {v}" for k, v in summary["grammar_by_level"].items())
        print(f"  Grammar patterns   : {summary['grammar_entries']} ({lvl_str})")


if __name__ == "__main__":
    main()
