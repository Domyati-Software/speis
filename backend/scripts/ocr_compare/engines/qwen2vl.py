"""Qwen2.5-VL-3B-Instruct, a vision language model, transcribing a whole receipt photo through
Hugging Face transformers on the CPU. Set up by `qwen2vl.setup.sh`.

The processor scales each photo to between MIN_PIXELS and MAX_PIXELS, keeping its aspect, in
28 px squares that each become one visual token. Decoding is plain greedy: the model's default
repetition penalty of 1.05 is turned off, as receipts repeat the same tokens line after line."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()

import io  # noqa: E402

MODEL = "Qwen/Qwen2.5-VL-3B-Instruct"
# float32: this CPU has no bfloat16 instructions. On 2 cores bfloat16 took 600 s to read the
# prompt of one receipt photo that float32 read in 72 s.
DTYPE = "float32"
# 28 x 28 px per visual token. 1280 tokens is the upper end the model card suggests; a
# 1080 x 2000 screenshot keeps receipt print about 20 px tall at that size.
MIN_PIXELS = 256 * 28 * 28
MAX_PIXELS = 1280 * 28 * 28
# A long receipt is about 60 lines of up to 20 tokens.
MAX_NEW_TOKENS = 2048
# The model writes one space between columns even when asked for two or for a tab.
PROMPT = (
    "Transcribe this German supermarket receipt exactly as printed. Write one output line per "
    "printed line, from top to bottom. When a printed line has several columns, such as an "
    "article name and its price, join them on the same output line with two spaces. Keep every "
    "letter, umlaut, ß, digit, comma, € sign and symbol exactly as printed, and do not correct "
    "or translate anything. Output only the transcribed text: no markdown, no code fences, no "
    "comments."
)


def load():
    import torch
    from transformers import AutoProcessor, Qwen2_5_VLForConditionalGeneration

    torch.set_num_threads(THREADS)
    model = Qwen2_5_VLForConditionalGeneration.from_pretrained(
        MODEL, dtype=getattr(torch, DTYPE)
    ).eval()
    processor = AutoProcessor.from_pretrained(MODEL, min_pixels=MIN_PIXELS, max_pixels=MAX_PIXELS)
    return model, processor


def page(engine, images):
    import torch
    from PIL import Image, ImageOps

    model, processor = engine
    texts = []
    for content in images:
        image = ImageOps.exif_transpose(Image.open(io.BytesIO(content))).convert("RGB")
        messages = [
            {"role": "user", "content": [{"type": "image"}, {"type": "text", "text": PROMPT}]}
        ]
        prompt = processor.apply_chat_template(messages, add_generation_prompt=True)
        inputs = processor(text=[prompt], images=[image], return_tensors="pt")
        with torch.inference_mode():
            output = model.generate(
                **inputs,
                do_sample=False,
                repetition_penalty=1.0,
                max_new_tokens=MAX_NEW_TOKENS,
            )
        new = output[0, inputs["input_ids"].shape[1] :]
        print(
            f"{image.size} -> grid {inputs['image_grid_thw'].tolist()}, "
            f"{inputs['input_ids'].shape[1]} prompt tokens, {len(new)} new",
            file=sys.stderr,
        )
        texts.append(processor.decode(new, skip_special_tokens=True).strip())
    return "\n".join(texts)


serve(load, page=page)
