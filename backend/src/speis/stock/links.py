"""Barcode and receipt links, including corrections made from a lot."""

from collections.abc import Callable

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from speis.barcodes.rules import is_valid_barcode
from speis.db.models import BarcodeAlias, ReceiptAlias
from speis.receipts.aldi import readable_name
from speis.receipts.lines import receipt_text
from speis.stock.apply import Lot, SetFood, SetVariant
from speis.stock.commands import ForgetLink, LinkBarcode, LinkReceiptText, Rejected
from speis.stock.state import Context, LinkKey, LinkState, Record
from speis.stock.storage import require_food


async def _find_link(db: AsyncSession, ctx: Context, key: LinkKey) -> LinkState | None:
    table, column, fields = _LINK_TABLES[key.source]
    row = (
        await db.execute(
            select(*(getattr(table, name) for name in fields))
            .where(table.household_id == ctx.household_id, column == key.key)
            .with_for_update()
        )
    ).one_or_none()
    return None if row is None else LinkState(**row._mapping)


async def replace_link(
    db: AsyncSession,
    ctx: Context,
    key: LinkKey,
    new: LinkState | Callable[[LinkState | None], LinkState | None] | None,
) -> tuple[LinkKey, LinkState | None]:
    """Sets what a barcode or receipt line is, or with None forgets it, and returns the state
    before. `new` may be built from that state, to keep what the command leaves out."""
    before = await _find_link(db, ctx, key)
    state = new(before) if callable(new) else new
    table, column, fields = _LINK_TABLES[key.source]
    if state is None:
        await db.execute(
            delete(table).where(table.household_id == ctx.household_id, column == key.key)
        )
        return key, before
    values = {name: getattr(state, name) for name in fields}
    statement = pg_insert(table).values(
        household_id=ctx.household_id, **{column.key: key.key}, **values
    )
    await db.execute(
        statement.on_conflict_do_update(
            index_elements=[table.household_id, column],
            set_={name: statement.excluded[name] for name in fields},
        )
    )
    return key, before


LINK_FIELDS = ("food_id", "variant", "linked_by", "linked_at", "picked")
BARCODE_LINK_FIELDS = (*LINK_FIELDS, "pack_size")
RECEIPT_LINK_FIELDS = (*LINK_FIELDS, "store", "name")
_LINK_TABLES = {
    "barcode": (BarcodeAlias, BarcodeAlias.barcode, BARCODE_LINK_FIELDS),
    "receipt_line": (ReceiptAlias, ReceiptAlias.text, RECEIPT_LINK_FIELDS),
}


async def relink(
    db: AsyncSession, ctx: Context, lot: Lot, command: SetFood | SetVariant
) -> list[tuple[LinkKey, LinkState | None]]:
    """The code and receipt line a lot came from now name the lot's new food or variety, as the
    member's choice. A code cannot be "not food", so with no food its link is forgotten."""
    food_id = command.food_id if isinstance(command, SetFood) else lot.food_id
    variant = lot.variant if isinstance(command, SetFood) else command.variant
    if food_id == lot.food_id and variant == lot.variant:
        return []
    links = []
    if lot.barcode is not None:
        links.append(
            await replace_link(
                db,
                ctx,
                LinkKey("barcode", lot.barcode),
                None
                if food_id is None
                else lambda before: LinkState(
                    food_id=food_id,
                    variant=variant,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=True,
                    pack_size=before.pack_size if before else None,
                ),
            )
        )
    if (text := lot.receipt_text) is not None:
        links.append(
            await replace_link(
                db,
                ctx,
                LinkKey("receipt_line", text),
                lambda before: LinkState(
                    food_id=food_id,
                    variant=variant if food_id else None,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=True,
                    store=before.store if before else None,
                    name=readable_name(text, before.name if before else None),
                ),
            )
        )
    return links


LinkCommand = LinkBarcode | LinkReceiptText | ForgetLink


def link_key(command: LinkCommand) -> LinkKey:
    """Lock and change the same key even when the receipt text needs normalizing."""
    if isinstance(command, LinkBarcode):
        return LinkKey("barcode", command.barcode)
    if isinstance(command, LinkReceiptText):
        return LinkKey("receipt_line", receipt_text(command.text))
    return LinkKey(
        command.source,
        receipt_text(command.key) if command.source == "receipt_line" else command.key,
    )


async def change_link(db: AsyncSession, ctx: Context, command: LinkCommand) -> Record:
    key = link_key(command)
    match command:
        case LinkBarcode():
            if not is_valid_barcode(command.barcode):
                raise Rejected("invalid_barcode")
            await require_food(db, ctx, command.food_id)
            state = LinkState(
                food_id=command.food_id,
                variant=command.variant,
                pack_size=command.pack_size,
                linked_by=ctx.user_id,
                linked_at=command.occurred_at,
                picked=True,
            )
            link = await replace_link(db, ctx, key, state)
            return Record(food_id=command.food_id, links=[link])
        case LinkReceiptText():
            text = key.key
            if not text:
                raise Rejected("invalid_entry")
            if command.food_id is not None:
                await require_food(db, ctx, command.food_id)
            link = await replace_link(
                db,
                ctx,
                key,
                lambda before: LinkState(
                    food_id=command.food_id,
                    variant=command.variant,
                    linked_by=ctx.user_id,
                    linked_at=command.occurred_at,
                    picked=command.picked,
                    store=command.store or (before.store if before else None),
                    name=readable_name(text, command.name or (before.name if before else None)),
                ),
            )
            return Record(food_id=command.food_id, links=[link])
        case ForgetLink():
            link = await replace_link(db, ctx, key, None)
            return Record(
                food_id=link[1].food_id if link[1] else None, links=[link] if link[1] else []
            )
