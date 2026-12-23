from collections.abc import Mapping
from typing import Annotated, Literal
from urllib.parse import urlsplit

import msgspec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid02, b64urlencode

from speis.logs import LogFormat


class ConfigError(Exception):
    pass


ReceiptReader = Literal["gemini", "haiku", "ocr"]
IdentifyModel = Literal["gemini", "haiku"]


def _validate_https_origin(value: str, name: str) -> None:
    parsed = urlsplit(value)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(f"{name} must be a bare https:// origin without path, query, or fragment")


class Settings(msgspec.Struct, frozen=True, kw_only=True, rename="upper"):
    database_url: Annotated[str, msgspec.Meta(pattern=r"^postgresql\+asyncpg://")]
    public_url: Annotated[str, msgspec.Meta(pattern=r"^https?://[^/]+$")]
    google_client_id: Annotated[str, msgspec.Meta(min_length=1)]
    google_client_secret: Annotated[str, msgspec.Meta(min_length=1)]
    cookie_secret: Annotated[bytes, msgspec.Meta(min_length=32)]
    dev_login: bool = False
    # JSON for the log drain, text for a person reading a terminal.
    log_format: LogFormat = "json"
    off_url: Annotated[str, msgspec.Meta(pattern=r"^https?://[^/]+$")] = (
        "https://world.openfoodfacts.org"
    )
    # Receipts by email is on when both are set.
    email_ingest_secret: Annotated[str, msgspec.Meta(min_length=32)] | None = None
    email_ingest_mail_domain: (
        Annotated[str, msgspec.Meta(pattern=r"^[a-z0-9.-]+\.[a-z]+$")] | None
    ) = None
    shortcut_icloud_url: (
        Annotated[str, msgspec.Meta(pattern=r"^https://www\.icloud\.com/shortcuts/[A-Za-z0-9]+/?$")]
        | None
    ) = None
    # Push is on when both are set. The public key is the browser's `applicationServerKey`,
    # the private key is the base64 of the key in raw or DER form.
    vapid_public_key: Annotated[str, msgspec.Meta(pattern=r"^[A-Za-z0-9_-]{87}$")] | None = None
    vapid_private_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    # Receipt collection is on when all four are set: every receipt photo and what each reader
    # made of it go to this R2 bucket. See `receipts/collect.py`.
    r2_endpoint: Annotated[str, msgspec.Meta(pattern=r"^https://[^/]+$")] | None = None
    r2_bucket: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    r2_access_key_id: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    r2_secret_access_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    # The readers of each collected photo, in the order their reads answer the member, such as
    # `haiku,gemini,ocr`. Our OCR (`ocr`) always reads, last unless named. A model whose key is
    # not set is left out.
    receipt_readers: tuple[ReceiptReader, ...] = msgspec.field(
        name="RECEIPT_MODELS", default=("ocr",)
    )
    # Blank the paper below the total of each collected image, and cut OCR's text there, before
    # any model reads it or it is stored. A photo without a total found is then not collected.
    redact_receipts: bool = False
    # The models asked what a receipt line is when our own matching is unsure, in order, such as
    # `gemini,haiku`. Empty turns asking off. See `receipts/identifying.py`.
    identify_models: tuple[IdentifyModel, ...] = ()
    gemini_api_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    anthropic_api_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    posthog_api_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    posthog_host: Annotated[str, msgspec.Meta(pattern=r"^https://[^/]+$")] = (
        "https://eu.i.posthog.com"
    )
    posthog_server_host: Annotated[str, msgspec.Meta(pattern=r"^https://[^/]+$")] | None = None

    def __post_init__(self) -> None:
        if self.dev_login and not is_dev_login_url(self.public_url):
            raise ValueError(
                "DEV_LOGIN is only allowed when PUBLIC_URL points at localhost "
                "or a Cloudflare Quick Tunnel"
            )
        if (self.email_ingest_secret is None) != (self.email_ingest_mail_domain is None):
            raise ValueError("Set EMAIL_INGEST_SECRET and EMAIL_INGEST_MAIL_DOMAIN together")
        if (self.vapid_public_key is None) != (self.vapid_private_key is None):
            raise ValueError("Set VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY together")
        bucket = (
            self.r2_endpoint,
            self.r2_bucket,
            self.r2_access_key_id,
            self.r2_secret_access_key,
        )
        if len({value is None for value in bucket}) > 1:
            raise ValueError(
                "Set R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY together"
            )
        if self.redact_receipts and not self.collect_on:
            raise ValueError("REDACT_RECEIPTS needs the R2 bucket that collected photos go to")
        key = self.vapid_private_key
        if key is not None and public_key_of(key) != self.vapid_public_key:
            raise ValueError("VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY")
        _validate_https_origin(self.posthog_host, "POSTHOG_HOST")
        if self.posthog_server_host is not None:
            _validate_https_origin(self.posthog_server_host, "POSTHOG_SERVER_HOST")
        if self.posthog_api_key is not None:
            if self.posthog_api_key.startswith("phx_"):
                raise ValueError(
                    "POSTHOG_API_KEY must be a public project token (phc_), not a personal API key"
                )
            if not self.posthog_api_key.startswith("phc_"):
                raise ValueError("POSTHOG_API_KEY must start with phc_")

    @property
    def push_on(self) -> bool:
        return self.vapid_private_key is not None

    @property
    def collect_on(self) -> bool:
        return self.r2_endpoint is not None

    @property
    def analytics_on(self) -> bool:
        return self.posthog_api_key is not None

    @property
    def posthog_ingest_host(self) -> str:
        """Direct PostHog ingestion host for server-side SDK calls, bypassing any browser proxy."""
        if self.posthog_server_host is not None:
            return self.posthog_server_host
        if self.posthog_host in ("https://eu.i.posthog.com", "https://us.i.posthog.com"):
            return self.posthog_host
        return "https://eu.i.posthog.com"


def public_key_of(private_key: str) -> str | None:
    """The `applicationServerKey` that belongs to a VAPID private key, or None for a key that
    does not parse."""
    try:
        key = Vapid02.from_string(private_key).private_key.public_key()
    except Exception:
        return None
    return b64urlencode(key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})


def is_dev_login_url(public_url: str) -> bool:
    parsed = urlsplit(public_url)
    host = parsed.hostname
    if host in LOCAL_HOSTS:
        return True
    return parsed.scheme == "https" and host is not None and host.endswith(".trycloudflare.com")


def load_settings(env: Mapping[str, str]) -> Settings:
    try:
        normalized = dict(env)
        for key in ("POSTHOG_API_KEY", "POSTHOG_HOST", "POSTHOG_SERVER_HOST"):
            value = normalized.get(key)
            if value is not None:
                stripped = value.strip()
                if stripped:
                    normalized[key] = stripped
                else:
                    normalized.pop(key, None)
        names = normalized.get("RECEIPT_MODELS", "")
        readers = dict.fromkeys(names.split(",") if names else [])
        readers["ocr"] = None
        identify = normalized.get("IDENTIFY_MODELS", "")
        lists = {
            "RECEIPT_MODELS": tuple(readers),
            "IDENTIFY_MODELS": tuple(dict.fromkeys(identify.split(",") if identify else [])),
        }
        settings = msgspec.convert({**normalized, **lists}, Settings, strict=False)
        if names and not settings.collect_on:
            raise ConfigError("RECEIPT_MODELS needs the R2 bucket that their answers go to")
        return settings
    except msgspec.ValidationError as error:
        raise ConfigError(f"Invalid environment: {error}") from error
