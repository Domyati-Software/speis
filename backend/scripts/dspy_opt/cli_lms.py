"""Local subscription CLIs (`<vendor>/<model>[:<effort>]`) asked directly or as a DSPy LM."""

from __future__ import annotations

import base64
import json
import mimetypes
import shutil
import subprocess
import tempfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, NamedTuple

from speis.receipts.model_read import SCHEMA

DEFAULT_MODEL = "claude/haiku"
DEFAULT_REFLECTION_MODEL = "agy/gemini-4-neon-medium"
CLI_TIMEOUT_SECONDS = 180
RECEIPT_WRAPPER_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"receipt": SCHEMA},
    "required": ["receipt"],
    "additionalProperties": False,
}


class CliAnswer(NamedTuple):
    text: str
    usage: dict[str, int | None]
    id: str | None


class Image(NamedTuple):
    data: bytes
    media_type: str


@dataclass(frozen=True)
class Call:
    """One question to a CLI, the same for every vendor."""

    model: str
    system: str
    parts: Sequence[str | Image]
    schema: dict[str, Any] | None = None
    effort: str | None = None
    timeout: int = CLI_TIMEOUT_SECONDS


def require_dspy() -> Any:
    try:
        import dspy  # pyright: ignore[reportMissingImports]
    except ImportError as error:
        raise SystemExit(
            "dspy is not installed. Run with: uv run --group dspy python -m <script>"
        ) from error
    return dspy


def usage_of(
    input_tokens: int,
    output_tokens: int,
    cache_read: int = 0,
    cache_write: int = 0,
    thinking: int = 0,
) -> dict[str, int | None]:
    """lm15 usage: input includes the cache, output includes thinking."""
    output_tokens = max(output_tokens, thinking)
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "total_tokens": input_tokens + output_tokens,
        "cache_read_tokens": cache_read,
        "cache_write_tokens": cache_write,
        "reasoning_tokens": thinking,
    }


def run_cli(cmd: list[str], *, stdin: str | None, cwd: Path, timeout: int) -> list[dict[str, Any]]:
    """The JSON objects `cmd` printed, one per line."""
    proc = subprocess.run(
        cmd, input=stdin, cwd=cwd, text=True, capture_output=True, timeout=timeout
    )
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout).strip()[-500:]
        raise RuntimeError(f"{cmd[0]} exited with {proc.returncode}: {detail}")
    return [json.loads(line) for line in proc.stdout.splitlines() if line.startswith("{")]


def answer_text(structured: Any, plain: Any) -> str:
    if structured is not None:
        return json.dumps(structured, ensure_ascii=False)
    return str(plain or "").strip()


def flat_prompt(call: Call, work_dir: Path, mark: Callable[[Path], str]) -> tuple[str, list[Path]]:
    """For a CLI without a system text: system opens the prompt; images become marked files."""
    texts: list[str] = []
    images: list[Path] = []
    for part in call.parts:
        if isinstance(part, str):
            texts.append(part)
            continue
        ext = mimetypes.guess_extension(part.media_type) or ".jpg"
        path = work_dir / f"receipt_{len(images) + 1}{ext}"
        path.write_bytes(part.data)
        images.append(path)
        texts.append(mark(path))
    return "\n\n".join(filter(None, (call.system, "".join(texts)))), images


