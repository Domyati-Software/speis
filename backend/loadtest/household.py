"""One Locust coordinator, one independent HTTP session per family member.

Run with mise run loadtest:household. The coordinator stops after the last
wave. Locust records each member's HTTP request, including rejected commands.
"""

import logging
from contextlib import ExitStack
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

import gevent
from locust import HttpUser, events, task
from locust.clients import HttpSession
from locust.env import Environment
from locust.exception import StopUser
from locust.runners import LocalRunner

from loadtest.client import Households, send_commands, sign_in
from loadtest.workloads import (
    FIRST_WRITES,
    MAX_MEMBERS,
    RECEIPT_LINES,
    REJECTIONS,
    Wave,
    purchase_batch,
    stored_quantity,
    workloads,
)

log = logging.getLogger(__name__)


@events.test_start.add_listener
def _require_completion(environment: Environment, **kwargs: Any) -> None:
    # A time limit or interruption must not report a partial run as passing.
    environment.process_exit_code = 1


@events.init_command_line_parser.add_listener
def _options(parser: Any) -> None:
    parser.set_defaults(household_size=MAX_MEMBERS)
    parser.add_argument("--quick", action="store_true", help="One wave per case, no warmups")
    parser.add_argument(
        "--controls", action="store_true", help="Run comparable lock workloads only"
    )


@dataclass(frozen=True)
class Member:
    client: HttpSession
    user_id: str
    home: str
    fridge: str


def detail(client: HttpSession, home: str) -> dict[str, Any]:
    res = client.get(f"/api/households/{home}", name="setup: GET household", timeout=30)
    res.raise_for_status()
    return res.json()


class HouseholdUser(HttpUser):
    """Run fixed waves against a newly created family using the normal invite flow."""

    members: list[Member]
    locations: list[str]
    extra: list[str]
    foods: list[str]

    @task
    def measure(self) -> None:
        env = self.environment
        runner = env.runner
        assert runner is not None
        try:
            options = env.parsed_options
            if not isinstance(runner, LocalRunner) or options is None or options.num_users != 1:
                raise ValueError("Use one local coordinator (-u 1) and --household-size 1..30")
            with ExitStack() as stack:
                self.setup_household(stack, options.household_size, options.public_url)
                for wave in workloads(len(self.members), controls=options.controls):
                    self.run_wave(wave, options.quick)
            # Restore Locust's normal exit code handling for failed requests.
            env.process_exit_code = None
        except Exception:
            log.exception("Household benchmark did not complete")
        finally:
            gevent.spawn(runner.quit)
        raise StopUser

    def setup_household(self, stack: ExitStack, size: int, origin: str) -> None:
        group = Households(size)
        self.members = []
        for i in range(size):
            client = stack.enter_context(
                HttpSession(self.host, self.environment.events.request, self)
            )
            client.trust_env = False
            me = sign_in(client, origin, f"Family {group.run_id} {i}")
            own = me["main_household_id"]
            home = group.join(client, own)
            locations = detail(client, own)["locations"]
            fridge = next(loc["id"] for loc in locations if loc["kind"] == "fridge")
            self.members.append(Member(client, me["id"], own, fridge))
            if home != self.members[0].home:
                raise RuntimeError("Invite joined a different household")

        self.owner = self.members[0]
        self.base = f"/api/households/{self.owner.home}"
        shared = detail(self.owner.client, self.owner.home)
        actual = {m["user_id"] for m in shared["members"]}
        if len(actual) != size or actual != {m.user_id for m in self.members}:
            raise RuntimeError(f"Expected {size} distinct household members, got {len(actual)}")
        self.locations = [loc["id"] for loc in shared["locations"]]
        catalog = self.owner.client.get(self.base + "/foods", name="setup: GET foods", timeout=30)
        catalog.raise_for_status()
        self.foods = [f["id"] for f in catalog.json()["foods"] if not f["custom"]]
        if len(set(self.foods)) < max(size, RECEIPT_LINES):
            raise RuntimeError("Not enough distinct catalog foods for this workload")
        log.info("Verified %d distinct members in one household", size)

    def run_wave(self, wave: Wave, quick: bool) -> None:
        if wave.case == "delete_location":
            locations = detail(self.owner.client, self.owner.home)["locations"]
            self.extra = [loc["id"] for loc in locations if loc["id"] not in self.locations]
            if len(self.extra) != wave.clients:
                raise RuntimeError("Location creation count did not match the number of members")
        repeats = 1 if quick else wave.repeats
        warmup = wave.warmup and not quick
        for iteration in range(-int(warmup), repeats):
            marker = uuid4().hex if wave.case in FIRST_WRITES else None
            label = f"{wave.case} [{wave.clients}]"
            if iteration < 0:
                label = "warmup: " + label
            jobs = [
                gevent.spawn(self.request, wave.case, i, label, marker, iteration)
                for i in range(wave.clients)
            ]
            gevent.joinall(jobs, raise_error=True)
            if marker:
                self.verify_first_write(wave, marker)

    def verify_first_write(self, wave: Wave, marker: str) -> None:
        # Count committed units separately. HTTP successes alone can hide lost updates.
        with self.owner.client.get(
            self.base + "/stock",
            name=f"verify: {wave.case} [{wave.clients}]",
            catch_response=True,
            timeout=30,
        ) as res:
            if res.status_code != 200:
                res.failure(f"Could not verify {wave.case}")
                return
            stored = stored_quantity(wave.case, res.json(), marker)
            log.info("%s stored %d/%d", wave.case, stored, wave.clients)
            if stored != wave.clients:
                res.failure(f"Expected {wave.clients} units, stored {stored}")

    def request(self, case: str, i: int, label: str, marker: str | None, iteration: int) -> None:
        client = self.members[i].client
        home = self.members[i] if case == "independent" else self.owner
        base = self.base
        body = None
        match case:
            case "stock" | "waste" | "impact":
                method, path = "GET", f"/{case}"
            case "location":
                method, path, body = "PATCH", f"/locations/{home.fridge}", {"name": f"Kitchen {i}"}
            case "new_location":
                method, path, body = "POST", "/locations", {"name": f"Pantry {i}", "kind": "pantry"}
            case "delete_location":
                method, path = "DELETE", f"/locations/{self.extra[i]}"
            case "order":
                method, path, body = "PUT", "/locations/order", {"location_ids": self.locations}
            case "member":
                method, path, body = (
                    "PATCH",
                    f"/members/{self.members[1].user_id}",
                    {"role": "member"},
                )
            case "remove_member":
                method, path = "DELETE", f"/members/{self.members[iteration + 1].user_id}"
            case "main":
                method, base, path, body = "PUT", "/api", "/me", {"main_household_id": home.home}
            case "start" | "end":
                method, path = "PUT" if case == "start" else "DELETE", "/shopping/trip"
            case "rename" | "blank":
                method, path, body = (
                    "PATCH",
                    "",
                    {"name": "  " if case == "blank" else "My kitchen"},
                )
            case _:
                if case == "reconnect":
                    # One offline device and up to 29 interactive writers, reported separately.
                    if i:
                        gevent.sleep(0.05)
                    case = "add" if i else "backlog"
                    label += f" {case}"
                batch = purchase_batch(case, i, self.foods, home.fridge, marker)
                send_commands(client, home.home, label, batch, rejection=REJECTIONS.get(case))
                return
        with client.request(
            method, base + path, json=body, name=label, catch_response=True, timeout=30
        ) as res:
            if case == "blank" and res.status_code == 400:
                res.success()
            elif case == "blank" or not 200 <= res.status_code < 300:
                res.failure(f"Unexpected HTTP {res.status_code}")
