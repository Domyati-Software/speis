from collections.abc import Mapping
from typing import Annotated, Literal, cast
from urllib.parse import urlsplit

import msgspec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid02, b64urlencode

from speis.logs import LogFormat


class ConfigError(Exception):
    pass


type ReceiptModel = Literal["gemini", "haiku"]
type ReceiptReader = ReceiptModel | Literal["ocr"]
_READERS = r"^((gemini|haiku|ocr)(,(gemini|haiku|ocr))*)?$"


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
    receipt_models: Annotated[str, msgspec.Meta(pattern=_READERS)] = ""
    # Blank the paper below the total of each collected image, and cut OCR's text there, before
    # any model reads it or it is stored. A photo without a total found is then not collected.
    redact_receipts: bool = False
    gemini_api_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None
    anthropic_api_key: Annotated[str, msgspec.Meta(min_length=1)] | None = None

    def __post_init__(self) -> None:
        if self.dev_login and urlsplit(self.public_url).hostname not in LOCAL_HOSTS:
            raise ValueError("DEV_LOGIN is only allowed when PUBLIC_URL points at localhost")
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
        if self.receipt_models and not self.collect_on:
            raise ValueError("RECEIPT_MODELS needs the R2 bucket that their answers go to")
        if self.redact_receipts and not self.collect_on:
            raise ValueError("REDACT_RECEIPTS needs the R2 bucket that collected photos go to")
        key = self.vapid_private_key
        if key is not None and public_key_of(key) != self.vapid_public_key:
            raise ValueError("VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY")

    @property
    def push_on(self) -> bool:
        return self.vapid_private_key is not None

    @property
    def collect_on(self) -> bool:
        return self.r2_endpoint is not None

    @property
    def answer_order(self) -> tuple[ReceiptReader, ...]:
        """The readers whose reads answer the member, first choice first: the models named in
        RECEIPT_MODELS whose key is set, and our OCR, last unless named."""
        named: list[ReceiptReader] = [
            cast(ReceiptReader, name) for name in self.receipt_models.split(",") if name
        ]
        readers: dict[ReceiptReader, None] = dict.fromkeys([*named, "ocr"])
        return tuple(name for name in readers if self._has_key(name))

    @property
    def models(self) -> tuple[ReceiptModel, ...]:
        """The models that read each collected photo."""
        return tuple(name for name in self.answer_order if name != "ocr")

    @property
    def models_without_key(self) -> tuple[ReceiptModel, ...]:
        """The models RECEIPT_MODELS names that are left out for want of a key."""
        named = self.receipt_models.split(",")
        models: tuple[ReceiptModel, ...] = ("gemini", "haiku")
        return tuple(m for m in models if m in named and not self._has_key(m))

    def _has_key(self, reader: ReceiptReader) -> bool:
        match reader:
            case "gemini":
                return self.gemini_api_key is not None
            case "haiku":
                return self.anthropic_api_key is not None
            case "ocr":
                return True


def public_key_of(private_key: str) -> str | None:
    """The `applicationServerKey` that belongs to a VAPID private key, or None for a key that
    does not parse."""
    try:
        key = Vapid02.from_string(private_key).private_key.public_key()
    except Exception:
        return None
    return b64urlencode(key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))


LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1"})


def load_settings(env: Mapping[str, str]) -> Settings:
    try:
        return msgspec.convert(dict(env), Settings, strict=False)
    except msgspec.ValidationError as error:
        raise ConfigError(f"Invalid environment: {error}") from error
