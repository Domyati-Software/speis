"""Select checks from the merge result relative to the PR base."""

import os
import subprocess
import sys

ALL = {"backend", "frontend", "generated"}


def checks(paths: list[str]) -> set[str]:
    selected = set()
    for path in paths:
        if path == "README.md" or path.startswith("docs/"):
            continue
        if path.startswith("backend/"):
            selected.add("backend")
            if not path.startswith(("backend/tests/", "backend/loadtest/")):
                selected.add("generated")
        elif path.startswith("frontend/"):
            selected.add("frontend")
            if path == "frontend/src/add/ReceiptStores.tsx":
                selected.add("backend")
            if path.startswith(
                (
                    "frontend/src/api/",
                    "frontend/src/ui/foodIcons.gen.ts",
                    "frontend/scripts/food-icons",
                    "frontend/package.json",
                    "frontend/pnpm",
                    "frontend/.npmrc",
                    "frontend/patches/",
                )
            ):
                selected.add("generated")
        else:
            # Shared fixtures, tooling, CI and unclassified paths.
            return ALL
    return selected


def scope(base: str, merge_group_base: str = "") -> set[str]:
    if base:
        try:
            # Only trust the diff if checkout gave us the expected merge and both parents.
            parents = subprocess.check_output(
                ["git", "rev-parse", "HEAD^1", "HEAD^2"]
            ).splitlines()
            if parents[0] != base.encode():
                return ALL
            diff = subprocess.check_output(
                ["git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD"]
            )
        except subprocess.CalledProcessError:
            return ALL
    elif merge_group_base:
        try:
            subprocess.check_call(
                ["git", "merge-base", "--is-ancestor", merge_group_base, "HEAD"]
            )
            diff = subprocess.check_output(
                [
                    "git",
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "-z",
                    merge_group_base,
                    "HEAD",
                ]
            )
        except subprocess.CalledProcessError:
            return ALL
    else:
        return ALL
    # Treat a move as a deletion and an addition, even across project boundaries.
    return checks(os.fsdecode(diff).split("\0")[:-1]) if diff else ALL


if __name__ == "__main__":
    selected = scope(
        os.environ.get("PR_BASE", ""),
        os.environ.get("MERGE_GROUP_BASE", ""),
    )
    print(
        "Selected checks", sorted(selected) or ["documentation only"], file=sys.stderr
    )
    tasks = " ::: ".join(f"check:{name}" for name in sorted(selected))
    print("tasks=" + (tasks or "docs"))
    for name in ("backend", "frontend", "generated"):
        print(f"{name}={'true' if name in selected else 'false'}")
    print(f"e2e={'true' if selected else 'false'}")
