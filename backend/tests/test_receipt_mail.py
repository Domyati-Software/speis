import re
from email.message import EmailMessage
from pathlib import Path
from typing import Any

import msgspec
import pytest
from httpx import Response
from litestar.testing import AsyncTestClient
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from speis.app import create_app
from speis.config import Settings
from speis.notifications.push import Push
from speis.receipts.collect import Collector
from speis.receipts.inbound import forget_old_receipts
from speis.receipts.lines import ReceiptLine
from speis.receipts.model_read import ModelAnswer
from speis.receipts.stores import OTHER, PARSERS, PHOTO_PARSERS, STORE_NAMES, StoreReceipt
from tests.conftest import EMAIL_INGEST_SECRET, PUBLIC_URL, FakePush, Logged, MakeUser
from tests.stock_helpers import (
    MILK,
    Home,
    command,
    join,
    kaufland_pdf,
    lidl_pdf,
    receipt_pdf,
    signed_up,
    text_pdf,
)
from tests.test_collect import FakeBucket


async def receipt_address(home: Home) -> str:
    return (await home.get_json("receipt-address"))["address"]


async def test_a_household_gets_one_receipt_address_on_first_view(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))

    address = await receipt_address(anna)

    assert re.fullmatch(r"bon-[0-9a-hjkmnp-tv-z]{12}@bon\.speis\.test", address)
    assert await receipt_address(anna) == address
    assert await receipt_address(ben) != address


async def test_a_new_receipt_address_replaces_the_old_one(anna: Home) -> None:
    old = await receipt_address(anna)

    response = await anna.client.post(f"/api/households/{anna.id}/receipt-address")

    assert response.status_code == 200
    assert response.json()["address"] != old
    assert await receipt_address(anna) == response.json()["address"]


CORPUS = Path(__file__).parent / "receipts" / "corpus"
REWE_EBON = text_pdf(*(CORPUS / "rewe-ebon" / "receipt.txt").read_text().splitlines())
# An EDEKA eBon whose apples are not printed, so its total is 3,99 more than its lines.
EDEKA_SHORT = text_pdf(
    *(
        line
        for line in (CORPUS / "edeka-b-ebon" / "receipt.txt").read_text().splitlines()
        if "AEPFEL" not in line
    )
)
PASSED = (
    "mx.cloudflare.net; dkim=pass header.d=example.com header.s=s1"
    " (signature verified); dmarc=pass header.from=example.com; spf=none"
)


def receipt_mail(
    *pdfs: tuple[str, bytes],
    sender: str = "Anna <anna@example.com>",
    authentication: list[str] | None = None,
    others: list[tuple[str, str, bytes]] | None = None,
) -> bytes:
    """A mail with these PDF attachments, as Cloudflare hands it to the mail worker: its
    Authentication-Results field first."""
    message = EmailMessage()
    for field in [PASSED] if authentication is None else authentication:
        message["Authentication-Results"] = field
    message["From"] = sender
    message["To"] = "someone@bon.speis.test"
    message["Subject"] = "Dein REWE eBon"
    message.set_content("Danke für deinen Einkauf.")
    for name, content in pdfs:
        message.add_attachment(content, maintype="application", subtype="pdf", filename=name)
    for maintype, subtype, content in others or []:
        message.add_attachment(content, maintype=maintype, subtype=subtype, filename="logo")
    return message.as_bytes()


async def deliver(
    client: AsyncTestClient,
    raw: bytes,
    to: str,
    envelope_from: str = "bounce@mail.example.net",
    secret: str = EMAIL_INGEST_SECRET,
) -> Response:
    return await client.post(
        "/api/inbound/receipts",
        content=raw,
        headers={
            "authorization": f"Bearer {secret}",
            "x-speis-to": to,
            "x-speis-from": envelope_from,
        },
    )


async def waiting(home: Home) -> list[dict[str, Any]]:
    return await home.get_json("receipts/waiting")


async def test_a_forwarded_ebon_waits_for_review(anna: Home, client: AsyncTestClient) -> None:
    address = await receipt_address(anna)

    response = await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)

    assert response.status_code == 204
    [receipt] = await waiting(anna)
    assert (receipt["store"], receipt["lines"]) == ("rewe", 18)


async def test_a_mail_the_database_could_not_keep_is_refused_so_the_sender_retries(
    anna: Home, client: AsyncTestClient, monkeypatch: pytest.MonkeyPatch, pushes: FakePush
) -> None:
    address = await receipt_address(anna)
    phone = await signed_up(anna)
    commit = AsyncSession.commit

    async def fail_once(session: AsyncSession) -> None:
        monkeypatch.setattr(AsyncSession, "commit", commit)
        raise OperationalError("commit", {}, Exception("connection lost"))

    monkeypatch.setattr(AsyncSession, "commit", fail_once)
    refused = await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)

    assert (refused.status_code, refused.json()["status_code"]) == (500, 500)
    assert await waiting(anna) == []
    assert pushes.sent == []
    retried = await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)
    assert retried.status_code == 204
    assert len(await waiting(anna)) == 1
    assert [endpoint for endpoint, _ in pushes.sent] == [phone]


async def test_a_kaufland_receipt_sent_as_any_file_ending_in_pdf_waits_too(
    anna: Home, client: AsyncTestClient
) -> None:
    message = EmailMessage()
    message["Authentication-Results"] = PASSED
    message["From"] = "anna@example.com"
    message.add_attachment(
        kaufland_pdf("Milch  1,19 B"),
        maintype="application",
        subtype="octet-stream",
        filename="Kassenbon.PDF",
    )

    await deliver(client, message.as_bytes(), await receipt_address(anna))

    assert [(r["store"], r["lines"]) for r in await waiting(anna)] == [("kaufland", 1)]


