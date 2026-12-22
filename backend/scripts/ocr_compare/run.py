"""Read every photographed receipt in the corpus with each OCR engine and record how well the
receipt parses and what the engine costs.

    uv run python -m scripts.ocr_compare.run rapidocr doctr      # from backend/
    uv run python -m scripts.ocr_compare.run --report            # results/*.json → results.md

Each engine runs as its own process (see `protocol.py`), pinned to the same 2 performance cores
with 2 threads, like the 2 vCPU production server, so its memory and CPU time are its own. An
engine that finds boxes replaces RapidOCR inside the production pipeline, `photo_text`, which
turns photos upright, rereads small print and builds lines. An engine that reads whole pages hands
its text straight to the parsers. Both are scored against the corpus's `expected.json` as
`test_corpus.py` scores it."""

import argparse
import base64
import io
import json
import os
import select
import subprocess
import sys
import time
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

import msgspec
from PIL import Image

from speis.receipts import photo
from speis.receipts.stores import PHOTO_PARSERS, parse_text

HERE = Path(__file__).parent
CORPUS = HERE.parents[1] / "tests" / "receipts" / "corpus"
RESULTS = HERE / "results"
VENVS = Path.home() / ".cache" / "speis-ocr-compare"
# Two logical CPUs on separate performance cores of this machine's Core Ultra 9 185H, like the
# production server's 2 vCPUs.
CPUS = {1, 3}
TIMEOUT = 900.0
CLOCK = os.sysconf("SC_CLK_TCK")


def receipts() -> list[Path]:
    """The corpus receipts that are images, as `test_corpus.IMAGES`."""
    return sorted(
        path for path in CORPUS.iterdir() if path.is_dir() and not (path / "receipt.txt").exists()
    )


def images(receipt: Path) -> list[bytes]:
    paths = sorted((p for p in receipt.iterdir() if p.stem.isdigit()), key=lambda p: int(p.stem))
    return [path.read_bytes() for path in paths]


def python_of(engine: str) -> str:
    if engine == "rapidocr":
        return sys.executable
    return str(VENVS / engine / "bin" / "python")


class Remote:
    """An engine process. Called like RapidOCR's engine, so `photo.ocr` and
    `photo.read_total_label` use it unchanged."""

    def __init__(self, engine: str, log: Path) -> None:
        env = {**os.environ, "PYTHONUNBUFFERED": "1"}
        self.process = subprocess.Popen(
            [python_of(engine), "-P", str(HERE / "engines" / f"{engine}.py")],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=log.open("w"),
            env=env,
            text=True,
            preexec_fn=lambda: os.sched_setaffinity(0, CPUS),
        )
        ready = self._answer()
        self.ops: list[str] = ready["ops"]
        self.load_seconds: float = ready["load_seconds"]

    def _answer(self) -> dict[str, Any]:
        assert self.process.stdout
        readable, _, _ = select.select([self.process.stdout], [], [], TIMEOUT)
        if not readable:
            self.process.kill()
            raise TimeoutError
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError(f"engine exited with {self.process.wait()}")
        answer = json.loads(line)
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return answer

    def _ask(self, request: dict[str, Any]) -> dict[str, Any]:
        assert self.process.stdin
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        return self._answer()

    def __call__(self, image: Image.Image, use_det: bool = True, use_cls: bool = False) -> Any:
        buffer = io.BytesIO()
        image.save(buffer, "PNG")
        png = base64.b64encode(buffer.getvalue()).decode()
        found = self._ask({"op": "boxes", "png": png, "det": use_det})["boxes"]
        return Found(
            txts=[text for text, _, _ in found] or None,
            boxes=[box for _, box, _ in found] or None,
            scores=[score for _, _, score in found] or None,
        )

    def page(self, contents: list[bytes]) -> str:
        encoded = [base64.b64encode(content).decode() for content in contents]
        return self._ask({"op": "page", "images": encoded})["text"]

    def cpu_seconds(self) -> float:
        fields = Path(f"/proc/{self.process.pid}/stat").read_text().rsplit(")", 1)[1].split()
        return (int(fields[11]) + int(fields[12])) / CLOCK

    def memory_mb(self) -> dict[str, float]:
        status = dict(
            line.split(":", 1)
            for line in Path(f"/proc/{self.process.pid}/status").read_text().splitlines()
        )
        return {key: int(status[key].split()[0]) / 1024 for key in ("VmRSS", "VmHWM")}

    def close(self) -> None:
        assert self.process.stdin
        self.process.stdin.close()
        try:
            self.process.wait(30)
        except subprocess.TimeoutExpired:
            self.process.kill()


class Found:
    def __init__(self, txts: Any, boxes: Any, scores: Any) -> None:
        self.txts, self.boxes, self.scores = txts, boxes, scores


