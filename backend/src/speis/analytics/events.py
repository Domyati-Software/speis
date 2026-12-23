from typing import Any, Literal
from uuid import UUID

from speis.analytics.client import Analytics

AuthProvider = Literal["google", "dev"]
ReceiptImportKind = Literal["pdf", "photo", "shortcut", "email"]


def capture_sign_in(
    analytics: Analytics,
    user_id: UUID,
    *,
    provider: AuthProvider,
    email: str,
    created: bool,
    is_test_user: bool = False,
) -> None:
    """Emit user_signed_up on account creation and user_signed_in on every sign-in."""
    person_props: dict[str, Any] = {"email": email}
    if is_test_user:
        person_props["$internal_or_test_user"] = True
    distinct_id = str(user_id)
    if created:
        analytics.capture(
            distinct_id,
            "user_signed_up",
            {"provider": provider, "$set": person_props},
        )
    analytics.capture(
        distinct_id,
        "user_signed_in",
        {"provider": provider, "is_new_user": created, "$set": person_props},
    )


def capture_receipt_imported(
    analytics: Analytics,
    user_id: UUID,
    household_id: UUID,
    *,
    kind: ReceiptImportKind,
    store: str | None,
    item_count: int,
    parked: bool = False,
) -> None:
    """Emit receipt_imported with canonical household and channel metadata."""
    if item_count <= 0:
        return
    props: dict[str, Any] = {
        "household_id": str(household_id),
        "kind": kind,
        "store": store or None,
        "item_count": item_count,
    }
    if parked:
        props["parked"] = True
    analytics.capture(str(user_id), "receipt_imported", props)