async def test_a_mail_without_the_secret_is_refused(anna: Home, client: AsyncTestClient) -> None:
    address = await receipt_address(anna)
    raw = receipt_mail(("eBon.pdf", REWE_EBON))

    wrong = await deliver(client, raw, address, secret="x" * 33)
    missing = await client.post(
        "/api/inbound/receipts", content=raw, headers={"x-speis-to": address, "x-speis-from": ""}
    )

    assert (wrong.status_code, missing.status_code) == (401, 401)
    assert await waiting(anna) == []


async def test_mail_to_an_unknown_or_replaced_address_is_dropped(
    anna: Home, client: AsyncTestClient
) -> None:
    old = await receipt_address(anna)
    await anna.client.post(f"/api/households/{anna.id}/receipt-address")
    local_part = (await receipt_address(anna)).split("@")[0]
    raw = receipt_mail(("eBon.pdf", REWE_EBON))

    answers = [
        (await deliver(client, raw, to)).status_code
        for to in [old, "bon-0000000000000@bon.speis.test", f"{local_part}@elsewhere.test"]
    ]

    assert answers == [204, 204, 204]
    assert await waiting(anna) == []


async def test_mail_to_another_domain_reaches_no_household(
    anna: Home, client: AsyncTestClient
) -> None:
    response = await anna.client.post("/api/households", json={"name": "Ferienwohnung"})
    without_address = await Home.of(anna.client, response.json()["id"])
    local_part = (await receipt_address(anna)).split("@")[0]

    await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), f"{local_part}@elsewhere.test")

    assert await waiting(anna) == []
    assert await waiting(without_address) == []


async def test_an_address_matches_in_any_case(anna: Home, client: AsyncTestClient) -> None:
    address = await receipt_address(anna)

    await deliver(
        client, receipt_mail(("eBon.pdf", REWE_EBON), sender="ANNA@Example.COM"), address.upper()
    )

    assert len(await waiting(anna)) == 1


async def test_mail_from_someone_outside_the_household_is_dropped(
    anna: Home, client: AsyncTestClient, make_user: MakeUser
) -> None:
    await make_user("Eve")
    eve = "mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com"

    response = await deliver(
        client,
        receipt_mail(("eBon.pdf", REWE_EBON), sender="eve@example.com", authentication=[eve]),
        await receipt_address(anna),
        envelope_from="eve@example.com",
    )

    assert response.status_code == 204
    assert await waiting(anna) == []


