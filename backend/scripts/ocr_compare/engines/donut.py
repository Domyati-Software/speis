"""Donut fine-tuned on CORD v2 (naver-clova-ix/donut-base-finetuned-cord-v2), a page engine on CPU.

Donut does not read lines. It generates CORD's parse of a receipt, which this adapter turns into
the page format, in the order Donut generated it:

- an item (`nm`, `cnt`, `price`, the ones present) becomes one line, those values joined by two
  spaces; a sub-item (`sub_nm`, `sub_cnt`, `sub_price`) becomes its own line after it;
- a sub-total or total price becomes a labelled line: `subtotal_price` → `ZWISCHENSUMME  …`,
  `discount_price` → `RABATT`, `tax_price` → `STEUER`, `service_price` → `SERVICE`,
  `othersvc_price` and `etc` and `total_etc` → `SONSTIGES`, `total_price` → `SUMME`,
  `cashprice` → `BAR`, `creditcardprice` → `KARTE`, `emoneyprice` → `E-GELD`,
  `changeprice` → `RÜCKGELD`, `menuqty_cnt` → `STÜCK`;
- other CORD fields (`unitprice`, `num`, `discountprice`, …) are dropped;
- when Donut's output has no tags at all, token2json returns it as `text_sequence`, kept as
  one line.

Values are kept exactly as Donut generated them. CORD has no slot for the store name, date or tax
ids, so those appear only when Donut files them as an item. CORD is Indonesian receipts, so poor
results on German ones are the model's, not the adapter's.

Settings: the model card's task prompt `<s_cord-v2>`, the processor's own input size (1280 high
by 960 wide, aspect kept and padded), greedy decoding up to the decoder's 768 positions, float32.
The photo's EXIF orientation is applied; Donut does not rotate a sideways photo itself."""

import io
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()

MODEL = "naver-clova-ix/donut-base-finetuned-cord-v2"
REVISION = "8003d433113256b4ce3a0f5bf604b29ff78a7451"
PROMPT = "<s_cord-v2>"

ITEM = ("nm", "cnt", "price")
SUB_ITEM = ("sub_nm", "sub_cnt", "sub_price")
LABELS = {
    "subtotal_price": "ZWISCHENSUMME",
    "discount_price": "RABATT",
    "tax_price": "STEUER",
    "service_price": "SERVICE",
    "othersvc_price": "SONSTIGES",
    "etc": "SONSTIGES",
    "total_price": "SUMME",
    "cashprice": "BAR",
    "creditcardprice": "KARTE",
    "emoneyprice": "E-GELD",
    "changeprice": "RÜCKGELD",
    "menuqty_cnt": "STÜCK",
    "total_etc": "SONSTIGES",
}


def load():
    import torch
    from transformers import DonutProcessor, VisionEncoderDecoderModel

    torch.set_num_threads(THREADS)
    processor = DonutProcessor.from_pretrained(MODEL, revision=REVISION)
    model = VisionEncoderDecoderModel.from_pretrained(MODEL, revision=REVISION).eval()
    return processor, model


def page(engine, images):
    import torch
    from PIL import Image, ImageOps

    processor, model = engine
    (content,) = images
    image = ImageOps.exif_transpose(Image.open(io.BytesIO(content))).convert("RGB")
    pixels = processor(image, return_tensors="pt").pixel_values
    prompt = processor.tokenizer(PROMPT, add_special_tokens=False, return_tensors="pt").input_ids
    with torch.inference_mode():
        out = model.generate(
            pixels,
            decoder_input_ids=prompt,
            max_length=model.decoder.config.max_position_embeddings,
            pad_token_id=processor.tokenizer.pad_token_id,
            eos_token_id=processor.tokenizer.eos_token_id,
            use_cache=True,
            num_beams=1,
            bad_words_ids=[[processor.tokenizer.unk_token_id]],
        )
    sequence = processor.batch_decode(out)[0]
    sequence = sequence.replace(processor.tokenizer.eos_token, "")
    sequence = sequence.replace(processor.tokenizer.pad_token, "")
    sequence = sequence.split(PROMPT, 1)[-1]
    parse = processor.token2json(sequence)
    print(f"donut parse: {parse}", file=sys.stderr)
    return "\n".join(lines(parse))


def lines(parse):
    """CORD's parse as page lines, in the order Donut generated them; see the module docstring.
    Donut on foreign receipts often nests fields in the wrong group (an item under `total`, a
    `changeprice` inside an item, a list with no `menu` key), so every dict is read the same way
    wherever it sits: its item line first, then its labelled prices, then what it nests."""
    out = []
    if isinstance(parse, list):
        for entry in parse:
            out += lines(entry)
        return out
    if not isinstance(parse, dict):
        return out
    out += joined(parse, ITEM)
    out += joined(parse, SUB_ITEM)
    for key, value in parse.items():
        if key in LABELS:
            out += [f"{LABELS[key]}  {v}" for v in values(value)]
        elif key == "text_sequence":
            out += values(value)
        elif isinstance(value, dict | list):
            out += lines(value)
    return out


def values(value):
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    if isinstance(value, list):
        return [v.strip() for v in value if isinstance(v, str) and v.strip()]
    return []


def joined(item, fields):
    parts = [v for f in fields for v in values(item.get(f))]
    return ["  ".join(parts)] if parts else []


serve(load, page=page)
