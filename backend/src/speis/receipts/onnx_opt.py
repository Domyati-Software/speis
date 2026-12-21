"""Protobuf wire-level optimization for PP-OCRv6 recognition ONNX models.

Slices unused non-Latin columns out of the final CTC linear layer while keeping a small set of
high-norm CJK sink columns so upside-down junk still loses softmax mass (keeping scores below
`photo.SURE`). Appends in-graph ArgMax and ReduceMax so inference returns compact (B, T) arrays
instead of the full class probability tensor.
"""

from __future__ import annotations

from typing import Any

import numpy as np

_SINK_COUNT = 64
_KEEP_SYMBOLS = frozenset("×÷µ€™®©°·•–—…„“”‚‘’Ωαβγμ✓✔✗✘")  # noqa: RUF001


def _read_varint(buf: bytes, i: int) -> tuple[int, int]:
    shift = val = 0
    while True:
        b = buf[i]
        i += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, i
        shift += 7


def _encode_varint(val: int) -> bytes:
    if val < 0:
        val &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _encode_field_bytes(field_no: int, data: bytes) -> bytes:
    return _encode_varint((field_no << 3) | 2) + _encode_varint(len(data)) + data


def _encode_field_varint(field_no: int, val: int) -> bytes:
    return _encode_varint(field_no << 3) + _encode_varint(val)


def _iter_fields(buf: bytes) -> list[tuple[int, int, Any, bytes]]:
    out: list[tuple[int, int, Any, bytes]] = []
    i, n = 0, len(buf)
    while i < n:
        start = i
        tag, i = _read_varint(buf, i)
        fno, wire = tag >> 3, tag & 7
        if wire == 0:
            v, i = _read_varint(buf, i)
            out.append((fno, wire, v, buf[start:i]))
        elif wire == 1:
            v = buf[i : i + 8]
            i += 8
            out.append((fno, wire, v, buf[start:i]))
        elif wire == 2:
            ln, i = _read_varint(buf, i)
            v = buf[i : i + ln]
            i += ln
            out.append((fno, wire, v, buf[start:i]))
        elif wire == 5:
            v = buf[i : i + 4]
            i += 4
            out.append((fno, wire, v, buf[start:i]))
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire}")
    return out


def _read_metadata_chars(model_bytes: bytes) -> list[str]:
    for fno, wire, val, _ in _iter_fields(model_bytes):
        if fno == 14 and wire == 2:
            key = ""
            value: str = ""
            for mfno, _, mval, _ in _iter_fields(val):
                if mfno == 1:
                    key = mval.decode("utf-8")
                elif mfno == 2:
                    value = mval.decode("utf-8")
            if key == "character":
                return list(value.splitlines())
    raise ValueError("ONNX model metadata missing 'character' entry")


def _parse_tensor(buf: bytes) -> tuple[str, list[int], int, bytes]:
    name = ""
    dims: list[int] = []
    dtype = 0
    raw = b""
    for fno, wire, val, _ in _iter_fields(buf):
        if fno == 1 and wire == 0:
            dims.append(val)
        elif fno == 1 and wire == 2:
            j = 0
            while j < len(val):
                d, j = _read_varint(val, j)
                dims.append(d)
        elif fno == 2:
            dtype = val
        elif fno == 8:
            name = val.decode("utf-8")
        elif fno == 9:
            raw = val
    return name, dims, dtype, raw


def _rewrite_tensor(buf: bytes, new_dims: list[int], new_raw: bytes) -> bytes:
    parts = bytearray()
    wrote_dims = False
    wrote_raw = False
    for fno, _wire, _val, span in _iter_fields(buf):
        if fno == 1:
            if not wrote_dims:
                for d in new_dims:
                    parts += _encode_field_varint(1, d)
                wrote_dims = True
        elif fno == 9:
            if not wrote_raw:
                parts += _encode_field_bytes(9, new_raw)
                wrote_raw = True
        else:
            parts += span
    if not wrote_raw:
        parts += _encode_field_bytes(9, new_raw)
    return bytes(parts)


def _attr_int(name: str, val: int) -> bytes:
    return (
        _encode_field_bytes(1, name.encode("utf-8"))
        + _encode_field_varint(3, val)
        + _encode_field_varint(20, 2)
    )


