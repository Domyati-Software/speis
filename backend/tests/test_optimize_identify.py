import json
import shutil
from pathlib import Path

import pytest

from scripts.dspy_opt.cli_lms import CliAnswer
from scripts.dspy_opt.identify_cases import (
    CatalogView,
    IdentifyCase,
    LabelledLine,
    feedback,
    hide_foods,
    load_receipts,
    mean_score,
    quoted_lines,
    score_case,
    score_line,
    split_test,
)
from scripts.dspy_opt.identify_task import IdentifyTask, Spent, with_cost
from scripts.dspy_opt.variety import variety_faults
from scripts.optimize_identify import (
    Accuracy,
    accuracy,
    build_identifier,
    gain,
    instructions_in,
    make_metric,
    to_examples,
    worth_keeping,
)
from speis.foods.catalog import load_catalog
from speis.receipts.identify import (
    CatalogFoodAnswer,
    Identified,
    NewFoodAnswer,
    NotCovered,
    lines_text,
    system_text,
)


def line(name: str, label: str = "none") -> LabelledLine:
    return LabelledLine(name, frozenset(label.split("|")) - {"none"})


def case(name: str, *lines: LabelledLine) -> IdentifyCase:
    return IdentifyCase(name, name.split("-", 1)[0], lines)


def view(*hidden: str) -> CatalogView:
    """The real catalog with exactly the foods `hidden` out of the model's sight."""
    labels = case("aldi-1", *(line(key, key) for key in hidden))
    return hide_foods(load_catalog(), [labels], fraction=1.0)


def test_corpus_lines_carry_every_valid_food_or_none(tmp_path: Path) -> None:
    folder = tmp_path / "corpus" / "rewe-ebon"
    folder.mkdir(parents=True)
    rows = [{"name": name} for name in ("GOUDA SCH.", "TRAGETASCHE", "GOUDA SCH.")]
    (folder / "expected.json").write_text(json.dumps({"rows": rows}))
    (tmp_path / "labels.tsv").write_text("GOUDA SCH.\tgouda|cheese_sliced\nTRAGETASCHE\tnone\n")

    assert load_receipts(tmp_path / "corpus") == [
        case("rewe-ebon", line("GOUDA SCH.", "gouda|cheese_sliced"), line("TRAGETASCHE"))
    ]


def test_the_optimizer_gets_no_line_of_a_test_receipt_and_no_line_twice() -> None:
    receipts = [
        case("aldi-1", line("MILCH", "milk"), line("BROT", "bread")),
        case("aldi-2", line("BROT", "bread"), line("SALZ", "salt")),
        case("rewe-1", line("SALZ", "salt"), line("MILCH", "milk")),
        case("rewe-test", line("MILCH", "milk"), line("REIS", "rice")),
    ]

    test, rest = split_test(receipts, ["rewe-test"])

    assert test == [receipts[3]]
    assert rest == [
        case("aldi-1", line("BROT", "bread")),
        case("aldi-2", line("SALZ", "salt")),
    ]


def test_long_receipts_become_even_examples_of_at_most_twelve_lines() -> None:
    receipt = case("kaufland-1", *(line(f"ARTIKEL {n}") for n in range(25)))

    _, rest = split_test([receipt], [])

    assert [len(part.lines) for part in rest] == [8, 8, 9]
    assert [part.store_prefix for part in rest] == ["kaufland"] * 3
    assert tuple(row for part in rest for row in part.lines) == receipt.lines


def test_a_test_receipt_must_exist() -> None:
    with pytest.raises(ValueError, match="rewe-typo"):
        split_test([case("rewe-1", line("MILCH", "milk"))], ["rewe-typo"])


