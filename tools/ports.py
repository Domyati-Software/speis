"""Choose and reserve local API and web ports across concurrent Speis launches."""

import errno
import fcntl
import os
import socket
import subprocess
import sys
from contextlib import ExitStack
from pathlib import Path


def available(port: int) -> bool:
    # Vite may listen on ::1 while Litestar listens on 127.0.0.1.
    for family, host in [(socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")]:
        try:
            with socket.socket(family) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind((host, port))
        except OSError as exc:
            if family == socket.AF_INET6 and exc.errno in (
                errno.EAFNOSUPPORT,
                errno.EADDRNOTAVAIL,
            ):
                continue
            return False
    return True


def reserve(stack: ExitStack, variable: str, default: int) -> int:
    override = os.environ.get(variable)
    if override and (not override.isdecimal() or not 1 <= int(override) <= 65535):
        raise SystemExit(f"{variable} must be a port number between 1 and 65535")
    directory = Path.home() / ".cache" / "speis" / "ports"
    directory.mkdir(parents=True, exist_ok=True)
    for port in (
        [int(override)] if override else range(default, min(default + 100, 65536))
    ):
        # Keep the lock through startup and shutdown, including migrations before bind.
        lock = (directory / str(port)).open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            continue
        if available(port):
            stack.enter_context(lock)
            return port
        lock.close()
    raise SystemExit(f"No free port for {variable}. Set {variable} to an unused port.")


def main() -> int:
    mode, *command = sys.argv[1:]
    api, web = (8000, 5173) if mode == "DEV" else (8100, 5174)
    services = [("API", api), ("WEB", web)]
    if os.environ.get(f"{mode}_WEB_PORT"):
        services.reverse()  # Reserve a pinned web port before choosing the API port.
    with ExitStack() as stack:
        for service, default in services:
            variable = f"{mode}_{service}_PORT"
            port = reserve(stack, variable, default)
            os.environ[variable] = str(port)
            print(f"{mode} {service} http://localhost:{port}", flush=True)
        return subprocess.run(command, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
