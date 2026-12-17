import hashlib
import secrets
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
# People type codes, so 80 bits in four groups rather than a longer token: far past guessing
# by request, still short enough to read out.
CODE_LENGTH = 16
# Codes minted before codes grew still work until they expire.
OLD_CODE_LENGTH = 8
_LOOKALIKES = str.maketrans({"O": "0", "I": "1", "L": "1", "U": "V"})


def new_code() -> str:
    """A typeable invite code such as `4KQ7-M2XD-9HBF-T3WC`: Crockford base32, 80 random bits."""
    raw = "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))
    return "-".join(raw[at : at + 4] for at in range(0, CODE_LENGTH, 4))


def normalize_code(value: str) -> str | None:
    """The canonical form of a code a person typed or a link carried, or None if it is malformed."""
    cleaned = value.upper().replace("-", "").replace(" ", "").translate(_LOOKALIKES)
    if len(cleaned) not in (CODE_LENGTH, OLD_CODE_LENGTH) or any(
        char not in ALPHABET for char in cleaned
    ):
        return None
    return cleaned


def hash_code(normalized: str) -> bytes:
    return hashlib.sha256(normalized.encode()).digest()


def invite_expiry(now: datetime, zone: ZoneInfo) -> datetime:
    """The household's last midnight within 48 hours: anyone with the link can join until then,
    so a link posted in a group chat stays open for one to two days."""
    last_day = (now.astimezone(zone) + timedelta(hours=48)).date()
    return datetime.combine(last_day, time(0), tzinfo=zone)
