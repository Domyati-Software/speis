"""Shared currency, amount, noise, and header vocabulary for Layer 1 parsers. Pure: no database,
no network, no food catalog, no store names."""

import re

CURR_SYM = r"(?:EUR|CHF|USD|GBP|€|\$|£)"
CURR_WORD = re.compile(r"(?i:\b(?:EUR|CHF|USD|GBP)\b|[€$£])")
# An amount with two decimals, allowing optional thousands separators (`1.000,00`).
NUMBER_ANY = r"\d+[.,]\d\d(?!\d)"
AMOUNT_ANY = r"-?(?:\d{1,3}(?:\.\d{3})+,\d\d|\d{1,6}[.,]\d\d)"
MONEY_ANY = rf"(?:-\s*{CURR_SYM}\s*|{CURR_SYM}\s*-?\s*){NUMBER_ANY}|-?{NUMBER_ANY}\s*{CURR_SYM}"
# Short trailing tax letters and OCR punctuation; digits are excluded so extra columns stay visible.
NOISE = r"(?:\s+[A-Za-z]{1,4})?(?:\s*[.,*:|]{1,3})?"
HEADER_META = re.compile(
    r"(?:\b\d{4,5}\s+[A-ZÄÖÜ][a-zäöüß]{2,}"
    r"|(?i:\b(?:str\.|straße|strasse|platz|weg|allee|gasse)\b"
    r"|\b(?:tel\.?|telefon|uid|ust-?id|steuernummer|st\.?-?nr|atu\d{6,})\b)"
    r"|\b(?:GmbH|oHG|KG|SE|AG|e\.K\.)\b)"
)


def amount_cents(raw: str) -> int:
    """Convert a matched decimal currency/amount string into signed integer cents."""
    return int(re.sub(r"[^\d-]", "", raw))
