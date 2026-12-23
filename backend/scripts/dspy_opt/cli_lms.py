"""Local subscription CLI adapters (`claude/<model>` and `agy/<model>`) for DSPy."""

from __future__ import annotations

import base64
import json
import mimetypes
import shutil
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any, NamedTuple

from speis.receipts.model_read import SCHEMA

AGY_PREFIX = "agy/"
CLAUDE_PREFIX = "claude/"
DEFAULT_MODEL = "claude/haiku"
DEFAULT_REFLECTION_MODEL = "agy/gemini-4-neon-medium"
CLI_TIMEOUT_SECONDS = 180
RECEIPT_WRAPPER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"receipt": SCHEMA},
    "required": ["receipt"],
    "additionalProperties": False,
}


def require_dspy() -> Any:
    try:
        import dspy  # pyright: ignore[reportMissingImports]
    except ImportError as error:
        raise SystemExit(
            "dspy is not installed. Run with: uv run --group dspy python -m <script>"
        ) from error
    return dspy


def image_part_bytes(part: Any) -> tuple[bytes, str]:
    media_type = getattr(part, "media_type", None) or "image/jpeg"
    data = getattr(part, "data", None)
    if data:
        return base64.b64decode(data), media_type
    url = getattr(part, "url", None)
    if isinstance(url, str) and url.startswith("data:") and "," in url:
        header, encoded = url.split(",", 1)
        if ";" in header:
            media_type = header[5:].split(";", 1)[0] or media_type
        return base64.b64decode(encoded), media_type
    path = getattr(part, "path", None)
    if path is not None:
        return Path(path).read_bytes(), media_type
    raise ValueError(f"Unsupported ImagePart with no inline data or path: {part!r}")


def render_agy_prompt(request: Any, work_dir: Path) -> tuple[str, list[Path]]:
    """Render an lm15 Request into a single prompt string and materialized image files."""
    sections: list[str] = []
    image_paths: list[Path] = []
    if request.system is not None:
        if isinstance(request.system, str):
            sections.append(request.system)
        else:
            sections.append("".join(getattr(p, "text", "") for p in request.system))

    for message in request.messages:
        chunks: list[str] = []
        for part in message.parts:
            text = getattr(part, "text", None)
            if text is not None:
                chunks.append(text)
            elif type(part).__name__ == "ImagePart":
                raw, media_type = image_part_bytes(part)
                ext = mimetypes.guess_extension(media_type) or ".jpg"
                if ext == ".jpe":
                    ext = ".jpg"
                img_path = work_dir / f"receipt_{len(image_paths) + 1}{ext}"
                img_path.write_bytes(raw)
                image_paths.append(img_path)
                chunks.append(f"<image file: {img_path}>")
        if chunks:
            prefix = f"[{message.role}]\n" if len(request.messages) > 1 else ""
            sections.append(prefix + "".join(chunks))

    if image_paths:
        listed = ", ".join(str(p) for p in image_paths)
        sections.append(
            f"Use read_file to inspect these image file(s) in order: {listed}. "
            "Do not edit files or call any other tools. "
            "Respond ONLY with the requested output format."
        )
    else:
        sections.append("Do not call any tools. Respond ONLY with the requested output format.")
    return "\n\n".join(sections), image_paths


def normalize_agy_usage(usage_raw: dict[str, Any]) -> dict[str, int | None]:
    """Normalize `agy` usage to lm15 invariants (input includes cache, output >= thinking)."""
    raw_in = usage_raw.get("input_tokens")
    cache_read = usage_raw.get("cache_read_tokens")
    raw_out = usage_raw.get("output_tokens")
    thinking = usage_raw.get("thinking_tokens")

    cache_read_int = int(cache_read) if cache_read is not None else None
    thinking_int = int(thinking) if thinking is not None else None
    input_tokens = None if raw_in is None else int(raw_in) + (cache_read_int or 0)
    output_tokens = None if raw_out is None else max(int(raw_out), thinking_int or 0)
    total_tokens = (
        None if input_tokens is None or output_tokens is None else input_tokens + output_tokens
    )
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": total_tokens,
        "cache_read_tokens": cache_read_int,
        "reasoning_tokens": thinking_int,
    }


