"""Declarative msgspec.Struct registry for Speis MCP tools."""

import json
from collections.abc import Awaitable, Callable, Mapping
from typing import Any
from uuid import UUID

import msgspec
from msgspec import Struct
from sqlalchemy.ext.asyncio import AsyncSession

type ToolHandler[T: Struct] = Callable[[AsyncSession, UUID, UUID, T], Awaitable[dict[str, Any]]]


class UnknownToolError(Exception):
    pass


class ToolInputError(Exception):
    pass


def tool_result(payload: Struct | dict[str, Any], *, is_error: bool = False) -> dict[str, Any]:
    data: Any = msgspec.to_builtins(payload) if isinstance(payload, Struct) else payload
    return {
        "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False)}],
        "structuredContent": data,
        "isError": is_error,
    }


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


class ToolSpec[T: Struct](Struct, frozen=True):
    name: str
    description: str
    input_type: type[T]
    handler: ToolHandler[T]
    read_only: bool = False

    def to_mcp_schema(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "description": self.description,
            "inputSchema": _inline_schema(self.input_type),
            "annotations": {
                "readOnlyHint": self.read_only,
                "destructiveHint": False,
                "idempotentHint": self.read_only,
                "openWorldHint": False,
            },
        }


class ToolRegistry:
    def __init__(self) -> None:
        self._specs: dict[str, ToolSpec[Any]] = {}

    def add(self, spec: ToolSpec[Any]) -> None:
        self._specs[spec.name] = spec

    def register[T: Struct](
        self,
        *,
        name: str,
        description: str,
        input_type: type[T],
        read_only: bool = False,
    ) -> Callable[[ToolHandler[T]], ToolHandler[T]]:
        def decorator(handler: ToolHandler[T]) -> ToolHandler[T]:
            self._specs[name] = ToolSpec(
                name=name,
                description=description,
                input_type=input_type,
                handler=handler,
                read_only=read_only,
            )
            return handler

        return decorator

    def schemas(self) -> list[dict[str, Any]]:
        return [spec.to_mcp_schema() for spec in self._specs.values()]

    async def call(
        self,
        db: AsyncSession,
        household_id: UUID,
        user_id: UUID,
        name: str,
        arguments: Mapping[str, Any],
    ) -> dict[str, Any]:
        spec = self._specs.get(name)
        if spec is None:
            raise UnknownToolError(name)
        savepoint = await db.begin_nested()
        try:
            _reject_nul_bytes(arguments)
            parsed = msgspec.convert(arguments, spec.input_type, strict=True)
            result = await spec.handler(db, household_id, user_id, parsed)
        except (ToolInputError, msgspec.ValidationError) as err:
            await savepoint.rollback()
            return tool_result(
                {"error": "invalid_arguments", "message": str(err)},
                is_error=True,
            )
        except BaseException:
            await savepoint.rollback()
            raise
        await savepoint.commit()
        return result


registry = ToolRegistry()
