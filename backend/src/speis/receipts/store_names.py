"""Canonical store keys and display names shared by deterministic and model readers."""

from collections.abc import Mapping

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
