"""Every store whose receipts Speis reads. Pure: no database, no network."""

from collections.abc import Callable, Mapping, Sequence

from speis.receipts.aldi import parse_aldi, parse_hofer
from speis.receipts.billa import parse_billa, parse_billa_photo
from speis.receipts.dm import parse_dm, parse_dm_photo
from speis.receipts.edeka import parse_edeka_photo, parse_edeka_print
from speis.receipts.flink import parse_flink
from speis.receipts.generic import Section, parse_generic, parse_sections
from speis.receipts.kaufland import parse_kaufland
from speis.receipts.lidl import parse_lidl
from speis.receipts.lines import (
    AmountMissing,
    ItemsMissing,
    NotAReceipt,
    NotGrocery,
    ParsedDocument,
    ParsedReceipt,
    ReceiptLine,
    fits_search_budget,
    merged,
)
from speis.receipts.netto import parse_netto
from speis.receipts.relevance import Channel, admit, grocery_relevance
from speis.receipts.rewe import (
    has_rewe_header,
    parse_nahkauf,
    parse_nahkauf_photo,
    parse_rewe,
    parse_rewe_photo,
)
from speis.receipts.rossmann import parse_rossmann
from speis.receipts.shopware import parse_shopware
from speis.receipts.spar import parse_spar
from speis.receipts.till_photo import WordBox
from speis.receipts.wolt import parse_wolt

type Parser = Callable[[str], ParsedReceipt]
type Parsers = Mapping[str, Parser]

OTHER = "other"

# Keyed by the store, as `RECEIPT_STORES` in the frontend names it. A PDF's text is exact. A
# photo's prices are not, so a photo reads with rules that ignore them. Nahkauf comes before REWE,
# whose till prints Nahkauf's eBon too, and HOFER before Aldi, whose rules read HOFER's layout.
PARSERS: Parsers = {
    "kaufland": parse_kaufland,
    "nahkauf": parse_nahkauf,
    "rewe": parse_rewe,
    "edeka": parse_edeka_print,
    "wolt": parse_wolt,
    "flink": parse_flink,
    "billa": parse_billa,
    "dm": parse_dm,
    "rossmann": parse_rossmann,
}
PHOTO_CHAIN_PARSERS: Parsers = {
    "hofer": parse_hofer,
    "aldi": parse_aldi,
    "nahkauf": parse_nahkauf_photo,
    "rewe": parse_rewe_photo,
    "edeka": parse_edeka_photo,
    "billa": parse_billa_photo,
    "lidl": parse_lidl,
    "spar": parse_spar,
    "netto": parse_netto,
    "dm": parse_dm_photo,
    "rossmann": parse_rossmann,
}
CHAINS: Mapping[Channel, Parsers] = {
    "pdf": PARSERS,
    "email": PARSERS,
    "photo": PHOTO_CHAIN_PARSERS,
}


def _parse_other_upload(text: str) -> ParsedReceipt:
    try:
        return parse_shopware(text)
    except NotAReceipt:
        return parse_generic(text)


UPLOAD_PARSERS: Parsers = {**PARSERS, OTHER: _parse_other_upload}
PHOTO_PARSERS: Parsers = {**PHOTO_CHAIN_PARSERS, OTHER: parse_generic}

# The names people know the stores by, as `storeName` in the frontend shows them. Only a model
# reads the receipts of a store that neither PARSERS nor PHOTO_PARSERS names, and names them by
# these keys.
STORE_NAMES: Mapping[str, str] = {
    "kaufland": "Kaufland",
    "rewe": "REWE",
    "nahkauf": "Nahkauf",
    "edeka": "EDEKA",
    "wolt": "Wolt Market",
    "flink": "Flink",
    "aldi": "Aldi",
    "hofer": "HOFER",
    "billa": "BILLA",
    "lidl": "Lidl",
    "spar": "SPAR",
    "netto": "Netto",
    "dm": "dm",
    "penny": "PENNY",
    "norma": "NORMA",
    "globus": "Globus",
    "tegut": "tegut",
    "alnatura": "Alnatura",
    "rossmann": "Rossmann",
    "mueller": "Müller",
}


class StoreReceipt(ParsedReceipt, frozen=True, kw_only=True):
    store: str


class ReceiptTooLarge(Exception):
    pass


def _read_other_sections(
    text: str,
    channel: Channel,
    rows: Sequence[Sequence[WordBox]] | None,
    *,
    proven_only: bool,
) -> list[Section]:
    if channel in ("pdf", "email"):
        try:
            return [Section(ParsedDocument(parse_shopware(text), "exact"), text)]
        except NotAReceipt:
            pass
    return parse_sections(text, rows=rows, proven_only=proven_only)


