"""GOT-OCR 2.0 (stepfun-ai/GOT-OCR-2.0-hf) in plain-text mode, through its Hugging Face
transformers integration on the CPU. Set up by `gotocr.setup.sh`.

GOT reads 1024 x 1024 views. One view squeezes a whole receipt photo so far that GOT reads it as
scene text: words broken by spaces, no line breaks. CROP_TO_PATCHES turns on GOT's multi-crop
mode for high-resolution images: the processor scales the photo up to a grid of 1024 px tiles
that follows its aspect and adds the whole photo as one more view. The grid can cut a receipt
between its name and price columns, and GOT then reads each tile's lines on their own. Every
view costs about 10 s of CPU, so MAX_PATCHES is 6 rather than the processor's 12. Decoding is
greedy, and MAX_NEW_TOKENS stops the loops GOT sometimes falls into."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1]))
from protocol import THREADS, limit_threads, serve

limit_threads()

import io  # noqa: E402

MODEL = "stepfun-ai/GOT-OCR-2.0-hf"
CROP_TO_PATCHES = True
MAX_PATCHES = 6
# A long receipt is about 60 lines of up to 20 tokens.
MAX_NEW_TOKENS = 2048


def load():
    import torch
    from transformers import AutoModelForImageTextToText, AutoProcessor

    torch.set_num_threads(THREADS)
    model = AutoModelForImageTextToText.from_pretrained(MODEL, dtype=torch.float32).eval()
    processor = AutoProcessor.from_pretrained(MODEL)
    encode = model.model.get_image_features

    def one_view_at_a_time(pixel_values, **kwargs):
        """The vision encoder attends across all 4096 patches of a view, and a batch of 7 views
        peaks near 20 GB. Encoded one by one, the views give the same features."""
        views = [encode(pixel_values=view[None], **kwargs) for view in pixel_values]
        first = views[0]
        first.pooler_output = torch.cat([view.pooler_output for view in views])
        return first

    model.model.get_image_features = one_view_at_a_time
    return model, processor


def page(engine, images):
    import torch
    from PIL import Image, ImageOps

    model, processor = engine
    texts = []
    for content in images:
        image = ImageOps.exif_transpose(Image.open(io.BytesIO(content))).convert("RGB")
        inputs = processor(
            image,
            return_tensors="pt",
            crop_to_patches=CROP_TO_PATCHES,
            max_patches=MAX_PATCHES,
        )
        with torch.inference_mode():
            output = model.generate(
                **inputs,
                do_sample=False,
                tokenizer=processor.tokenizer,
                stop_strings="<|im_end|>",
                max_new_tokens=MAX_NEW_TOKENS,
            )
        new = output[0, inputs["input_ids"].shape[1] :]
        print(
            f"{image.size} -> {inputs['pixel_values'].shape[0]} views, "
            f"{inputs['input_ids'].shape[1]} prompt tokens, {len(new)} new",
            file=sys.stderr,
        )
        texts.append(processor.decode(new, skip_special_tokens=True).strip())
    return "\n".join(texts)


serve(load, page=page)
