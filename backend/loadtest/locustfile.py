"""Locust load test for the Speis backend.

Simulates four concurrent user personas:
- InventoryUser (weight 45): stock reads (with ETag), food search/catalog, adding & mutating lots,
  custom foods, shopping list & trips, events, stats, and waste log.
- BarcodeUser (weight 30): resolving household-known and retail-catalog barcodes, linking & adding.
- PdfReceiptUser (weight 15): uploading digital receipt PDFs, applying matched items, listing links.
- OcrReceiptUser (weight 10): uploading receipt photos for OCR, applying matched items.

Examples:
    # Interactive Web UI on http://localhost:8089
    uv run locust -f loadtest/locustfile.py --host http://127.0.0.1:8000

    # Headless run (12 users, ramp 4/s, 30s)
    uv run locust -f loadtest/locustfile.py --host http://127.0.0.1:8000 \
        --headless -u 12 -r 4 -t 30s

    # Run only specific personas
    uv run locust -f loadtest/locustfile.py --host http://127.0.0.1:8000 \
        --headless -u 10 -r 5 -t 30s BarcodeUser InventoryUser
"""

from __future__ import annotations

import itertools
import random
import uuid
from datetime import UTC, date, datetime, timedelta
from http.cookies import SimpleCookie
from typing import Any

from locust import HttpUser, between, events, task
from locust.env import Environment

from loadtest.payloads import SEARCH_TERMS, LoadTestPayloads, get_payloads
from speis.auth.sessions import SESSION_COOKIE

_USER_COUNTER = itertools.count(1)


@events.init_command_line_parser.add_listener
def _add_custom_args(parser: Any) -> None:
    parser.add_argument(
        "--public-url",
        type=str,
        default="http://localhost:5173",
        help="Origin header matching backend PUBLIC_URL (default: http://localhost:5173)",
    )


@events.test_start.add_listener
def _preload_payloads(environment: Environment, **kwargs: Any) -> None:
    _ = (environment, kwargs)
    get_payloads()


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _command(kind: str, **fields: Any) -> dict[str, Any]:
    return {"type": kind, "id": str(uuid.uuid4()), "occurred_at": _now_iso(), **fields}


def _extract_session_token(set_cookie_header: str) -> str:
    jar = SimpleCookie()
    jar.load(set_cookie_header)
    if SESSION_COOKIE in jar:
        return jar[SESSION_COOKIE].value
    raise RuntimeError(f"Missing {SESSION_COOKIE} cookie in dev-login response")


