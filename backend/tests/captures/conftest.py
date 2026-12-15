from pathlib import Path

import pytest

from scripts.captures import Roots


@pytest.fixture
def roots(tmp_path: Path) -> Roots:
    """The captures and the extended set, side by side."""
    return Roots(tmp_path / "captures", tmp_path / "eval")
