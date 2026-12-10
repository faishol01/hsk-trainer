import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = ROOT / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

import regenerate_all  # noqa: E402


class RegenerateAllPipelineTests(unittest.TestCase):
    def test_incremental_regeneration_with_new_words_and_grammar(self) -> None:
        dict_path = ROOT / "data" / "character-source" / "dictionary.jsonl"
        self.assertTrue(dict_path.exists(), "dictionary.jsonl must exist")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            data_dir = tmp_dir / "data"
            data_dir.mkdir(parents=True, exist_ok=True)

            # 1. Initial baseline mini-corpus (6 words, 2 grammar patterns, 5 Tatoeba-format sentences)
            words_tsv = data_dir / "hsk-1-4-words.tsv"
            words_tsv.write_text(
                "\n".join(
                    [
                        "猫\tmāo\tnoun\tcat\thsk-1",
                        "狗\tgǒu\tnoun\tdog\thsk-1",
                        "跑\tpǎo\tverb\tto run\thsk-2",
                        "路\tlù\tnoun\troad\thsk-2",
                        "商店\tshāngdiàn\tnoun\tshop, store\thsk-1",
                        "店\tdiàn\tnoun\tshop, inn\thsk-1",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            grammar_tsv = data_dir / "hsk-1-6-grammar.tsv"
            grammar_header = "\t".join(regenerate_all.GRAMMAR_COLUMNS)
            grammar_tsv.write_text(
                "\n".join(
                    [
                        grammar_header,
                        "1\t1.01\tQuestions\t吗\tma\tyes/no particle\t你好吗？\tNǐ hǎo ma?\tHow are you?",
                        "2\t2.01\tAspect\t过\tguo\texperiential aspect\t我去过商店。\tWǒ qùguo shāngdiàn.\tI have been to the store.",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            sentences_tsv = data_dir / "cmn_sen_db_2.tsv"
            sentences_tsv.write_text(
                "\n".join(
                    [
                        "101\t我喜欢猫和狗。\t我喜歡貓和狗。\tWǒ xǐhuan māo hé gǒu.\tI like cats and dogs.",
                        "102\t他在路上跑。\t他在路上跑。\tTā zài lùshang pǎo.\tHe runs on the road.",
                        "103\t这家商店很大。\t這家商店很大。\tZhè jiā shāngdiàn hěn dà.\tThis store is very big.",
                        "104\t动物园里有大熊猫。\t動物園裡有大熊貓。\tDòngwùyuán lǐ yǒu dàxióngmāo.\tThere are giant pandas in the zoo.",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            first = regenerate_all.regenerate_all(
                data_dir=data_dir,
                dictionary_input=dict_path,
            )
            self.assertEqual(first["deduplicated_words"], 6)
            self.assertEqual(first["grammar_entries"], 2)

            initial_vocab = regenerate_all.parse_mjs_json_export(data_dir / "vocabulary.mjs", "data")
            initial_positions = regenerate_all.parse_mjs_json_export(
                data_dir / "initial-positions.mjs", "initialPositions"
            )
            self.assertEqual(len(initial_vocab), 6)
            self.assertEqual(len(initial_positions), 6)

            # 2. Add extra words (6-col numbered new word + duplicate reading for 猫 + 足-radical word 跟)
            #    and an extra grammar entry
            extra_words = tmp_dir / "extra-words.tsv"
            extra_words.write_text(
                "\n".join(
                    [
                        "No\tWord\tPinyin\tPOS\tMeaning\tLevel",
                        "1\t熊猫\txióngmāo\tnoun\tpanda\t3",
                        "2\t跟\tgēn\tpreposition\twith, to follow\tHSK 3",
                        "3\t猫\tmāo\tverb\tto hide indoors\thsk-4",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            extra_grammar = tmp_dir / "extra-grammar.tsv"
            extra_grammar.write_text(
                "\n".join(
                    [
                        grammar_header,
                        "3\t3.05\tPrepositions\t跟……一起\tgēn ... yìqǐ\ttogether with\t我跟他一起跑。\tWǒ gēn tā yìqǐ pǎo.\tI run together with him.",
                    ]
                )
                + "\n",
                encoding="utf-8",
            )

            second = regenerate_all.regenerate_all(
                data_dir=data_dir,
                extra_words=extra_words,
                extra_grammar=extra_grammar,
                dictionary_input=dict_path,
            )
            # 6 original + 3 extra rows = 9 raw rows -> 8 deduplicated (猫 merged!)
            self.assertEqual(second["raw_word_rows"], 9)
            self.assertEqual(second["deduplicated_words"], 8)
            self.assertEqual(second["new_positions_assigned"], 2)
            self.assertEqual(second["grammar_entries"], 3)

            updated_vocab = regenerate_all.parse_mjs_json_export(data_dir / "vocabulary.mjs", "data")
            updated_positions = regenerate_all.parse_mjs_json_export(
                data_dir / "initial-positions.mjs", "initialPositions"
            )
            self.assertEqual(len(updated_vocab), 8)
            self.assertEqual(len(updated_positions), 8)

            # Existing 6 coordinates preserved verbatim at indices 0..5
            self.assertEqual(updated_positions[:6], initial_positions)

            # Duplicate (猫, māo) merged meanings and POS cleanly
            mao_entry = updated_vocab[0]
            self.assertEqual(mao_entry[0], "猫")
            self.assertEqual(mao_entry[2], "noun; verb")
            self.assertEqual(mao_entry[3], "1. cat  2. to hide indoors")

            # Newly added word 熊猫 was normalized to hsk-3, indexed in sentence-index.mjs & sentences-indexed.json
            xiongmao_entry = next(row for row in updated_vocab if row[0] == "熊猫")
            self.assertEqual(xiongmao_entry[4], "hsk-3")

            sent_index = regenerate_all.parse_mjs_json_export(
                data_dir / "sentence-index.mjs", "localSentenceData"
            )
            self.assertEqual(sent_index["byWord"]["熊猫"], [104])
            sent_rows = json.loads((data_dir / "sentences-indexed.json").read_text(encoding="utf-8"))
            self.assertIn("104", sent_rows)
            self.assertIn("熊猫", sent_rows["104"][0])

            # Themes, radicals, shape weights, and word links all reflect the new words
            themes = json.loads((data_dir / "word-themes.json").read_text(encoding="utf-8"))
            self.assertIn("animal", themes["by_word"]["熊猫"])

            radicals = json.loads((data_dir / "word-radicals.json").read_text(encoding="utf-8"))
            self.assertIn("足", radicals["by_word"]["跟"])
            self.assertIn("足", radicals["by_word"]["跑"])
            self.assertIn("足", radicals["by_word"]["路"])

            shape_weights = json.loads(
                (data_dir / "character-shape-weights.json").read_text(encoding="utf-8")
            )
            self.assertIsInstance(shape_weights, dict)

            links_text = (data_dir / "hsk-1-4-word-links.tsv").read_text(encoding="utf-8")
            self.assertIn("猫\t", links_text)
            self.assertIn("\t熊猫\t", links_text)


if __name__ == "__main__":
    unittest.main()