class SpeisUser(HttpUser):
    """Base Locust user that signs in via dev-login and bootstraps its household."""

    abstract = True
    host = "http://127.0.0.1:8000"
    wait_time = between(0.2, 1.0)

    household_id: str
    fridge_id: str
    freezer_id: str
    pantry_id: str
    food_ids: list[str]
    category_keys: list[str]
    payloads: LoadTestPayloads
    rng: random.Random

    def on_start(self) -> None:
        self.payloads = get_payloads()
        user_num = next(_USER_COUNTER)
        self.rng = random.Random(42 + user_num * 1009)

        parsed = getattr(self.environment, "parsed_options", None)
        public_url = getattr(parsed, "public_url", "http://localhost:5173").rstrip("/")
        self.client.headers.update(
            {
                "origin": public_url,
                "accept-language": "de",
            }
        )

        # Authenticate via local dev-login and attach the __Host- session cookie explicitly
        # so it is sent over plain HTTP against localhost.
        name = f"LoadTest {type(self).__name__[:14]} {user_num}"
        with self.client.post(
            "/api/auth/dev-login",
            json={"name": name},
            name="setup: POST /api/auth/dev-login",
            catch_response=True,
        ) as res:
            if res.status_code != 204:
                res.failure(f"dev-login failed ({res.status_code}): {res.text[:120]}")
                return
            token = _extract_session_token(res.headers.get("set-cookie", ""))
            self.client.cookies.clear()
            self.client.headers["cookie"] = f"{SESSION_COOKIE}={token}"
            res.success()

        me_res = self.client.get("/api/me", name="setup: GET /api/me")
        me_res.raise_for_status()
        self.household_id = me_res.json()["main_household_id"]

        hh_res = self.client.get(
            f"/api/households/{self.household_id}",
            name="setup: GET /api/households/{id}",
        )
        hh_res.raise_for_status()
        locations = hh_res.json()["locations"]
        by_kind = {loc["kind"]: loc["id"] for loc in locations}
        default_loc = locations[0]["id"]
        self.fridge_id = by_kind.get("fridge", default_loc)
        self.freezer_id = by_kind.get("freezer", default_loc)
        self.pantry_id = by_kind.get("pantry", default_loc)

        foods_res = self.client.get(
            f"/api/households/{self.household_id}/foods",
            name="setup: GET /foods",
        )
        foods_res.raise_for_status()
        catalog = foods_res.json()
        self.food_ids = [food["id"] for food in catalog["foods"]]
        self.category_keys = [cat["key"] for cat in catalog["categories"]]

    def _random_location(self) -> str:
        return self.rng.choice((self.fridge_id, self.freezer_id, self.pantry_id))

    def _make_add_command(
        self,
        *,
        food_id: str | None = None,
        barcode: str | None = None,
        receipt_text: str | None = None,
        units: int | None = None,
    ) -> dict[str, Any]:
        days_ahead = self.rng.randint(3, 45)
        expiry = (date.today() + timedelta(days=days_ahead)).isoformat()
        payload: dict[str, Any] = {
            "food_id": food_id or self.rng.choice(self.food_ids),
            "location_id": self._random_location(),
            "expires_on": expiry,
            "date_kind": self.rng.choice(("best_before", "use_by")),
            "units": units or self.rng.randint(1, 3),
            "estimated": self.rng.random() < 0.4,
        }
        if barcode is not None:
            payload["barcode"] = barcode
        if receipt_text is not None:
            payload["receipt_text"] = receipt_text
        return _command("add", **payload)

    def _send_commands(self, label: str, commands: list[dict[str, Any]]) -> None:
        self.client.post(
            f"/api/households/{self.household_id}/commands",
            json=commands,
            name=f"POST /commands [{label}]",
        )

    def _apply_receipt_items(self, receipt: dict[str, Any]) -> None:
        items: list[dict[str, Any]] = receipt.get("items", [])
        if not items:
            return
        store = receipt.get("store")
        selected = items[: min(6, len(items))]
        commands: list[dict[str, Any]] = []
        for item in selected:
            match = item.get("match", {})
            match_type = match.get("type")
            food_id: str | None = None
            picked = True
            if match_type == "known":
                food_id = match.get("food_id")
                picked = False
            elif match_type == "suggested" and match.get("food_ids"):
                food_id = match["food_ids"][0]
                picked = False
            elif match_type == "unknown":
                food_id = self.rng.choice(self.food_ids)
                picked = True
            if food_id is None:
                continue
            text = item.get("text")
            if text and match_type != "known":
                commands.append(
                    _command(
                        "link_receipt_text",
                        text=text[:80],
                        food_id=food_id,
                        picked=picked,
                        store=store[:20] if isinstance(store, str) else None,
                        name=(item.get("name") or text)[:80],
                    )
                )
            commands.append(
                self._make_add_command(
                    food_id=food_id,
                    receipt_text=text[:80] if text else None,
                    units=max(1, min(int(item.get("units", 1)), 12)),
                )
            )
        if commands:
            self._send_commands("receipt_apply", commands)