def parse_agy_json(stdout: str) -> dict[str, Any]:
    text = stdout.strip()
    if not text:
        raise RuntimeError("agy returned empty stdout")
    for line in reversed(text.splitlines()):
        line = line.strip()
        if line.startswith("{") and line.endswith("}"):
            return json.loads(line)
    return json.loads(text)


def render_claude_stream_input(request: Any) -> tuple[str | None, list[dict[str, Any]], bool]:
    """Convert an lm15 Request into `(system_prompt, content_blocks, has_images)` for `claude`."""
    system_prompt: str | None = None
    if request.system is not None:
        if isinstance(request.system, str):
            system_prompt = request.system
        else:
            system_prompt = "".join(getattr(p, "text", "") for p in request.system)

    blocks: list[dict[str, Any]] = []
    has_images = False
    for message in request.messages:
        if len(request.messages) > 1:
            blocks.append({"type": "text", "text": f"[{message.role}]\n"})
        for part in message.parts:
            text = getattr(part, "text", None)
            if text is not None:
                blocks.append({"type": "text", "text": text})
            elif type(part).__name__ == "ImagePart":
                raw, media_type = image_part_bytes(part)
                has_images = True
                blocks.append(
                    {
                        "type": "image",
                        "source": {
                            "type": "base64",
                            "media_type": media_type,
                            "data": base64.standard_b64encode(raw).decode(),
                        },
                    }
                )
    return system_prompt, blocks, has_images


def normalize_claude_usage(usage_raw: dict[str, Any]) -> dict[str, int | None]:
    """Normalize `claude` stream-json `modelUsage` entry to lm15 Usage invariants."""
    raw_in = int(usage_raw.get("inputTokens", 0))
    cache_create = int(usage_raw.get("cacheCreationInputTokens", 0))
    cache_read = int(usage_raw.get("cacheReadInputTokens", 0))
    out_tokens = int(usage_raw.get("outputTokens", 0))
    input_tokens = raw_in + cache_create + cache_read
    return {
        "input_tokens": input_tokens,
        "output_tokens": out_tokens,
        "total_tokens": input_tokens + out_tokens,
        "cache_read_tokens": cache_read,
        "cache_write_tokens": cache_create,
    }


class CliAnswer(NamedTuple):
    text: str
    usage: dict[str, int | None]
    id: str | None