def test_hidden_foods_are_a_repeatable_tenth_of_the_labelled_ones() -> None:
    catalog = load_catalog()
    keys = [food.key for food in catalog.foods[:50]]
    receipts = [case("aldi-1", *(line(key, key) for key in keys))]

    first = hide_foods(catalog, receipts, seed=3)

    assert len(first.hidden) == 5
    assert first.hidden <= set(keys)
    assert {food.key for food in first.shown.foods} == {
        food.key for food in catalog.foods
    } - first.hidden
    assert hide_foods(catalog, receipts, seed=3).hidden == first.hidden
    assert hide_foods(catalog, receipts, seed=4).hidden != first.hidden


@pytest.mark.parametrize(
    ("label", "answer", "score"),
    [
        pytest.param("milk", CatalogFoodAnswer("milk"), 1, id="right food"),
        pytest.param("butter|milk", CatalogFoodAnswer("milk"), 1, id="either right food"),
        pytest.param("milk", CatalogFoodAnswer("butter"), 0.5, id="wrong food, right category"),
        pytest.param("milk", NewFoodAnswer("dairy", "Rohmilch"), 0.5, id="new, but in the catalog"),
        pytest.param("milk", CatalogFoodAnswer("salt"), 0, id="wrong category"),
        pytest.param("milk", NotCovered(), 0, id="none for a food"),
        pytest.param("milk", None, 0, id="unanswered"),
        pytest.param("none", NotCovered(), 1, id="right none"),
        pytest.param("none", CatalogFoodAnswer("milk"), 0, id="food for a none"),
        pytest.param("none", None, 0, id="unanswered none"),
        pytest.param("yogurt", NewFoodAnswer("dairy", "Joghurt"), 1, id="hidden food as new"),
        pytest.param("yogurt", NewFoodAnswer("fruit", "Joghurt"), 0, id="new, wrong category"),
        pytest.param("yogurt", CatalogFoodAnswer("milk"), 0.5, id="near food for a hidden one"),
        pytest.param("yogurt|milk", CatalogFoodAnswer("milk"), 1, id="the food left in sight"),
        pytest.param("yogurt|milk", NewFoodAnswer("dairy", "X"), 0.5, id="new beside a right food"),
    ],
)
def test_line_score(label: str, answer: Identified | None, score: float) -> None:
    assert score_line(line("ZEILE", label), answer, view("yogurt")).score == score


def test_feedback_names_each_wrong_line_with_both_answers() -> None:
    receipt = case(
        "aldi-1",
        line("H-MILCH", "milk"),
        line("ERDB.JOGH", "yogurt"),
        line("SPUELMITTEL"),
        line("MEERSALZ", "salt"),
    )
    answers: dict[str, Identified] = {
        "H-MILCH": CatalogFoodAnswer("milk"),
        "ERDB.JOGH": CatalogFoodAnswer("milk"),
        "SPUELMITTEL": NewFoodAnswer("dairy", "Spülmittel"),
    }

    scores = score_case(receipt, answers, view("yogurt"))

    assert mean_score(scores) == pytest.approx((1 + 0.5 + 0 + 0) / 4)
    said = feedback(scores).splitlines()
    assert len(said) == 3
    assert said[0].startswith("ERDB.JOGH: answered milk, right is new|dairy|")
    assert said[1] == "SPUELMITTEL: answered new|dairy|Spülmittel, right is none"
    assert said[2].startswith("MEERSALZ: answered no usable answer, right is salt (")


@pytest.mark.parametrize(
    ("instructions", "quoted"),
    [
        ("Milch is a dairy word.\nDecode ERD. as strawberry.", []),
        ("Decode words: `almighurt  erd.` is a yogurt.", ["ALMIGHURT ERD."]),
        ("KERZEN -> none", ["KERZEN"]),
        ("Candles (Kerzen) are household goods.", []),
        ("SEITAN = tofu", ["SEITAN"]),
        ("ALMIGHURT ERD.X is no quote", []),
    ],
)
def test_instructions_that_quote_a_training_line_with_its_food_are_found(
    instructions: str, quoted: list[str]
) -> None:
    lines = [line("ALMIGHURT ERD.", "yogurt"), line("KERZEN"), line("SEITAN", "tofu")]

    found = quoted_lines(instructions, lines, load_catalog())

    assert [row.name for row in found] == quoted


