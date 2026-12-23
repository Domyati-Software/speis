"""Declarative msgspec.Struct registry for Speis MCP tools."""

import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any
from uuid import UUID

import msgspec
from msgspec import Struct, structs
from sqlalchemy.ext.asyncio import AsyncSession

from speis.mcp.households import (
    ConnectedHousehold,
    HouseholdChoiceError,
    resolve_households,
)

# List rows in one answer about several households, shared evenly between them.
COMBINED_ROWS = 200

type ToolHandler[T: Struct] = Callable[[AsyncSession, UUID, UUID, T], Awaitable[dict[str, Any]]]


class UnknownToolError(Exception):
    pass


class ToolInputError(Exception):
    pass


def tool_result(payload: dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    """What a tool answers. The registry adds the household and the text for the client."""
    return {"structuredContent": payload, "isError": is_error}


def _with_text(result: dict[str, Any]) -> dict[str, Any]:
    text = json.dumps(result["structuredContent"], ensure_ascii=False)
    return {"content": [{"type": "text", "text": text}], **result}


def _reject_nul_bytes(value: Any, path: str = "") -> None:
    if isinstance(value, str):
        if "\x00" in value:
            raise ToolInputError(f"'{path or 'argument'}' contains invalid characters")
        return
    if isinstance(value, Mapping):
        for key, item in value.items():
            key_str = str(key)
            if "\x00" in key_str:
                raise ToolInputError("argument key contains invalid characters")
            child = f"{path}.{key_str}" if path else key_str
            _reject_nul_bytes(item, child)
        return
    if isinstance(value, list):
        for idx, item in enumerate(value):
            _reject_nul_bytes(item, f"{path}[{idx}]")


def _inline_schema(struct_type: type[Struct]) -> dict[str, Any]:
    raw = msgspec.json.schema(struct_type)
    defs: dict[str, Any] = raw.get("$defs", {})

    def resolve(node: Any) -> Any:
        if isinstance(node, dict):
            if "$ref" in node:
                key = node["$ref"].removeprefix("#/$defs/")
                resolved = resolve(defs[key])
                if isinstance(resolved, dict):
                    extras = {k: resolve(v) for k, v in node.items() if k not in ("$ref", "$defs")}
                    return {**resolved, **extras}
                return resolved
            return {k: resolve(v) for k, v in node.items() if k != "$defs"}
        if isinstance(node, list):
            return [resolve(v) for v in node]
        return node

    schema: dict[str, Any] = resolve(raw)
    schema.pop("title", None)
    return schema


def _mcp_schema(
    name: str, description: str, input_schema: dict[str, Any], *, read_only: bool
) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "inputSchema": input_schema,
        "annotations": {
            "readOnlyHint": read_only,
            "destructiveHint": False,
            "idempotentHint": read_only,
            "openWorldHint": False,
        },
    }


class ToolSpec[T: Struct](Struct, frozen=True):
    """A tool about one household. Its handler gets the household the call resolved to."""

    name: str
    description: str
    input_type: type[T]
    handler: ToolHandler[T]
    read_only: bool = False
    rows: str | None = None
    """The list in the answer that is cut when several households share one answer."""
    one_household: tuple[str, ...] = ()
    """Arguments of a read that belong to one household, such as a page cursor."""

    def to_mcp_schema(self) -> dict[str, Any]:
        schema = _inline_schema(self.input_type)
        if self.read_only:
            description = "Leave it out to get every connected household, grouped by household."
            if self.one_household:
                names = " or ".join(f"`{name}`" for name in self.one_household)
                description += f" Required together with {names} if several are connected."
            hint = "Answers for every connected household unless `household` names one."
        else:
            description = "Required if several households are connected. Never guess it."
            hint = (
                "If several households are connected, `household` is required: ask the user "
                "when it is unclear."
            )
        household = {
            "type": "string",
            "description": f"Household id or exact name from list_households. {description}",
        }
        schema["properties"] = {"household": household, **schema["properties"]}
        return _mcp_schema(
            self.name, f"{self.description} {hint}", schema, read_only=self.read_only
        )