def run_claude(
    model: str,
    system: str | None,
    blocks: list[dict[str, Any]],
    *,
    schema: dict[str, Any] | None = None,
    effort: str | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
) -> CliAnswer:
    """One `claude -p` call without tools or settings. `system` replaces Claude Code's own."""
    payload = {"type": "user", "message": {"role": "user", "content": blocks}}
    cmd = [
        "claude",
        "-p",
        "--model",
        model,
        "--tools",
        "",
        "--setting-sources",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--verbose",
    ]
    if system:
        cmd += ["--system-prompt", system]
    if schema is not None:
        cmd += ["--json-schema", json.dumps(schema)]
    if effort is not None:
        cmd += ["--effort", effort]
    proc = subprocess.run(
        cmd,
        input=json.dumps(payload) + "\n",
        text=True,
        capture_output=True,
        timeout=timeout,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()[-500:]
        raise RuntimeError(f"claude exited with {proc.returncode}: {detail}")
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    result = next((e for e in events if e.get("type") == "result"), None)
    if result is None or result.get("is_error"):
        raise RuntimeError(f"claude call failed: {str(result)[:500]}")
    if schema is not None and result.get("structured_output") is not None:
        text = json.dumps(result["structured_output"], ensure_ascii=False)
    else:
        text = str(result.get("result", "")).strip()
    usage = next(iter((result.get("modelUsage") or {}).values()), {})
    return CliAnswer(text, normalize_claude_usage(usage), result.get("session_id"))


def run_agy(
    model: str,
    prompt: str,
    work_dir: Path,
    *,
    schema: dict[str, Any] | None = None,
    read_files: bool = False,
    timeout: int = CLI_TIMEOUT_SECONDS,
) -> CliAnswer:
    """One `agy -p` call in `work_dir`. agy puts its own system text before `prompt` and has no
    setting against it. Without `read_files` it is refused every tool that needs permission."""
    cmd = [
        "agy",
        "--model",
        model,
        "--output-format",
        "json",
        "--disable-slash-commands",
        "--print-timeout",
        f"{timeout}s",
    ]
    if read_files:
        cmd.append("--dangerously-skip-permissions")
    if schema is not None:
        cmd += ["--json-schema", json.dumps(schema)]
    cmd.append(f"-p={prompt}")
    proc = subprocess.run(
        cmd,
        cwd=work_dir,
        text=True,
        capture_output=True,
        timeout=timeout + 30,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()[-500:]
        raise RuntimeError(f"agy exited with {proc.returncode}: {detail}")
    payload = parse_agy_json(proc.stdout)
    if payload.get("status") != "SUCCESS":
        raise RuntimeError(f"agy call failed: {payload}")
    if payload.get("structured_output") is not None:
        text = json.dumps(payload["structured_output"], ensure_ascii=False)
    else:
        text = str(payload.get("response", "")).strip()
    usage = normalize_agy_usage(payload.get("usage") or {})
    return CliAnswer(text, usage, payload.get("conversation_id"))


def ask_cli(
    model_id: str,
    system: str,
    user: str,
    *,
    schema: dict[str, Any] | None = None,
    effort: str | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
) -> CliAnswer:
    """`claude/<model>` or `agy/<model>` asked with exactly these texts, nothing added here. agy
    takes no system text, so there it opens the prompt, and its model names hold the effort."""
    if model_id.startswith(CLAUDE_PREFIX):
        return run_claude(
            model_id.removeprefix(CLAUDE_PREFIX),
            system,
            [{"type": "text", "text": user}],
            schema=schema,
            effort=effort,
            timeout=timeout,
        )
    if model_id.startswith(AGY_PREFIX) and effort is None:
        with tempfile.TemporaryDirectory(prefix="speis-dspy-agy-") as tmp:
            return run_agy(
                model_id.removeprefix(AGY_PREFIX),
                f"{system}\n\n{user}",
                Path(tmp),
                schema=schema,
                timeout=timeout,
            )
    raise SystemExit(f"Not a CLI model: {model_id} with effort {effort}")


def _make_claude_lm(
    dspy: Any, claude_model: str, timeout: int = CLI_TIMEOUT_SECONDS, cache: bool = True
) -> Any:
    if shutil.which("claude") is None:
        raise SystemExit("`claude` CLI was not found on PATH.")

    from dspy._vendor.lm15.result import (  # pyright: ignore[reportMissingImports]
        response_to_events,
    )
    from dspy._vendor.lm15.types import (  # pyright: ignore[reportMissingImports]
        Message,
        Response,
        TextPart,
        Usage,
    )

    class ClaudeCliEngine:
        def __init__(self, model_name: str, call_timeout: int) -> None:
            self.model_name = model_name
            self.call_timeout = call_timeout

        def complete(self, request: Any) -> Any:
            system_prompt, blocks, has_images = render_claude_stream_input(request)
            wants_receipt = has_images and "`receipt` (PredictedReceipt)" in (system_prompt or "")
            answer = run_claude(
                self.model_name,
                system_prompt,
                blocks,
                schema=RECEIPT_WRAPPER_SCHEMA if wants_receipt else None,
                timeout=self.call_timeout,
            )
            return Response(
                id=answer.id,
                model=f"{CLAUDE_PREFIX}{self.model_name}",
                message=Message.assistant([TextPart(answer.text)]),
                finish_reason="stop",
                usage=Usage(**answer.usage),
            )

        def stream(self, request: Any) -> Any:
            return response_to_events(self.complete(request))

        def close(self) -> None:
            pass

    class ClaudeCliLM(dspy.BaseLM):
        def __init__(self, model_name: str, call_timeout: int, cache: bool = True) -> None:
            self._claude_model = model_name
            self._call_timeout = call_timeout
            super().__init__(
                f"{CLAUDE_PREFIX}{model_name}",
                "chat",
                cache=cache,
                engine=ClaudeCliEngine(model_name, call_timeout),
            )

        def copy(self, **kwargs: Any) -> Any:
            copied = super().copy(**kwargs)
            copied._claude_model = self._claude_model
            copied._call_timeout = self._call_timeout
            copied._engine_spec = ClaudeCliEngine(self._claude_model, self._call_timeout)
            return copied

    return ClaudeCliLM(claude_model, timeout, cache=cache)


def _make_agy_lm(
    dspy: Any, agy_model: str, timeout: int = CLI_TIMEOUT_SECONDS, cache: bool = True
) -> Any:
    if shutil.which("agy") is None:
        raise SystemExit("`agy` CLI was not found on PATH.")

    from dspy._vendor.lm15.result import (  # pyright: ignore[reportMissingImports]
        response_to_events,
    )
    from dspy._vendor.lm15.types import (  # pyright: ignore[reportMissingImports]
        Message,
        Response,
        TextPart,
        Usage,
    )

    class AgyEngine:
        def __init__(self, model_name: str, call_timeout: int) -> None:
            self.model_name = model_name
            self.call_timeout = call_timeout

        def complete(self, request: Any) -> Any:
            with tempfile.TemporaryDirectory(prefix="speis-dspy-agy-") as tmp:
                work_dir = Path(tmp)
                prompt, image_paths = render_agy_prompt(request, work_dir)
                answer = run_agy(
                    self.model_name,
                    prompt,
                    work_dir,
                    read_files=bool(image_paths),
                    timeout=self.call_timeout,
                )
            return Response(
                id=answer.id,
                model=f"{AGY_PREFIX}{self.model_name}",
                message=Message.assistant([TextPart(answer.text)]),
                finish_reason="stop",
                usage=Usage(**answer.usage),
            )

        def stream(self, request: Any) -> Any:
            return response_to_events(self.complete(request))

        def close(self) -> None:
            pass

    class AgyLM(dspy.BaseLM):
        def __init__(self, model_name: str, call_timeout: int, cache: bool = True) -> None:
            self._agy_model = model_name
            self._call_timeout = call_timeout
            super().__init__(
                f"{AGY_PREFIX}{model_name}",
                "chat",
                cache=cache,
                engine=AgyEngine(model_name, call_timeout),
            )

        def copy(self, **kwargs: Any) -> Any:
            copied = super().copy(**kwargs)
            copied._agy_model = self._agy_model
            copied._call_timeout = self._call_timeout
            copied._engine_spec = AgyEngine(self._agy_model, self._call_timeout)
            return copied

    return AgyLM(agy_model, timeout, cache=cache)


def make_lm(
    dspy: Any, model_id: str, timeout: int = CLI_TIMEOUT_SECONDS, cache: bool = True
) -> Any:
    if model_id.startswith(CLAUDE_PREFIX):
        return _make_claude_lm(
            dspy, model_id.removeprefix(CLAUDE_PREFIX), timeout=timeout, cache=cache
        )
    if model_id.startswith(AGY_PREFIX):
        return _make_agy_lm(dspy, model_id.removeprefix(AGY_PREFIX), timeout=timeout, cache=cache)
    return dspy.LM(model_id, cache=cache)


def make_ask_lm(
    dspy: Any, name: str, ask: Callable[[str, str], CliAnswer], cache: bool = True
) -> Any:
    """`ask`, a function of the system and the user text, as a dspy LM. With `cache` dspy keeps its
    answers on disk by `name` and texts."""
    from dspy.lm15 import (  # pyright: ignore[reportMissingImports]
        Message,
        Response,
        TextPart,
        Usage,
    )

    class AskEngine:
        def complete(self, request: Any) -> Any:
            [message] = request.messages
            answer = ask(request.system, "".join(part.text for part in message.parts))
            return Response(
                id=answer.id,
                model=name,
                message=Message.assistant([TextPart(answer.text)]),
                finish_reason="stop",
                usage=Usage(**answer.usage),
            )

    return dspy.BaseLM(name, engine=AskEngine(), num_retries=0, cache=cache)
