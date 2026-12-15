from pathlib import Path

import pytest

from tests.captures.build import Roots


@pytest.fixture
def roots(tmp_path: Path) -> Roots:
    """The captures and the extended set, side by side."""
    return tmp_path / "captures", tmp_path / "eval"
