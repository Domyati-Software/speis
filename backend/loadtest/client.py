"""Authenticated sessions and invite-based household setup for Locust."""

from collections import deque
from http.cookies import SimpleCookie
from typing import Any
from uuid import uuid4

from gevent.lock import Semaphore
from locust import events
from locust.clients import HttpSession

from loadtest.commands import Command, result_error
from loadtest.workloads import MAX_MEMBERS
from speis.auth.sessions import SESSION_COOKIE


@events.init_command_line_parser.add_listener
def _options(parser: Any) -> None:
    parser.add_argument(
        "--public-url", default="http://localhost:5173", help="Origin matching the API PUBLIC_URL"
    )
    parser.add_argument(
        "--household-size",
        type=int,
        choices=list(range(1, MAX_MEMBERS + 1)),
        default=1,
        help="Group this many distinct users per household on each worker (1-30)",
    )


def sign_in(client: HttpSession, origin: str, name: str) -> dict[str, Any]:
    client.headers.update({"origin": origin.rstrip("/"), "accept-language": "de"})
    with client.post(
        "/api/auth/dev-login",
        json={"name": name},
        name="setup: POST /api/auth/dev-login",
        catch_response=True,
        timeout=30,
    ) as response:
        jar = SimpleCookie()
        jar.load(response.headers.get("set-cookie", ""))
        if response.status_code != 204 or SESSION_COOKIE not in jar:
            response.failure(f"dev-login failed ({response.status_code})")
        else:
            # Local HTTP clients must send the Secure cookie explicitly.
            client.cookies.clear()
            client.headers["cookie"] = f"{SESSION_COOKIE}={jar[SESSION_COOKIE].value}"
    response.raise_for_status()
    me = client.get("/api/me", name="setup: GET /api/me", timeout=30)
    me.raise_for_status()
    return me.json()


class Households:
    """Give each group one owner and a single-use invitation per other member."""

    def __init__(self, size: int):
        if not 1 <= size <= MAX_MEMBERS:
            raise ValueError(f"Expected 1 to {MAX_MEMBERS} members")
        self.size = size
        self.run_id = uuid4().hex[:12]
        self._codes: deque[str] = deque()
        self._lock = Semaphore()

    def join(self, client: HttpSession, own_home: str) -> str:
        if self.size == 1:
            return own_home
        with self._lock:
            if not self._codes:
                for _ in range(self.size - 1):
                    invite = client.post(
                        f"/api/households/{own_home}/invites",
                        name="setup: create invite",
                        timeout=30,
                    )
                    invite.raise_for_status()
                    self._codes.append(invite.json()["code"])
                return own_home
            code = self._codes.popleft()
        accepted = client.post(
            f"/api/invites/{code}/accept", name="setup: accept invite", timeout=30
        )
        accepted.raise_for_status()
        return accepted.json()["id"]


def send_commands(
    client: HttpSession,
    home: str,
    label: str,
    commands: list[Command],
    *,
    rejection: str | None = None,
) -> None:
    with client.post(
        f"/api/households/{home}/commands",
        json=commands,
        name=label,
        catch_response=True,
        timeout=120,
    ) as response:
        if response.status_code != 200:
            response.failure(f"Expected HTTP 200, got {response.status_code}")
            return
        try:
            error = result_error(commands, response.json(), rejection=rejection)
        except ValueError:
            error = "Invalid command response"
        if error:
            response.failure(error)