async def test_mail_with_multiple_from_headers_is_dropped(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    duplicate_from = b"From: eve@example.com\r\n" + receipt_mail(("eBon.pdf", REWE_EBON))
    multi_address = receipt_mail(
        ("eBon.pdf", REWE_EBON), sender="anna@example.com, eve@example.com"
    )

    for raw in (duplicate_from, multi_address):
        response = await deliver(client, raw, address)
        assert response.status_code == 204
    assert await waiting(anna) == []


@pytest.mark.parametrize(
    "authentication",
    [
        [],
        ["mx.cloudflare.net; dkim=fail header.d=example.com; dmarc=fail header.from=example.com"],
        ["mx.cloudflare.net; dkim=pass header.d=mailer.example.net; dmarc=none"],
        ["mx.cloudflare.net; spf=pass smtp.mailfrom=anna@example.com"],
        ["mx.example.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com"],
        ["mx.cloudflare.net; dmarc=fail header.from=example.com", PASSED],
    ],
    ids=["none", "failed", "other-domain", "spf-is-not-the-header", "not-cloudflare", "forged"],
)
async def test_a_members_address_that_cloudflare_did_not_verify_is_dropped(
    anna: Home, client: AsyncTestClient, authentication: list[str]
) -> None:
    raw = receipt_mail(("eBon.pdf", REWE_EBON), authentication=authentication)

    response = await deliver(client, raw, await receipt_address(anna))

    assert response.status_code == 204
    assert await waiting(anna) == []


async def test_a_member_as_the_envelope_sender_needs_a_passing_spf(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    for result in ["fail", "pass"]:
        authentication = f"mx.cloudflare.net; spf={result} smtp.mailfrom=anna@example.com"
        raw = receipt_mail(
            ("eBon.pdf", REWE_EBON), sender="ebon@rewe.example", authentication=[authentication]
        )

        await deliver(client, raw, address, envelope_from="Anna@example.com")

    assert len(await waiting(anna)) == 1


async def test_only_readable_pdfs_wait_and_at_most_three(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    unreadable = receipt_mail(
        ("broken.pdf", b"%PDF-1.4 broken"),
        ("scan.pdf", text_pdf()),
        ("invoice.pdf", text_pdf("Rechnung", "Beratung  100,00")),
        others=[("image", "png", b"\x89PNG"), ("text", "plain", b"EUR\nMILCH 1,19 B")],
    )
    four = receipt_mail(*[(f"{n}.pdf", receipt_pdf(f"MILCH{n}  1,19 B")) for n in range(4)])

    only_deposit = receipt_mail(("deposit.pdf", receipt_pdf("PFAND 0,25 EURO  0,25 B *")))

    await deliver(client, unreadable, address)
    await deliver(client, only_deposit, address)
    assert await waiting(anna) == []
    await deliver(client, four, address)

    assert len(await waiting(anna)) == 3


async def test_each_mail_logs_one_line_that_says_what_became_of_it(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, logged: Logged
) -> None:
    address = await receipt_address(anna)
    await make_user("Eve")
    eve = "mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com"
    lidl = ("lidl.pdf", text_pdf("LIDL", "Milch 1,19 A"))
    mails = [
        (receipt_mail(("eBon.pdf", REWE_EBON)), "bon-0000000000000@bon.speis.test"),
        (receipt_mail(("eBon.pdf", REWE_EBON)), address.replace("bon.speis.test", "x.test")),
        (
            receipt_mail(("eBon.pdf", REWE_EBON), sender="eve@example.com", authentication=[eve]),
            address,
        ),
        (receipt_mail(), address),
        (receipt_mail(lidl), address),
        (receipt_mail(lidl, ("eBon.pdf", REWE_EBON)), address),
    ]
    records = logged("speis.receipts.inbound")

    for raw, to in mails:
        await deliver(client, raw, to)

    assert [record.getMessage() for record in records] == [
        "Dropped receipt mail: no household has this address, or it was replaced",
        "Dropped receipt mail: recipient is in another domain",
        "Dropped receipt mail: no verified sender is a member or a member's mailbox",
        "Dropped receipt mail: the mail carries no PDF",
        "Dropped receipt mail: no PDF is a readable receipt: unsupported_receipt",
        "Kept receipt mail: rewe (18 lines); not kept: unsupported_receipt",
    ]
    assert "eve@example.com" not in str(vars(records[2]))
    assert "Authentication-Results" not in str(vars(records[2]))
    assert records[1].__dict__["recipient_domain"] == "x.test"
    assert records[4].__dict__["refused"] == ["unsupported_receipt"]


@pytest.mark.parametrize("pdf", [REWE_EBON, EDEKA_SHORT], ids=["rewe", "edeka-missing-an-item"])
async def test_reviewing_a_waiting_receipt_reads_like_an_upload_now(
    anna: Home, client: AsyncTestClient, pdf: bytes
) -> None:
    await deliver(client, receipt_mail(("eBon.pdf", pdf)), await receipt_address(anna))
    [waiting_receipt] = await waiting(anna)
    opened_id = waiting_receipt["id"]
    url = f"/api/households/{anna.id}/receipts/waiting/{opened_id}"
    await anna.send(command("link_receipt_text", text="H-MILCH MINUS L", food_id=MILK))

    opened = await anna.client.get(url)

    assert opened.status_code == 200, opened.text
    assert opened.json() == {**(await anna.read_receipt(pdf)).json(), "waiting_id": opened_id}
    # Uploading the mailed PDF in the app finds the receipt already waiting.
    uploaded = await anna.client.post(
        f"/api/households/{anna.id}/receipts",
        params={"save": "true"},
        files={"file": ("ebon.pdf", pdf, "application/pdf")},
    )
    assert uploaded.json() == opened.json()
    assert len(await waiting(anna)) == 1


async def test_a_waiting_receipt_keeps_what_it_misses(anna: Home, client: AsyncTestClient) -> None:
    await deliver(client, receipt_mail(("eBon.pdf", EDEKA_SHORT)), await receipt_address(anna))
    [waiting_receipt] = await waiting(anna)

    opened = await anna.client.get(
        f"/api/households/{anna.id}/receipts/waiting/{waiting_receipt['id']}"
    )

    assert opened.json()["missing"] == {"type": "amount_missing", "cents": 399}


async def test_a_waiting_receipt_stays_in_its_household(
    anna: Home, client: AsyncTestClient, make_user: MakeUser
) -> None:
    ben = await Home.of(await make_user("Ben"))
    await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), await receipt_address(anna))
    [waiting_receipt] = await waiting(anna)
    url = f"/api/households/{ben.id}/receipts/waiting/{waiting_receipt['id']}"

    opened = await ben.client.get(url)
    await ben.client.delete(url)

    assert opened.status_code == 404
    assert await waiting(ben) == []
    assert len(await waiting(anna)) == 1


async def test_a_thrown_away_receipt_is_gone_for_everyone(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    for pdf in (REWE_EBON, EDEKA_SHORT):
        await deliver(client, receipt_mail(("eBon.pdf", pdf)), address)
    newest, oldest = await waiting(anna)
    url = f"/api/households/{anna.id}/receipts/waiting/{newest['id']}"

    first = await anna.client.delete(url)
    again = await anna.client.delete(url)

    assert (first.status_code, again.status_code) == (204, 204)
    assert await waiting(anna) == [oldest]
    assert (await anna.client.get(url)).status_code == 404


async def test_the_same_receipt_mailed_twice_waits_and_pushes_once(
    anna: Home, client: AsyncTestClient, pushes: FakePush
) -> None:
    await signed_up(anna)
    address = await receipt_address(anna)
    for _ in range(2):
        await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)

    assert len(await waiting(anna)) == 1
    assert len(pushes.sent) == 1


async def test_a_receipt_nobody_reviewed_in_14_days_goes_away(
    anna: Home, client: AsyncTestClient, settings: Settings
) -> None:
    address = await receipt_address(anna)
    for pdf in (REWE_EBON, EDEKA_SHORT):
        await deliver(client, receipt_mail(("eBon.pdf", pdf)), address)
    newest, oldest = await waiting(anna)
    engine = create_async_engine(settings.database_url)
    async with AsyncSession(engine) as db, db.begin():
        await db.execute(
            text(
                "update waiting_receipts set received_at = now() - interval '14 days 1 minute'"
                " where id = :id"
            ),
            {"id": oldest["id"]},
        )
        await forget_old_receipts(db)
    await engine.dispose()

    assert await waiting(anna) == [newest]


async def test_waiting_receipts_list_newest_first(anna: Home, client: AsyncTestClient) -> None:
    address = await receipt_address(anna)
    await deliver(client, receipt_mail(("k.pdf", kaufland_pdf("Milch  1,19 B"))), address)
    await deliver(client, receipt_mail(("r.pdf", REWE_EBON)), address)

    assert [r["store"] for r in await waiting(anna)] == ["rewe", "kaufland"]


GMAIL_ENVELOPE = "anna+caf_=bon-x=bon.speis.test@example.com"
SRS_ENVELOPE = "anna+SRS=44ldt=IX=rewe.example=ebon@example.com"
STORE_PASSED = (
    "mx.cloudflare.net; dkim=pass header.d=rewe.example; dmarc=pass header.from=rewe.example;"
)
# Cloudflare's field from a real Gmail forward: the HELO result comes first, and the envelope
# is quoted because it holds a `=`.
GMAIL_FORWARD = (
    "mx.cloudflare.net; dkim=pass header.d=rewe.example header.s=s1 header.b=Fs4nOPkC;"
    " dmarc=pass header.from=rewe.example policy.dmarc=reject;"
    " spf=none (mx.cloudflare.net: no SPF records found for mail-qt1.example.com)"
    " smtp.helo=mail-qt1.example.com;"
    " spf=pass (mx.cloudflare.net: domain of anna+caf_bon-x@example.com designates"
    f' 2607:f8b0::82c as permitted sender) smtp.mailfrom="{GMAIL_ENVELOPE}";'
    ' arc=pass smtp.remote-ip="2607:f8b0::82c"'
)


@pytest.mark.parametrize(
    ("envelope", "authentication"),
    [
        (GMAIL_ENVELOPE, f"{STORE_PASSED} spf=pass smtp.mailfrom={GMAIL_ENVELOPE}"),
        (SRS_ENVELOPE, f"{STORE_PASSED} spf=pass smtp.mailfrom={SRS_ENVELOPE.lower()}"),
        (GMAIL_ENVELOPE, GMAIL_FORWARD),
    ],
    ids=["gmail", "microsoft-srs", "gmail-quoted"],
)
async def test_an_ebon_a_members_mailbox_forwarded_automatically_waits(
    anna: Home, client: AsyncTestClient, envelope: str, authentication: str
) -> None:
    """The forward keeps the store's From, and the mail service puts its forwarding tag on the
    member's address in the envelope."""
    raw = receipt_mail(
        ("eBon.pdf", REWE_EBON), sender="ebon@rewe.example", authentication=[authentication]
    )

    await deliver(client, raw, await receipt_address(anna), envelope_from=envelope)

    assert [r["store"] for r in await waiting(anna)] == ["rewe"]


@pytest.mark.parametrize(
    ("sender", "envelope", "authentication"),
    [
        (
            "ebon@rewe.example",
            "anna+receipts@example.com",
            "mx.cloudflare.net; spf=pass smtp.mailfrom=anna+receipts@example.com",
        ),
        (
            "ebon@rewe.example",
            GMAIL_ENVELOPE,
            f"mx.cloudflare.net; spf=fail smtp.mailfrom={GMAIL_ENVELOPE}",
        ),
        # A stranger's server passes SPF for its own HELO name while it forges the envelope.
        (
            "ebon@rewe.example",
            GMAIL_ENVELOPE,
            "mx.cloudflare.net; spf=pass smtp.helo=mail.stranger.example;"
            f' spf=fail smtp.mailfrom="{GMAIL_ENVELOPE}"',
        ),
        # A quoted envelope that a stranger chose holds what reads like a statement.
        (
            "anna@example.com",
            '"x;dkim=pass header.d=example.com x"@stranger.example',
            "mx.cloudflare.net; dmarc=fail header.from=example.com;"
            ' spf=pass smtp.mailfrom="x;dkim=pass header.d=example.com x"@stranger.example',
        ),
    ],
    ids=["other-tag", "spf-failed", "helo-passed", "statement-in-quotes"],
)
async def test_a_forward_needs_a_forwarding_tag_and_a_passing_spf(
    anna: Home, client: AsyncTestClient, sender: str, envelope: str, authentication: str
) -> None:
    raw = receipt_mail(("eBon.pdf", REWE_EBON), sender=sender, authentication=[authentication])

    await deliver(client, raw, await receipt_address(anna), envelope_from=envelope)

    assert await waiting(anna) == []


GOOGLE = "mx.cloudflare.net; dkim=pass header.d=google.com; dmarc=pass header.from=google.com"
GMAIL_LINK = "https://mail-settings.google.com/mail/vf-%5BANGjdJ8x%5D-abc_DEF"


def gmail_confirmation(
    requester: str = "anna@example.com",
    code: str = "123456789",
    link: str = GMAIL_LINK,
    authentication: str = GOOGLE,
    sender: str = "Gmail Team <forwarding-noreply@google.com>",
) -> bytes:
    message = EmailMessage()
    message["Authentication-Results"] = authentication
    message["From"] = sender
    message["Subject"] = f"(#{code}) Gmail Forwarding Confirmation - Receive Mail from {requester}"
    message.set_content(
        f"{requester} has requested to automatically forward mail to your email address"
        " bon-x@bon.speis.test.\n\nTo allow forwarding, click the link below:\n\n"
        f"{link}\n\nhttps://support.google.com/mail/answer/10957\n"
    )
    return message.as_bytes()


async def forwarding_requests(home: Home) -> list[dict[str, Any]]:
    return await home.get_json("forwarding-confirmations")


async def test_gmails_forwarding_confirmation_waits_for_the_household(
    anna: Home, client: AsyncTestClient
) -> None:
    response = await deliver(
        client,
        gmail_confirmation(requester="Anna@Example.com"),
        await receipt_address(anna),
        envelope_from="forwarding-noreply@google.com",
    )

    assert response.status_code == 204
    [request] = await forwarding_requests(anna)
    assert (request["service"], request["requester"], request["link"], request["code"]) == (
        "gmail",
        "anna@example.com",
        GMAIL_LINK,
        "123456789",
    )
    assert await waiting(anna) == []


async def test_a_new_confirmation_replaces_the_members_last_one(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    await deliver(client, gmail_confirmation(code="111111111"), address)

    await deliver(client, gmail_confirmation(code="222222222", link=f"{GMAIL_LINK}2"), address)

    assert [(r["code"], r["link"]) for r in await forwarding_requests(anna)] == [
        ("222222222", f"{GMAIL_LINK}2")
    ]


async def test_a_done_confirmation_is_gone_for_everyone(
    anna: Home, client: AsyncTestClient
) -> None:
    await deliver(client, gmail_confirmation(), await receipt_address(anna))
    [request] = await forwarding_requests(anna)

    for _ in range(2):
        response = await anna.client.delete(
            f"/api/households/{anna.id}/forwarding-confirmations/{request['id']}"
        )
        assert response.status_code == 204

    assert await forwarding_requests(anna) == []


@pytest.mark.parametrize(
    "mail",
    [
        gmail_confirmation(requester="eve@example.com"),
        gmail_confirmation(authentication="mx.cloudflare.net; dkim=fail header.d=google.com"),
        gmail_confirmation(
            sender="someone@google.com",
            authentication="mx.cloudflare.net; dmarc=pass header.from=google.com",
        ),
        gmail_confirmation(link="https://evil.example/mail/vf-abc"),
    ],
    ids=["not-a-member", "not-verified", "not-the-forwarding-sender", "no-google-link"],
)
async def test_only_a_verified_confirmation_for_a_member_waits(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, mail: bytes
) -> None:
    await make_user("Eve")

    await deliver(client, mail, await receipt_address(anna))

    assert await forwarding_requests(anna) == []


async def test_yahoos_forwarding_confirmation_waits_too(
    anna: Home, client: AsyncTestClient
) -> None:
    link = "https://mail.yahoo.com/verify-forwarding?token=abc&amp;lang=de"
    message = EmailMessage()
    message["Authentication-Results"] = (
        "mx.cloudflare.net; dkim=pass header.d=yahoo-inc.com;"
        " dmarc=pass header.from=cc.yahoo-inc.com"
    )
    message["From"] = "Yahoo <no-reply@cc.yahoo-inc.com>"
    message["Subject"] = "Verify your forwarding address"
    message.set_content(
        f'<p>anna@example.com wants to forward mail here.</p><a href="{link}">Verify</a>'
        '<a href="https://help.yahoo.com/kb/SLN36684.html">Help</a>',
        subtype="html",
    )

    await deliver(client, message.as_bytes(), await receipt_address(anna))

    [request] = await forwarding_requests(anna)
    assert (request["service"], request["link"], request["code"]) == (
        "yahoo",
        "https://mail.yahoo.com/verify-forwarding?token=abc&lang=de",
        None,
    )


WEB_DE = (
    "mx.cloudflare.net; dkim=pass header.d=web.example header.s=s1;"
    " dmarc=pass header.from=web.example; spf=none"
)


async def mailboxes(home: Home) -> list[str]:
    return await home.get_json("receipt-mailboxes")


async def add_mailbox(home: Home, address: str) -> Response:
    return await home.client.post(
        f"/api/households/{home.id}/receipt-mailboxes", json={"address": address}
    )


async def test_an_ebon_from_a_members_other_mailbox_waits_once_they_add_it(
    anna: Home, client: AsyncTestClient
) -> None:
    """Anna signs in with Google, and REWE mails her eBons to web.de."""
    address = await receipt_address(anna)
    raw = receipt_mail(("eBon.pdf", REWE_EBON), sender="anna@web.example", authentication=[WEB_DE])
    await deliver(client, raw, address)
    assert await waiting(anna) == []

    added = await add_mailbox(anna, "Anna@Web.example")
    await deliver(client, raw, address)

    assert (added.status_code, added.json()) == (200, ["anna@web.example"])
    assert [r["store"] for r in await waiting(anna)] == ["rewe"]


async def test_a_member_sees_and_removes_only_their_own_mailboxes(
    anna: Home, make_user: MakeUser
) -> None:
    ben = await join(anna, await make_user("Ben"))
    await add_mailbox(anna, "anna@web.example")
    await add_mailbox(anna, "anna@web.example")
    await add_mailbox(ben, "ben@web.example")

    removed = await anna.client.delete(
        f"/api/households/{anna.id}/receipt-mailboxes/ben@web.example"
    )

    assert (removed.status_code, removed.json()) == (200, ["anna@web.example"])
    assert await mailboxes(anna) == ["anna@web.example"]
    assert await mailboxes(ben) == ["ben@web.example"]
    await anna.client.delete(f"/api/households/{anna.id}/receipt-mailboxes/ANNA@web.example")
    assert await mailboxes(anna) == []


async def test_a_mailbox_goes_when_its_member_leaves(
    anna: Home, client: AsyncTestClient, make_user: MakeUser
) -> None:
    ben = await join(anna, await make_user("Ben"))
    await add_mailbox(ben, "ben@web.example")
    ben_id = (await ben.client.get("/api/me")).json()["id"]

    await ben.client.delete(f"/api/households/{anna.id}/members/{ben_id}")
    raw = receipt_mail(("eBon.pdf", REWE_EBON), sender="ben@web.example", authentication=[WEB_DE])
    await deliver(client, raw, await receipt_address(anna))

    assert await waiting(anna) == []


@pytest.mark.parametrize("address", ["anna", "anna@", "an na@web.example", "a@b@web.example"])
async def test_a_mailbox_must_be_an_address(anna: Home, address: str) -> None:
    response = await add_mailbox(anna, address)

    assert response.status_code == 400
    assert await mailboxes(anna) == []


async def test_a_household_has_at_most_five_mailboxes(anna: Home, make_user: MakeUser) -> None:
    ben = await join(anna, await make_user("Ben"))
    for home, name in [(anna, "a"), (anna, "b"), (anna, "c"), (ben, "d"), (ben, "e")]:
        assert (await add_mailbox(home, f"{name}@web.example")).status_code == 200

    again = await add_mailbox(ben, "e@web.example")
    sixth = await add_mailbox(anna, "f@web.example")

    assert (again.status_code, again.json()) == (200, ["d@web.example", "e@web.example"])
    assert (sixth.status_code, sixth.json()["detail"]) == (409, "too_many_mailboxes")
    assert await mailboxes(anna) == ["a@web.example", "b@web.example", "c@web.example"]


async def household_mail_at(home: Home) -> str | None:
    response = await home.client.get(f"/api/households/{home.id}")
    assert response.status_code == 200
    return response.json()["receipt_mail_at"]


async def test_a_household_knows_once_a_members_mail_arrived(
    anna: Home, client: AsyncTestClient
) -> None:
    address = await receipt_address(anna)
    assert await household_mail_at(anna) is None

    await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)
    first = await household_mail_at(anna)
    await deliver(client, receipt_mail(("eBon.pdf", REWE_EBON)), address)

    assert first is not None
    assert await household_mail_at(anna) == first


async def test_a_forwarding_confirmation_counts_as_mail_arriving(
    anna: Home, client: AsyncTestClient
) -> None:
    await deliver(
        client,
        gmail_confirmation(requester="anna@example.com"),
        await receipt_address(anna),
        envelope_from="forwarding-noreply@google.com",
    )

    assert await household_mail_at(anna) is not None


async def test_mail_from_outside_the_household_does_not_count(
    anna: Home, client: AsyncTestClient, make_user: MakeUser
) -> None:
    await make_user("Eve")
    eve = "mx.cloudflare.net; dkim=pass header.d=example.com; dmarc=pass header.from=example.com"

    await deliver(
        client,
        receipt_mail(("eBon.pdf", REWE_EBON), sender="eve@example.com", authentication=[eve]),
        await receipt_address(anna),
        envelope_from="eve@example.com",
    )

    assert await household_mail_at(anna) is None


TWO_ITEMS = receipt_pdf("MILCH  1,19 B", "BUTTER  2,29 B")


async def test_a_waiting_receipt_pushes_every_member_once(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    carl = await Home.of(await make_user("Carl"))
    endpoints = [await signed_up(home) for home in (anna, ben, carl)]
    ebon = receipt_mail(("eBon.pdf", TWO_ITEMS))

    response = await deliver(client, ebon, await receipt_address(anna))

    assert response.status_code == 204
    url, tag = f"/h/{anna.id}/add", f"receipt:{anna.id}"
    assert sorted(pushes.sent) == [
        (
            endpoints[0],
            Push(
                "Neuer Kassenbon",
                "Ein REWE-Bon ist da, 2 Artikel. Jetzt durchgehen?",
                url,
                tag,
                badge=1,
            ),
        ),
        (
            endpoints[1],
            Push("New receipt", "A REWE receipt is here, 2 items. Review it?", url, tag, badge=1),
        ),
    ]


async def test_a_mail_with_two_receipts_pushes_once(
    anna: Home, client: AsyncTestClient, pushes: FakePush
) -> None:
    endpoint = await signed_up(anna)
    ebons = receipt_mail(("1.pdf", TWO_ITEMS), ("2.pdf", receipt_pdf("QUARK  0,99 B")))

    await deliver(client, ebons, await receipt_address(anna))

    assert [(e, p.body, p.badge) for e, p in pushes.sent] == [
        (endpoint, "2 Kassenbons sind da. Jetzt durchgehen?", 2)
    ]


async def test_a_mail_without_a_readable_receipt_pushes_nobody(
    anna: Home, client: AsyncTestClient, pushes: FakePush
) -> None:
    await signed_up(anna)
    unreadable = receipt_mail(("scan.pdf", text_pdf()), ("lidl.pdf", text_pdf("LIDL", "Milch")))

    await deliver(client, unreadable, await receipt_address(anna))

    assert pushes.sent == []


async def test_a_forwarding_confirmation_for_a_members_mailbox_pushes_only_them(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben"))
    anna_phone = await signed_up(anna)
    await signed_up(ben)
    await add_mailbox(anna, "anna@web.example")

    await deliver(
        client, gmail_confirmation(requester="anna@web.example"), await receipt_address(anna)
    )

    assert pushes.sent == [
        (
            anna_phone,
            Push(
                "Weiterleitung bestätigen",
                "Gmail möchte, dass du die Weiterleitung an Speis bestätigst.",
                f"/h/{anna.id}/settings",
                f"forwarding:{anna.id}",
            ),
        )
    ]


async def test_a_forwarding_confirmation_for_a_stranger_pushes_nobody(
    anna: Home, client: AsyncTestClient, pushes: FakePush
) -> None:
    await signed_up(anna)

    await deliver(
        client, gmail_confirmation(requester="eve@example.com"), await receipt_address(anna)
    )

    assert pushes.sent == []
    assert await forwarding_requests(anna) == []


async def test_with_push_off_a_receipt_still_waits(anna: Home, settings: Settings) -> None:
    address = await receipt_address(anna)
    await signed_up(anna)
    off = msgspec.structs.replace(settings, vapid_public_key=None, vapid_private_key=None)
    async with AsyncTestClient(app=create_app(off), base_url=PUBLIC_URL) as mail_worker:
        response = await deliver(mail_worker, receipt_mail(("eBon.pdf", TWO_ITEMS)), address)

    assert response.status_code == 204
    assert [r["store"] for r in await waiting(anna)] == ["rewe"]


def test_the_stores_have_the_names_the_frontend_shows() -> None:
    stores = (Path(__file__).parents[2] / "frontend/src/add/ReceiptStores.tsx").read_text()
    shown = dict(re.findall(r'\{ key: "(\w+)", name: "([^"]+)"', stores))

    assert shown
    assert shown == STORE_NAMES
    assert set(PARSERS) | set(PHOTO_PARSERS) <= set(STORE_NAMES) | {OTHER}


@pytest.mark.parametrize("event", ["leave", "rotate", "remove"])
async def test_forwarding_needs_current_authorization(
    anna: Home, client: AsyncTestClient, make_user: MakeUser, event: str
) -> None:
    ben = await join(anna, await make_user("Ben"))
    mailbox = "family@web.example"
    await add_mailbox(ben, mailbox)
    await add_mailbox(anna, mailbox)
    address = await receipt_address(anna)
    raw = gmail_confirmation(requester=mailbox)
    await deliver(client, raw, address)
    base = f"/api/households/{anna.id}"
    await anna.client.delete(f"{base}/receipt-mailboxes/{mailbox}")
    assert len(await forwarding_requests(anna)) == 1
    if event == "leave":
        user = (await ben.client.get("/api/me")).json()["id"]
        await ben.client.delete(f"{base}/members/{user}")
    elif event == "remove":
        await ben.client.delete(f"{base}/receipt-mailboxes/{mailbox}")
        await add_mailbox(ben, mailbox)
    else:
        await anna.client.post(f"{base}/receipt-address")
        await deliver(client, raw, address)
    assert await forwarding_requests(anna) == []


async def test_rotating_address_during_pdf_processing_discards_mail(
    anna: Home, client: AsyncTestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from speis.receipts import inbound

    address = await receipt_address(anna)
    parse = inbound.read_pdf_receipt

    async def rotate_then_parse(*args: Any, **kwargs: Any) -> Any:
        response = await anna.client.post(f"/api/households/{anna.id}/receipt-address")
        assert response.status_code == 200
        return await parse(*args, **kwargs)

    monkeypatch.setattr(inbound, "read_pdf_receipt", rotate_then_parse)
    await deliver(client, receipt_mail(("eBon.pdf", TWO_ITEMS)), address)
    assert await receipt_address(anna) != address
    assert await waiting(anna) == []
    assert await household_mail_at(anna) is None


async def test_emailed_unknown_store_pdf_waits_as_other_with_generic_push(
    anna: Home, client: AsyncTestClient, pushes: FakePush
) -> None:
    address = await receipt_address(anna)
    endpoint = await signed_up(anna)

    await deliver(client, receipt_mail(("lidl.pdf", lidl_pdf())), address)

    [item] = await waiting(anna)
    assert item["store"] == "other"
    assert item["lines"] == 2
    assert pushes.sent == [
        (
            endpoint,
            Push(
                "Neuer Kassenbon",
                "Ein Kassenbon ist da, 2 Artikel. Jetzt durchgehen?",
                f"/h/{anna.id}/add",
                f"receipt:{anna.id}",
                badge=1,
            ),
        )
    ]


async def test_emailed_pdf_uses_collector_stores_capture_and_returns_capture_id(
    anna: Home, settings: Settings
) -> None:
    """With collection on, emailed PDFs fall back to models, store `receipt.pdf` + `record.json`
    with `kind='email'`, save `capture_id` on `WaitingReceipt`, and skip non-PDF attachments."""
    address = await enable_auto(anna)
    await anna.send(command("link_receipt_text", text="BANANEN", food_id=MILK))
    bucket = FakeBucket()
    scanned = text_pdf()
    seen: list[bytes] = []

    async def read_pdf_model(content: bytes) -> ModelAnswer:
        seen.append(content)
        return ModelAnswer(
            StoreReceipt([ReceiptLine("BANANEN", "Bananen", 1, 129)], store="penny"),
            {"input_tokens": 300},
        )

    collector = Collector(bucket, pdf_readers={"gemini-4-helium": read_pdf_model})
    raw = receipt_mail(("broken.pdf", b"not-a-pdf"), ("scan.pdf", scanned))

    async with AsyncTestClient(
        app=create_app(settings, collector=collector), base_url=PUBLIC_URL
    ) as mail_worker:
        response = await deliver(mail_worker, raw, address)
        assert response.status_code == 204
        record = await bucket.record()

    assert seen == [scanned]
    [item] = await waiting(anna)
    assert item["store"] == "penny"
    assert item["lines"] == 1

    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{item['id']}")
    assert opened.status_code == 200
    body = opened.json()
    assert body["store"] == "penny"
    assert body["capture_id"] == record["id"]
    folder = f"receipts/{anna.id}/{record['id']}"
    assert bucket.objects[f"{folder}/receipt.pdf"] == scanned
    assert record["kind"] == "email"
    assert record["images"] == 0
    assert record["answered_by"] == "gemini-4-helium"


async def test_emailed_pdf_with_redact_receipts_uses_local_parser_without_models_or_r2(
    anna: Home, settings: Settings
) -> None:
    address = await receipt_address(anna)
    bucket = FakeBucket()
    called = False

    async def pdf_model(content: bytes) -> ModelAnswer:
        nonlocal called
        called = True
        return ModelAnswer(
            StoreReceipt([ReceiptLine("BANANEN", "Bananen", 1, 129)], store="penny"), {}
        )

    async def redact(images: list[Any]) -> list[Any] | None:
        return images

    collector = Collector(bucket, redact=redact, pdf_readers={"model-a": pdf_model})
    raw = receipt_mail(("eBon.pdf", TWO_ITEMS), ("scan.pdf", text_pdf()))

    async with AsyncTestClient(
        app=create_app(settings, collector=collector), base_url=PUBLIC_URL
    ) as mail_worker:
        response = await deliver(mail_worker, raw, address)

    assert response.status_code == 204
    assert not called
    assert bucket.objects == {}
    [item] = await waiting(anna)
    assert item["store"] == "rewe"
    opened = await anna.client.get(f"/api/households/{anna.id}/receipts/waiting/{item['id']}")
    assert opened.status_code == 200
    assert opened.json()["capture_id"] is None


async def enable_auto(anna: Home) -> str:
    path = f"/api/households/{anna.id}"
    assert (await anna.client.get(path)).json()["auto_add_ebons"] is False
    response = await anna.client.patch(path + "/auto-add-ebons", json={"auto_add_ebons": True})
    assert response.status_code == 200, response.text
    assert (await anna.client.get(path)).json()["auto_add_ebons"] is True
    await anna.send(command("link_receipt_text", text="MILCH", food_id=MILK))
    return await receipt_address(anna)


async def test_auto_ebon_requires_every_line(anna: Home) -> None:
    address = await enable_auto(anna)
    await deliver(anna.client, receipt_mail(("shop.pdf", TWO_ITEMS)), address)
    assert len(await waiting(anna)) == 1
    assert not await anna.lots()
    assert not await anna.get_json("ebon-imports")


@pytest.mark.parametrize("changed", [False, True])
async def test_auto_ebon_undo(anna: Home, changed: bool) -> None:
    address = await enable_auto(anna)
    await anna.send(command("link_receipt_text", text="BUTTER", food_id=MILK, variant="Butter"))
    raw = receipt_mail(("shop.pdf", TWO_ITEMS))
    for _ in range(2):
        response = await deliver(anna.client, raw, address)
        assert response.status_code == 204, response.text
    assert not await waiting(anna)
    [batch] = await anna.get_json("ebon-imports")
    assert batch["count"] == 2 and batch["can_undo"]
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    assert (await anna.client.post(path + "/dismiss")).status_code == 204
    assert (await anna.get_json("ebon-imports"))[0]["seen"]
    if changed:
        first = batch["items"][0]
        await anna.send(
            command(
                "add",
                food_id=MILK,
                location_id=first["location_id"],
                expires_on=first["expires_on"],
                date_kind="best_before",
            )
        )
        assert not (await anna.get_json("ebon-imports"))[0]["can_undo"]
        before = await anna.lots()
        assert (await anna.client.post(path + "/correct", json={"commands": []})).status_code == 409
        assert (await anna.client.post(path + "/undo")).status_code == 409
        assert await anna.lots() == before
    else:
        assert (await anna.client.post(path + "/undo")).status_code == 204
        assert not await anna.lots()
        assert (await anna.get_json("ebon-imports"))[0]["undone"]


async def test_auto_ebon_dismissal_is_personal_and_push_is_localized(
    anna: Home, make_user: MakeUser, pushes: FakePush
) -> None:
    ben = await join(anna, await make_user("Ben", locale="en"))
    address = await enable_auto(anna)
    await signed_up(anna)
    await signed_up(ben)
    raw = receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B")))
    await deliver(anna.client, raw, address)
    [batch] = await anna.get_json("ebon-imports")
    assert {push.body for _, push in pushes.sent} == {
        "REWE · 1 Artikel automatisch hinzugefügt",
        "REWE · 1 item added automatically",
    }
    assert all(push.badge is None for _, push in pushes.sent)
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    assert (await anna.client.post(path + "/dismiss")).status_code == 204
    assert not (await ben.get_json("ebon-imports"))[0]["seen"]
    assert (await ben.client.post(path + "/undo")).status_code == 204
    assert (await anna.client.post(path + "/undo")).status_code == 204
    await deliver(anna.client, raw, address)
    assert not await anna.lots()
    assert not await waiting(anna)


async def test_auto_ebon_does_not_repeat_a_manually_taken_receipt(anna: Home) -> None:
    address = await receipt_address(anna)
    raw = receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B")))
    await deliver(anna.client, raw, address)
    [receipt] = await waiting(anna)
    await anna.send(command("take_receipt", receipt_id=receipt["id"]))
    await enable_auto(anna)
    await deliver(anna.client, raw, address)
    assert not await anna.lots()
    assert not await waiting(anna)
    assert not await anna.get_json("ebon-imports")


async def test_correct_auto_ebon_atomically(anna: Home) -> None:
    address = await enable_auto(anna)
    await deliver(anna.client, receipt_mail(("milk.pdf", receipt_pdf("MILCH  1,19 B"))), address)
    [batch] = await anna.get_json("ebon-imports")
    path = f"/api/households/{anna.id}/ebon-imports/{batch['id']}"
    original = await anna.lots()
    [add] = (await anna.client.get(path + "/review")).json()
    assert add["receipt_text"] == "MILCH" and add["unit_price_cents"] == 119
    assert await anna.lots() == original
    # Even a failure after undoing the old lot leaves it intact.
    assert (await anna.client.post(path + "/correct", json={"commands": [add]})).status_code == 409
    assert await anna.lots() == original
    edit = {**add, **command("add", units=3, location_id=anna.pantry, variant="Bio")}
    link = command("link_receipt_text", text="MILCH", food_id=MILK, variant="Bio")
    body = {"commands": [edit, link]}
    assert (await anna.client.post(path + "/correct", json=body)).status_code == 204
    assert (await anna.client.post(path + "/correct", json=body)).status_code == 409
    [lot] = await anna.lots()
    assert lot["units"] == 3 and lot["location_id"] == anna.pantry
    [updated] = await anna.get_json("ebon-imports")
    assert updated["count"] == 3 and updated["items"][0]["variant"] == "Bio"
    [alias] = await anna.get_json("receipts/links")
    assert alias["variant"] == "Bio"
    undo = f"/api/households/{anna.id}/ebon-imports/{updated['id']}/undo"
    assert (await anna.client.post(undo)).status_code == 204
    assert not await anna.lots()
