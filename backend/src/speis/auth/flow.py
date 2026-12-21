import base64
import hashlib
import hmac
import secrets
from urllib.parse import urlsplit

import msgspec

from speis.domain import Locale

FLOW_COOKIE = "__Host-speis_oauth"
FLOW_TTL_SECONDS = 600


class OAuthFlow(msgspec.Struct, frozen=True):
    state: str
    nonce: str
    code_verifier: str
    next: str
    expires_at: int
    locale: Locale | None = None


def is_local_path(value: str) -> bool:
    """True for a path on this origin, so a redirect to it cannot leave the app."""
    if not value.startswith("/") or value.startswith("//"):
        return False
    if "\\" in value or not value.isprintable():
        return False
    parts = urlsplit(value)
    return not parts.scheme and not parts.netloc


def new_flow(next_path: str, now: int, locale: Locale | None = None) -> OAuthFlow:
    return OAuthFlow(
        state=secrets.token_urlsafe(32),
        nonce=secrets.token_urlsafe(32),
        code_verifier=secrets.token_urlsafe(48),
        next=next_path,
        expires_at=now + FLOW_TTL_SECONDS,
        locale=locale,
    )


def code_challenge(code_verifier: str) -> str:
    return _b64encode(hashlib.sha256(code_verifier.encode()).digest())


def seal(flow: OAuthFlow, secret: bytes) -> str:
    payload = _b64encode(msgspec.json.encode(flow))
    return f"{payload}.{_sign(payload, secret)}"


def unseal(value: str, secret: bytes, now: int) -> OAuthFlow | None:
    payload, _, signature = value.partition(".")
    if not hmac.compare_digest(signature.encode(), _sign(payload, secret).encode()):
        return None
    try:
        flow = msgspec.json.decode(_b64decode(payload), type=OAuthFlow)
    except (ValueError, msgspec.DecodeError):
        return None
    return flow if flow.expires_at > now else None


def _sign(payload: str, secret: bytes) -> str:
    return _b64encode(hmac.digest(secret, payload.encode(), "sha256"))


def _b64encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64decode(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))
