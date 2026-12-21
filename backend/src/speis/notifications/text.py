"""The words of a push. The phone shows them without running Speis, so the server writes them,
in the recipient's language."""

from msgspec import Struct

from speis.domain import Locale
from speis.notifications.digest import Digest, Expiring, Unsure


class ReceiptArrived(Struct, frozen=True, tag=True):
    """A mail brought `count` receipts to wait for review. `store` and `items` describe the
    first: the store's display name (or None when unknown) and its item lines."""

    count: int
    store: str | None
    items: int


class ForwardingRequested(Struct, frozen=True, tag=True):
    """A mail service asks to confirm that a member's mailbox forwards to the receipt address.
    `service` is its display name, such as Gmail."""

    service: str


class TripStarted(Struct, frozen=True, tag=True):
    """A member is at the store. `shopper` is their display name."""

    shopper: str


class FirstCheckDue(Struct, frozen=True, tag=True):
    """The check a member booked before their next shop. `food` is the lot's food's name."""

    food: str


Message = Digest | ReceiptArrived | ForwardingRequested | TripStarted | FirstCheckDue

TEXTS: dict[Locale, dict[str, str]] = {
    "en": {
        "expiring.title": "Eat soon",
        "expiring.alone": "{first} expires by tomorrow.",
        "expiring.more_one": "{first} and 1 more expire by tomorrow.",
        "expiring.more_other": "{first} and {more} more expire by tomorrow.",
        "unsure.title": "Fridge check",
        "unsure.body_one": "1 item nobody has seen in 3 weeks. Quick check?",
        "unsure.body_other": "{count} items nobody has seen in 3 weeks. Quick check?",
        "receipt.title": "New receipt",
        "receipt.body_one": "A {store} receipt is here, 1 item. Review it?",
        "receipt.body_other": "A {store} receipt is here, {items} items. Review it?",
        "receipt.generic_one": "A receipt is here, 1 item. Review it?",
        "receipt.generic_other": "A receipt is here, {items} items. Review it?",
        "receipts.body": "{count} receipts are here. Review them?",
        "forwarding.title": "Confirm forwarding",
        "forwarding.body": "{service} wants you to confirm forwarding to Speis.",
        "trip.title": "Shopping",
        "trip.body": "{shopper} is shopping. Anything to add?",
        "check.title": "Any {food} left?",
        "check.body": "Check before buying more.",
    },
    "de": {
        "expiring.title": "Bald essen",
        "expiring.alone": "{first} läuft bis morgen ab.",
        "expiring.more_one": "{first} und noch 1 Sache laufen bis morgen ab.",
        "expiring.more_other": "{first} und noch {more} Sachen laufen bis morgen ab.",
        "unsure.title": "Kühlschrank-Check",
        "unsure.body_one": "1 Sache hat seit 3 Wochen niemand gesehen. Kurz nachschauen?",
        "unsure.body_other": "{count} Sachen hat seit 3 Wochen niemand gesehen. Kurz nachschauen?",
        "receipt.title": "Neuer Kassenbon",
        "receipt.body_one": "Ein {store}-Bon ist da, 1 Artikel. Jetzt durchgehen?",
        "receipt.body_other": "Ein {store}-Bon ist da, {items} Artikel. Jetzt durchgehen?",
        "receipt.generic_one": "Ein Kassenbon ist da, 1 Artikel. Jetzt durchgehen?",
        "receipt.generic_other": "Ein Kassenbon ist da, {items} Artikel. Jetzt durchgehen?",
        "receipts.body": "{count} Kassenbons sind da. Jetzt durchgehen?",
        "forwarding.title": "Weiterleitung bestätigen",
        "forwarding.body": "{service} möchte, dass du die Weiterleitung an Speis bestätigst.",
        "trip.title": "Einkauf",
        "trip.body": "{shopper} ist einkaufen. Noch was dazu?",
        "check.title": "Noch {food} da?",
        "check.body": "Vor dem Einkauf kurz prüfen",
    },
}


def _plural(count: int) -> str:
    return "one" if count == 1 else "other"


def render(message: Message, locale: Locale) -> tuple[str, str]:
    """The title and body of a push."""
    texts = TEXTS[locale]
    match message:
        case Expiring(count=1, first=first):
            return texts["expiring.title"], texts["expiring.alone"].format(first=first)
        case Expiring(count=count, first=first):
            more = count - 1
            body = texts[f"expiring.more_{_plural(more)}"].format(first=first, more=more)
            return texts["expiring.title"], body
        case Unsure(count=count):
            body = texts[f"unsure.body_{_plural(count)}"].format(count=count)
            return texts["unsure.title"], body
        case ReceiptArrived(count=1, store=None, items=items):
            body = texts[f"receipt.generic_{_plural(items)}"].format(items=items)
            return texts["receipt.title"], body
        case ReceiptArrived(count=1, store=store, items=items):
            body = texts[f"receipt.body_{_plural(items)}"].format(store=store, items=items)
            return texts["receipt.title"], body
        case ReceiptArrived(count=count):
            return texts["receipt.title"], texts["receipts.body"].format(count=count)
        case ForwardingRequested(service=service):
            return texts["forwarding.title"], texts["forwarding.body"].format(service=service)
        case TripStarted(shopper=shopper):
            return texts["trip.title"], texts["trip.body"].format(shopper=shopper)
        case FirstCheckDue(food=food):
            return texts["check.title"].format(food=food), texts["check.body"]