def _attr_ints(name: str, vals: list[int]) -> bytes:
    data = bytearray(_encode_field_bytes(1, name.encode("utf-8")))
    for v in vals:
        data += _encode_field_varint(8, v)
    data += _encode_field_varint(20, 7)
    return bytes(data)


def _make_node(
    op_type: str,
    name: str,
    inputs: list[str],
    outputs: list[str],
    attrs: list[bytes],
) -> bytes:
    data = bytearray()
    for inp in inputs:
        data += _encode_field_bytes(1, inp.encode("utf-8"))
    for out in outputs:
        data += _encode_field_bytes(2, out.encode("utf-8"))
    data += _encode_field_bytes(3, name.encode("utf-8"))
    data += _encode_field_bytes(4, op_type.encode("utf-8"))
    for attr in attrs:
        data += _encode_field_bytes(5, attr)
    return bytes(data)


def _make_value_info(name: str, elem_type: int) -> bytes:
    tt = _encode_field_varint(1, elem_type)
    tp = _encode_field_bytes(1, tt)
    return _encode_field_bytes(1, name.encode("utf-8")) + _encode_field_bytes(2, tp)


def _make_int64_init(name: str, values: list[int]) -> bytes:
    arr = np.asarray(values, dtype=np.int64)
    return (
        _encode_field_varint(1, len(values))
        + _encode_field_varint(2, 7)
        + _encode_field_bytes(8, name.encode("utf-8"))
        + _encode_field_bytes(9, arr.tobytes())
    )


def _get_opset_version(model_bytes: bytes) -> int:
    for fno, wire, val, _ in _iter_fields(model_bytes):
        if fno == 8 and wire == 2:
            domain = ""
            ver = 0
            for ofno, _, oval, _ in _iter_fields(val):
                if ofno == 1:
                    domain = oval.decode("utf-8")
                elif ofno == 2:
                    ver = oval
            if domain in ("", "ai.onnx"):
                return ver
    return 0


def _is_receipt_char(ch: str) -> bool:
    if len(ch) != 1:
        return True
    cp = ord(ch)
    if 0x20 <= cp <= 0x7E or 0xA0 <= cp <= 0x024F or 0x2000 <= cp <= 0x20CF:
        return True
    return ch in _KEEP_SYMBOLS


