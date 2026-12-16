"""Every store whose receipts Speis reads. Pure: no database, no network."""

from collections.abc import Callable, Mapping

from speis.receipts.aldi import parse_aldi
from speis.receipts.billa import parse_billa, parse_billa_photo
from speis.receipts.edeka import parse_edeka_photo, parse_edeka_print
from speis.receipts.generic import parse_generic
from speis.receipts.kaufland import parse_kaufland
from speis.receipts.lines import NotAReceipt, ParsedReceipt, merged
from speis.receipts.rewe import parse_nahkauf, parse_rewe, parse_rewe_photo
from speis.receipts.wolt import parse_wolt

type Parser = Callable[[str], ParsedReceipt]
type Parsers = Mapping[str, Parser]

# Keyed by the store, as `RECEIPT_STORES` in the frontend names it. A PDF's text is exact. A
# photo's prices are not, so a photo reads with rules that ignore them. Nahkauf comes before REWE,
# whose till prints Nahkauf's eBon too.
PARSERS: Parsers = {
    "kaufland": parse_kaufland,
    "nahkauf": parse_nahkauf,
    "rewe": parse_rewe,
    "edeka": parse_edeka_print,
    "wolt": parse_wolt,
    "billa": parse_billa,
}
# A receipt the user uploads may be from any store: after every store's own rules, the rules
# for a store without any read it as `other`. They take an exact sum of the amounts, so a photo
# whose prices OCR misread is refused rather than read wrong. Mail stays with the stores whose
# rules Speis has: any PDF of a forwarded mail is tried, and an invoice there is no receipt.
OTHER = "other"
UPLOAD_PARSERS: Parsers = {**PARSERS, OTHER: parse_generic}
PHOTO_PARSERS: Parsers = {
    "aldi": parse_aldi,
    "rewe": parse_rewe_photo,
    "edeka": parse_edeka_photo,
    "billa": parse_billa_photo,
    OTHER: parse_generic,
}
# The names people know the stores by, as `RECEIPT_STORES` in the frontend shows them.
STORE_NAMES: Mapping[str, str] = {
    "kaufland": "Kaufland",
    "rewe": "REWE",
    "nahkauf": "Nahkauf",
    "edeka": "EDEKA",
    "wolt": "Wolt Market",
    "aldi": "Aldi",
    "billa": "BILLA",
}


class StoreReceipt(ParsedReceipt, frozen=True, kw_only=True):
    store: str


def parse_receipt(text: str, parsers: Parsers) -> StoreReceipt:
    """The items of the first store that the text is a receipt of. Lines with the same text are
    one row, whatever the store: Aldi prints a line per item, and Kaufland or EDEKA print the
    same product again further down."""
    for store, parse in parsers.items():
        try:
            parsed = parse(text)
        except NotAReceipt:
            continue
        return StoreReceipt(merged(parsed.lines), parsed.missing, store=store)
    raise NotAReceipt


class ReceiptTooLarge(Exception):
    pass


def parse_text(text: str, parsers: Parsers, max_items: int) -> StoreReceipt:
    """Bound the extracted text and the number of item lookups it can trigger."""
    if len(text) > 256_000 or len(text.splitlines()) > 4_000:
        raise ReceiptTooLarge
    parsed = parse_receipt(text, parsers)
    if len({line.text for line in parsed.lines if line.text is not None}) > max_items:
        raise ReceiptTooLarge
    return parsed
