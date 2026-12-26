import uuid
import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from litestar.testing import AsyncTestClient

from speis.foods.catalog import built_in_food_id

MILK = str(built_in_food_id("milk"))
CREAM = str(built_in_food_id("cream"))
SALT = str(built_in_food_id("salt"))
PUDDING = str(built_in_food_id("protein_pudding"))
CINNAMON = str(built_in_food_id("cinnamon"))
# When a command happened unless the test says otherwise. It stays put while the server's clock runs
# on, so a test that asks how long ago something was sends its own `occurred_at`.
NOW = "2026-12-04T18:30:00+01:00"


def receipt_pdf(*items: str) -> bytes:
    """A one-page PDF whose text is a REWE receipt with these item lines."""
    return text_pdf("REWE Markt GmbH", "EUR", *items, "-" * 20, "SUMME EUR 0,00")


def lidl_pdf() -> bytes:
    """A one-page PDF whose text is a receipt of a store without rules of its own."""
    return text_pdf("LIDL", "EUR", "Milch  1,19 A", "Butter  2,29 A", "zu zahlen  3,48")


def kaufland_pdf(*items: str) -> bytes:
    """A one-page PDF whose text is a Kaufland receipt with these item lines."""
    return text_pdf("Kaufland", "Preis EUR", *items, "Summe 0,00")


def pdf_bytes(objects: Sequence[bytes]) -> bytes:
    """Serialize PDF object bodies with valid xref offsets and trailer."""
    raw = b"%PDF-1.4\n"
    offsets: list[int] = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(raw))
        raw += f"{number} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(raw)
    raw += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    raw += "".join(f"{offset:010d} 00000 n \n" for offset in offsets).encode()
    trailer = f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return raw + trailer.encode()


def text_pdf(*lines: str, pages: int = 1, compress: bool = False) -> bytes:
    """A PDF with one line of text for each of these. More pages repeat the first page, and
    a compressed content stream lets a small file hold many lines."""
    stream = (
        "BT /F1 9 Tf 11 TL 20 800 Td " + " ".join(f"({line}) '" for line in lines) + " ET"
    ).encode()
    if compress:
        stream = zlib.compress(stream)
    contents = f"<< /Length {len(stream)}{' /Filter /FlateDecode' if compress else ''} >>".encode()
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{' '.join(['3 0 R'] * pages)}] /Count {pages} >>".encode(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 842] /Contents 4 0 R"
        b" /Resources << /Font << /F1 5 0 R >> >> >>",
        contents + b"\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ]
    return pdf_bytes(objects)


async def main_household(client: AsyncTestClient) -> str:
    return (await client.get("/api/me")).json()["main_household_id"]


def command(kind: str, **fields: Any) -> dict[str, Any]:
    return {"type": kind, "id": str(uuid.uuid4()), "occurred_at": NOW, **fields}


@dataclass
class Home:
    """One member's view of a household: their client and the household's location ids."""

    client: AsyncTestClient
    id: str
    fridge: str
    freezer: str
    pantry: str

    @classmethod
    async def of(cls, client: AsyncTestClient, household_id: str | None = None) -> "Home":
        household_id = household_id or await main_household(client)
        household = (await client.get(f"/api/households/{household_id}")).json()
        kinds = {loc["kind"]: loc["id"] for loc in household["locations"]}
        return cls(client, household_id, kinds["fridge"], kinds["freezer"], kinds["pantry"])

    async def send(self, *commands: dict[str, Any]) -> list[dict[str, Any]]:
        response = await self.client.post(
            f"/api/households/{self.id}/commands", json=list(commands)
        )
        assert response.status_code == 200, response.text
        return response.json()

    async def read_receipt(self, content: bytes) -> Any:
        return await self.client.post(
            f"/api/households/{self.id}/receipts",
            files={"file": ("ebon.pdf", content, "application/pdf")},
        )

    async def read_receipt_photo(self, *images: bytes) -> Any:
        return await self.client.post(
            f"/api/households/{self.id}/receipts/photo",
            files=[("file", ("bon.jpg", image, "image/jpeg")) for image in images],
        )

    async def get_json(self, path: str) -> Any:
        """What the household answers for `path`, such as `receipts/links`."""
        response = await self.client.get(f"/api/households/{self.id}/{path}")
        assert response.status_code == 200, response.text
        return response.json()

    async def stock(self) -> dict[str, Any]:
        return await self.get_json("stock")

    async def lots(self) -> list[dict[str, Any]]:
        return (await self.stock())["lots"]

    async def shopping(self) -> list[dict[str, Any]]:
        return (await self.stock())["shopping"]

    async def foods(self) -> dict[str, Any]:
        return await self.get_json("foods")

    async def prediction_at(self, food_id: str, location_id: str) -> dict[str, Any] | None:
        """What sets the food's shelf life in this place: fixed, learned and built-in days."""
        food = next(f for f in (await self.foods())["foods"] if f["id"] == food_id)
        return food["predictions"].get(location_id)

    def add(self, food_id: str = MILK, **fields: Any) -> dict[str, Any]:
        return command(
            "add",
            **{
                "food_id": food_id,
                "location_id": self.fridge,
                "expires_on": "2026-12-10",
                "date_kind": "best_before",
                **fields,
            },
        )

    def key(
        self,
        food_id: str = MILK,
        location_id: str | None = None,
        expires_on: Any = "2026-12-10",
        variant: str | None = None,
    ):
        return {
            "food_id": food_id,
            "location_id": location_id or self.fridge,
            "expires_on": expires_on,
            "variant": variant,
        }


def summary(lots: list[dict[str, Any]]) -> list[tuple[Any, ...]]:
    """The parts of each lot that convergence is about, in a stable order."""
    return sorted(
        (
            lot["food_id"],
            lot["location_id"],
            lot["expires_on"] or "",
            lot["units"],
            lot["level"],
            lot["opened_on"] or "",
            lot["date_kind"],
        )
        for lot in lots
    )


async def join(home: Home, client: AsyncTestClient) -> Home:
    """The client's person joins the household with an invite, and their view of it."""
    response = await home.client.post(f"/api/households/{home.id}/invites")
    assert response.status_code == 201
    assert (await client.post(f"/api/invites/{response.json()['code']}/accept")).is_success
    return await Home.of(client, home.id)


async def signed_up(home: Home) -> str:
    """Signs the member's phone up for pushes and answers its endpoint."""
    me = (await home.client.get("/api/me")).json()
    endpoint = f"https://fcm.googleapis.com/fcm/send/{me['display_name']}"
    subscription = {"endpoint": endpoint, "keys": {"p256dh": "p", "auth": "a"}}
    assert (await home.client.put("/api/me/push-subscriptions", json=subscription)).is_success
    return endpoint