class InventoryUser(SpeisUser):
    """Simulates household members managing their fridge/pantry, shopping list, and stats."""

    weight = 45
    stock_etag: str | None = None
    in_trip: bool = False

    def on_start(self) -> None:
        super().on_start()
        self.stock_etag = None
        self.in_trip = False
        seed_cmds = [self._make_add_command() for _ in range(4)]
        self.client.post(
            f"/api/households/{self.household_id}/commands",
            json=seed_cmds,
            name="setup: POST /commands [seed_stock]",
        )

    @task(22)
    def poll_stock(self) -> None:
        headers = {"if-none-match": self.stock_etag} if self.stock_etag else {}
        with self.client.get(
            f"/api/households/{self.household_id}/stock",
            headers=headers,
            name="GET /stock",
            catch_response=True,
        ) as res:
            if res.status_code == 200:
                self.stock_etag = res.headers.get("etag")
                res.success()
            elif res.status_code == 304:
                res.success()
            else:
                res.failure(f"Unexpected status {res.status_code}")

    @task(14)
    def search_foods(self) -> None:
        query = self.rng.choice(SEARCH_TERMS)
        self.client.get(
            f"/api/households/{self.household_id}/foods/search",
            params={"q": query},
            name="GET /foods/search",
        )

    @task(6)
    def load_catalog(self) -> None:
        self.client.get(
            f"/api/households/{self.household_id}/foods",
            name="GET /foods",
        )

    @task(20)
    def add_food(self) -> None:
        cmds: list[dict[str, Any]] = []
        if self.rng.random() < 0.10 and self.category_keys:
            custom_id = str(uuid.uuid4())
            cmds.append(
                _command(
                    "create_food",
                    id=custom_id,
                    name=f"Homemade Soup {self.rng.randint(1, 999)}",
                    category=self.rng.choice(self.category_keys),
                    location_kind="fridge",
                    date_kind="use_by",
                )
            )
            cmds.append(self._make_add_command(food_id=custom_id))
        else:
            count = self.rng.randint(1, 3)
            cmds.extend(self._make_add_command() for _ in range(count))
        self._send_commands("stock_add", cmds)

    @task(18)
    def mutate_lot(self) -> None:
        res = self.client.get(
            f"/api/households/{self.household_id}/stock",
            name="GET /stock",
        )
        if res.status_code != 200:
            return
        self.stock_etag = res.headers.get("etag")
        lots: list[dict[str, Any]] = res.json().get("lots", [])
        if not lots:
            self._send_commands("stock_add", [self._make_add_command()])
            return
        lot = self.rng.choice(lots)
        lot_key = {
            "food_id": lot["food_id"],
            "location_id": lot["location_id"],
            "expires_on": lot["expires_on"],
            "variant": lot.get("variant"),
        }
        action = self.rng.choice(
            (
                "open",
                "set_level",
                "move",
                "freeze",
                "use_up",
                "discard",
                "confirm",
                "set_expiry",
            )
        )
        if action == "open":
            cmd = _command("open", lot=lot_key)
        elif action == "set_level":
            level = self.rng.choice(("low", "half", "full"))
            cmd = _command("set_level", lot=lot_key, level=level)
        elif action == "move":
            cmd = _command("move", lot=lot_key, to_location_id=self._random_location())
        elif action == "freeze":
            new_exp = (date.today() + timedelta(days=90)).isoformat()
            cmd = _command(
                "freeze",
                lot=lot_key,
                to_location_id=self.freezer_id,
                expires_on=new_exp,
            )
        elif action == "use_up":
            cmd = _command("use_up", lot=lot_key, units=1)
        elif action == "discard":
            cmd = _command("discard", lot=lot_key, units=1)
        elif action == "confirm":
            cmd = _command("confirm", lot=lot_key)
        else:
            new_exp = (date.today() + timedelta(days=self.rng.randint(2, 30))).isoformat()
            cmd = _command(
                "set_expiry",
                lot=lot_key,
                expires_on=new_exp,
                date_kind=lot.get("date_kind", "best_before"),
                estimated=False,
            )
        self._send_commands("stock_mutate", [cmd])

    @task(10)
    def manage_shopping(self) -> None:
        food_id = self.rng.choice(self.food_ids)
        cmds = [
            _command("shopping_add", food_id=food_id, quantity=self.rng.randint(1, 3)),
            _command("shopping_check", food_id=food_id, checked=True),
        ]
        if self.rng.random() < 0.4:
            cmds.append(_command("shopping_remove", food_id=food_id))
        self._send_commands("shopping", cmds)

        if self.rng.random() < 0.25:
            if self.in_trip:
                res = self.client.delete(
                    f"/api/households/{self.household_id}/shopping/trip",
                    name="DELETE /shopping/trip",
                )
            else:
                res = self.client.put(
                    f"/api/households/{self.household_id}/shopping/trip",
                    name="PUT /shopping/trip",
                )
            if res.status_code == 204:
                self.in_trip = not self.in_trip

    @task(10)
    def view_history_and_stats(self) -> None:
        endpoint = self.rng.choice(("events", "stats", "waste"))
        self.client.get(
            f"/api/households/{self.household_id}/{endpoint}",
            name=f"GET /{endpoint}",
        )