def read_chain(
    text: str,
    parsers: Parsers,
    *,
    channel: Channel | None = None,
) -> StoreReceipt | None:
    """Try each known-chain parser in `parsers`. Gate headerless REWE photo reads through Layer 2
    so non-grocery till receipts carrying `EUR` and `SUMME EUR` cannot bypass admission."""
    for store, parse in parsers.items():
        if store == OTHER:
            continue
        try:
            parsed = parse(text)
        except NotAReceipt:
            continue
        if not parsed.lines:
            continue
        receipt = StoreReceipt(merged(parsed.lines), parsed.missing, store=store)
        if store == "rewe" and channel == "photo" and not has_rewe_header(text):
            return admit(receipt, text, channel="photo")
        return receipt
    return None


def read_other(
    text: str,
    channel: Channel,
    *,
    rows: Sequence[Sequence[WordBox]] | None = None,
    proven_only: bool = False,
) -> StoreReceipt:
    """Parse an unknown store with Shopware (PDF/email) or Layer 1, enforce the search budget
    before Layer 2 catalog lookups, and admit grocery sections."""
    sections = _read_other_sections(text, channel, rows, proven_only=proven_only)
    all_lines = [line for sec in sections for line in sec.document.receipt.lines]
    if not all_lines:
        raise NotAReceipt
    if not fits_search_budget(ParsedReceipt(all_lines)):
        raise ReceiptTooLarge
    kept: list[ReceiptLine] = []
    missing: ItemsMissing | AmountMissing | None = None
    rejected_reason: str | None = None
    for sec in sections:
        if not sec.document.receipt.lines:
            continue
        rel = grocery_relevance(sec.document, sec.text, channel=channel)
        if rel.keep:
            kept.extend(sec.document.receipt.lines)
            if missing is None and sec.document.receipt.missing is not None:
                missing = sec.document.receipt.missing
        elif rejected_reason is None:
            rejected_reason = rel.reason
    if kept:
        return StoreReceipt(merged(kept), missing, store=OTHER)
    if rejected_reason is not None:
        raise NotGrocery(rejected_reason)
    raise NotAReceipt


def read_receipt(
    text: str,
    channel: Channel,
    *,
    rows: Sequence[Sequence[WordBox]] | None = None,
    proven_only: bool = False,
) -> StoreReceipt:
    """Read a receipt for `channel`: known chains first, then Shopware/Layer 1 with Layer 2."""
    if (known := read_chain(text, CHAINS[channel], channel=channel)) is not None:
        return known
    return read_other(text, channel, rows=rows, proven_only=proven_only)


def _check_text_bounds(text: str) -> None:
    if len(text) > 256_000 or len(text.splitlines()) > 4_000:
        raise ReceiptTooLarge


def read_text(
    text: str,
    channel: Channel,
    *,
    rows: Sequence[Sequence[WordBox]] | None = None,
    proven_only: bool = False,
) -> StoreReceipt:
    """Bound the extracted text and the number of item lookups it can trigger."""
    _check_text_bounds(text)
    parsed = read_receipt(text, channel, rows=rows, proven_only=proven_only)
    if not fits_search_budget(parsed):
        raise ReceiptTooLarge
    return parsed


def parse_receipt(
    text: str,
    parsers: Parsers,
    *,
    channel: Channel | None = None,
    rows: Sequence[Sequence[WordBox]] | None = None,
    proven_only: bool = False,
) -> StoreReceipt:
    """Parse with an explicit parser mapping without relying on mapping object identity."""
    if len(parsers) == 1 and OTHER in parsers:
        parsed = parsers[OTHER](text)
        if parsed.lines:
            return StoreReceipt(merged(parsed.lines), parsed.missing, store=OTHER)
        raise NotAReceipt
    effective_channel: Channel = channel or (
        "photo" if ("aldi" in parsers or "lidl" in parsers) else "pdf"
    )
    if (known := read_chain(text, parsers, channel=effective_channel)) is not None:
        return known
    if OTHER in parsers:
        other_parser = parsers[OTHER]
        if other_parser in (_parse_other_upload, parse_generic):
            return read_other(text, effective_channel, rows=rows, proven_only=proven_only)
        parsed = other_parser(text)
        if parsed.lines:
            return StoreReceipt(merged(parsed.lines), parsed.missing, store=OTHER)
    raise NotAReceipt


def parse_text(
    text: str,
    parsers: Parsers,
    *,
    channel: Channel | None = None,
    rows: Sequence[Sequence[WordBox]] | None = None,
    proven_only: bool = False,
) -> StoreReceipt:
    """Bound the extracted text and item lookups for callers specifying an explicit parser map."""
    _check_text_bounds(text)
    parsed = parse_receipt(text, parsers, channel=channel, rows=rows, proven_only=proven_only)
    if not fits_search_budget(parsed):
        raise ReceiptTooLarge
    return parsed