def prune_and_fuse_rec_model(
    model_bytes: bytes,
    *,
    sink_count: int = _SINK_COUNT,
) -> tuple[bytes, list[str], int]:
    """Prune unused non-Latin classes from `linear_8` and fuse ArgMax + ReduceMax outputs.

    Returns `(model_bytes, kept_chars, sink_start)` where token indices `>= sink_start` are
    non-Latin softmax sink columns mapped to empty strings.
    """
    raw_chars = _read_metadata_chars(model_bytes)
    full_chars = ["blank", *raw_chars, " "]
    total_classes = len(full_chars)
    opset = _get_opset_version(model_bytes)

    real_keep = [0]
    for idx in range(1, total_classes - 1):
        if _is_receipt_char(full_chars[idx]):
            real_keep.append(idx)
    real_keep.append(total_classes - 1)
    sink_start = len(real_keep)
    kept_chars = [full_chars[i] for i in real_keep]

    out_model = bytearray()
    found_graph = False
    for fno, wire, val, span in _iter_fields(model_bytes):
        if fno != 7 or wire != 2:
            out_model += span
            continue
        found_graph = True

        declared_outputs: list[str] = []
        for gfno, gwire, gval, _ in _iter_fields(val):
            if gfno == 12 and gwire == 2:
                for vfno, _, vval, _ in _iter_fields(gval):
                    if vfno == 1:
                        declared_outputs.append(vval.decode("utf-8"))
                        break
        if len(declared_outputs) != 1:
            raise ValueError(
                f"Expected exactly 1 graph output in rec model, found {len(declared_outputs)}"
            )
        graph_out = declared_outputs[0]

        keep_indices = real_keep
        if sink_count > 0:
            w_arr = None
            for gfno, gwire, gval, _ in _iter_fields(val):
                if gfno == 5 and gwire == 2:
                    tname, tdims, tdt, traw = _parse_tensor(gval)
                    if tname == "linear_8.w_0":
                        if tdt != 1 or len(tdims) != 2 or tdims[1] != total_classes:
                            raise ValueError(
                                f"Unexpected linear_8.w_0 shape {tdims} "
                                f"(expected [*, {total_classes}])"
                            )
                        w_arr = np.frombuffer(traw, dtype=np.float32).reshape(tdims)
                        break
            if w_arr is not None:
                keep_set = set(real_keep)
                others = [i for i in range(total_classes) if i not in keep_set]
                if others:
                    norms = np.linalg.norm(w_arr[:, others], axis=0)
                    top_pos = np.argsort(norms)[-sink_count:]
                    sinks = [others[int(p)] for p in top_pos]
                    keep_indices = [*real_keep, *sinks]
                    # Sink columns absorb non-Latin softmax mass without emitting junk glyphs.
                    kept_chars = [*kept_chars, *([""] * len(sinks))]

        idx_arr = np.asarray(keep_indices, dtype=np.int64)
        out_graph = bytearray()
        softmax_out = ""
        found_w = False
        found_b = False

        for gfno, gwire, gval, gspan in _iter_fields(val):
            if gfno == 1 and gwire == 2:
                op = ""
                outs: list[str] = []
                for nfno, _, nval, _ in _iter_fields(gval):
                    if nfno == 2:
                        outs.append(nval.decode("utf-8"))
                    elif nfno == 4:
                        op = nval.decode("utf-8")
                if op == "Softmax" and graph_out in outs:
                    softmax_out = graph_out
                out_graph += gspan
            elif gfno == 5 and gwire == 2:
                tname, tdims, tdt, traw = _parse_tensor(gval)
                if tname == "linear_8.w_0":
                    if tdt != 1 or len(tdims) != 2 or tdims[1] != total_classes:
                        raise ValueError(
                            f"Unexpected linear_8.w_0 shape {tdims} (expected [*, {total_classes}])"
                        )
                    mat = np.frombuffer(traw, dtype=np.float32).reshape(tdims)
                    sliced = np.ascontiguousarray(mat[:, idx_arr])
                    out_graph += _encode_field_bytes(
                        5, _rewrite_tensor(gval, [tdims[0], len(idx_arr)], sliced.tobytes())
                    )
                    found_w = True
                elif tname == "linear_8.b_0":
                    if tdt != 1 or len(tdims) != 1 or tdims[0] != total_classes:
                        raise ValueError(
                            f"Unexpected linear_8.b_0 shape {tdims} (expected [{total_classes}])"
                        )
                    vec = np.frombuffer(traw, dtype=np.float32).reshape(tdims)
                    sliced = np.ascontiguousarray(vec[idx_arr])
                    out_graph += _encode_field_bytes(
                        5, _rewrite_tensor(gval, [len(idx_arr)], sliced.tobytes())
                    )
                    found_b = True
                else:
                    out_graph += gspan
            elif gfno in (12, 13) and gwire == 2:
                continue
            else:
                out_graph += gspan

        if not (softmax_out and found_w and found_b):
            raise ValueError(
                "Unexpected PP-OCRv6 rec graph layout (missing output Softmax or linear_8)"
            )

        out_graph += _encode_field_bytes(
            1,
            _make_node(
                "ArgMax",
                "opt_argmax",
                [softmax_out],
                ["opt_idx"],
                [_attr_int("axis", 2), _attr_int("keepdims", 0)],
            ),
        )
        if opset >= 18:
            out_graph += _encode_field_bytes(5, _make_int64_init("opt_reduce_axes", [2]))
            rm_inputs = [softmax_out, "opt_reduce_axes"]
            rm_attrs = [_attr_int("keepdims", 0)]
        else:
            rm_inputs = [softmax_out]
            rm_attrs = [_attr_ints("axes", [2]), _attr_int("keepdims", 0)]
        out_graph += _encode_field_bytes(
            1,
            _make_node("ReduceMax", "opt_reducemax", rm_inputs, ["opt_prob"], rm_attrs),
        )
        out_graph += _encode_field_bytes(12, _make_value_info("opt_idx", 7))
        out_graph += _encode_field_bytes(12, _make_value_info("opt_prob", 1))
        out_model += _encode_field_bytes(7, bytes(out_graph))

    if not found_graph:
        raise ValueError("ONNX model missing GraphProto")
    return bytes(out_model), kept_chars, sink_start