def score(answer: dict[str, Any], expected: dict[str, Any]) -> dict[str, Any]:
    """Exact as in `test_corpus.py`, and partial credit: rows read exactly, and how close each
    expected name came to the nearest name read."""
    rows = answer.get("rows", [])
    key = lambda row: (row["text"], row["name"], row["units"])  # noqa: E731
    want, got = Counter(map(key, expected["rows"])), Counter(map(key, rows))
    matched = sum((want & got).values())
    names = [row["name"] or "" for row in rows]
    closeness = [
        max((SequenceMatcher(None, row["name"] or "", name).ratio() for name in names), default=0)
        for row in expected["rows"]
    ]
    return {
        "exact": answer.get("store") is not None
        and {"rows": rows, "missing": answer.get("missing")} == expected,
        "rows_expected": sum(want.values()),
        "rows_read": sum(got.values()),
        "rows_matched": matched,
        "name_similarity": sum(closeness) / len(closeness) if closeness else 0.0,
    }


def read(remote: Remote, contents: list[bytes]) -> str:
    """Page engines read each screenshot alone. Their lines are stitched like RapidOCR's."""
    if "page" in remote.ops:
        pages = [
            [photo.PhotoLine(line, []) for line in remote.page([c]).splitlines()] for c in contents
        ]
        return "\n".join(entry.text for entry in photo.stitch(pages))
    return photo.photo_text(contents)


def run(engine: str, only: list[str]) -> dict[str, Any]:
    RESULTS.mkdir(exist_ok=True)
    texts = RESULTS / engine
    texts.mkdir(exist_ok=True)
    remote = Remote(engine, RESULTS / f"{engine}.log")
    after_load = remote.memory_mb()["VmRSS"]
    memory = {"VmHWM": after_load}
    photo.get_engine = lambda: remote
    cases = []
    try:
        for receipt in receipts():
            if only and receipt.name not in only:
                continue
            store = receipt.name.split("-", 1)[0]
            expected = json.loads((receipt / "expected.json").read_text())
            contents = images(receipt)
            cpu, start = remote.cpu_seconds(), time.perf_counter()
            answer: dict[str, Any] = {}
            try:
                text = read(remote, contents)
                (texts / f"{receipt.name}.txt").write_text(text)
                parsed = parse_text(text, PHOTO_PARSERS)
                answer = {
                    "store": parsed.store,
                    "rows": [
                        {"text": row.text, "name": row.name, "units": row.units}
                        for row in parsed.lines
                    ],
                    "missing": msgspec.to_builtins(parsed.missing),
                }
                error = None if parsed.store == store else f"read as {parsed.store}"
            except TimeoutError:
                error = "timeout"
                cases.append({"receipt": receipt.name, "error": error})
                break
            except Exception as failure:
                error = f"{type(failure).__name__}: {failure}"
            if answer.get("store") != store:
                answer = {}
            cases.append(
                {
                    "receipt": receipt.name,
                    "images": len(contents),
                    "seconds": time.perf_counter() - start,
                    "cpu_seconds": remote.cpu_seconds() - cpu,
                    "error": error,
                    **score(answer, expected),
                }
            )
            print(engine, receipt.name, cases[-1], flush=True)
            # The peak only grows, and a crashed engine has no /proc entry left to read.
            if remote.process.poll() is None:
                memory = remote.memory_mb()
    finally:
        remote.close()
    result = {
        "engine": engine,
        "mode": "page" if "page" in remote.ops else "boxes",
        "load_seconds": remote.load_seconds,
        "rss_after_load_mb": after_load,
        "peak_rss_mb": memory["VmHWM"],
        "cases": cases,
    }
    (RESULTS / f"{engine}.json").write_text(json.dumps(result, indent=1))
    return result


def report() -> str:
    rows = [
        "| Engine | Mode | Exact receipts | Rows matched | Name similarity | Wall s/image "
        "| CPU s/image | Load s | RSS after load MB | Peak RSS MB |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for path in sorted(RESULTS.glob("*.json")):
        r = json.loads(path.read_text())
        cases = [c for c in r["cases"] if "rows_expected" in c]
        n_images = sum(c["images"] for c in cases) or 1
        expected = sum(c["rows_expected"] for c in cases) or 1
        rows.append(
            f"| {r['engine']} | {r['mode']} "
            f"| {sum(c['exact'] for c in cases)}/{len(r['cases'])} "
            f"| {sum(c['rows_matched'] for c in cases) / expected:.0%} "
            f"| {sum(c['name_similarity'] for c in cases) / max(len(cases), 1):.2f} "
            f"| {sum(c['seconds'] for c in cases) / n_images:.1f} "
            f"| {sum(c['cpu_seconds'] for c in cases) / n_images:.1f} "
            f"| {r['load_seconds']:.1f} | {r['rss_after_load_mb']:.0f} | {r['peak_rss_mb']:.0f} |"
        )
    table = "\n".join(rows) + "\n"
    (HERE / "results.md").write_text(table)
    return table


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("engines", nargs="*")
    parser.add_argument("--only", nargs="*", default=[], help="receipt folder names")
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()
    for engine in args.engines:
        run(engine, args.only)
    if args.report or args.engines:
        print(report())


if __name__ == "__main__":
    main()
