"""Plan local tests from the Git working tree, including new files."""

import argparse
import os
import shlex
import subprocess
from pathlib import Path

from ci_scope import checks


def changed_paths(base: str | None) -> list[str]:
    revision = "HEAD"
    if base:
        revision = subprocess.check_output(
            ["git", "merge-base", "--", "HEAD", base], text=True
        ).strip()
    tracked = subprocess.check_output(
        ["git", "diff", "--no-renames", "--name-only", "-z", revision, "--"]
    )
    new = subprocess.check_output(
        ["git", "ls-files", "--others", "--exclude-standard", "-z"]
    )
    return sorted(set(os.fsdecode(tracked + new).split("\0")) - {""})


def tasks(paths: list[str]) -> list[list[str]]:
    # Reuse CI's cross-project dependencies, including ReceiptStores.tsx.
    backend = []
    frontend = []
    for path in paths:
        affected = checks([path])
        if "backend" in affected:
            backend.append(path)
        if "frontend" in affected:
            frontend.append(path)

    selected = []
    if frontend:
        if all(
            path.startswith("frontend/src/")
            and path.endswith((".ts", ".tsx"))
            and not path.endswith(".d.ts")
            and Path(path).is_file()
            for path in frontend
        ):
            selected.append(
                ["test:related", *(p.removeprefix("frontend/") for p in frontend)]
            )
        else:
            selected.append(["test:frontend"])
    if backend:
        # Testmon tracks executed Python, but misses changes to external inputs.
        selective = all(
            path.startswith(("backend/src/", "backend/tests/"))
            and path.endswith(".py")
            and not path.endswith("/conftest.py")
            and Path(path).is_file()
            for path in backend
        )
        selected.append(
            ["test:testmon"] if selective else ["test:testmon", "--testmon-noselect"]
        )
    return selected


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--base", help="Include commits since the merge base with this ref"
    )
    parser.add_argument(
        "--plan", action="store_true", help="Print commands without running them"
    )
    args = parser.parse_args()
    try:
        paths = changed_paths(args.base)
    except subprocess.CalledProcessError:
        print("Git comparison failed. Running both full suites.", flush=True)
        selected = [["test:frontend"], ["test:backend"]]
    else:
        selected = tasks(paths)
    if not selected:
        print("No changes affecting local pytest or Vitest tests.")
        return 0
    command = ["mise", "run"]
    for task in selected:
        if len(command) > 2:
            command.append(":::")
        command.extend(task)
    print(shlex.join(command), flush=True)
    return 0 if args.plan else subprocess.run(command, check=False).returncode


if __name__ == "__main__":
    raise SystemExit(main())