class BarcodeUser(SpeisUser):
    """Simulates users scanning barcodes (known aliases and retail catalog) and adding stock."""

    weight = 30
    linked_barcodes: list[str]

    def on_start(self) -> None:
        super().on_start()
        self.linked_barcodes = []
        if self.payloads.retail_barcodes:
            seed_codes = self.rng.sample(
                self.payloads.retail_barcodes,
                min(3, len(self.payloads.retail_barcodes)),
            )
            seed_cmds = [
                _command(
                    "link_barcode",
                    barcode=code,
                    food_id=self.rng.choice(self.food_ids),
                    picked=True,
                )
                for code in seed_codes
            ]
            self.client.post(
                f"/api/households/{self.household_id}/commands",
                json=seed_cmds,
                name="setup: POST /commands [seed_barcodes]",
            )
            self.linked_barcodes.extend(seed_codes)

    @task(15)
    def list_aliases(self) -> None:
        self.client.get(
            f"/api/households/{self.household_id}/barcodes",
            name="GET /barcodes",
        )

    @task(30)
    def scan_known_barcode(self) -> None:
        if not self.linked_barcodes:
            return
        code = self.rng.choice(self.linked_barcodes)
        res = self.client.get(
            f"/api/households/{self.household_id}/barcodes/{code}/resolve",
            name="GET /barcodes/{code}/resolve [known]",
        )
        if res.status_code != 200:
            return
        body = res.json()
        if body.get("type") == "known" and self.rng.random() < 0.7:
            self._send_commands(
                "barcode_add",
                [self._make_add_command(food_id=body["food_id"], barcode=code)],
            )

    @task(55)
    def scan_retail_barcode(self) -> None:
        if not self.payloads.retail_barcodes:
            return
        code = self.rng.choice(self.payloads.retail_barcodes)
        res = self.client.get(
            f"/api/households/{self.household_id}/barcodes/{code}/resolve",
            name="GET /barcodes/{code}/resolve [retail]",
        )
        if res.status_code != 200:
            return
        body = res.json()
        resolution_type = body.get("type")
        if resolution_type == "known":
            food_id = body["food_id"]
            if self.rng.random() < 0.7:
                self._send_commands(
                    "barcode_add",
                    [self._make_add_command(food_id=food_id, barcode=code)],
                )
            return
        food_id = (
            body["food_ids"][0]
            if resolution_type == "suggested" and body.get("food_ids")
            else self.rng.choice(self.food_ids)
        )
        if self.rng.random() < 0.5:
            cmds = [
                _command(
                    "link_barcode",
                    barcode=code,
                    food_id=food_id,
                    picked=(resolution_type != "suggested"),
                ),
                self._make_add_command(food_id=food_id, barcode=code),
            ]
            self._send_commands("barcode_link_add", cmds)
            if code not in self.linked_barcodes and len(self.linked_barcodes) < 40:
                self.linked_barcodes.append(code)


class PdfReceiptUser(SpeisUser):
    """Simulates users uploading digital receipt PDFs and importing matched items."""

    weight = 15

    @task(78)
    def upload_pdf_receipt(self) -> None:
        if not self.payloads.pdfs:
            return
        fixture = self.rng.choice(self.payloads.pdfs)
        res = self.client.post(
            f"/api/households/{self.household_id}/receipts",
            files={"file": (f"{fixture.name}.pdf", fixture.content, "application/pdf")},
            name="POST /receipts [pdf]",
        )
        if res.status_code == 200:
            self._apply_receipt_items(res.json())

    @task(12)
    def list_receipt_links(self) -> None:
        self.client.get(
            f"/api/households/{self.household_id}/receipts/links",
            name="GET /receipts/links",
        )

    @task(10)
    def list_waiting_receipts(self) -> None:
        self.client.get(
            f"/api/households/{self.household_id}/receipts/waiting",
            name="GET /receipts/waiting",
        )


class OcrReceiptUser(SpeisUser):
    """Simulates users taking/uploading receipt photos for server-side OCR."""

    weight = 10

    @task(85)
    def upload_photo_receipt(self) -> None:
        if not self.payloads.photos:
            return
        fixture = self.rng.choice(self.payloads.photos)
        files = [("file", (name, data, "image/jpeg")) for name, data in fixture.images]
        res = self.client.post(
            f"/api/households/{self.household_id}/receipts/photo",
            files=files,
            timeout=120,
            name="POST /receipts/photo [ocr]",
        )
        if res.status_code == 200:
            self._apply_receipt_items(res.json())

    @task(15)
    def list_receipt_links(self) -> None:
        self.client.get(
            f"/api/households/{self.household_id}/receipts/links",
            name="GET /receipts/links",
        )
