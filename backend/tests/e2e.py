"""Run Playwright and its backend against the same isolated database."""

import os
import subprocess
import sys
from contextlib import nullcontext

from sqlalchemy.engine import make_url

from tests.database import local_database


def main() -> None:
    override = os.environ.get("E2E_DATABASE_URL")
    if override and not os.environ.get("CI"):
        target = make_url(override)
        if target.host in {"localhost", "127.0.0.1"} and target.port == 54329 and target.database:
            # Preserve the existing setup for explicitly named, persistent Compose databases.
            subprocess.run(
                [
                    "docker",
                    "compose",
                    "exec",
                    "-T",
                    "db",
                    "createdb",
                    "-U",
                    "speis",
                    "--",
                    target.database,
                ],
                stderr=subprocess.DEVNULL,
            )
    with nullcontext(override) if override else local_database() as url:
        env = {**os.environ, "DATABASE_URL": url}
        subprocess.run(["alembic", "upgrade", "head"], env=env, check=True)
        subprocess.run(["litestar", "speis", "sync-foods"], env=env, check=True)
        result = subprocess.run(
            ["pnpm", "playwright", "test", *sys.argv[1:]], cwd="../frontend", env=env
        )
        sys.exit(result.returncode)


if __name__ == "__main__":
    main()
