"""What every store's receipt parser shares. Pure: no database, no network."""

import re
from decimal import ROUND_HALF_UP, Decimal
from difflib import SequenceMatcher
from typing import Annotated, Literal

import msgspec
from msgspec import Meta, Struct
from msgspec.structs import replace

from speis.stock.apply import MAX_UNIT_PRICE_CENTS, MAX_UNITS
from speis.stock.commands import RECEIPT_TEXT_LENGTH

MAX_SEARCH_KEYS = 200


_SKIPPED = ("PFAND", "LEERG", "COUPON", "RABATT", "TREUERABATT", "DPG ")
# An amount as every store prints it: `-1,29`.
AMOUNT = r"-?\d+,\d\d"
# Marks an invoice or order confirmation, not a till receipt.
INVOICE = re.compile(r"(?i:invoice|rechnungs-?(?:nummer|nr)|rechnung\s*(?:#|nr)|bestellnummer)\b")
# A tax line, which a till prints under its total and an invoice above it.
TAX_WORD = re.compile(r"\b(?i:mwst|ust|vat|steuer)\b")


type Proof = Literal["exact", "repaired", "structural"]


class NotAReceipt(Exception):
    """The text is not a receipt of the store whose parser read it."""


class NotGrocery(NotAReceipt):
    """Layer 1 parsed a purchase document, but Layer 2 rejected it as non-grocery."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class ReceiptLine(Struct, frozen=True):
    """`text` is the alias key that `link_receipt_text` stores. `name` is the printed name, to
    show and to search foods with. `search_name` is an optional fallback search name (such as an
    English translation) used only when `name` matches nothing. They differ where the store prints
    an article number. A line that names no product, such as EDEKA's counter goods by category,
    has no key: it is never linked, so no food it once was comes back for the next receipt."""

    text: str | None
    name: str
    units: int
    unit_price_cents: int | None = None
    search_name: str | msgspec.UnsetType | None = msgspec.UNSET
    # Absent on old receipts and exact multiples. Explicit null means a merged row
    # has a known unit price but at least one of its amounts was unreadable.
    line_price_cents: int | msgspec.UnsetType | None = msgspec.UNSET

    @property
    def amount_cents(self) -> int | None:
        if self.line_price_cents is not msgspec.UNSET:
            return self.line_price_cents
        return None if self.unit_price_cents is None else self.unit_price_cents * self.units

    def priced(self, amount: str | int | None) -> "ReceiptLine":
        """Keep the printed amount even when it cannot be split into whole cents per unit."""
        paid = (cents(amount) if amount else None) if isinstance(amount, str) else amount
        if paid is None or not 0 <= paid <= MAX_UNIT_PRICE_CENTS * self.units:
            return self
        price = self.unit_price_cents or unit_cents_from_total(paid, self.units)
        return replace(
            self, unit_price_cents=price, line_price_cents=_override(paid, price, self.units)
        )


def _override(paid: int | None, price: int | None, count: int) -> int | msgspec.UnsetType | None:
    return msgspec.UNSET if paid == (None if price is None else price * count) else paid


class ItemsMissing(Struct, frozen=True, tag="items_missing"):
    """The store printed how many items it sold, such as Aldi's `35 Artikel`, and `count` of
    them had no line read."""

    count: Annotated[int, Meta(ge=1)]


class AmountMissing(Struct, frozen=True, tag="amount_missing"):
    """The printed total is `cents` more than the amounts read, such as the price of an item
    that no screenshot shows."""

    cents: Annotated[int, Meta(ge=1)]


class UnreadPrices(Struct, frozen=True, tag="unread_prices"):
    count: int


class PriceMismatch(Struct, frozen=True, tag="price_mismatch"):
    """The amounts disagree without evidence of a missing line."""

    short_cents: int | None = None


type PriceNote = UnreadPrices | PriceMismatch


class ParsedReceipt(Struct, frozen=True):
    """`missing` says what the receipt itself shows was not read, None when nothing was or the
    receipt prints nothing to check against. `total_cents` is the total it prints, None when no
    total was read."""

    lines: list[ReceiptLine]
    missing: ItemsMissing | AmountMissing | None = None
    total_cents: int | None = None
    price_note: PriceNote | None = None

    def stock_price(self, line: ReceiptLine) -> int | None:
        """An unread price costs only its own line. When the prices read contradict the total,
        one of them is wrong and nobody knows which, so they are for review only."""
        return None if isinstance(self.price_note, PriceMismatch) else line.unit_price_cents


class ParsedDocument(Struct, frozen=True):
    """Layer 1's parsed receipt alongside its proof tier."""

    receipt: ParsedReceipt
    tier: Proof


def fits_search_budget(receipt: ParsedReceipt) -> bool:
    """Each linkable text can trigger two searches, one per distinct name. Counters need none."""
    return len({line.text for line in receipt.lines if line.text is not None}) <= MAX_SEARCH_KEYS


def receipt_text(text: str) -> str:
    """The key of a receipt line, for aliases too: one space between words, upper case, and
    short enough for `link_receipt_text`."""
    return " ".join(text.split()).upper()[:RECEIPT_TEXT_LENGTH].rstrip()