class ConnectionToolSpec(Struct, frozen=True):
    """A read-only tool about the connection itself. It takes no arguments."""

    name: str
    description: str
    answer: Callable[[Sequence[ConnectedHousehold]], dict[str, Any]]

    def to_mcp_schema(self) -> dict[str, Any]:
        return _mcp_schema(self.name, self.description, _inline_schema(NoInput), read_only=True)


class NoInput(Struct, forbid_unknown_fields=True, kw_only=True):
    pass


async def _answer_for[T: Struct](
    db: AsyncSession,
    spec: ToolSpec[T],
    household: ConnectedHousehold,
    user_id: UUID,
    arguments: dict[str, Any],
    *,
    max_rows: int | None = None,
) -> dict[str, Any]:
    """Runs the tool for one household. A refused call leaves nothing behind."""
    savepoint = await db.begin_nested()
    try:
        parsed = msgspec.convert(arguments, spec.input_type, strict=True)
        limit = getattr(parsed, "limit", None)
        if max_rows is not None and limit is not None:
            parsed = structs.replace(parsed, limit=min(limit, max_rows))
        result = await spec.handler(db, household.id, user_id, parsed)
    except (ToolInputError, msgspec.ValidationError) as err:
        await savepoint.rollback()
        result = tool_result({"error": "invalid_arguments", "message": str(err)}, is_error=True)
    except BaseException:
        await savepoint.rollback()
        raise
    else:
        await savepoint.commit()
    payload = result["structuredContent"]
    rows = payload.get(spec.rows) if spec.rows is not None else None
    if max_rows is not None and rows is not None and len(rows) > max_rows:
        payload = {**payload, spec.rows: rows[:max_rows], "shown": max_rows, "truncated": True}
    labels = {"household": household.name, "household_id": str(household.id)}
    return {**result, "structuredContent": {**labels, **payload}}


class ToolRegistry:
    def __init__(self) -> None:
        self._specs: dict[str, ToolSpec[Any] | ConnectionToolSpec] = {}

    def add(self, spec: ToolSpec[Any] | ConnectionToolSpec) -> None:
        self._specs[spec.name] = spec

    def schemas(self) -> list[dict[str, Any]]:
        return [spec.to_mcp_schema() for spec in self._specs.values()]

    async def call(
        self,
        db: AsyncSession,
        connected: Sequence[ConnectedHousehold],
        user_id: UUID,
        name: str,
        arguments: Mapping[str, Any],
    ) -> dict[str, Any]:
        spec = self._specs.get(name)
        if spec is None:
            raise UnknownToolError(name)
        try:
            _reject_nul_bytes(arguments)
            if isinstance(spec, ConnectionToolSpec):
                msgspec.convert(arguments, NoInput, strict=True)
                return _with_text(tool_result(spec.answer(connected)))
            own = dict(arguments)
            named = msgspec.convert(own.pop("household", None), str | None, strict=True)
            households = resolve_households(
                connected,
                named,
                needs_one=not spec.read_only
                or any(own.get(argument) is not None for argument in spec.one_household),
            )
        except HouseholdChoiceError as err:
            return _with_text(tool_result(err.payload, is_error=True))
        except (ToolInputError, msgspec.ValidationError) as err:
            return _with_text(
                tool_result({"error": "invalid_arguments", "message": str(err)}, is_error=True)
            )
        if len(households) == 1:
            return _with_text(await _answer_for(db, spec, households[0], user_id, own))
        max_rows = max(1, COMBINED_ROWS // len(households))
        answers = [
            await _answer_for(db, spec, household, user_id, own, max_rows=max_rows)
            for household in households
        ]
        combined: dict[str, Any] = {
            "households": [answer["structuredContent"] for answer in answers]
        }
        if any(group.get("truncated") for group in combined["households"]):
            combined["message"] = (
                "Groups marked 'truncated' are cut to 'shown' rows. Call again with 'household' "
                "for the full list of one household."
            )
        return _with_text(
            tool_result(combined, is_error=all(answer["isError"] for answer in answers))
        )


registry = ToolRegistry()
