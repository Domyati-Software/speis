"""The words of a push. The phone shows them without running Speis, so the server writes them,
in the recipient's language."""

from msgspec import Struct, structs

from speis.domain import Locale
from speis.notifications.digest import Check, Digest, Expiring, FrozenLong


class FoodName(Struct, frozen=True):
    """A food's name in both languages, for one message that goes to every member."""

    de: str
    en: str


class ReceiptArrived(Struct, frozen=True, tag=True):
    """A mail brought `count` receipts to wait for review. `store` and `items` describe the
    first: the store's display name (or None when unknown) and its item lines. An automatic
    receipt names in `replaced` the food an older lot of which it probably replaced."""

    count: int
    store: str | None
    items: int
    automatic: bool = False
    replaced: FoodName | None = None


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


class CheckRequested(Struct, frozen=True, tag=True):
    """The fridge check reminder a member asked for after a shop. `expiring` is the reminder
    due at the same time, so both arrive as one push."""

    check: Check
    expiring: Expiring | None = None


Message = (
    Digest | ReceiptArrived | ForwardingRequested | TripStarted | FirstCheckDue | CheckRequested
)

TEXTS: dict[Locale, dict[str, str]] = {
    "en": {
        "expiring.title": "Eat soon",
        "expiring.title_use_by": "Past its date",
        "expiring.yesterday": "{first} passed its date yesterday. Still good or toss it?",
        "expiring.yesterday_use_by": (
            "{first} passed its use-by date yesterday. Please do not eat it anymore."
        ),
        "expiring.today": "{first} expires today.",
        "expiring.in_two_days": "{first} expires in 2 days.",
        "expiring.more_one": "Plus 1 more.",
        "expiring.more_other": "Plus {more} more.",
        "check.title": "Fridge check",
        "check.body_one": "Is {first} still there? 1 item to check.",
        "check.body_other": "Is {first} still there? {count} items to check.",
        "check.also": "Also: is {first} still there?",
        "frozen.title": "From the freezer",
        "frozen.body": "{first} has been frozen for {months} months.",
        "frozen.alone": "Eat it this week?",
        "receipt.title": "New receipt",
        "receipt.replaced": "Still have the {name} from before?",
        "receipt.body_one": "A {store} receipt is here, 1 item. Review it?",
        "receipt.body_other": "A {store} receipt is here, {items} items. Review it?",
        "receipt.generic_one": "A receipt is here, 1 item. Review it?",
        "receipt.generic_other": "A receipt is here, {items} items. Review it?",
        "receipts.body": "{count} receipts are here. Review them?",
        "forwarding.title": "Confirm forwarding",
        "forwarding.body": "{service} wants you to confirm forwarding to Speis.",
        "trip.title": "Shopping",
        "trip.body": "{shopper} is shopping. Anything to add?",
        "first_check.title": "Any {food} left?",
        "first_check.body": "Check before buying more.",
    },
    "de": {
        "expiring.title": "Bald essen",
        "expiring.title_use_by": "Abgelaufen",
        "expiring.yesterday": "{first} ist seit gestern drüber. Noch gut oder weg?",
        "expiring.yesterday_use_by": (
            "{first} ist seit gestern über dem Verbrauchsdatum. Bitte nicht mehr essen."
        ),
        "expiring.today": "{first} läuft heute ab.",
        "expiring.in_two_days": "{first} läuft übermorgen ab.",
        "expiring.more_one": "Dazu noch 1 Sache.",
        "expiring.more_other": "Dazu noch {more} Sachen.",
        "check.title": "Kühlschrank-Check",
        "check.body_one": "Ist {first} noch da? 1 Sache kurz prüfen.",
        "check.body_other": "Ist {first} noch da? {count} Sachen kurz prüfen.",
        "check.also": "Und: Ist {first} noch da?",
        "frozen.title": "Aus dem Gefrierfach",
        "frozen.body": "{first} ist seit {months} Monaten eingefroren.",
        "frozen.alone": "Diese Woche essen?",
        "receipt.title": "Neuer Kassenbon",
        "receipt.replaced": "Noch {name} von vorher da?",
        "receipt.body_one": "Ein {store}-Bon ist da, 1 Artikel. Jetzt durchgehen?",
        "receipt.body_other": "Ein {store}-Bon ist da, {items} Artikel. Jetzt durchgehen?",
        "receipt.generic_one": "Ein Kassenbon ist da, 1 Artikel. Jetzt durchgehen?",
        "receipt.generic_other": "Ein Kassenbon ist da, {items} Artikel. Jetzt durchgehen?",
        "receipts.body": "{count} Kassenbons sind da. Jetzt durchgehen?",
        "forwarding.title": "Weiterleitung bestätigen",
        "forwarding.body": "{service} möchte, dass du die Weiterleitung an Speis bestätigst.",
        "trip.title": "Einkauf",
        "trip.body": "{shopper} ist einkaufen. Noch was dazu?",
        "first_check.title": "Noch {food} da?",
        "first_check.body": "Vor dem Einkauf kurz prüfen",
    },
}


def _plural(count: int) -> str:
    return "one" if count == 1 else "other"


def render(message: Message, locale: Locale) -> tuple[str, str]:
    """The title and body of a push."""
    texts = TEXTS[locale]
    match message:
        case Expiring(
            count=count, first=first, first_due=first_due, first_kind=first_kind, also=also
        ):
            # Past a use-by date the food is unsafe, so there is nothing left to check.
            if first_due == "yesterday" and first_kind == "use_by":
                title, key = texts["expiring.title_use_by"], "expiring.yesterday_use_by"
            else:
                title, key = texts["expiring.title"], f"expiring.{first_due}"
            body = texts[key].format(first=first)
            if more := count - 1:
                body += " " + texts[f"expiring.more_{_plural(more)}"].format(more=more)
            if also is not None:
                body += " " + texts["check.also"].format(first=also)
            return title, body
        case Check(count=count, first=first):
            body = texts[f"check.body_{_plural(count)}"].format(count=count, first=first)
            return texts["check.title"], body
        case FrozenLong(count=count, first=first, months=months):
            body = texts["frozen.body"].format(first=first, months=months)
            if more := count - 1:
                return texts["frozen.title"], (
                    body + " " + texts[f"expiring.more_{_plural(more)}"].format(more=more)
                )
            return texts["frozen.title"], body + " " + texts["frozen.alone"]
        case ReceiptArrived(automatic=True, store=store, items=items, replaced=replaced):
            if locale == "de":
                body = f"{store} · {items} Artikel automatisch hinzugefügt"
            else:
                noun = "item" if items == 1 else "items"
                body = f"{store} · {items} {noun} added automatically"
            if replaced is not None:
                name = replaced.de if locale == "de" else replaced.en
                body += ". " + texts["receipt.replaced"].format(name=name)
            return "Speis", body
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
            return texts["first_check.title"].format(food=food), texts["first_check.body"]
        case CheckRequested(check=check, expiring=None):
            return render(check, locale)
        case CheckRequested(check=check, expiring=expiring):
            assert expiring is not None
            # The check they asked for is the one that rides along.
            return render(structs.replace(expiring, also=check.first), locale)
