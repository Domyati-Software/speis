from datetime import date, timedelta

import pytest

from speis.stock.streak import week_streak

THIS_WEEK = date(2026, 12, 21)


def weeks(*ago: int) -> set[date]:
    """The Mondays this many weeks before the running one."""
    return {THIS_WEEK - timedelta(weeks=n) for n in ago}


@pytest.mark.parametrize(
    ("active", "streak"),
    [
        pytest.param(weeks(), 0, id="nothing yet"),
        pytest.param(weeks(0), 1, id="the first week counts at once"),
        pytest.param(weeks(0, 1, 2), 3, id="three weeks in a row"),
        pytest.param(weeks(1, 2), 2, id="the running week is still open"),
        pytest.param(weeks(0, 2, 3), 3, id="one quiet week is forgiven"),
        pytest.param(weeks(2, 3), 2, id="a quiet week, and the running one is still open"),
        pytest.param(weeks(0, 2, 4, 6), 4, id="a shop every two weeks keeps it"),
        pytest.param(weeks(0, 3, 4), 1, id="two quiet weeks end it"),
        pytest.param(weeks(3, 4), 0, id="two quiet weeks and nothing since"),
        pytest.param(weeks(0, 1, 4, 5, 6), 2, id="an older streak stays ended"),
    ],
)
def test_week_streak(active: set[date], streak: int) -> None:
    assert week_streak(active, THIS_WEEK) == streak
