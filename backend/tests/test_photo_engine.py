from typing import Any

import onnxruntime
import pytest
import rapidocr
from omegaconf import OmegaConf
from rapidocr.inference_engine.onnxruntime.main import OrtInferSession

from speis.receipts import photo


def test_load_engine_tunes_onnx_session_options_once(monkeypatch: pytest.MonkeyPatch) -> None:
    original = OrtInferSession._init_sess_opts
    base_calls = 0
    seen_params: list[dict[str, Any]] = []

    def counting_init_sess_opts(cfg: Any) -> onnxruntime.SessionOptions:
        nonlocal base_calls
        base_calls += 1
        return original(cfg)

    def fake_rapidocr(*, params: dict[str, Any]) -> object:
        seen_params.append(params)
        return object()

    monkeypatch.setattr(OrtInferSession, "_init_sess_opts", staticmethod(counting_init_sess_opts))
    monkeypatch.setattr(photo, "_tuned_session_options", None)
    monkeypatch.setattr(rapidocr, "RapidOCR", fake_rapidocr)

    photo.load_engine()
    first_wrapper = OrtInferSession._init_sess_opts
    photo.load_engine()
    second_wrapper = OrtInferSession._init_sess_opts

    assert second_wrapper is first_wrapper
    assert (
        seen_params
        == [
            {
                "EngineConfig.onnxruntime.intra_op_num_threads": photo.OCR_THREADS,
                "Det.limit_type": "max",
                "Det.limit_side_len": photo.DETECT_EDGE,
            }
        ]
        * 2
    )

    cfg: Any = OmegaConf.create(
        {
            "enable_cpu_mem_arena": False,
            "intra_op_num_threads": -1,
            "inter_op_num_threads": -1,
        }
    )
    options = OrtInferSession._init_sess_opts(cfg)
    assert base_calls == 1
    assert options.enable_mem_pattern is False
    assert options.execution_mode == onnxruntime.ExecutionMode.ORT_SEQUENTIAL
    assert options.inter_op_num_threads == 1
    assert options.get_session_config_entry("session.intra_op.allow_spinning") == "0"
    assert options.get_session_config_entry("session.set_denormal_as_zero") == "1"
