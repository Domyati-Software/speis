import json
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from scripts import optimize_prompt
from scripts.dspy_opt import cli_lms
from scripts.dspy_opt.cli_lms import Call, CliAnswer, flat_prompt, make_lm, usage_of
from scripts.dspy_opt.scoring import (
    EvalSummary,
    ExpectedRow,
    ReceiptCase,
    answer_from_prediction,
    load_photo_cases,
    score_receipt,
    stratified_split,
)
from scripts.optimize_prompt import build_reader, evaluate_reader
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import IMAGES, PROMPT
from speis.receipts.stores import StoreReceipt

NEEDS_DENO = pytest.mark.skipif(
    shutil.which("deno") is None, reason="dspy.Flex runs its code in Deno"
)


def _case(name: str) -> ReceiptCase:
    return ReceiptCase(
        name=name,
        store_prefix=name.split("-", 1)[0],
        image_paths=(Path(f"/tmp/{name}/1.jpg"),),
        expected_rows=(ExpectedRow("MILCH", 1),),
    )


def test_stratified_split_is_deterministic_and_balances_stores() -> None:
    cases = [
        _case("aldi-1"),
        _case("aldi-2"),
        _case("aldi-3"),
        _case("rewe-1"),
        _case("rewe-2"),
        _case("rewe-3"),
        _case("solo-1"),
    ]
    train_a, val_a = stratified_split(cases, val_fraction=0.33, seed=42)
    train_b, val_b = stratified_split(cases, val_fraction=0.33, seed=42)

    assert train_a == train_b
    assert val_a == val_b
    assert {c.name for c in train_a} | {c.name for c in val_a} == {c.name for c in cases}
    assert {c.name for c in train_a}.isdisjoint({c.name for c in val_a})
    assert any(c.store_prefix == "aldi" for c in val_a)
    assert any(c.store_prefix == "rewe" for c in val_a)
    assert any(c.name == "solo-1" for c in train_a)


def test_stratified_split_rejects_invalid_fraction() -> None:
    with pytest.raises(ValueError):
        stratified_split([_case("aldi-1")], val_fraction=1.0)


def test_score_receipt_perfect_match() -> None:
    expected = (ExpectedRow("VOLLMILCH 1L", 2), ExpectedRow("BUTTER", 1))
    predicted = StoreReceipt(
        [
            ReceiptLine("VOLLMILCH 1L", "VOLLMILCH 1L", 2, 119),
            ReceiptLine("BUTTER", "BUTTER", 1, 229),
        ],
        store="rewe",
    )
    result = score_receipt(expected, predicted, "rewe-test")
    assert result.score == pytest.approx(1.0)
    assert result.matched_rows == 2
    assert result.matched_units == 2
    assert result.extra_rows == 0
    assert "Perfect match" in result.feedback


def test_score_receipt_penalizes_wrong_units_and_extra_rows() -> None:
    expected = (ExpectedRow("VOLLMILCH 1L", 2), ExpectedRow("BUTTER", 1))
    predicted = StoreReceipt(
        [
            ReceiptLine("VOLLMILCH 1L", "VOLLMILCH 1L", 1, 119),
            ReceiptLine("PFAND", "PFAND", 1, 25),
        ],
        store="rewe",
    )
    result = score_receipt(expected, predicted, "rewe-err")
    assert result.matched_rows == 1
    assert result.matched_units == 0
    assert result.extra_rows == 1
    assert result.score == pytest.approx(0.4 * 0.5 + 0.4 * 0.0 + 0.2 * 0.5)
    assert "Missed rows: BUTTER x1" in result.feedback
    assert "Wrong units: VOLLMILCH 1L: expected x2, got x1" in result.feedback
    assert "Extra/non-product rows: PFAND x1" in result.feedback


def test_score_receipt_handles_rejected_receipt() -> None:
    expected = (ExpectedRow("MILCH", 1),)
    result = score_receipt(expected, None, "aldi-1")
    assert result.score == 0.0
    assert "is_receipt=False" in result.feedback
    assert score_receipt((), None).score == 1.0


def test_score_receipt_applies_output_token_penalty() -> None:
    expected = (ExpectedRow("MILCH", 1),)
    predicted = StoreReceipt([ReceiptLine("MILCH", "MILCH", 1, 109)], store="aldi")

    under = score_receipt(
        expected, predicted, "aldi-1", output_tokens=500, token_weight=0.1, target_output_tokens=800
    )
    assert under.accuracy == pytest.approx(1.0)
    assert under.score == pytest.approx(1.0)
    assert "Output tokens" not in under.feedback

    over = score_receipt(
        expected,
        predicted,
        "aldi-1",
        output_tokens=1200,
        token_weight=0.1,
        target_output_tokens=800,
    )
    assert over.accuracy == pytest.approx(1.0)
    assert over.score == pytest.approx(0.95)
    assert "Output tokens: 1200" in over.feedback


