"""What the capture scripts share: the roots they refuse, the pull into a private folder, and
promotion and forgetting without a database."""

import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest

from scripts import captures as captures_module
from scripts.captures import REPO, AwsCli, Refused, Roots
from tests.captures.build import RECEIPTS, TRAINING


@pytest.mark.parametrize(
    "where",
    [
        lambda captures, eval_set: (captures, captures),
        lambda captures, eval_set: (captures, captures / "eval"),
        lambda captures, eval_set: (captures, captures.parent),
        lambda captures, eval_set: (captures, REPO / "eval"),
        lambda captures, eval_set: (REPO / "captures", eval_set),
        lambda captures, eval_set: (captures, REPO.parent),
    ],
)
def test_the_roots_lie_apart_from_each_other_and_the_checkout(
    where: Callable[[Path, Path], tuple[Path, Path]], roots: Roots
) -> None:
    captures, eval_set = where(roots.captures, roots.eval_set)

    with pytest.raises(Refused, match=r"overlaps"):
        captures_module.roots(captures, eval_set)


def test_a_pull_into_the_checkout_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    synced: list[tuple[str, Path]] = []
    monkeypatch.setattr(AwsCli, "sync", lambda _, source, folder: synced.append((source, folder)))
    monkeypatch.setenv("R2_BUCKET", RECEIPTS)
    monkeypatch.delenv("R2_TRAINING_BUCKET", raising=False)
    monkeypatch.setenv("SPEIS_EVAL", str(tmp_path / "eval"))
    monkeypatch.setenv("SPEIS_CAPTURES", str(REPO / "captures"))
    monkeypatch.setattr("sys.argv", ["captures", "pull"])
    with pytest.raises(SystemExit, match="overlaps the checkout"):
        captures_module.main()

    monkeypatch.setenv("SPEIS_CAPTURES", str(tmp_path / "captures"))
    captures_module.main()
    monkeypatch.setattr("sys.argv", ["captures", "pull-eval"])
    captures_module.main()

    assert synced == [
        (f"{RECEIPTS}/receipts", tmp_path / "captures"),
        (TRAINING, tmp_path / "eval" / "approved"),
    ]
    assert (tmp_path / "captures").stat().st_mode & 0o777 == 0o700
    assert not (REPO / "captures").exists()


def test_promotion_and_forgetting_import_no_database() -> None:
    loaded = subprocess.run(
        [
            sys.executable,
            "-c",
            "import sys, scripts.promote_capture, scripts.approve_capture, scripts.forget_capture;"
            "print(*sorted({m.split('.')[0] for m in sys.modules} & {'alembic', 'tests'}))",
        ],
        cwd=REPO / "backend",
        capture_output=True,
        text=True,
        check=True,
    )

    assert loaded.stdout.strip() == ""
