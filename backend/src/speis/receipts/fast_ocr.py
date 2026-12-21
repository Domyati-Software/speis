"""Direct ONNX Runtime wrapper over RapidOCR's bundled PP-OCRv6 models.

Avoids RapidOCR's per-call float64 normalization, dead box resizing, Shapely polygons,
VisRes instantiation, and full-image perspective warps while preserving its interface.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import onnxruntime
import pyclipper as _pyclipper
from PIL import Image

pyclipper: Any = _pyclipper

_NORM_LUT = (
    np.arange(256, dtype=np.float32) * np.float32(1.0 / 255.0) - np.float32(0.5)
) / np.float32(0.5)
_DILATION_KERNEL = np.ones((2, 2), dtype=np.uint8)
_BOX_SORT_Y_THRESHOLD = 10
_MIN_SIDE_LEN = 30
_MAX_SIDE_LEN = 2000
_MIN_HEIGHT = 30
_WIDTH_HEIGHT_RATIO = 8
_DET_THRESH = 0.3
_DET_BOX_THRESH = 0.5
_DET_MAX_CANDIDATES = 1000
_DET_UNCLIP_RATIO = 1.6
_DET_MIN_SIZE = 3
_REC_IMG_H = 48
_REC_DEFAULT_W = 320
_TEXT_SCORE = 0.5


@dataclass(slots=True)
class OcrResult:
    """Drop-in subset of RapidOCROutput used by `photo.py` and `ocr_compare`."""

    boxes: np.ndarray | None = None
    txts: tuple[str, ...] | None = None
    scores: tuple[float, ...] | None = None

    def __len__(self) -> int:
        return 0 if self.txts is None else len(self.txts)


def _model_dir() -> Path:
    import rapidocr

    return Path(rapidocr.__file__).resolve().parent / "models"


def _session_options(threads: int) -> Any:
    opts = onnxruntime.SessionOptions()
    opts.log_severity_level = 4
    # ONNX keeps a memory plan for each image size seen (~100 MB per turn of a sideways photo).
    opts.enable_cpu_mem_arena = False
    opts.enable_mem_pattern = False
    opts.graph_optimization_level = onnxruntime.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL
    opts.intra_op_num_threads = threads
    opts.inter_op_num_threads = 1
    opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
    # Two 1x1 Conv nodes in PP-OCRv6_det_small hit x86 subnormal assists after GELU.
    opts.add_session_config_entry("session.set_denormal_as_zero", "1")
    return opts


def _to_bgr(img_content: Image.Image | np.ndarray) -> np.ndarray:
    if isinstance(img_content, np.ndarray):
        if img_content.size == 0:
            return img_content
        if img_content.ndim == 2:
            return cv2.cvtColor(img_content, cv2.COLOR_GRAY2BGR)
        if img_content.ndim == 3:
            channels = img_content.shape[2]
            if channels == 1:
                return cv2.cvtColor(img_content, cv2.COLOR_GRAY2BGR)
            if channels == 2:
                return cv2.cvtColor(img_content[:, :, 0], cv2.COLOR_GRAY2BGR)
            if channels == 3:
                return img_content
            if channels == 4:
                return cv2.cvtColor(img_content, cv2.COLOR_BGRA2BGR)
            raise ValueError(f"Unsupported channel count {channels}")
        raise ValueError(f"Unsupported array ndim {img_content.ndim}")
    if img_content.width == 0 or img_content.height == 0:
        return np.empty((0, 0, 3), dtype=np.uint8)
    if img_content.mode != "RGB":
        img_content = img_content.convert("RGB")
    return cv2.cvtColor(np.asarray(img_content), cv2.COLOR_RGB2BGR)


def _resize_to_mult32(img: np.ndarray, h_new: int, w_new: int) -> np.ndarray:
    rh = int(round(h_new / 32) * 32)
    rw = int(round(w_new / 32) * 32)
    if rw <= 0 or rh <= 0:
        raise ValueError(f"invalid resize target {rw}x{rh}")
    return cv2.resize(img, (rw, rh))


def _resize_within_bounds(ori_bgr: np.ndarray) -> tuple[np.ndarray, float, float]:
    h, w = ori_bgr.shape[:2]
    ratio_h = ratio_w = 1.0
    img = ori_bgr
    if max(h, w) > _MAX_SIDE_LEN:
        scale = _MAX_SIDE_LEN / float(max(h, w))
        img = _resize_to_mult32(img, int(h * scale), int(w * scale))
        ratio_h = h / img.shape[0]
        ratio_w = w / img.shape[1]
    h, w = img.shape[:2]
    if min(h, w) < _MIN_SIDE_LEN:
        scale = _MIN_SIDE_LEN / float(min(h, w))
        img = _resize_to_mult32(img, int(h * scale), int(w * scale))
        ratio_h = h / img.shape[0]
        ratio_w = w / img.shape[1]
    return img, ratio_h, ratio_w


def _apply_vertical_padding(img: np.ndarray) -> tuple[np.ndarray, int]:
    h, w = img.shape[:2]
    if h <= _MIN_HEIGHT or (w / h > _WIDTH_HEIGHT_RATIO):
        new_h = max(int(w / _WIDTH_HEIGHT_RATIO), _MIN_HEIGHT) * 2
        pad_top = int(abs(new_h - h) / 2)
        padded = cv2.copyMakeBorder(
            img, pad_top, pad_top, 0, 0, cv2.BORDER_CONSTANT, value=(0, 0, 0)
        )
        return padded, pad_top
    return img, 0


def _order_rect_points(rect: Any) -> tuple[np.ndarray, float]:
    pts = cv2.boxPoints(rect)
    order = np.argsort(pts[:, 0])
    p0, p1, p2, p3 = pts[order[0]], pts[order[1]], pts[order[2]], pts[order[3]]
    if p1[1] > p0[1]:
        tl, bl = p0, p1
    else:
        tl, bl = p1, p0
    if p3[1] > p2[1]:
        tr, br = p2, p3
    else:
        tr, br = p3, p2
    box = np.array([tl, tr, br, bl], dtype=np.float32)
    return box, float(min(rect[1]))


def _box_score_fast(bitmap: np.ndarray, box: np.ndarray) -> float:
    h, w = bitmap.shape[:2]
    xmin = max(0, min(w - 1, math.floor(float(box[:, 0].min()))))
    xmax = max(0, min(w - 1, math.ceil(float(box[:, 0].max()))))
    ymin = max(0, min(h - 1, math.floor(float(box[:, 1].min()))))
    ymax = max(0, min(h - 1, math.ceil(float(box[:, 1].max()))))

    mask = np.zeros((ymax - ymin + 1, xmax - xmin + 1), dtype=np.uint8)
    shifted = np.empty((4, 2), dtype=np.int32)
    shifted[:, 0] = box[:, 0] - xmin
    shifted[:, 1] = box[:, 1] - ymin
    cv2.fillPoly(mask, [shifted], (1,))
    return float(cv2.mean(bitmap[ymin : ymax + 1, xmin : xmax + 1], mask)[0])


def _unclip_rect(box: np.ndarray, rect_size: Sequence[float]) -> np.ndarray:
    rw, rh = float(rect_size[0]), float(rect_size[1])
    area = rw * rh
    length = 2.0 * (rw + rh)
    if length <= 0:
        return box.reshape((-1, 1, 2))
    distance = area * _DET_UNCLIP_RATIO / length
    offset = pyclipper.PyclipperOffset()
    offset.AddPath(box, pyclipper.JT_ROUND, pyclipper.ET_CLOSEDPOLYGON)
    return np.asarray(offset.Execute(distance), dtype=np.float32).reshape((-1, 1, 2))


def _order_points_clockwise(pts: np.ndarray) -> np.ndarray:
    x_order = np.argsort(pts[:, 0])
    left = pts[x_order[:2]]
    right = pts[x_order[2:]]
    if left[0, 1] <= left[1, 1]:
        tl, bl = left[0], left[1]
    else:
        tl, bl = left[1], left[0]
    if right[0, 1] <= right[1, 1]:
        tr, br = right[0], right[1]
    else:
        tr, br = right[1], right[0]
    return np.array([tl, tr, br, bl], dtype=np.float32)


def _sorted_boxes(dt_boxes: np.ndarray) -> np.ndarray:
    if len(dt_boxes) == 0:
        return dt_boxes
    y_coords = dt_boxes[:, 0, 1]
    y_order = np.argsort(y_coords, kind="stable")
    boxes_y = dt_boxes[y_order]
    y_sorted = y_coords[y_order]
    line_ids = np.empty(len(y_sorted), dtype=np.int32)
    line_ids[0] = 0
    if len(y_sorted) > 1:
        line_ids[1:] = np.cumsum((np.diff(y_sorted) >= _BOX_SORT_Y_THRESHOLD).astype(np.int32))
    return boxes_y[np.lexsort((boxes_y[:, 0, 0], line_ids))]


def _crop_box(img: np.ndarray, points: np.ndarray) -> np.ndarray:
    h_img, w_img = img.shape[:2]
    x0 = max(0, min(w_img - 1, math.floor(float(points[:, 0].min()))))
    y0 = max(0, min(h_img - 1, math.floor(float(points[:, 1].min()))))
    x1 = max(x0 + 1, min(w_img, math.ceil(float(points[:, 0].max()))))
    y1 = max(y0 + 1, min(h_img, math.ceil(float(points[:, 1].max()))))
    roi = img[y0:y1, x0:x1]
    shifted = points.astype(np.float32)
    shifted[:, 0] -= x0
    shifted[:, 1] -= y0

    crop_w = max(
        1,
        int(max(np.linalg.norm(shifted[0] - shifted[1]), np.linalg.norm(shifted[2] - shifted[3]))),
    )
    crop_h = max(
        1,
        int(max(np.linalg.norm(shifted[0] - shifted[3]), np.linalg.norm(shifted[1] - shifted[2]))),
    )
    pts_std = np.array(
        [[0.0, 0.0], [crop_w, 0.0], [crop_w, crop_h], [0.0, crop_h]],
        dtype=np.float32,
    )
    matrix = cv2.getPerspectiveTransform(shifted, pts_std)
    dst = cv2.warpPerspective(
        roi,
        matrix,
        (crop_w, crop_h),
        borderMode=cv2.BORDER_REPLICATE,
        flags=cv2.INTER_CUBIC,
    )
    if dst.shape[0] / float(dst.shape[1]) >= 1.5:
        dst = np.rot90(dst)
    return dst


def _normalize_nchw(img_bgr: np.ndarray) -> np.ndarray:
    return np.transpose(_NORM_LUT[img_bgr], (2, 0, 1))


class FastOCR:
    """Lean PP-OCRv6 inference engine backed directly by ONNX Runtime."""

    def __init__(
        self,
        *,
        threads: int,
        det_limit_side_len: int = 1600,
        rec_batch_num: int = 6,
    ) -> None:
        models = _model_dir()
        det_path = models / "PP-OCRv6_det_small.onnx"
        rec_path = models / "PP-OCRv6_rec_small.onnx"
        if not det_path.exists() or not rec_path.exists():
            raise FileNotFoundError(f"Missing bundled RapidOCR models in {models}")
        self.det_limit_side_len = det_limit_side_len
        self.rec_batch_num = rec_batch_num
        self._threads = threads
        self._det_path = str(det_path)
        self._rec_path = str(rec_path)

        self._det_sess: Any = None
        self._det_in = ""
        self._det_out = ""
        self._rec_sess: Any = None
        self._rec_in = ""
        self._rec_outs: list[str] = []
        self._characters: list[str] = []
        self._sink_start = 0

    def _ensure_det(self) -> Any:
        if self._det_sess is None:
            sess = onnxruntime.InferenceSession(
                self._det_path,
                sess_options=_session_options(self._threads),
                providers=["CPUExecutionProvider"],
            )
            self._det_in = sess.get_inputs()[0].name
            self._det_out = sess.get_outputs()[0].name
            self._det_sess = sess
        return self._det_sess

    def _ensure_rec(self) -> Any:
        if self._rec_sess is None:
            from speis.receipts.onnx_opt import prune_and_fuse_rec_model

            raw_bytes = Path(self._rec_path).read_bytes()
            opt_bytes, chars, sink_start = prune_and_fuse_rec_model(raw_bytes)
            sess = onnxruntime.InferenceSession(
                opt_bytes,
                sess_options=_session_options(self._threads),
                providers=["CPUExecutionProvider"],
            )
            self._rec_in = sess.get_inputs()[0].name
            self._rec_outs = [out.name for out in sess.get_outputs()]
            self._characters = chars
            self._sink_start = sink_start
            self._rec_sess = sess
        return self._rec_sess

    def detect(self, img_bgr: np.ndarray) -> tuple[np.ndarray | None, list[float]]:
        sess = self._ensure_det()
        h, w = img_bgr.shape[:2]
        if max(h, w) > self.det_limit_side_len:
            scale = float(self.det_limit_side_len) / max(h, w)
            resized = _resize_to_mult32(img_bgr, int(h * scale), int(w * scale))
        else:
            resized = _resize_to_mult32(img_bgr, h, w)

        tensor = np.ascontiguousarray(_normalize_nchw(resized)[np.newaxis, :])
        pred = sess.run([self._det_out], {self._det_in: tensor})[0][0, 0]
        mask = (pred > _DET_THRESH).astype(np.uint8)
        dilated = cv2.dilate(mask, _DILATION_KERNEL)

        mh, mw = dilated.shape
        contours, _ = cv2.findContours(dilated, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        boxes: list[np.ndarray] = []
        scores: list[float] = []
        sx = w / float(mw)
        sy = h / float(mh)
        for contour in contours[:_DET_MAX_CANDIDATES]:
            rect = cv2.minAreaRect(contour)
            points, sside = _order_rect_points(rect)
            if sside < _DET_MIN_SIZE:
                continue
            score = _box_score_fast(pred, points)
            if score < _DET_BOX_THRESH:
                continue
            expanded = _unclip_rect(points, rect[1])
            if expanded.size == 0:
                continue
            rect2 = cv2.minAreaRect(expanded)
            box, sside = _order_rect_points(rect2)
            if sside < _DET_MIN_SIZE + 2:
                continue
            box[:, 0] = np.clip(np.round(box[:, 0] * sx), 0, w)
            box[:, 1] = np.clip(np.round(box[:, 1] * sy), 0, h)
            box = _order_points_clockwise(box)
            box[:, 0] = np.clip(box[:, 0].astype(np.int32), 0, w - 1)
            box[:, 1] = np.clip(box[:, 1].astype(np.int32), 0, h - 1)
            rw = int(np.linalg.norm(box[0] - box[1]))
            rh = int(np.linalg.norm(box[0] - box[3]))
            if rw <= 3 or rh <= 3:
                continue
            boxes.append(box)
            scores.append(score)
        if not boxes:
            return None, []
        return _sorted_boxes(np.asarray(boxes, dtype=np.float32)), scores

    def _decode_batch(
        self, preds_idx: np.ndarray, preds_prob: np.ndarray
    ) -> list[tuple[str, float]]:
        chars = self._characters
        out: list[tuple[str, float]] = []
        for idx_row, prob_row in zip(preds_idx, preds_prob, strict=True):
            sel = np.ones(len(idx_row), dtype=bool)
            if len(idx_row) > 1:
                sel[1:] = idx_row[1:] != idx_row[:-1]
            sel &= idx_row != 0
            selected_idx = idx_row[sel]
            if len(selected_idx) == 0:
                out.append(("", 0.0))
                continue
            text = "".join(chars[i] for i in selected_idx)
            if not text:
                out.append(("", 0.0))
                continue
            eff_probs = np.where(selected_idx < self._sink_start, prob_row[sel], 0.0)
            score = round(float(eff_probs.mean()), 5)
            out.append((text, score))
        return out

    def recognize_crops(self, img_list: list[np.ndarray]) -> list[tuple[str, float]]:
        if not img_list:
            return []
        sess = self._ensure_rec()
        n = len(img_list)
        if n == 1:
            order = [0]
        else:
            wh = [img.shape[1] / float(img.shape[0]) for img in img_list]
            order = sorted(range(n), key=wh.__getitem__)

        results: list[tuple[str, float]] = [("", 0.0)] * n
        batch_num = self.rec_batch_num
        base_ratio = _REC_DEFAULT_W / float(_REC_IMG_H)
        for beg in range(0, n, batch_num):
            end = min(n, beg + batch_num)
            max_ratio = base_ratio
            for pos in range(beg, end):
                crop = img_list[order[pos]]
                ratio = crop.shape[1] / float(crop.shape[0])
                if ratio > max_ratio:
                    max_ratio = ratio
            target_w = int(_REC_IMG_H * max_ratio)
            batch = np.zeros((end - beg, 3, _REC_IMG_H, target_w), dtype=np.float32)
            for bi, pos in enumerate(range(beg, end)):
                crop = img_list[order[pos]]
                ch, cw = crop.shape[:2]
                resized_w = min(target_w, math.ceil(_REC_IMG_H * (cw / float(ch))))
                resized = cv2.resize(crop, (resized_w, _REC_IMG_H))
                batch[bi, :, :, :resized_w] = _normalize_nchw(resized)
            preds_idx, preds_prob = sess.run(self._rec_outs, {self._rec_in: batch})
            for bi, item in enumerate(self._decode_batch(preds_idx, preds_prob)):
                results[order[beg + bi]] = item
        return results

    def __call__(
        self,
        img_content: Image.Image | np.ndarray,
        use_det: bool = True,
        use_cls: bool = False,
    ) -> OcrResult:
        ori_bgr = _to_bgr(img_content)
        if ori_bgr.size == 0 or ori_bgr.shape[0] == 0 or ori_bgr.shape[1] == 0:
            return OcrResult()
        ori_h, ori_w = ori_bgr.shape[:2]
        img, ratio_h, ratio_w = _resize_within_bounds(ori_bgr)

        if not use_det:
            decoded = self.recognize_crops([img])
            text, score = decoded[0]
            if not text.strip():
                return OcrResult()
            return OcrResult(boxes=None, txts=(text,), scores=(score,))

        img, pad_top = _apply_vertical_padding(img)
        det_boxes, _ = self.detect(img)
        if det_boxes is None:
            return OcrResult()

        crops = [_crop_box(img, box) for box in det_boxes]
        decoded = self.recognize_crops(crops)

        if pad_top:
            det_boxes[:, :, 1] -= pad_top
        if ratio_w != 1.0 or ratio_h != 1.0:
            det_boxes[:, :, 0] *= ratio_w
            det_boxes[:, :, 1] *= ratio_h
        np.clip(det_boxes[:, :, 0], 0, ori_w, out=det_boxes[:, :, 0])
        np.clip(det_boxes[:, :, 1], 0, ori_h, out=det_boxes[:, :, 1])

        out_boxes: list[np.ndarray] = []
        out_txts: list[str] = []
        out_scores: list[float] = []
        for box, (txt, score) in zip(det_boxes, decoded, strict=True):
            if score < _TEXT_SCORE or not txt.strip():
                continue
            out_boxes.append(box)
            out_txts.append(txt)
            out_scores.append(score)

        if not out_txts:
            return OcrResult()
        return OcrResult(
            boxes=np.asarray(out_boxes, dtype=np.float32),
            txts=tuple(out_txts),
            scores=tuple(out_scores),
        )
