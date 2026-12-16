from pathlib import Path

from scripts.rules_vs_model import CACHE, Verdict, compare, receipts
from speis.receipts.lines import ReceiptLine
from speis.receipts.stores import StoreReceipt


def receipt(store: str, *lines: tuple[str, int]) -> StoreReceipt:
    return StoreReceipt([ReceiptLine(name, name, units) for name, units in lines], store=store)


def test_a_receipt_the_rules_refuse_is_a_gap_of_the_store_the_model_names() -> None:
    result = compare(None, receipt("aldi", ("BAUMKUCHEN", 1)))

    assert result.verdict == Verdict.RULES_REFUSED
    assert result.store == "aldi"
    assert result.model_only == ["BAUMKUCHEN x1"]


def test_rules_that_take_a_receipt_and_find_nothing_are_told_apart_from_a_refusal() -> None:
    result = compare(receipt("aldi"), receipt("aldi", ("BAUMKUCHEN", 1)))

    assert result.verdict == Verdict.RULES_EMPTY


def test_no_receipt_for_either_agrees() -> None:
    assert compare(None, receipt("other")).verdict == Verdict.AGREE


def test_the_same_products_and_units_agree_whatever_the_order() -> None:
    rules = receipt("lidl", ("RAHMSPINAT", 2), ("JODSALZ", 1))
    model = receipt("lidl", ("Jodsalz", 1), ("Rahmspinat", 2))

    assert compare(rules, model).verdict == Verdict.AGREE


def test_a_difference_names_the_rows_behind_it() -> None:
    rules = receipt("lidl", ("RAHMSPINAT", 1), ("PFAND 0,25", 1))
    model = receipt("lidl", ("RAHMSPINAT", 2), ("JODSALZ", 1))

    result = compare(rules, model)

    assert result.verdict == Verdict.DIFFER
    assert result.model_only == ["JODSALZ x1"]
    assert result.rules_only == ["PFAND 0,25 x1"]
    assert result.wrong_units == ["RAHMSPINAT: rules x1, model x2"]


def test_the_store_the_rules_found_names_a_receipt_the_model_calls_other() -> None:
    rules = receipt("rewe", ("MILCH", 1))

    assert compare(rules, receipt("other", ("MILCH", 1))).store == "rewe"


def test_a_subfolder_is_one_receipt_of_screenshots_in_order(tmp_path: Path) -> None:
    (tmp_path / "single.jpg").write_bytes(b"x")
    app = tmp_path / "lidl-app"
    app.mkdir()
    for name in ("10.png", "2.png", "1.png"):
        (app / name).write_bytes(b"x")
    (tmp_path / CACHE).mkdir()
    (tmp_path / CACHE / "ocr.jpg").write_bytes(b"x")
    (tmp_path / "notes.json").write_text("{}")

    assert receipts([tmp_path]) == [
        (app, [app / "1.png", app / "2.png", app / "10.png"]),
        (tmp_path / "single.jpg", [tmp_path / "single.jpg"]),
    ]


def test_a_store_receipt_only_the_generic_rules_read_is_a_missed_store() -> None:
    rules = receipt("other", ("RAHMSPINAT", 1))

    assert compare(rules, receipt("lidl", ("Rahmspinat", 1))).verdict == Verdict.STORE_MISSED


def test_a_model_that_sees_no_receipt_agrees_with_rules_that_refuse_it() -> None:
    result = compare(None, None)

    assert (result.verdict, result.store, result.model) == (Verdict.AGREE, "other", 0)


def test_a_model_that_sees_no_receipt_in_what_the_rules_read_refused_it() -> None:
    result = compare(receipt("other", ("Produkt A", 15)), None)

    assert result.verdict == Verdict.MODEL_REFUSED
    assert result.store == "other"
    assert result.rules_only == ["Produkt A x15"]


def test_a_store_without_rules_is_told_apart_from_rules_that_missed() -> None:
    rules = receipt("other", ("LAVERA DUSCHE", 1))

    model = receipt("mueller", ("Lavera Dusche", 1))

    assert compare(rules, model).verdict == Verdict.NO_STORE_RULES