def test_answer_from_prediction_converts_compact_dict_and_fenced_json() -> None:
    answer = answer_from_prediction({"r": True, "s": "aldi", "l": ["MILCH|2|109"]})
    assert answer is not None
    assert answer.store == "aldi"
    assert [(line.name, line.units, line.unit_price_cents) for line in answer.lines] == [
        ("MILCH", 2, 109)
    ]

    fenced = f"```json\n{json.dumps({'r': True, 's': 'dm', 'l': ['SEIFE|1|95']})}\n```"
    fenced_answer = answer_from_prediction(fenced)
    assert fenced_answer is not None
    assert fenced_answer.store == "dm"
    assert fenced_answer.lines[0].name == "SEIFE"

    assert answer_from_prediction(None) is None
    assert answer_from_prediction({"bad": "shape"}) is None


def test_load_photo_cases_combines_multiple_corpora(tmp_path: Path) -> None:
    a, b = tmp_path / "a", tmp_path / "b"
    for root, name in ((a, "aldi-1"), (b, "spar-1"), (b, "aldi-1")):
        folder = root / name
        folder.mkdir(parents=True)
        (folder / "1.jpg").write_bytes(b"img")
        (folder / "expected.json").write_text(json.dumps({"rows": [{"name": "MILCH", "units": 1}]}))

    cases = load_photo_cases([a, b])
    assert [c.name for c in cases] == ["aldi-1", "spar-1"]


def test_usage_of_satisfies_lm15_invariants() -> None:
    assert usage_of(42633, 172, cache_read=38001, thinking=93) == {
        "input_tokens": 42633,
        "output_tokens": 172,
        "total_tokens": 42805,
        "cache_read_tokens": 38001,
        "cache_write_tokens": 0,
        "reasoning_tokens": 93,
    }
    assert usage_of(100, 10, thinking=50)["output_tokens"] == 50


def test_flat_prompt_materializes_images(tmp_path: Path) -> None:
    img_bytes = b"\xff\xd8\xff\xe0test-jpeg"
    call = Call("m", "System rules.", ["Read this: ", cli_lms.Image(img_bytes, "image/jpeg")])
    prompt_text, written = flat_prompt(call, tmp_path, "<image file: {}>".format)
    assert len(written) == 1
    assert written[0].read_bytes() == img_bytes
    assert f"<image file: {written[0]}>" in prompt_text
    assert "System rules." in prompt_text


def test_dspy_reader_matches_compact_schema() -> None:
    dspy = pytest.importorskip("dspy")

    reader = build_reader(dspy, PROMPT)
    assert reader.predict.signature.instructions == PROMPT

    payload = {"receipt": json.dumps({"r": True, "s": "aldi", "l": ["BIO APFELMUS 360G|1|129"]})}
    lm = dspy.utils.DummyLM([payload])
    example = dspy.Example(
        context=IMAGES,
        images=[],
        expected_rows=(ExpectedRow("BIO APFELMUS 360G", 1),),
        receipt_name="aldi-mock",
    ).with_inputs("context", "images")
    with dspy.context(lm=lm, adapter=dspy.JSONAdapter()):
        summary = evaluate_reader(dspy, reader, [example])
    assert summary.mean_score == pytest.approx(1.0)
    assert summary.matched_rows == 1
    assert summary.matched_units == 1
    assert summary.extra_rows == 0


@pytest.mark.parametrize("flex", [False, pytest.param(True, marks=NEEDS_DENO)])
def test_the_schema_sent_to_the_cli_fits_the_reader(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, flex: bool
) -> None:
    dspy = pytest.importorskip("dspy")
    for name in ("aldi-1", "aldi-2"):
        folder = tmp_path / name
        folder.mkdir()
        Image.new("RGB", (40, 40)).save(folder / "1.jpg")
        rows = [{"name": "MILCH", "units": 1}]
        (folder / "expected.json").write_text(json.dumps({"rows": rows}))
    read = {"r": True, "s": "aldi", "l": ["MILCH|1|119"]}
    summaries: list[EvalSummary] = []

    def run(call: Call, work_dir: Path) -> CliAnswer:
        # Like the real one, it answers in the schema it is given, else as the prompt asks.
        answer = {"receipt": read} if call.schema else {"receipt_json": json.dumps(read)}
        return CliAnswer(json.dumps(answer), usage_of(10, 10), None)

    monkeypatch.setitem(cli_lms.RUNNERS, "claude", run)
    which = shutil.which
    monkeypatch.setattr(shutil, "which", lambda name: which(name) or "/bin/true")
    monkeypatch.setattr(optimize_prompt, "_compile", lambda dspy, baseline, *_: baseline)
    monkeypatch.setattr(
        optimize_prompt, "_print_summary", lambda _, summary: summaries.append(summary)
    )
    monkeypatch.setattr(optimize_prompt, "stratified_split", lambda cases, *_: (cases, cases))

    with dspy.context(disable_history=True):
        optimize_prompt.main(["--corpus", str(tmp_path), *(["--flex"] if flex else [])])

    assert [summary.matched_rows for summary in summaries] == [2, 2]


@pytest.mark.parametrize("model_id", ["gemini/gemini-2.5-flash", "anthropic/claude-haiku-4-5"])
def test_make_lm_rejects_api_key_model_ids(model_id: str) -> None:
    with pytest.raises(SystemExit, match="Not a CLI model"):
        make_lm(SimpleNamespace(), model_id)
