import pytest

from speis.config import ConfigError, load_settings
from tests.conftest import VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY

VALID_ENV = {
    "DATABASE_URL": "postgresql+asyncpg://speis:speis@db:5432/speis",
    "PUBLIC_URL": "https://speis.example",
    "GOOGLE_CLIENT_ID": "client-id",
    "GOOGLE_CLIENT_SECRET": "client-secret",
    "COOKIE_SECRET": "ZGV2LW9ubHktY29va2llLXNlY3JldC0zMi1ieXRlcyE=",
}


def test_parses_a_complete_environment() -> None:
    settings = load_settings(VALID_ENV)

    assert settings.public_url == "https://speis.example"
    assert settings.cookie_secret == b"dev-only-cookie-secret-32-bytes!"
    assert settings.off_url == "https://world.openfoodfacts.org"


def test_the_open_food_facts_server_can_be_replaced() -> None:
    settings = load_settings({**VALID_ENV, "OFF_URL": "http://localhost:9"})

    assert settings.off_url == "http://localhost:9"


@pytest.mark.parametrize("missing", sorted(VALID_ENV))
def test_rejects_a_missing_variable(missing: str) -> None:
    env = {name: value for name, value in VALID_ENV.items() if name != missing}

    with pytest.raises(ConfigError, match=missing):
        load_settings(env)


@pytest.mark.parametrize(
    "public_url", ["http://localhost:5173", "https://quick-brown-fox.trycloudflare.com"]
)
def test_dev_login_is_allowed_on_localhost_and_an_https_quick_tunnel(public_url: str) -> None:
    assert load_settings({**VALID_ENV, "PUBLIC_URL": public_url, "DEV_LOGIN": "true"}).dev_login


@pytest.mark.parametrize(
    "public_url",
    [
        "https://speis.example",
        "http://quick-brown-fox.trycloudflare.com",
        "https://trycloudflare.com",
        "https://not-trycloudflare.com",
    ],
)
def test_dev_login_is_rejected_on_a_public_url(public_url: str) -> None:
    with pytest.raises(ConfigError, match="DEV_LOGIN"):
        load_settings({**VALID_ENV, "PUBLIC_URL": public_url, "DEV_LOGIN": "true"})


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("PUBLIC_URL", "https://speis.example/"),
        ("DATABASE_URL", "postgresql://speis@db/speis"),
        ("COOKIE_SECRET", "c2hvcnQ="),
        ("OFF_URL", "world.openfoodfacts.org"),
    ],
)
def test_rejects_a_malformed_variable(name: str, value: str) -> None:
    with pytest.raises(ConfigError, match=name):
        load_settings({**VALID_ENV, name: value})


RECEIPT_MAIL = {"EMAIL_INGEST_SECRET": "x" * 44, "EMAIL_INGEST_MAIL_DOMAIN": "bon.speis.example"}


def test_receipts_by_email_is_off_unless_configured() -> None:
    settings = load_settings({**VALID_ENV, **RECEIPT_MAIL})

    assert settings.email_ingest_mail_domain == "bon.speis.example"
    assert load_settings(VALID_ENV).email_ingest_mail_domain is None


@pytest.mark.parametrize("name", sorted(RECEIPT_MAIL))
def test_receipts_by_email_needs_both_settings(name: str) -> None:
    with pytest.raises(ConfigError, match="EMAIL_INGEST_SECRET and EMAIL_INGEST_MAIL_DOMAIN"):
        load_settings({**VALID_ENV, name: RECEIPT_MAIL[name]})


def test_logs_are_json_unless_text_is_asked_for() -> None:
    assert load_settings(VALID_ENV).log_format == "json"
    assert load_settings({**VALID_ENV, "LOG_FORMAT": "text"}).log_format == "text"


def test_rejects_an_unknown_log_format() -> None:
    with pytest.raises(ConfigError, match="LOG_FORMAT"):
        load_settings({**VALID_ENV, "LOG_FORMAT": "xml"})


PUSH = {"VAPID_PUBLIC_KEY": VAPID_PUBLIC_KEY, "VAPID_PRIVATE_KEY": VAPID_PRIVATE_KEY}
OTHER_PUBLIC_KEY = (
    "BMl7Y3qGl0SpxaqPt7pBdpwO07QkxFJeH6fQnB_tUM0r9fOAqxbjeOr1ajvzDiwFdybpCoMvC7CSzkQypM2WdKU"
)


def test_push_is_off_unless_configured() -> None:
    assert load_settings({**VALID_ENV, **PUSH}).push_on
    assert not load_settings(VALID_ENV).push_on


@pytest.mark.parametrize("name", sorted(PUSH))
def test_push_needs_both_keys(name: str) -> None:
    with pytest.raises(ConfigError, match="VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY"):
        load_settings({**VALID_ENV, name: PUSH[name]})


