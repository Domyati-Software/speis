import csv
import gzip
import json
from pathlib import Path

import pytest

from scripts.learn_products import review
from scripts.product_sources import listings


def snapshot(folder: Path, *products: tuple[str, str, str]) -> Path:
    path = folder / "test.csv.gz"
    with gzip.open(path, "wt", encoding="utf-8", newline="") as file:
        writer = csv.writer(file)
        for i, (brand, name, tag) in enumerate(products):
            code = ("42123002", "42123019")[i]
            writer.writerow([code, name, "", "", brand, "", json.dumps([tag] if tag else [])])
    return path


def rows(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as file:
        return list(csv.DictReader(file, delimiter="\t"))


def test_only_verified_candidates_teach_expansions(tmp_path: Path) -> None:
    data = snapshot(tmp_path, ("Müller", "Doppel-Decker Pudding", "en:puddings"))
    lines = tmp_path / "lines.tsv"
    lines.write_text(
        "store\tprinted\texpected\n"
        "kaufland\tMÜ.DOPPELDECKER\tpudding\n"
        "kaufland\tMÜ.DOPPELDECKER\tpudding\n"
        "kaufland\tMUE DOPPELDECKER 200G\tyogurt|pudding\n"
        "aldi\tMÜ.DOPPELDECKER\tnone\n"
        "rewe\tMÜ.DOPPELDECKER\t\n"
        "rewe\tMÜ\t\n"
    )
    review(listings(data, []), tmp_path, lines)
    results = rows(tmp_path / "receipt_candidates.tsv")
    assert [(r["store"], r["proposed"], r["result"]) for r in results] == [
        ("aldi", "pudding", "wrong"),
        ("kaufland", "pudding", "correct"),
        ("kaufland", "pudding", "correct"),
        ("rewe", "", "abstain"),
        ("rewe", "pudding", "unverified"),
    ]
    assert rows(tmp_path / "abbreviation_pairs.tsv") == [
        dict(
            store="kaufland",
            fragment="mue",
            expansion="mueller",
            food="pudding",
            distinct_lines="2",
            examples="MUE DOPPELDECKER 200G | MÜ.DOPPELDECKER",
        )
    ]


def test_store_offer_can_veto_only_its_own_till(tmp_path: Path) -> None:
    data = snapshot(tmp_path, ("Testmarke", "Pudding Schoko", "en:puddings"))
    lines = tmp_path / "lines.tsv"
    lines.write_text("store\tprinted\naldi\tTESTM. SCHOKO\nrewe\tTESTM. SCHOKO\n")
    titles = tmp_path / "titles.json"
    titles.write_text('{"Testmarke": ["Joghurt Schoko"]}')
    review(listings(data, [("aldi", titles)]), tmp_path, lines)
    assert [(r["store"], r["reason"]) for r in rows(tmp_path / "receipt_candidates.tsv")] == [
        ("aldi", "conflict"),
        ("rewe", "review"),
    ]
    assert not rows(tmp_path / "abbreviation_pairs.tsv")


@pytest.mark.parametrize(
    ("other", "tag", "reason"),
    [
        ("Joghurt Schoko", "en:yogurts", "conflict"),
        ("Shampoo Schoko", "", "non_food"),
        ("Pudding Schoko", "", "no_tags"),
    ],
)
def test_ambiguous_or_missing_votes_abstain(
    tmp_path: Path, other: str, tag: str, reason: str
) -> None:
    data = snapshot(
        tmp_path,
        ("Testmarke", "Pudding Schoko", "en:puddings" if tag else ""),
        ("Testmarke", other, tag),
    )
    lines = tmp_path / "lines.tsv"
    lines.write_text("store\tprinted\texpected\naldi\tTESTM. SCHOKO\tpudding\n")
    review(listings(data, []), tmp_path, lines)
    [result] = rows(tmp_path / "receipt_candidates.tsv")
    assert result["reason"] == reason
    assert result["proposed"] == ""
    assert not rows(tmp_path / "abbreviation_pairs.tsv")


def test_no_labels_means_replay_public_corpus(tmp_path: Path) -> None:
    data = snapshot(tmp_path, ("Müller", "Doppel-Decker Pudding", "en:puddings"))
    review(listings(data, []), tmp_path)
    [candidate] = [
        r
        for r in rows(tmp_path / "receipt_candidates.tsv")
        if r["printed"] == "MÜ.DOPPELDECKER" and r["store"] == "kaufland"
    ]
    assert candidate["result"] == "correct"
    assert candidate["expected"] == "pudding"


def test_a_tag_alone_cannot_suggest_a_food(tmp_path: Path) -> None:
    data = snapshot(tmp_path, ("Testmarke", "Abendzauber", "en:puddings"))
    lines = tmp_path / "lines.tsv"
    lines.write_text("store\tprinted\naldi\tTESTM. ABEND\n")
    review(listings(data, []), tmp_path, lines)
    [result] = rows(tmp_path / "receipt_candidates.tsv")
    assert result["reason"] == "no_name_support"
    assert result["proposed"] == ""


def test_conflicting_confirmations_fail_before_writing(tmp_path: Path) -> None:
    data = snapshot(tmp_path, ("Müller", "Doppel-Decker Pudding", "en:puddings"))
    lines = tmp_path / "lines.tsv"
    lines.write_text(
        "store\tprinted\texpected\n"
        "kaufland\tMÜ.DOPPELDECKER\tpudding\n"
        "kaufland\tMÜ.DOPPELDECKER\tchocolate\n"
    )
    with pytest.raises(ValueError, match="Conflicting labels"):
        review(listings(data, []), tmp_path, lines)
    assert not (tmp_path / "abbreviation_pairs.tsv").exists()
