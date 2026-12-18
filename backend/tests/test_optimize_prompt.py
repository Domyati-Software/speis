import base64
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts.dspy_opt.cli_lms import (
    normalize_agy_usage,
    normalize_claude_usage,
    parse_agy_json,
    render_agy_prompt,
    render_claude_stream_input,
)
from scripts.dspy_opt.scoring import (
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


def test_parse_agy_json_handles_leading_output() -> None:
    raw = 'some warning line\n{"status": "SUCCESS", "response": "OK"}\n'
    assert parse_agy_json(raw) == {"status": "SUCCESS", "response": "OK"}


def test_normalize_agy_usage_satisfies_lm15_invariants() -> None:
    normalized = normalize_agy_usage(
        {
            "input_tokens": 4632,
            "cache_read_tokens": 38001,
            "output_tokens": 172,
            "thinking_tokens": 93,
            "total_tokens": 4804,
        }
    )
    assert normalized == {
        "input_tokens": 42633,
        "output_tokens": 172,
        "total_tokens": 42805,
        "cache_read_tokens": 38001,
        "reasoning_tokens": 93,
    }


def test_normalize_claude_usage_satisfies_lm15_invariants() -> None:
    normalized = normalize_claude_usage(
        {
            "inputTokens": 1200,
            "cacheCreationInputTokens": 300,
            "cacheReadInputTokens": 500,
            "outputTokens": 450,
        }
    )
    assert normalized == {
        "input_tokens": 2000,
        "output_tokens": 450,
        "total_tokens": 2450,
        "cache_read_tokens": 500,
        "cache_write_tokens": 300,
    }


def test_dspy_reader_matches_compact_schema_and_renders_cli_prompts(tmp_path: Path) -> None:
    dspy = pytest.importorskip("dspy")
    from dspy._vendor.lm15.types import (  # pyright: ignore[reportMissingImports]
        ImagePart,
        Message,
        TextPart,
    )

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

    img_bytes = b"\xff\xd8\xff\xe0test-jpeg"
    req = SimpleNamespace(
        system="System rules.",
        messages=[
            Message.user(
                [
                    TextPart("Read this: "),
                    ImagePart(media_type="image/jpeg", data=base64.b64encode(img_bytes).decode()),
                ]
            )
        ],
    )
    prompt_text, written = render_agy_prompt(req, tmp_path)
    assert len(written) == 1
    assert written[0].read_bytes() == img_bytes
    assert str(written[0]) in prompt_text
    assert "read_file" in prompt_text

    system_prompt, blocks, has_images = render_claude_stream_input(req)
    assert system_prompt == "System rules."
    assert has_images is True
    assert blocks[0] == {"type": "text", "text": "Read this: "}
    assert blocks[1]["type"] == "image"
    assert blocks[1]["source"]["media_type"] == "image/jpeg"
    assert base64.standard_b64decode(blocks[1]["source"]["data"]) == img_bytes
