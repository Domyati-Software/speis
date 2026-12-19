import msgspec
import pytest
from litestar.testing import AsyncTestClient

from speis.app import create_app
from speis.config import Settings

LOCAL_URL = "https://127.0.0.1"


@pytest.fixture
async def dev_client(settings: Settings):
    local = msgspec.structs.replace(settings, public_url=LOCAL_URL, dev_login=True)
    async with AsyncTestClient(app=create_app(local), base_url=LOCAL_URL) as client:
        yield client


async def test_dev_login_signs_in_a_local_user(dev_client: AsyncTestClient) -> None:
    response = await dev_client.post(
        "/api/auth/dev-login", json={"name": "Anna"}, headers={"origin": LOCAL_URL}
    )

    assert response.status_code == 204
    me = await dev_client.get("/api/me")
    assert me.status_code == 200
    assert me.json()["display_name"] == "Anna"


async def test_dev_login_reuses_the_same_user_for_the_same_name(
    dev_client: AsyncTestClient,
) -> None:
    ids = []
    for _ in range(2):
        await dev_client.post(
            "/api/auth/dev-login", json={"name": "Anna"}, headers={"origin": LOCAL_URL}
        )
        ids.append((await dev_client.get("/api/me")).json()["id"])

    assert ids[0] == ids[1]


async def test_dev_login_does_not_exist_by_default(client: AsyncTestClient) -> None:
    response = await client.post(
        "/api/auth/dev-login", json={"name": "Anna"}, headers={"origin": "https://speis.test"}
    )

    assert response.status_code in (404, 405)