def run(strict: float) -> Accuracy:
    return Accuracy(strict, strict, 100, 0, {})


def test_accuracy_counts_lines_and_a_near_food_only_by_category() -> None:
    catalog = view("yogurt")
    receipt = case("aldi-1", line("A", "milk"), line("B", "milk"), line("C", "yogurt"), line("D"))
    answers: dict[str, Identified] = {
        "A": CatalogFoodAnswer("milk"),
        "B": CatalogFoodAnswer("butter"),
        "C": NewFoodAnswer("dairy", "Joghurt"),
    }

    result = accuracy(score_case(receipt, answers, catalog), catalog)

    assert (result.strict, result.category, result.unanswered) == (0.5, 0.75, 1)
    assert result.by_kind == {"food": 0.5, "new": 1.0, "none": 0.0}


@pytest.mark.parametrize(
    ("model", "check", "keep"),
    [
        pytest.param([0.86, 0.87, 0.88], [0.70, 0.71, 0.72], True, id="better, check equal"),
        pytest.param([0.81, 0.82, 0.83], [0.70, 0.71, 0.72], False, id="within the spread"),
        pytest.param([0.86, 0.87, 0.88], [0.60, 0.61, 0.62], False, id="check worse"),
        pytest.param([0.86, 0.87, 0.88], [0.69, 0.70, 0.71], True, id="check worse by chance"),
    ],
)
def test_new_instructions_at_the_same_cost_must_beat_the_spread_between_repeats(
    model: list[float], check: list[float], keep: bool
) -> None:
    before = [run(value) for value in (0.80, 0.81, 0.82)]
    check_before = [run(value) for value in (0.70, 0.71, 0.72)]

    kept = worth_keeping(
        gain(before, [run(value) for value in model]),
        gain(check_before, [run(value) for value in check]),
        cost=1.0,
    )

    assert kept is keep


@pytest.mark.parametrize(
    ("rise", "cost", "keep"),
    [
        pytest.param(0.05, 1.2, True, id="better for a little more"),
        pytest.param(0.05, 1.3, False, id="better but too dear"),
        pytest.param(0.0, 0.85, True, id="as good and cheaper"),
        pytest.param(0.0, 0.95, False, id="as good and hardly cheaper"),
        pytest.param(-0.05, 0.5, False, id="cheap but worse"),
    ],
)
def test_cost_decides_with_accuracy(rise: float, cost: float, keep: bool) -> None:
    assert worth_keeping((rise, 0.02), (0.0, 0.02), cost) is keep


def test_cost_counts_prompt_and_output_at_their_prices() -> None:
    spent = Spent(calls=1, prompt_chars=3_500_000, output_tokens=2_000_000)

    assert spent.dollars((1.5, 7.5)) == pytest.approx(1.5 + 2 * 7.5)


def test_an_equally_right_answer_scores_higher_when_it_is_cheaper() -> None:
    scores = [with_cost(0.9, dollars, 1.0, 0.1) for dollars in (0.5, 1.0, 2.0)]

    assert scores == sorted(scores, reverse=True)
    assert len(set(scores)) == 3
    assert with_cost(0.9, 5.0, 1.0, 0.0) == 0.9


@pytest.mark.parametrize(
    ("printed", "food", "variety", "fault"),
    [
        ("TRAUB.DUN.KERNL.", "grapes", "Dunkel kernlos", None),
        ("TRAUB.DUN.KERNL.", "grapes", "Rot", None),
        ("MA.GAT RINDFLEISCH", "soup", "Maggi Guten Appetit Rindfleisch", None),
        ("SCHLAGSAH. LF 32%", "cream", "Laktosefrei 32 %", None),
        ("MILCH", "milk", "", None),
        ("DR.OETK.VANILLE", "pudding", "Dr. Oetker Vanille", None),
        ("TRAUB.DUN.KERNL.", "grapes", "TRAUB.DUN.KERNL.", "till text"),
        ("TRAUB.DUN.KERNL.", "grapes", "Dun. kernlos", "till text"),
        ("SCHMAND LF 24%", "schmand", "Fettreduziert", "does not say"),
        ("TRAUBEN 500G KERNLOS", "grapes", "Kernlos 500 g", "size"),
        ("BUTTER", "butter", "Butter", "repeats"),
        ("KAESE", "gouda", "K" + "a" * 60, "longer"),
    ],
)
def test_variety_faults(printed: str, food: str, variety: str, fault: str | None) -> None:
    [found] = [row for row in load_catalog().foods if row.key == food]

    faults = variety_faults(printed, "rewe", found, variety)

    assert (fault is None and not faults) or (fault is not None and fault in "; ".join(faults))


