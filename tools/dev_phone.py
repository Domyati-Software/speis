"""Start Speis dev servers behind a Cloudflare Quick Tunnel for real-device phone testing."""

import os
import re
import shutil
import subprocess
import threading
from urllib.parse import urlsplit

TUNNEL_URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
TUNNEL_TIMEOUT_SECONDS = 30.0


def extract_tunnel_url(line: str) -> str | None:
    match = TUNNEL_URL_RE.search(line)
    return match.group(0) if match else None


def wait_for_tunnel_url(
    process: subprocess.Popen[str], timeout: float = TUNNEL_TIMEOUT_SECONDS
) -> str:
    found: list[str] = []
    tail: list[str] = []
    done = threading.Event()

    def reader() -> None:
        assert process.stderr is not None
        try:
            for line in process.stderr:
                stripped = line.strip()
                if stripped:
                    tail.append(stripped)
                    del tail[:-20]
                if not found:
                    url = extract_tunnel_url(line)
                    if url:
                        found.append(url)
                        done.set()
        finally:
            done.set()

    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    done.wait(timeout)
    if found:
        return found[0]
    details = "\n".join(tail[-5:])
    reason = (
        "cloudflared exited before publishing a tunnel URL."
        if done.is_set()
        else f"Timed out waiting for cloudflared tunnel URL after {timeout:.0f}s."
    )
    raise SystemExit(reason + (f"\n{details}" if details else ""))


def main() -> int:
    cloudflared = shutil.which("cloudflared")
    if not cloudflared:
        raise SystemExit(
            "cloudflared is not installed. Install it (for example: mise use -g cloudflared)."
        )

    web_port = os.environ.get("DEV_WEB_PORT", "5173")
    tunnel = subprocess.Popen(
        [cloudflared, "tunnel", "--no-autoupdate", "--url", f"http://localhost:{web_port}"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        public_url = wait_for_tunnel_url(tunnel)
        host = urlsplit(public_url).hostname
        assert host is not None
        os.environ["DEV_PUBLIC_URL"] = public_url
        os.environ["SPEIS_TUNNEL_HOST"] = host
        print(f"PHONE WEB {public_url}", flush=True)
        return subprocess.run(
            ["mise", "run", "dev:backend", ":::", "dev:frontend"],
            check=False,
        ).returncode
    finally:
        tunnel.terminate()
        try:
            tunnel.wait(timeout=5)
        except subprocess.TimeoutExpired:
            tunnel.kill()
            tunnel.wait()


if __name__ == "__main__":
    raise SystemExit(main())
