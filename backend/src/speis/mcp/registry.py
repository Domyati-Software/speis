"""Declarative msgspec.Struct registry for Speis MCP tools."""

import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession

from speis.mcp.households import (
    ConnectedHousehold,
    HouseholdChoiceError,
    McpPrincipal,
    enter_household,
    resolve_households,
)

# List rows in one answer about several households, shared evenly between them.
COMBINED_ROWS = 200


class UnknownToolError(Exception):
    pass


class ToolInputError(Exception):
    pass


class ToolResult(Struct, frozen=True):
    payload: dict[str, Any]
    is_error: bool = False

    def to_mcp(self) -> dict[str, Any]:
        text = json.dumps(self.payload, ensure_ascii=False)
        return {
            "content": [{"type": "text", "text": text}],
            "structuredContent": self.payload,
            "isError": self.is_error,
        }


type ToolHandler[T: Struct] = Callable[[AsyncSession, UUID, UUID, T], Awaitable[ToolResult]]


def tool_result(payload: dict[str, Any], *, is_error: bool = False) -> ToolResult:
    return ToolResult(payload, is_error)


def _refusal(err: HouseholdChoiceError | ToolInputError | msgspec.ValidationError) -> ToolResult:
    if isinstance(err, HouseholdChoiceError):
        return ToolResult(err.payload, is_error=True)
    return ToolResult({"error": "invalid_arguments", "message": str(err)}, is_error=True)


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
    """A tool about one household. Its handler gets the household the call resolved to, and a
    handler that writes gets it locked."""

    name: str
    description: str
    input_type: type[T]
    handler: ToolHandler[T]
    read_only: bool = False
    needs_household: Callable[[T], bool] = lambda _data: False
    """Whether a read's arguments belong to one household, such as a page cursor."""
    limited: Callable[[T, int], T] = lambda data, _rows: data
    """A paged read's arguments, asking for at most so many rows."""

    def to_mcp_schema(self) -> dict[str, Any]:
        schema = _inline_schema(self.input_type)
        if self.read_only:
            description = "Leave it out to get every connected household, grouped by household."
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

    async def call(
        self, db: AsyncSession, principal: McpPrincipal, arguments: Mapping[str, Any]
    ) -> ToolResult:
        own = dict(arguments)
        named = msgspec.convert(own.pop("household", None), str | None, strict=True)
        data = msgspec.convert(own, self.input_type, strict=True)
        households = resolve_households(
            principal.households, named, needs_one=not self.read_only or self.needs_household(data)
        )
        if len(households) == 1:
            return await self._answer(db, principal, households[0], data)
        share = max(1, COMBINED_ROWS // len(households))
        data = self.limited(data, share)
        return _combined([await self._answer(db, principal, h, data) for h in households], share)

    async def _answer(
        self, db: AsyncSession, principal: McpPrincipal, household: ConnectedHousehold, data: T
    ) -> ToolResult:
        """Runs the tool for one household. A refused call leaves nothing behind."""
        savepoint = await db.begin_nested()
        try:
            await enter_household(db, principal, household, write=not self.read_only)
            result = await self.handler(db, household.id, principal.user_id, data)
        except (HouseholdChoiceError, ToolInputError) as err:
            await savepoint.rollback()
            result = _refusal(err)
        except BaseException:
            await savepoint.rollback()
            raise
        else:
            await savepoint.commit()
        labels = {"household": household.name, "household_id": str(household.id)}
        return ToolResult({**labels, **result.payload}, result.is_error)


def _combined(answers: Sequence[ToolResult], share: int) -> ToolResult:
    """One group per household. A list longer than `share` is cut and says so."""
    groups: list[dict[str, Any]] = []
    for answer in answers:
        cut = {
            key: value[:share]
            for key, value in answer.payload.items()
            if isinstance(value, list) and len(value) > share
        }
        marks = {"shown": share, "truncated": True} if cut else {}
        groups.append({**answer.payload, **cut, **marks})
    payload: dict[str, Any] = {"households": groups}
    if any("truncated" in group for group in groups):
        payload["message"] = (
            "Groups marked 'truncated' are cut to 'shown' rows. Call again with 'household' "
            "for the full list of one household."
        )
    return ToolResult(payload, is_error=all(answer.is_error for answer in answers))


class NoInput(Struct, forbid_unknown_fields=True, kw_only=True):
    pass


class ConnectionToolSpec(Struct, frozen=True):
    """A read-only tool about the connection itself. It takes no arguments."""

    name: str
    description: str
    answer: Callable[[McpPrincipal], ToolResult]

    def to_mcp_schema(self) -> dict[str, Any]:
        return _mcp_schema(self.name, self.description, _inline_schema(NoInput), read_only=True)

    async def call(
        self, _db: AsyncSession, principal: McpPrincipal, arguments: Mapping[str, Any]
    ) -> ToolResult:
        msgspec.convert(arguments, NoInput, strict=True)
        return self.answer(principal)


class ToolRegistry:
    def __init__(self) -> None:
        self._specs: dict[str, ToolSpec[Any] | ConnectionToolSpec] = {}

    def add(self, spec: ToolSpec[Any] | ConnectionToolSpec) -> None:
        self._specs[spec.name] = spec

    def schemas(self) -> list[dict[str, Any]]:
        return [spec.to_mcp_schema() for spec in self._specs.values()]

    async def call(
        self, db: AsyncSession, principal: McpPrincipal, name: str, arguments: Mapping[str, Any]
    ) -> dict[str, Any]:
        spec = self._specs.get(name)
        if spec is None:
            raise UnknownToolError(name)
        try:
            _reject_nul_bytes(arguments)
            result = await spec.call(db, principal, arguments)
        except (HouseholdChoiceError, ToolInputError, msgspec.ValidationError) as err:
            result = _refusal(err)
        return result.to_mcp()


registry = ToolRegistry()
