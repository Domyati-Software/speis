"""Which chain a receipt's header names, so triage routes a receipt of a chain Speis does not
read to a parser of its own, and promotion takes only a store it knows."""

import re

from speis.receipts.lines import AMOUNT

# The name of each major German and Austrian grocery or drugstore chain, as OCR reads it in the
# header. A chain that no photo parser reads gets a parser of its own (add-store), a local shop
# only improves the generic parser. Its keys include every store in STORE_NAMES, which the models
# name, so a chain reads the same whether the header or a model named it. Names come before generic
# words, and spar and mpreis must start the line, so `Spar-Preis` or `1 m Preis` among the items
# never names a chain.
CHAINS: dict[str, re.Pattern[str]] = {
    slug: re.compile(pattern, re.I)
    for slug, pattern in {
        "aldi": r"\baldi",
        "hofer": r"\bhofer\b",
        "lidl": r"\bl[i1l]dl\b",
        "nahkauf": r"\bnah\s*kauf",
        "edeka": r"\bedeka|\bmarktkauf|\bnah\s*(?:&|und)\s*gut\b|\be\s*center\b",
        "rewe": r"\brewe\b",
        "penny": r"\bpenny",
        "nettodk": r"\bnetto\b.*\baps\b|\bstavenhagen\b",
        "kaufland": r"\bkaufland",
        "norma": r"\bnorma\b",
        "globus": r"\bglobus\b",
        "tegut": r"\btegut",
        "alnatura": r"\balnatura",
        "denns": r"\bdenn'?s\b",
        "biocompany": r"\bbio\s*company",
        "famila": r"\bfamila",
        "combi": r"\bcombi\b",
        # OCR drops the O of a Rossmann logo; `Mein Drogeriemarkt` is its slogan.
        "rossmann": r"\br[o0]?(?:ss|ß)mann|\bmein\s*drogerie\s*markt",
        "dm": r"\bdm\s*-?\s*drogerie",
        # Müller is also a dairy brand on every other receipt.
        "mueller": r"\bm(?:ü|ue|u)ller\s+(?:drogerie|handels)|drogerie\s+m(?:ü|ue|u)ller",
        "budni": r"\bbudni",
        "metro": r"\bmetro\b",
        "spar": r"^\W*(?:euro|inter)?spar\b",
        "billa": r"\bbilla\b",
        "mpreis": r"^\W*m\s*-?\s*preis\b",
        "flink": r"\bflink\b",
        "wolt": r"\bwolt\b",
        # Netto Marken-Discount and the Danish Netto are different chains, and a till prints
        # `Netto` alone in its tax table.
        "netto": r"marken\s*-?\s*discount",
        "hit": r"\bhit\s+(?:markt|handel|ullrich)",
        "real": r"\breal\s*,\s*-|\breal\s+(?:gmbh|markt)",
    }.items()
}
# A price as a till or OCR prints it, with a decimal comma or point: `1,99`, `1.99`.
_PRICE = AMOUNT.replace(",", "[,.]")
_PRICED = re.compile(rf"(?<![\d.,]){_PRICE}(?![\d.,]*\d)")
# A line that is only a price, maybe with a tax letter or `EUR`: the price of the line above.
_PRICE_ONLY = re.compile(rf"\W*(?:EUR\s*)?{_PRICE}\s*(?:EUR|€)?\s*\*?\s*[A-Z]?\W*", re.I)
# Three or more single letters with a space between, as a till spaces a logo: `P E N N Y`.
_SPACED = re.compile(r"(?<!\S)(?:\w ){2,}\w(?!\S)")


def header(text: str) -> list[str]:
    """The lines before the first priced row, each with spaced letters joined. A price alone on
    its line belongs to the line above it that is not blank, which is then a row too."""
    lines = []
    for line in text.splitlines():
        if _PRICED.search(line):
            if _PRICE_ONLY.fullmatch(line):
                while lines and not lines[-1].strip():
                    lines.pop()
                if lines:
                    lines.pop()
            break
        lines.append(_SPACED.sub(lambda spaced: spaced[0].replace(" ", ""), line))
    return lines


def chain_of(text: str) -> str | None:
    """The chain the header names first. A brand among the items names no chain."""
    for line in header(text):
        for slug, name in CHAINS.items():
            if name.search(line):
                return slug
    return None