def test_push_rejects_a_public_key_of_another_private_key() -> None:
    with pytest.raises(ConfigError, match="does not belong"):
        load_settings({**VALID_ENV, **PUSH, "VAPID_PUBLIC_KEY": OTHER_PUBLIC_KEY})


R2 = {
    "R2_ENDPOINT": "https://account.r2.cloudflarestorage.com",
    "R2_BUCKET": "speis-receipts",
    "R2_ACCESS_KEY_ID": "id",
    "R2_SECRET_ACCESS_KEY": "secret",
}


def test_receipt_collection_is_off_without_a_bucket() -> None:
    settings = load_settings(VALID_ENV)

    assert not settings.collect_on
    assert settings.receipt_readers == ("ocr",)
    assert not settings.redact_receipts


def test_receipt_collection_runs_the_named_models() -> None:
    env = {
        **VALID_ENV,
        **R2,
        "RECEIPT_MODELS": "gemini,haiku",
        "GEMINI_API_KEY": "g",
        "ANTHROPIC_API_KEY": "a",
    }

    settings = load_settings(env)

    assert settings.collect_on
    assert settings.receipt_readers == ("gemini", "haiku", "ocr")


@pytest.mark.parametrize(
    ("models", "order"),
    [
        ("haiku,gemini", ("haiku", "gemini", "ocr")),
        ("ocr,gemini", ("ocr", "gemini")),
        ("gemini,gemini,ocr,ocr", ("gemini", "ocr")),
        ("", ("ocr",)),
    ],
)
def test_receipt_readers_keep_the_first_position_of_each_name(
    models: str, order: tuple[str, ...]
) -> None:
    settings = load_settings({**VALID_ENV, **R2, "RECEIPT_MODELS": models})
    assert settings.receipt_readers == order


@pytest.mark.parametrize("missing", sorted(R2))
def test_the_bucket_needs_all_four_settings(missing: str) -> None:
    env = {**VALID_ENV, **{name: value for name, value in R2.items() if name != missing}}

    with pytest.raises(ConfigError, match="R2_ENDPOINT, R2_BUCKET"):
        load_settings(env)


@pytest.mark.parametrize(
    ("env", "message"),
    [
        ({"RECEIPT_MODELS": "ocr"}, "needs the R2 bucket"),
        ({"RECEIPT_MODELS": "gemini", "GEMINI_API_KEY": "g"}, "needs the R2 bucket"),
        ({**R2, "RECEIPT_MODELS": "gpt"}, "RECEIPT_MODELS"),
        ({"REDACT_RECEIPTS": "true"}, "REDACT_RECEIPTS needs the R2 bucket"),
    ],
)
def test_models_need_the_bucket_and_known_names(env: dict[str, str], message: str) -> None:
    with pytest.raises(ConfigError, match=message):
        load_settings({**VALID_ENV, **env})


@pytest.mark.parametrize(
    ("models", "order"),
    [("gemini,haiku", ("gemini", "haiku")), ("haiku,haiku", ("haiku",)), ("", ())],
)
def test_the_models_that_identify_lines_need_no_bucket(models: str, order: tuple[str, ...]) -> None:
    assert load_settings({**VALID_ENV, "IDENTIFY_MODELS": models}).identify_models == order


def test_only_known_models_identify_lines() -> None:
    with pytest.raises(ConfigError, match="IDENTIFY_MODELS"):
        load_settings({**VALID_ENV, "IDENTIFY_MODELS": "ocr"})


def test_collected_photos_are_redacted_only_when_asked() -> None:
    assert not load_settings({**VALID_ENV, **R2}).redact_receipts
    assert load_settings({**VALID_ENV, **R2, "REDACT_RECEIPTS": "true"}).redact_receipts


def test_shortcut_icloud_url_defaults_to_none() -> None:
    assert load_settings(VALID_ENV).shortcut_icloud_url is None


@pytest.mark.parametrize(
    "url",
    [
        "https://www.icloud.com/shortcuts/0123456789abcdefABCDEF",
        "https://www.icloud.com/shortcuts/0123456789abcdefABCDEF/",
    ],
)
def test_shortcut_icloud_url_accepts_valid_icloud_links(url: str) -> None:
    settings = load_settings({**VALID_ENV, "SHORTCUT_ICLOUD_URL": url})

    assert settings.shortcut_icloud_url == url


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/shortcuts/abc123",
        "http://www.icloud.com/shortcuts/abc123",
        "https://icloud.com/shortcuts/abc123",
        "https://www.icloud.com/shortcuts/",
        "https://www.icloud.com/shortcuts/abc123/extra",
        "https://www.icloud.com/shortcuts/abc-123",
    ],
)
def test_shortcut_icloud_url_rejects_non_icloud_links(url: str) -> None:
    with pytest.raises(ConfigError, match="SHORTCUT_ICLOUD_URL"):
        load_settings({**VALID_ENV, "SHORTCUT_ICLOUD_URL": url})
