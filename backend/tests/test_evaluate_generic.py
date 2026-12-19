import pytest

from scripts.evaluate_generic import Score, article_name
from speis.receipts.lines import ReceiptLine


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("111111 APFEL", "APFEL"),
        ("APFEL 111111", "APFEL"),
        ("111111", "111111"),
        ("333333 APFEL", "333333 APFEL"),
        ("BIO 111111 APFEL", "BIO 111111 APFEL"),
        ("111111 BIRNE", "111111 BIRNE"),
    ],
)
def test_article_number_must_match_the_product_at_a_name_boundary(name: str, expected: str) -> None:
    assert article_name(ReceiptLine(name, name, 1), {("111111", "APFEL")}) == expected


@pytest.mark.parametrize(
    ("apfel", "birne", "matches"), [("111111", "222222", 2), ("222222", "111111", 0)]
)
def test_article_aware_score_rejects_swapped_article_numbers(
    apfel: str, birne: str, matches: int
) -> None:
    truth = [
        ReceiptLine("ALDI 111111", "APFEL", 1),
        ReceiptLine("ALDI 222222", "BIRNE", 1),
    ]
    score = Score()
    score.evaluate("receipt", f"EUR\n{apfel} APFEL 1,50\n{birne} BIRNE 0,60\nSumme 2,10", truth)
    assert score.accepted == 1
    assert score.matches == 0
    assert score.article_matches == score.article_exact == matches
