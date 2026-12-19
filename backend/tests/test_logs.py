import json
import logging
import sys

from speis.logs import JsonFormatter


def record(**kwargs: object) -> logging.LogRecord:
    entry = logging.LogRecord("speis.test", logging.INFO, __file__, 1, "%s visited", ("Ada",), None)
    entry.__dict__.update(kwargs)
    return entry


def test_a_record_is_one_line_of_json() -> None:
    line = JsonFormatter().format(record())

    entry = json.loads(line)
    assert "\n" not in line
    assert entry["level"] == "INFO"
    assert entry["logger"] == "speis.test"
    assert entry["message"] == "Ada visited"
    assert entry["time"].endswith("+00:00")


def test_extra_fields_are_fields_of_their_own() -> None:
    entry = json.loads(JsonFormatter().format(record(status=404, client_ip="203.0.113.9")))

    assert entry["status"] == 404
    assert entry["client_ip"] == "203.0.113.9"
    assert "args" not in entry
    assert "pathname" not in entry


def test_an_exception_stays_in_its_event() -> None:
    try:
        raise ValueError("boom")
    except ValueError:
        entry = record(exc_info=sys.exc_info())

    line = JsonFormatter().format(entry)

    assert "\n" not in line
    assert "ValueError: boom" in json.loads(line)["exception"]


def test_values_json_cannot_encode_become_text() -> None:
    entry = json.loads(JsonFormatter().format(record(where=object)))

    assert entry["where"] == "<class 'object'>"