def bought(name: str, amount: str) -> bool:
    """False for deposits, empties, coupons, discounts, and every negative amount."""
    return not amount.startswith("-") and not name.startswith(_SKIPPED)


def cents(amount: str) -> int:
    """`-1,29` or `-1.29` as -129."""
    return int(amount.replace(",", "").replace(".", ""))


def counted(price: str | None, count: str | None, amount: str | None) -> bool:
    """Whether `count` times `price` makes `amount`, each as printed: `1,29`, `2`, `2,58`."""
    if not price or not count or not amount:
        return False
    return int(count) * cents(price) == cents(amount)


def _digits_apart(a: int, b: int) -> int:
    width = max(len(str(a)), len(str(b)))
    return sum(x != y for x, y in zip(str(a).zfill(width), str(b).zfill(width), strict=True))


def stated_count(
    amount: str, price: str | None, count: str | None, *, photo: bool = True
) -> int | None:
    """Prefer exact arithmetic on photos. A legible count can survive a lost amount
    or one misread digit in a price. Text receipts keep their printed count."""
    if not photo and count:
        return units(int(count))
    printed = int(count) if count and len(count) <= len(str(MAX_UNITS)) else 0
    if not amount:
        return printed or None
    paid = cents(amount)
    each = cents(price) if price else 0
    # Exact division also confirms the count when all three numbers agree.
    if each > 0 and paid % each == 0 and 1 <= paid // each <= MAX_UNITS:
        return paid // each
    if printed and each > 0 and _digits_apart(printed * each, paid) == 1:
        return printed
    if not printed or paid % printed:
        return None
    # A run of digits can divide the amount by accident, e.g. 258 on 2.58.
    # Require the implied unit price to be within one misread digit.
    if printed >= 10 and each > 0 and _digits_apart(each, paid // printed) > 1:
        return None
    return printed


def unit_cents_from_total(total_cents: int, count: int) -> int | None:
    if not 0 < total_cents <= MAX_UNIT_PRICE_CENTS * count:
        return None
    return max(1, round(total_cents / count))


def gross_unit_cents(amount: Decimal, vat_percent: Decimal | None = None) -> int | None:
    """Gross per-unit price in cents from a Decimal amount and optional VAT percentage."""
    gross = (
        amount * (Decimal(1) + vat_percent / Decimal(100)) if vat_percent is not None else amount
    )
    price_cents = int((gross * Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    return price_cents if 0 < price_cents <= MAX_UNIT_PRICE_CENTS else None


def merged(lines: list[ReceiptLine]) -> list[ReceiptLine]:
    """Lines with the same text as one, with their units summed, in the order they first
    appear. A line without a key stays on its own."""
    found: list[ReceiptLine] = []
    at: dict[str, int] = {}
    for line in lines:
        if line.text is not None and line.text in at:
            first = found[at[line.text]]
            combined = units(first.units + line.units)
            left, right = first.amount_cents, line.amount_cents
            paid = left + right if left is not None and right is not None else None
            price = first.unit_price_cents
            if first.unit_price_cents is not None and line.unit_price_cents is not None:
                price = round(
                    (first.unit_price_cents * first.units + line.unit_price_cents * line.units)
                    / (first.units + line.units)
                )
            elif price is None:
                price = line.unit_price_cents
            found[at[line.text]] = replace(
                first,
                units=combined,
                unit_price_cents=price,
                line_price_cents=_override(paid, price, combined),
                search_name=first.search_name
                if isinstance(first.search_name, str)
                else line.search_name,
            )
            continue
        if line.text is not None:
            at[line.text] = len(found)
        found.append(line)
    return found


def most_alike(name: str, names: dict[int, str]) -> int | None:
    """The index of the name most like `name`, the last of equals."""
    return max(
        names, key=lambda i: (SequenceMatcher(None, names[i], name).ratio(), i), default=None
    )


def units(count: int) -> int:
    """A count within the 1 to 999 that `add` accepts."""
    return min(max(count, 1), MAX_UNITS)


def stripped(text: str) -> list[str]:
    return [line.strip() for line in text.splitlines()]


def named(text: str) -> bool:
    """Two letters at least: a product's name, not a price, a code or OCR noise."""
    return sum(map(str.isalpha, text)) >= 2


def after(text: str, header: re.Pattern[str]) -> list[str]:
    """The stripped lines after the first header line. Without one it is not this store's
    receipt."""
    lines = stripped(text)
    start = next((i for i, line in enumerate(lines) if header.fullmatch(line)), None)
    if start is None:
        raise NotAReceipt
    return lines[start + 1 :]


def body(
    text: str, header: re.Pattern[str], total: re.Pattern[str]
) -> tuple[list[str], re.Match[str]]:
    """The stripped lines after the first header line and before the first total line after
    it. Without either it is not this store's receipt."""
    rest = after(text, header)
    for i, line in enumerate(rest):
        if found := total.fullmatch(line):
            return rest[:i], found
    raise NotAReceipt
