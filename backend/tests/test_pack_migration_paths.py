"""Both deployed main and the branch preview can reach the merged schema."""

import asyncio
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from tests.database import local_database


@pytest.mark.parametrize("start", ["7e3c5a1b9f42", "d2a4b6c8e012"])
def test_pack_migration_paths_join_at_one_head(start: str) -> None:
    with local_database() as url:
        config = Config(Path(__file__).parents[1] / "alembic.ini")
        config.attributes["database_url"] = url
        # Whatever migrations come later, the tree has one head and both paths end on it.
        [head] = ScriptDirectory.from_config(config).get_heads()
        command.upgrade(config, start)
        command.upgrade(config, "head")

        async def verify() -> None:
            engine = create_async_engine(url)
            try:
                async with engine.connect() as connection:
                    versions = await connection.scalars(
                        text("SELECT version_num FROM alembic_version")
                    )
                    assert list(versions) == [head]
            finally:
                await engine.dispose()

        asyncio.run(verify())