def test_a_variety_moves_the_score_of_a_right_food_only() -> None:
    receipt = case(
        "rewe-1",
        line("TRAUB.DUN.KERNL.", "grapes"),
        line("TRAUB.HELL KERNL.", "grapes"),
        line("TRAUBEN KERNLOS", "grapes"),
        line("H-MILCH LF", "milk"),
        line("TRAGETASCHE"),
    )
    rows = [
        "1|grapes|Dunkel kernlos",
        "2|grapes|",
        "3|grapes|KERNLOS",
        "4|salt|Laktosefrei",
        "5|none",
    ]

    scores = IdentifyTask(view("yogurt"), variety=True).score(receipt, json.dumps({"l": rows}))

    assert [row.score for row in scores] == pytest.approx([1, 0.9, 0.8, 0, 1])
    assert accuracy(scores, view("yogurt")).strict == 0.8
    assert accuracy(scores, view("yogurt")).variety == pytest.approx(0.5)


@pytest.mark.parametrize(
    ("source", "instructions"),
    [
        ("self.p = dspy.Predict(dspy.Signature('a -> b', 'Decode ' 'it. '))", "Decode it."),
        ("p = dspy.Predict(dspy.Signature('a -> b', instructions='Decode.'))", "Decode."),
        ("class Lines(dspy.Signature):\n    'Decode.'\n    a: str = dspy.InputField()", "Decode."),
        ("p = dspy.Predict('a -> b')", None),
        ("dspy.Signature('a -> b', 'One.')\ndspy.Signature('b -> c', 'Two.')", None),
        ("dspy.Signature('a -> b', f'Decode {x}.')", None),
        ("def broken(", None),
    ],
)
def test_only_a_source_with_one_instruction_text_can_be_used(
    source: str, instructions: str | None
) -> None:
    assert instructions_in(source) == instructions


@pytest.mark.skipif(shutil.which("deno") is None, reason="dspy.Flex runs its code in Deno")
def test_the_model_is_sent_productions_prompt_and_nothing_else() -> None:
    dspy = pytest.importorskip("dspy")
    catalog = view("yogurt")
    receipt = case("rewe-1", line("H-MILCH", "milk"), line("ERDB.JOGH", "yogurt"))
    sent: list[tuple[str, str]] = []

    def ask(system: str, user: str) -> CliAnswer:
        sent.append((system, user))
        usage: dict[str, int | None] = {"input_tokens": 1, "output_tokens": 1, "total_tokens": 2}
        return CliAnswer('{"l": ["1|milk", "2|none"]}', usage, None)

    [example] = to_examples(dspy, [receipt])
    task = IdentifyTask(catalog)
    program = build_identifier(dspy, "Decode the lines.", task, ask)
    with dspy.context(disable_history=True):
        answer = program(**example.inputs())

    assert sent == [
        (
            system_text(catalog.shown, "Decode the lines."),
            lines_text("rewe", ["H-MILCH", "ERDB.JOGH"]),
        )
    ]
    assert make_metric(dspy, task, (1.0, 1.0), 0.0)(example, answer).score == 0.5
    assert (answer.spent.calls, answer.spent.output_tokens) == (1, 1)
    assert instructions_in(program.flex.module_src) == "Decode the lines."