def run_claude(call: Call, work_dir: Path) -> CliAnswer:
    """`claude -p` without tools or settings. `system` replaces Claude Code's own."""
    content = [
        {"type": "text", "text": part}
        if isinstance(part, str)
        else {
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": part.media_type,
                "data": base64.standard_b64encode(part.data).decode(),
            },
        }
        for part in call.parts
    ]
    cmd = ["claude", "-p", "--model", call.model, "--tools", "", "--setting-sources", ""]
    cmd += ["--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"]
    cmd += ["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]
    if call.system:
        cmd += ["--system-prompt", call.system]
    if call.schema is not None:
        cmd += ["--json-schema", json.dumps(call.schema)]
    if call.effort is not None:
        cmd += ["--effort", call.effort]
    message = {"type": "user", "message": {"role": "user", "content": content}}
    events = run_cli(cmd, stdin=json.dumps(message) + "\n", cwd=work_dir, timeout=call.timeout)
    result = next((e for e in events if e.get("type") == "result"), None)
    if result is None or result.get("is_error"):
        raise RuntimeError(f"claude call failed: {str(result)[:500]}")
    raw = next(iter((result.get("modelUsage") or {}).values()), {})
    read, write = raw.get("cacheReadInputTokens", 0), raw.get("cacheCreationInputTokens", 0)
    usage = usage_of(
        raw.get("inputTokens", 0) + read + write, raw.get("outputTokens", 0), read, write
    )
    text = answer_text(result.get("structured_output"), result.get("result"))
    return CliAnswer(text, usage, result.get("session_id"))


def run_agy(call: Call, work_dir: Path) -> CliAnswer:
    """`agy -p`, which has no effort and puts its own system text first. Only a call with images may
    use tools, to read them."""
    if call.effort is not None:
        raise SystemExit(f"agy/{call.model} takes no effort, it is part of the model name.")
    prompt, images = flat_prompt(call, work_dir, "<image file: {}>".format)
    cmd = ["agy", "--model", call.model, "--output-format", "json", "--disable-slash-commands"]
    cmd += ["--print-timeout", f"{call.timeout}s"]
    if images:
        cmd.append("--dangerously-skip-permissions")
        prompt += "\n\nUse read_file to inspect the image files in order. Call no other tools."
    if call.schema is not None:
        cmd += ["--json-schema", json.dumps(call.schema)]
    events = run_cli([*cmd, f"-p={prompt}"], stdin=None, cwd=work_dir, timeout=call.timeout + 30)
    if not events or events[-1].get("status") != "SUCCESS":
        raise RuntimeError(f"agy call failed: {events[-1:]}")
    result = events[-1]
    raw = result.get("usage") or {}
    read = raw.get("cache_read_tokens", 0)
    usage = usage_of(
        raw.get("input_tokens", 0) + read,
        raw.get("output_tokens", 0),
        read,
        thinking=raw.get("thinking_tokens", 0),
    )
    text = answer_text(result.get("structured_output"), result.get("response"))
    return CliAnswer(text, usage, result.get("conversation_id"))


def run_codex(call: Call, work_dir: Path) -> CliAnswer:
    """`codex exec`, read-only. The prompt goes over stdin, as it may be too long for argv."""
    prompt, images = flat_prompt(call, work_dir, lambda _: "")
    answer_path = work_dir / "answer.json"
    cmd = ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only"]
    cmd += ["-m", call.model, "-o", str(answer_path), "--json"]
    if call.effort is not None:
        cmd += ["-c", f'model_reasoning_effort="{call.effort}"']
    if call.schema is not None:
        schema_path = work_dir / "schema.json"
        schema_path.write_text(json.dumps(call.schema))
        cmd += ["--output-schema", str(schema_path)]
    for path in images:
        cmd += ["-i", str(path)]
    events = run_cli([*cmd, "-"], stdin=prompt, cwd=work_dir, timeout=call.timeout)
    done = next((e for e in events if e.get("type") == "turn.completed"), None)
    if done is None:
        raise RuntimeError(f"codex call did not complete: {events[-1:]}")
    raw = done.get("usage") or {}
    usage = usage_of(
        raw.get("input_tokens", 0),
        raw.get("output_tokens", 0),
        raw.get("cached_input_tokens", 0),
        raw.get("cache_write_input_tokens", 0),
        raw.get("reasoning_output_tokens", 0),
    )
    thread = next((e.get("thread_id") for e in events if e.get("type") == "thread.started"), None)
    return CliAnswer(answer_path.read_text().strip(), usage, thread)


RUNNERS: dict[str, Callable[[Call, Path], CliAnswer]] = {
    "claude": run_claude,
    "agy": run_agy,
    "codex": run_codex,
}


def ask_cli(
    spec: str,
    system: str,
    parts: str | Sequence[str | Image],
    *,
    schema: dict[str, Any] | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
) -> CliAnswer:
    """`<vendor>/<model>[:<effort>]` asked with exactly these texts."""
    vendor, _, rest = spec.partition("/")
    if vendor not in RUNNERS:
        raise SystemExit(f"Not a CLI model: {spec} (expected {'/, '.join(RUNNERS)}/)")
    model, _, effort = rest.partition(":")
    part_list: Sequence[str | Image] = [parts] if isinstance(parts, str) else parts
    with tempfile.TemporaryDirectory(prefix=f"speis-{vendor}-") as tmp:
        return RUNNERS[vendor](
            Call(model, system, part_list, schema, effort or None, timeout), Path(tmp)
        )


def image_of(part: Any) -> Image:
    media_type = part.media_type or "image/jpeg"
    if part.data:
        return Image(base64.b64decode(part.data), media_type)
    if part.path is not None:
        return Image(Path(part.path).read_bytes(), media_type)
    raise ValueError(f"Unsupported ImagePart with no inline data or path: {part!r}")


def request_parts(request: Any) -> list[str | Image]:
    parts: list[str | Image] = []
    for message in request.messages:
        if len(request.messages) > 1:
            parts.append(f"\n\n[{message.role}]\n")
        for part in message.parts:
            text = getattr(part, "text", None)
            parts.append(text if text is not None else image_of(part))
    return parts


def _parts_lm(
    dspy: Any,
    name: str,
    ask: Callable[[str, list[str | Image]], CliAnswer],
    cache: bool = True,
) -> Any:
    from dspy.lm15 import (  # pyright: ignore[reportMissingImports]
        Message,
        Response,
        TextPart,
        Usage,
    )

    class AskEngine:
        def complete(self, request: Any) -> Any:
            system = request.system or ""
            if not isinstance(system, str):
                system = "".join(getattr(part, "text", "") for part in system)
            answer = ask(system, request_parts(request))
            return Response(
                id=answer.id,
                model=name,
                message=Message.assistant([TextPart(answer.text)]),
                finish_reason="stop",
                usage=Usage(**answer.usage),
            )

    return dspy.BaseLM(name, engine=AskEngine(), num_retries=0, cache=cache)


def make_ask_lm(
    dspy: Any, name: str, ask: Callable[[str, str], CliAnswer], cache: bool = True
) -> Any:
    """`ask`, a function of the system and user text, as a dspy LM."""
    return _parts_lm(
        dspy,
        name,
        lambda system, parts: ask(system, "".join(p for p in parts if isinstance(p, str))),
        cache,
    )


def make_lm(
    dspy: Any,
    spec: str,
    *,
    schema: dict[str, Any] | None = None,
    timeout: int = CLI_TIMEOUT_SECONDS,
    cache: bool = True,
) -> Any:
    vendor = spec.partition("/")[0]
    if vendor not in RUNNERS:
        raise SystemExit(f"Not a CLI model: {spec}")
    if shutil.which(vendor) is None:
        raise SystemExit(f"`{vendor}` CLI was not found on PATH.")
    return _parts_lm(
        dspy,
        spec,
        lambda system, parts: ask_cli(spec, system, parts, schema=schema, timeout=timeout),
        cache,
    )
