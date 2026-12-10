"""Group HSK vocabulary words that share the same Chinese character radical.

Run from any directory (no third-party Python dependencies required):
    python src/generate_word_radicals.py
    python src/generate_word_radicals.py --radical 足 水 手 言
    python src/generate_word_radicals.py --match-mode first --keep-variants

Uses the local Make Me a Hanzi dictionary (`data/character-source/dictionary.jsonl`)
and `data/hsk-1-4-words.tsv` (or any 5-column vocabulary TSV).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
import unicodedata
from collections import defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]

# Map positional / CJK-supplement radical forms to their canonical Kangxi base character
RADICAL_CANONICAL_MAP: dict[str, str] = {
    "亻": "人",
    "𠆢": "人",
    "氵": "水",
    "氺": "水",
    "扌": "手",
    "龵": "手",
    "忄": "心",
    "⺗": "心",
    "灬": "火",
    "犭": "犬",
    "礻": "示",
    "衤": "衣",
    "饣": "食",
    "飠": "食",
    "钅": "金",
    "釒": "金",
    "纟": "糸",
    "糹": "糸",
    "讠": "言",
    "訁": "言",
    "刂": "刀",
    "⺈": "刀",
    "⻊": "足",
    "𧾷": "足",
    "辶": "辵",
    "⻌": "辵",
    "⻍": "辵",
    "艹": "艸",
    "⺾": "艸",
    "⺮": "竹",
    "⺼": "肉",
    "罒": "网",
    "⺳": "网",
    "⺲": "网",
    "⺀": "冫",
    "攵": "攴",
    "夂": "夂",
    "爫": "爪",
    "⺤": "爪",
    "牜": "牛",
    "龰": "止",
    "⺶": "羊",
    "⺷": "羊",
    "耂": "老",
    "⺹": "老",
    "聿": "聿",
    "⺻": "聿",
    "⻏": "邑",
    "⻖": "阜",
    "卩": "卩",
    "㔾": "卩",
    "尣": "尢",
    "⺐": "尢",
    "⺁": "厂",
    "⺄": "乙",
    "乚": "乙",
}

# Concise English glosses and pinyin for common Kangxi / simplified radicals
RADICAL_INFO: dict[str, tuple[str, str]] = {
    "人": ("rén", "person"),
    "水": ("shuǐ", "water"),
    "手": ("shǒu", "hand"),
    "口": ("kǒu", "mouth"),
    "心": ("xīn", "heart / mind"),
    "言": ("yán", "speech / word"),
    "辵": ("chuò", "walk / movement (辶)"),
    "女": ("nǚ", "woman / female"),
    "木": ("mù", "tree / wood"),
    "日": ("rì", "sun / day"),
    "艸": ("cǎo", "grass / plant (艹)"),
    "糸": ("mì", "silk / thread (纟)"),
    "金": ("jīn", "metal / gold (钅)"),
    "土": ("tǔ", "earth / soil"),
    "火": ("huǒ", "fire"),
    "月": ("yuè", "moon / month / flesh"),
    "肉": ("ròu", "meat / flesh"),
    "刀": ("dāo", "knife / blade"),
    "宀": ("mián", "roof / house"),
    "足": ("zú", "foot"),
    "竹": ("zhú", "bamboo"),
    "目": ("mù", "eye"),
    "食": ("shí", "food / eat (饣)"),
    "衣": ("yī", "clothing (衤)"),
    "彳": ("chì", "step / stride"),
    "钅": ("jīn", "metal"),
    "门": ("mén", "door / gate"),
    "門": ("mén", "door / gate"),
    "车": ("chē", "vehicle / cart"),
    "車": ("chē", "vehicle / cart"),
    "马": ("mǎ", "horse"),
    "馬": ("mǎ", "horse"),
    "鸟": ("niǎo", "bird"),
    "鳥": ("niǎo", "bird"),
    "鱼": ("yú", "fish"),
    "魚": ("yú", "fish"),
    "犬": ("quǎn", "dog / animal (犭)"),
    "疒": ("nè", "sickness / illness"),
    "广": ("guǎng", "shelter / cliff"),
    "厂": ("hǎn", "cliff"),
    "囗": ("wéi", "enclosure"),
    "力": ("lì", "power / strength"),
    "又": ("yòu", "right hand / again"),
    "攴": ("pū", "tap / strike (攵)"),
    "贝": ("bèi", "shell / money"),
    "貝": ("bèi", "shell / money"),
    "页": ("yè", "head / page"),
    "頁": ("yè", "head / page"),
    "见": ("jiàn", "see"),
    "見": ("jiàn", "see"),
    "立": ("lì", "stand"),
    "禾": ("hé", "grain"),
    "米": ("mǐ", "rice"),
    "石": ("shí", "stone / rock"),
    "山": ("shān", "mountain"),
    "田": ("tián", "field"),
    "雨": ("yǔ", "rain"),
    "风": ("fēng", "wind"),
    "風": ("fēng", "wind"),
    "冫": ("bīng", "ice"),
    "钅": ("jīn", "metal"),
    "巾": ("jīn", "cloth / towel"),
    "彳": ("chì", "step"),
    "阝": ("fù/yì", "mound / city"),
    "邑": ("yì", "city (right 阝)"),
    "阜": ("fù", "mound / hill (left 阝)"),
    "示": ("shì", "altar / spirit (礻)"),
    "王": ("wáng", "jade / king"),
    "玉": ("yù", "jade"),
    "耳": ("ěr", "ear"),
    "虫": ("chóng", "insect"),
    "羊": ("yáng", "sheep"),
    "牛": ("niú", "cow / ox"),
    "豕": ("shǐ", "pig"),
    "酉": ("yǒu", "wine / vessel"),
    "皿": ("mǐn", "dish / vessel"),
    "网": ("wǎng", "net (罒)"),
    "走": ("zǒu", "walk / run"),
    "止": ("zhǐ", "stop / foot"),
    "寸": ("cùn", "inch / thumb"),
    "子": ("zǐ", "child"),
    "大": ("dà", "big"),
    "小": ("xiǎo", "small"),
    "一": ("yī", "one / horizontal stroke"),
    "丨": ("gǔn", "vertical stroke"),
    "丿": ("piě", "slash stroke"),
    "丶": ("zhǔ", "dot stroke"),
    "乙": ("yǐ", "second / twist"),
    "十": ("shí", "ten"),
    "八": ("bā", "eight / divide"),
    "冖": ("mì", "cover"),
    "亠": ("tóu", "lid / top"),
    "凵": ("kǎn", "receptacle"),
    "匚": ("fāng", "box"),
    "尸": ("shī", "corpse / body"),
    "户": ("hù", "door / household"),
    "方": ("fāng", "square / direction"),
    "斤": ("jīn", "axe / catty"),
    "欠": ("qiàn", "yawn / lack"),
    "歹": ("dǎi", "bad / bone"),
    "殳": ("shū", "weapon"),
    "比": ("bǐ", "compare"),
    "毛": ("máo", "fur / hair"),
    "气": ("qì", "air / breath"),
    "片": ("piàn", "slice / plank"),
    "父": ("fù", "father"),
    "爪": ("zhuǎ", "claw (爫)"),
    "白": ("bái", "white"),
    "皮": ("pí", "skin"),
    "矛": ("máo", "spear"),
    "矢": ("shǐ", "arrow"),
    "穴": ("xué", "cave / hole"),
    "老": ("lǎo", "old"),
    "舌": ("shé", "tongue"),
    "舟": ("zhōu", "boat"),
    "色": ("sè", "color"),
    "血": ("xuè", "blood"),
    "行": ("xíng", "walk / go"),
    "西": ("xī", "west / cover"),
    "角": ("jiǎo", "horn / corner"),
    "豆": ("dòu", "bean"),
    "辛": ("xīn", "bitter / pungent"),
    "辰": ("chén", "morning / time"),
    "里": ("lǐ", "village / mile"),
    "长": ("cháng", "long"),
    "長": ("cháng", "long"),
    "青": ("qīng", "green / blue"),
    "非": ("fēi", "wrong / not"),
    "面": ("miàn", "face"),
    "革": ("gé", "leather"),
    "音": ("yīn", "sound"),
    "飞": ("fēi", "fly"),
    "飛": ("fēi", "fly"),
    "首": ("shǒu", "head"),
    "香": ("xiāng", "fragrant"),
    "高": ("gāo", "tall / high"),
    "鬼": ("guǐ", "ghost / spirit"),
    "黑": ("hēi", "black"),
    "鼻": ("bí", "nose"),
}


def is_hanzi(char: str) -> bool:
    return unicodedata.name(char, "").startswith("CJK UNIFIED IDEOGRAPH")


def clean_hanzi(word: str) -> str:
    """Strip trailing homograph digits (e.g. '花2' -> '花')."""
    return re.sub(r"\d+$", "", (word or "").strip())


def canonical_radical(raw_radical: str, *, keep_variants: bool = False) -> str:
    if not raw_radical or keep_variants:
        return raw_radical
    return RADICAL_CANONICAL_MAP.get(raw_radical, raw_radical)


def load_dictionary(dictionary_path: Path) -> dict[str, dict]:
    if not dictionary_path.exists():
        raise FileNotFoundError(f"Character dictionary not found: {dictionary_path}")
    dictionary: dict[str, dict] = {}
    with dictionary_path.open(encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            entry = json.loads(line)
            ch = entry.get("character")
            if ch:
                dictionary[ch] = entry
    return dictionary


def load_vocabulary(input_path: Path, levels: set[str] | None = None) -> list[dict]:
    records: list[dict] = []
    with input_path.open(encoding="utf-8-sig", newline="") as source:
        for line_number, row in enumerate(csv.reader(source, delimiter="\t"), 1):
            if not row or all(not cell.strip() for cell in row):
                continue
            if line_number == 1 and row[0].strip().lower() in {"word", "hanzi"}:
                continue
            if len(row) < 5 or not row[0].strip():
                raise ValueError(f"Invalid five-column vocabulary row at line {line_number}: {row!r}")
            word, pinyin, pos, meaning, level = (cell.strip() for cell in row[:5])
            if levels and level.lower() not in levels:
                continue
            records.append(
                dict(
                    id=len(records),
                    word=word,
                    clean_word=clean_hanzi(word),
                    pinyin=pinyin,
                    part_of_speech=pos,
                    meaning=meaning,
                    level=level,
                )
            )
    return records


def resolve_radical_metadata(
    rad_key: str,
    variants: list[str],
    dictionary: dict[str, dict],
) -> tuple[str, str]:
    if rad_key in RADICAL_INFO:
        return RADICAL_INFO[rad_key]
    for candidate in [rad_key, *variants]:
        dict_entry = dictionary.get(candidate)
        if dict_entry:
            pinyin_list = dict_entry.get("pinyin") or []
            definition = (dict_entry.get("definition") or "").strip()
            if pinyin_list or definition:
                return ("/".join(pinyin_list), definition)
    return ("", "")


def build_radical_groups(
    records: list[dict],
    dictionary: dict[str, dict],
    *,
    match_mode: str = "any",
    keep_variants: bool = False,
    min_words: int = 2,
) -> dict:
    """Group words by shared character radical.

    match_mode:
      - 'any': group a word under every radical used by any Hanzi character in the word
      - 'first': group each word only under its first Hanzi character's radical
      - 'single': include only single-character vocabulary words
    """
    radical_entries: dict[str, list[dict]] = defaultdict(list)
    radical_chars: dict[str, set[str]] = defaultdict(set)
    radical_variants: dict[str, set[str]] = defaultdict(set)
    word_radicals: list[dict] = []
    missing_characters: set[str] = set()

    for rec in records:
        hanzi_chars = [c for c in rec["clean_word"] if is_hanzi(c)]
        if not hanzi_chars:
            continue
        if match_mode == "single" and len(hanzi_chars) != 1:
            continue

        target_chars = hanzi_chars[:1] if match_mode == "first" else hanzi_chars
        char_breakdown = []
        matched_radicals_in_order: list[str] = []

        for ch in target_chars:
            d_entry = dictionary.get(ch)
            raw_rad = (d_entry.get("radical") or "").strip() if d_entry else ""
            if not raw_rad:
                missing_characters.add(ch)
                continue
            rad_key = canonical_radical(raw_rad, keep_variants=keep_variants)
            radical_variants[rad_key].add(raw_rad)
            radical_chars[rad_key].add(ch)
            char_breakdown.append(
                dict(character=ch, radical=rad_key, raw_radical=raw_rad)
            )
            if rad_key not in matched_radicals_in_order:
                matched_radicals_in_order.append(rad_key)

        for rad_key in matched_radicals_in_order:
            radical_entries[rad_key].append(rec)

        word_radicals.append(
            dict(
                word=rec["word"],
                pinyin=rec["pinyin"],
                part_of_speech=rec["part_of_speech"],
                meaning=rec["meaning"],
                level=rec["level"],
                radicals=matched_radicals_in_order,
                character_radicals=char_breakdown,
            )
        )

    groups_out = []
    for rad_key, members in radical_entries.items():
        unique_words = list(dict.fromkeys(m["clean_word"] for m in members))
        if len(unique_words) < min_words:
            continue
        variants = sorted(radical_variants[rad_key], key=lambda x: (x != rad_key, x))
        rad_pinyin, rad_meaning = resolve_radical_metadata(rad_key, variants, dictionary)
        display_forms = (
            rad_key
            if len(variants) == 1 and variants[0] == rad_key
            else f"{rad_key} ({'/'.join(v for v in variants if v != rad_key)})"
            if rad_key in variants
            else f"{rad_key} ({'/'.join(variants)})"
        )
        groups_out.append(
            dict(
                radical=rad_key,
                variants=variants,
                display=display_forms,
                pinyin=rad_pinyin,
                meaning=rad_meaning,
                character_count=len(radical_chars[rad_key]),
                characters=sorted(radical_chars[rad_key]),
                word_count=len(unique_words),
                entry_count=len(members),
                words=unique_words,
                entries=[
                    dict(
                        word=m["word"],
                        pinyin=m["pinyin"],
                        part_of_speech=m["part_of_speech"],
                        meaning=m["meaning"],
                        level=m["level"],
                    )
                    for m in members
                ],
            )
        )

    # Sort largest radical groups first, breaking ties by radical code point
    groups_out.sort(key=lambda g: (-g["word_count"], g["radical"]))

    return dict(
        radicals=groups_out,
        word_radicals=word_radicals,
        missing_characters=sorted(missing_characters),
    )


def write_outputs(
    grouped: dict,
    input_path: Path,
    dictionary_path: Path,
    output_dir: Path,
    *,
    match_mode: str,
    keep_variants: bool,
    min_words: int,
) -> tuple[Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / "word-radicals.json"
    tsv_path = output_dir / "word-radicals.tsv"

    by_word: dict[str, list[str]] = {}
    for wr in grouped["word_radicals"]:
        w = clean_hanzi(wr["word"])
        if w not in by_word:
            by_word[w] = list(wr["radicals"])
        else:
            for rad in wr["radicals"]:
                if rad not in by_word[w]:
                    by_word[w].append(rad)

    compact_radicals = [
        dict(
            radical=g["radical"],
            variants=g["variants"],
            pinyin=g["pinyin"],
            meaning=g["meaning"],
            characters=g["characters"],
            words=g["words"],
        )
        for g in grouped["radicals"]
    ]

    payload = dict(
        metadata=dict(
            input=input_path.name,
            input_sha256=hashlib.sha256(input_path.read_bytes()).hexdigest(),
            dictionary=dictionary_path.name,
            dictionary_sha256=hashlib.sha256(dictionary_path.read_bytes()).hexdigest(),
            dictionary_source="https://github.com/skishore/makemeahanzi",
            dictionary_license="LGPL-3.0-or-later",
            match_mode=match_mode,
            keep_variants=keep_variants,
            min_words=min_words,
            vocabulary_rows=len(grouped["word_radicals"]),
            radical_group_count=len(compact_radicals),
            missing_characters=grouped["missing_characters"],
        ),
        radicals=compact_radicals,
        by_word=by_word,
    )
    json_path.write_text(
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )

    with tsv_path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, delimiter="\t")
        writer.writerow(
            [
                "radical",
                "variants",
                "radical_pinyin",
                "radical_meaning",
                "word",
                "pinyin",
                "part_of_speech",
                "meaning",
                "level",
            ]
        )
        for group in grouped["radicals"]:
            variants_str = ",".join(group["variants"])
            for entry in group["entries"]:
                writer.writerow(
                    [
                        group["radical"],
                        variants_str,
                        group["pinyin"],
                        group["meaning"],
                        entry["word"],
                        entry["pinyin"],
                        entry["part_of_speech"],
                        entry["meaning"],
                        entry["level"],
                    ]
                )

    return json_path, tsv_path


def format_radical_bullets(
    groups: list[dict],
    filter_radicals: set[str] | None = None,
    sample_limit: int = 15,
) -> str:
    normalized_filter = None
    if filter_radicals:
        normalized_filter = set(filter_radicals) | {
            RADICAL_CANONICAL_MAP.get(r, r) for r in filter_radicals
        }

    lines = []
    for group in groups:
        if normalized_filter and not (
            group["radical"] in normalized_filter
            or any(v in normalized_filter for v in group["variants"])
        ):
            continue
        words = group["words"]
        shown_list = words if sample_limit <= 0 else words[:sample_limit]
        shown = "，".join(shown_list)
        suffix = (
            f" … (+{len(words) - sample_limit} more)"
            if sample_limit > 0 and len(words) > sample_limit
            else ""
        )
        gloss = f" [{group['meaning']}]" if group["meaning"] else ""
        lines.append(
            f"- {group['display']}{gloss} ({len(words)} words, {group['character_count']} chars): {shown}{suffix}"
        )
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--input",
        type=Path,
        default=ROOT / "data/hsk-1-4-words.tsv",
        help="Path to 5-column vocabulary TSV (word, pinyin, pos, meaning, level).",
    )
    parser.add_argument(
        "--dictionary",
        type=Path,
        default=ROOT / "data/character-source/dictionary.jsonl",
        help="Path to Make Me a Hanzi dictionary.jsonl.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=ROOT / "data",
        help="Directory to write word-radicals.json and word-radicals.tsv.",
    )
    parser.add_argument(
        "--level",
        nargs="*",
        default=None,
        help="Optional HSK level filter, e.g. --level hsk-1 hsk-2",
    )
    parser.add_argument(
        "--radical",
        nargs="*",
        default=None,
        help="Optional radical(s) to display (accepts base or variant, e.g. --radical 足 ⻊ 氵).",
    )
    parser.add_argument(
        "--match-mode",
        choices=("any", "first", "single"),
        default="any",
        help="'any' (default): any character in word; 'first': first character only; 'single': 1-char words only.",
    )
    parser.add_argument(
        "--keep-variants",
        action="store_true",
        help="Keep positional radical forms (e.g. 亻 vs 人, 氵 vs 水, ⻊ vs 足) as separate groups.",
    )
    parser.add_argument(
        "--min-words",
        type=int,
        default=2,
        help="Minimum distinct words required to emit a radical group (default: 2; use 1 for all).",
    )
    parser.add_argument(
        "--sample-limit",
        type=int,
        default=15,
        help="Max words shown per radical in console summary (0 = show all).",
    )
    parser.add_argument(
        "--no-write",
        action="store_true",
        help="Print radical groups to stdout without writing output files.",
    )
    args = parser.parse_args()

    level_filter = {lvl.lower() for lvl in args.level} if args.level else None
    dictionary = load_dictionary(args.dictionary)
    records = load_vocabulary(args.input, levels=level_filter)
    grouped = build_radical_groups(
        records,
        dictionary,
        match_mode=args.match_mode,
        keep_variants=args.keep_variants,
        min_words=args.min_words,
    )

    if not args.no_write:
        json_path, tsv_path = write_outputs(
            grouped,
            args.input,
            args.dictionary,
            args.output_dir,
            match_mode=args.match_mode,
            keep_variants=args.keep_variants,
            min_words=args.min_words,
        )
        print(
            f"Processed {len(grouped['word_radicals'])} entries into "
            f"{len(grouped['radicals'])} radical groups "
            f"(min_words={args.min_words}, match_mode={args.match_mode}, "
            f"missing_chars={len(grouped['missing_characters'])})."
        )
        print(f"Wrote: {json_path}")
        print(f"Wrote: {tsv_path}\n")

    filter_rads = set(args.radical) if args.radical else None
    output_text = format_radical_bullets(
        grouped["radicals"],
        filter_radicals=filter_rads,
        sample_limit=args.sample_limit,
    )
    if filter_rads:
        print(output_text)
    else:
        lines = output_text.splitlines()
        preview = "\n".join(lines[:25])
        extra = f"\n… (+{len(lines) - 25} more radical groups; pass --radical or inspect word-radicals.tsv)" if len(lines) > 25 else ""
        print(preview + extra)


if __name__ == "__main__":
    main()
