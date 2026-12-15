# OCR engines on the receipt corpus

This folder compares local OCR engines with RapidOCR, which Speis runs in production. Each engine
reads the 22 photographed receipts in `tests/receipts/corpus` (32 images). The comparison scores
the parsed result against each receipt's `expected.json`, which is what `test_corpus.py` checks.
Each engine runs in its own process and virtual environment. The process is pinned to 2
performance cores with 2 threads, like the 2 vCPU, 8 GB production server.

- Box engines (PaddleOCR, EasyOCR, docTR, Surya) replace RapidOCR inside the production pipeline
  `photo_text`, which handles turning, rereads and line building.
- Page engines (Donut, GOT-OCR 2.0, Qwen2.5-VL) transcribe each image. Their lines go straight to
  the store parsers.

## Results

Measured on 2026-12-15 on an idle Core Ultra 9 185H, one engine at a time. `results.md` holds
the table that `--report` writes from `results/*.json`. Its columns mean:

- Exact receipts: receipts that parse exactly as `expected.json` says, out of the receipts run.
  GOT-OCR 2.0 ran 4 receipts and Qwen2.5-VL 2, since a full run takes 45 minutes and over 2 hours.
- Rows matched: the share of expected rows (text, name and units) that came out exactly.
- Name similarity: for each expected row, how close the nearest name read came, from 0 to 1,
  averaged per receipt.
- Wall s/image and CPU s/image: the time each image took and the CPU seconds the engine process
  spent on it.
- RSS after load and peak RSS: the engine process's memory once its models are loaded, and its
  highest.

## Findings

The decision and what each engine got wrong are in `docs/technical-design.md`, under Receipt
photos.

## Rerun

Each `engines/<name>.setup.sh` builds that engine's venv in `~/.cache/speis-ocr-compare/<name>`
and downloads its weights. RapidOCR uses the backend's own environment. From `backend/`:

    uv run python -m scripts.ocr_compare.run rapidocr paddleocr --only aldi-angled
    uv run python -m scripts.ocr_compare.run --report

Results go to `results/<engine>.json`. The text each engine read goes to
`results/<engine>/<receipt>.txt` and its stderr to `results/<engine>.log`. Git ignores both.
