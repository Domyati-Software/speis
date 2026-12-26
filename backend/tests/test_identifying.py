"""A model is asked once, for everyone, what a receipt line is and how its variety is written."""

import asyncio
import csv
import gzip
import json
import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import anyio
import pytest
from msgspec import structs
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from speis.barcodes.resolution import Suggested, Unknown
from speis.barcodes.rules import SUGGESTIONS
from speis.config import Settings
from speis.db.models import IdentifiedLine, WaitingReceipt
from speis.foods.catalog import built_in_food_id, catalog_food_ids, load_catalog
from speis.foods.product_names import receipt_match
from speis.households.service import lock_household
from speis.receipts import gemini, haiku, identifying
from speis.receipts.identify import NewFoodAnswer, parse_answer
from speis.receipts.identifying import Identifier, identifier_for
from speis.receipts.lines import ParsedReceipt, ReceiptLine
from speis.receipts.matching import Receipt, match_receipt
from speis.receipts.model_read import TextAnswer
from speis.receipts.variety import variety_faults
from tests.conftest import Logged, MakeUser
from tests.stock_helpers import MILK, Home, command, receipt_pdf

NOBODY = UUID(int=0)
# Our search finds carrots for the first and nothing for the second.
FUZZY = "KAROTTENZAUBER"
NOTHING = "ZQX JVYQ"


class FakeModel:
    """Answers the lines it knows and leaves out the others."""

    def __init__(self, answers: Mapping[str, str]) -> None:
        self.answers = answers
        self.asked: list[list[str]] = []

    async def __call__(self, system: str, text: str) -> TextAnswer:
        rows = [line.split("|", 1) for line in text.splitlines()[1:]]
        self.asked.append([name for _, name in rows])
        lines = [f"{n}|{self.answers[name]}" for n, name in rows if name in self.answers]
        return TextAnswer(json.dumps({"l": lines}), input_tokens=100, output_tokens=20)


async def raises(system: str, text: str) -> TextAnswer:
    raise RuntimeError(text)


async def hangs(system: str, text: str) -> TextAnswer:
    await anyio.sleep_forever()
    raise AssertionError


async def babbles(system: str, text: str) -> TextAnswer:
    return TextAnswer("I am not sure.", input_tokens=100, output_tokens=20)


@pytest.fixture
async def db(sessions: async_sessionmaker[AsyncSession]) -> AsyncIterator[AsyncSession]:
    async with sessions() as session:
        yield session


async def match(
    db: AsyncSession,
    names: list[str],
    *models: Callable[[str, str], Awaitable[TextAnswer]],
    store: str = "rewe",
) -> Receipt:
    identifier = Identifier({f"model-{n}": model for n, model in enumerate(models)})
    receipt = ParsedReceipt([ReceiptLine(name, name, 1) for name in names])
    return await match_receipt(db, NOBODY, receipt, store, identifier if models else None)


async def test_a_model_is_asked_about_every_food_line_the_household_has_not_linked(
    make_user: MakeUser,
) -> None:
    model = FakeModel({})
    home = await Home.of(await make_user("Anna", identifier=Identifier({"model": model})))
    await home.send(
        command("create_food", name="Zauberwurz", category="vegetables", location_kind="pantry"),
        command("link_receipt_text", text="ZQX LINKED", food_id=MILK),
    )
    rule, not_food, bare_category = "H-MILCH", "KUECHENROLLE", "DANONE YOPRO SKYR"
    names = [rule, not_food, "ZAUBERWURZ", "ZQX LINKED", bare_category, FUZZY, NOTHING]
    lines = [{"text": name, "name": name, "units": 1} for name in names]
    lines.append({"text": None, "name": "BELEG WURST/SCHINKEN", "units": 1})
    parked = await home.client.post(
        f"/api/households/{home.id}/receipts/waiting", json={"store": "rewe", "lines": lines}
    )

    await home.get_json(f"receipts/waiting/{parked.json()['id']}")

    assert model.asked == [[rule, "ZAUBERWURZ", bare_category, FUZZY, NOTHING]]


async def test_a_food_the_model_names_comes_before_our_own_hits(db: AsyncSession) -> None:
    [own] = (await match(db, [FUZZY])).items
    assert isinstance(own.match, Suggested)
    first, *_ = own.match.food_ids
    honey = built_in_food_id("honey")
    assert honey not in own.match.food_ids

    [item] = (await match(db, [FUZZY], FakeModel({FUZZY: "honey"}))).items

    assert isinstance(item.match, Suggested)
    assert item.match.food_ids[:2] == [honey, first]
    assert len(set(item.match.food_ids)) == len(item.match.food_ids) <= SUGGESTIONS


@pytest.mark.parametrize(
    ("answer", "expected"),
    [
        (
            "new|vegetables|Zauberwurz",
            Unknown(None, suggested_category="vegetables", suggested_name="Zauberwurz"),
        ),
        ("none", Unknown(None)),
    ],
    ids=["new food", "not covered"],
)
async def test_an_answer_without_a_catalog_food_replaces_our_hits(
    db: AsyncSession, answer: str, expected: Unknown
) -> None:
    [item] = (await match(db, [FUZZY], FakeModel({FUZZY: answer}))).items

    assert item.match == expected


async def test_an_answered_line_is_never_asked_again_by_any_household(make_user: MakeUser) -> None:
    model = FakeModel({NOTHING: "honey"})
    identifier = Identifier({"model": model})
    anna = await Home.of(await make_user("Anna", identifier=identifier))
    ben = await Home.of(await make_user("Ben", identifier=identifier))
    pdf = receipt_pdf(f"{NOTHING}  1,19 B")

    reads = [(await home.read_receipt(pdf)).json()["items"] for home in (anna, anna, ben)]

    honey = {"type": "suggested", "food_ids": [str(built_in_food_id("honey"))], "product": None}
    assert [item["match"] for [item] in reads] == [honey] * 3
    assert model.asked == [[NOTHING]]


async def test_an_answer_counts_for_the_same_name_at_the_same_till(db: AsyncSession) -> None:
    model = FakeModel({NOTHING: "honey"})
    await match(db, [NOTHING], model, store="aldi")

    await match(db, [NOTHING.lower().replace(" ", "  ")], model, store="hofer")
    await match(db, [NOTHING], model, store="edeka")

    assert model.asked == [[NOTHING], [NOTHING]]


@pytest.mark.parametrize("answer", ["honey", "new|vegetables|Zauberwurz", "none"])
@pytest.mark.parametrize(
    ("food_id", "expected"),
    [
        (MILK, {"type": "known", "food_id": MILK, "variant": ""}),
        (None, {"type": "not_food"}),
    ],
    ids=["a food", "not food"],
)
async def test_a_household_link_wins_over_a_shared_answer_only_at_home(
    make_user: MakeUser, answer: str, food_id: str | None, expected: dict[str, Any]
) -> None:
    identifier = Identifier({"model": FakeModel({NOTHING: answer})})
    anna = await Home.of(await make_user("Anna", identifier=identifier))
    ben = await Home.of(await make_user("Ben", identifier=identifier))
    pdf = receipt_pdf(f"{NOTHING}  1,19 B")
    [shared] = (await anna.read_receipt(pdf)).json()["items"]

    await anna.send(command("link_receipt_text", text=NOTHING, food_id=food_id))

    [at_home] = (await anna.read_receipt(pdf)).json()["items"]
    [elsewhere] = (await ben.read_receipt(pdf)).json()["items"]
    assert at_home["match"] == expected
    assert elsewhere["match"] == shared["match"] != expected


async def test_a_new_food_that_joined_the_catalog_since_is_suggested(db: AsyncSession) -> None:
    db.add(
        IdentifiedLine(
            till="rewe",
            name=NOTHING.casefold(),
            category="dairy",
            food_name="Milch",
            model="model",
        )
    )
    await db.flush()

    [item] = (await match(db, [NOTHING], FakeModel({}))).items

    assert item.match == Suggested([UUID(MILK)], None)


async def test_an_answer_whose_food_left_the_catalog_is_asked_about_once_more(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await match(db, [NOTHING], FakeModel({NOTHING: "butter"}))
    current = catalog_food_ids() - {built_in_food_id("butter")}
    monkeypatch.setattr(identifying, "catalog_food_ids", lambda: current)
    model = FakeModel({NOTHING: "honey"})

    reads = [(await match(db, [NOTHING], model)).items[0].match for _ in range(2)]

    assert reads == [Suggested([built_in_food_id("honey")], None)] * 2
    assert model.asked == [[NOTHING]]


async def test_a_food_our_rules_exclude_is_not_taken_from_a_model(db: AsyncSession) -> None:
    plant_based = "VEMONDO HÄHN. BRUST"
    model = FakeModel({plant_based: "chicken_breast"})

    asked, own = [await match(db, [plant_based], *models) for models in ([model], [])]

    assert model.asked == [[plant_based]]
    assert asked == own


async def test_answers_are_saved_before_the_next_model_is_asked(db: AsyncSession) -> None:
    async def stops(system: str, text: str) -> TextAnswer:
        raise asyncio.CancelledError

    first = FakeModel({FUZZY: "honey"})
    with pytest.raises(asyncio.CancelledError):
        await match(db, [FUZZY, NOTHING], first, stops)
    await db.rollback()

    await match(db, [FUZZY, NOTHING], first)

    assert first.asked == [[FUZZY, NOTHING], [NOTHING]]


@pytest.mark.parametrize(
    ("first", "left"),
    [(FakeModel({FUZZY: "honey"}), [NOTHING]), (raises, [FUZZY, NOTHING])],
    ids=["left one out", "failed"],
)
async def test_the_next_model_gets_what_is_still_unanswered(
    db: AsyncSession, first: Callable[[str, str], Awaitable[TextAnswer]], left: list[str]
) -> None:
    second = FakeModel({FUZZY: "honey", NOTHING: "honey"})

    receipt = await match(db, [FUZZY, NOTHING], first, second)

    assert second.asked == [left]
    honey = built_in_food_id("honey")
    for item in receipt.items:
        assert isinstance(item.match, Suggested)
        assert item.match.food_ids[0] == honey


@pytest.mark.parametrize("model", [raises, hangs, babbles])
async def test_a_line_no_model_answers_keeps_our_own_match(
    db: AsyncSession,
    model: Callable[[str, str], Awaitable[TextAnswer]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(identifying, "ASK_SECONDS", 0.05)

    assert await match(db, [FUZZY, NOTHING], model) == await match(db, [FUZZY, NOTHING])
    assert await db.scalar(select(func.count()).select_from(IdentifiedLine)) == 0


async def test_no_model_is_asked_after_the_deadline(db: AsyncSession, logged: Logged) -> None:
    model = FakeModel({NOTHING: "honey"})
    receipt = ParsedReceipt([ReceiptLine(NOTHING, NOTHING, 1)])
    records = logged(identifying.__name__)

    late = anyio.current_time() - 1
    await match_receipt(db, NOBODY, receipt, "rewe", Identifier({"m": model}), deadline=late)

    assert model.asked == []
    assert vars(records[-1])["asked"] == 0


async def test_the_receipt_is_saved_and_unlocked_while_a_model_is_asked(
    make_user: MakeUser, settings: Settings
) -> None:
    saved: list[UUID] = []

    async def looks(system: str, text: str) -> TextAnswer:
        # The app runs in a loop of its own, so its connection is opened here.
        engine = create_async_engine(settings.database_url)
        async with AsyncSession(engine) as other:
            saved.extend(await other.scalars(select(WaitingReceipt.id)))
            await lock_household(other, UUID(home.id), resource="waiting-receipts")
        await engine.dispose()
        return TextAnswer('{"l": ["1|honey"]}', input_tokens=100, output_tokens=20)

    home = await Home.of(await make_user("Anna", identifier=Identifier({"model": looks})))
    response = await home.client.post(
        f"/api/households/{home.id}/receipts",
        params={"save": "true"},
        files={"file": ("ebon.pdf", receipt_pdf(f"{NOTHING}  1,19 B"), "application/pdf")},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert [str(receipt_id) for receipt_id in saved] == [body["waiting_id"]]
    # The lock was free, or the model would have timed out without an answer.
    assert body["items"][0]["match"]["food_ids"] == [str(built_in_food_id("honey"))]


async def test_the_log_counts_lines_without_naming_them(db: AsyncSession, logged: Logged) -> None:
    await match(db, [FUZZY], FakeModel({FUZZY: "honey"}))
    records = logged(identifying.__name__)

    await match(
        db, ["H-MILCH", FUZZY, NOTHING, "ZQX NOCH EINS"], raises, FakeModel({NOTHING: "none"})
    )

    counts = vars(records[-1])
    expected = {
        "lines": 4,
        "sure": 1,
        "remembered": 1,
        "asked": 3,
        "answered": 1,
        "model": "model-0,model-1",
        "input_tokens": 100,
        "output_tokens": 20,
    }
    assert {key: counts[key] for key in expected} == expected
    assert [record.levelno for record in records] == [logging.WARNING, logging.INFO]
    assert not any("ZQX" in str(value) for record in records for value in vars(record).values())


@pytest.mark.parametrize(
    ("keys", "models"),
    [
        ({}, None),
        ({"anthropic_api_key": "a"}, [haiku.MODEL]),
        ({"anthropic_api_key": "a", "gemini_api_key": "g"}, [gemini.MODEL, haiku.MODEL]),
    ],
)
async def test_a_model_without_its_key_is_not_asked(
    settings: Settings,
    keys: dict[str, Any],
    models: list[str] | None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def nothing(*_: object) -> TextAnswer:
        return TextAnswer('{"l": []}', input_tokens=0, output_tokens=0)

    async def keep(_: object) -> None:
        raise AssertionError

    monkeypatch.setattr(gemini, "answer_text", nothing)
    monkeypatch.setattr(haiku, "answer_text", nothing)
    configured = structs.replace(settings, identify_models=("gemini", "haiku"), **keys)

    async with identifier_for(configured) as identifier:
        asked = identifier and await identifier.ask("rewe", [str(uuid4())], float("inf"), keep)

    assert (asked and asked.models) == models


@pytest.mark.parametrize(
    ("name", "kept"),
    [
        ("Hähnchen-Pasta-Salat", True),
        ("Mac & Cheese", True),
        ("Gewinne auf www.example.test", False),
        ("Erika Muster Musterstraße 5", False),
        ("Du bist hier leider ganz falsch", False),
        ("<b>Kuchen</b>", False),
    ],
)
def test_only_a_plain_name_becomes_a_food_every_household_sees(name: str, kept: bool) -> None:
    text = json.dumps({"l": [f"1|new|ready_meals|{name}"]})

    found = parse_answer(text, [NOTHING], load_catalog())

    assert found == ({NOTHING: NewFoodAnswer("ready_meals", name)} if kept else {})


# A rule of ours names the grapes.
GRAPES = "TRAUB.DUN.KERNL."


@pytest.mark.parametrize(
    ("answer", "variant"),
    [
        ("grapes|Dunkel kernlos", "Dunkel kernlos"),
        ("grapes|", ""),
        ("grapes", None),
        ("grapes|Dunkel vom Bauer Muster", None),
        ("grapes|TRAUB.DUN.KERNL.", None),
        ("raisins|Dunkel kernlos", None),
        ("new|fruit|Weinbeeren|Dunkel kernlos", None),
        ("none", None),
    ],
)
async def test_a_food_we_are_sure_of_gets_only_its_variety_from_a_model(
    db: AsyncSession, answer: str, variant: str | None
) -> None:
    [own] = (await match(db, [GRAPES])).items
    assert isinstance(own.match, Suggested)

    reads = [(await match(db, [GRAPES], FakeModel({GRAPES: answer}))).items for _ in range(2)]

    assert [item.match for [item] in reads] == [structs.replace(own.match, variant=variant)] * 2


async def test_our_rules_for_the_translated_name_exclude_foods_too(db: AsyncSession) -> None:
    line = ReceiptLine(NOTHING, NOTHING, 1, search_name="VEMONDO CHICK. BREAST")
    model = FakeModel({NOTHING: "chicken_breast"})

    receipt = await match_receipt(
        db, NOBODY, ParsedReceipt([line]), "lidl", Identifier({"model": model})
    )

    [item] = receipt.items
    chicken = built_in_food_id("chicken_breast")
    assert not (isinstance(item.match, Suggested) and chicken in item.match.food_ids)


async def test_a_translation_finds_no_food_that_the_printed_name_rules_out(
    db: AsyncSession,
) -> None:
    line = ReceiptLine("X", "VEMONDO HÄHN. BRUST", 1, search_name="Chicken breast")

    [item] = (await match_receipt(db, NOBODY, ParsedReceipt([line]), "lidl")).items

    chicken = built_in_food_id("chicken_breast")
    assert not (isinstance(item.match, Suggested) and chicken in item.match.food_ids)


async def test_an_unused_translation_excludes_nothing(db: AsyncSession) -> None:
    chicken = ReceiptLine("X", "HÄHN.BRUST", 1, search_name="VEMONDO CHICK. BREAST")
    model = FakeModel({chicken.name: "chicken_breast"})

    receipt = await match_receipt(
        db, NOBODY, ParsedReceipt([chicken]), "lidl", Identifier({"model": model})
    )

    [item] = receipt.items
    assert isinstance(item.match, Suggested)
    assert item.match.food_ids[0] == built_in_food_id("chicken_breast")


async def test_a_line_every_model_leaves_out_is_not_asked_about_again_that_day(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    models = [FakeModel({}), FakeModel({})]
    identifier = Identifier({f"model-{n}": model for n, model in enumerate(models)})
    receipt = ParsedReceipt([ReceiptLine(NOTHING, NOTHING, 1)])

    for _ in range(3):
        await match_receipt(db, NOBODY, receipt, "rewe", identifier)
    assert [model.asked for model in models] == [[[NOTHING]]] * 2

    tomorrow = anyio.current_time() + identifying.UNPLACED_SECONDS + 1
    monkeypatch.setattr(identifying.anyio, "current_time", lambda: tomorrow)
    await match_receipt(db, NOBODY, receipt, "rewe", identifier)
    assert [len(model.asked) for model in models] == [2, 2]


async def test_a_resting_line_rests_in_every_spelling_that_shares_its_answer(
    db: AsyncSession, logged: Logged
) -> None:
    model = FakeModel({})
    identifier = Identifier({"model": model})
    records = logged(identifying.__name__)

    async def read(store: str, *names: str) -> None:
        lines = [ReceiptLine(name, name, 1) for name in names]
        await match_receipt(db, NOBODY, ParsedReceipt(lines), store, identifier)

    await read("aldi", NOTHING)
    await read("aldi", NOTHING.lower())
    await read("hofer", NOTHING)
    await read("aldi", NOTHING, "QWV XYJ")

    assert model.asked == [[NOTHING], ["QWV XYJ"]]
    assert [record.__dict__["asked"] for record in records] == [1, 0, 0, 1]


async def test_a_model_that_failed_rests_and_its_lines_are_asked_about_later(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []

    async def down(system: str, text: str) -> TextAnswer:
        calls.append(text)
        raise RuntimeError

    second = FakeModel({})
    identifier = Identifier({"down": down, "second": second})
    receipt = ParsedReceipt([ReceiptLine(NOTHING, NOTHING, 1)])

    for _ in range(2):
        await match_receipt(db, NOBODY, receipt, "rewe", identifier)
    # The first may still know the line, so it stays open for both.
    assert (len(calls), len(second.asked)) == (1, 2)

    later = anyio.current_time() + identifying.REST_SECONDS + 1
    monkeypatch.setattr(identifying.anyio, "current_time", lambda: later)
    await match_receipt(db, NOBODY, receipt, "rewe", identifier)
    assert len(calls) == 2


async def test_an_answer_saved_meanwhile_counts_although_our_model_gave_none(
    db: AsyncSession, sessions: async_sessionmaker[AsyncSession]
) -> None:
    async def beaten(system: str, text: str) -> TextAnswer:
        async with sessions() as other:
            await match(other, [NOTHING], FakeModel({NOTHING: "honey"}))
        return TextAnswer('{"l": []}', input_tokens=100, output_tokens=20)

    [item] = (await match(db, [NOTHING], beaten)).items

    assert item.match == Suggested([built_in_food_id("honey")], None)


@pytest.mark.parametrize("answers", [{}, {GRAPES: "grapes|Dunkel kernlos"}])
async def test_a_line_linked_without_a_variety_stays_without_one(
    make_user: MakeUser, answers: dict[str, str]
) -> None:
    identifier = Identifier({"model": FakeModel(answers)})
    home = await Home.of(await make_user("Anna", identifier=identifier))
    pdf = receipt_pdf(f"{GRAPES}  1,19 B")
    [item] = (await home.read_receipt(pdf)).json()["items"]
    [grapes, *_] = item["match"]["food_ids"]

    await home.send(command("link_receipt_text", text=item["text"], food_id=grapes))

    [again] = (await home.read_receipt(pdf)).json()["items"]
    assert again["match"] == {"type": "known", "food_id": grapes, "variant": ""}


@pytest.mark.parametrize("line", ["EIER FREILANDHALT.", "LAYS RED PAPRIKA", "CAFFE PROT EM."])
def test_a_line_without_a_claim_supports_none(line: str) -> None:
    things = ["Ei", "Milch", "Senf", "Laktose", "Gluten", "Zucker", "Nuss", "Fett"]
    claims = [f"{thing}{how}" for thing in things for how in ("frei", "los", "arm", "reduziert")]

    kept = [claim for claim in claims if not variety_faults(line, "rewe", "Food", [], claim)]

    assert kept == []


def test_no_real_product_title_supports_the_opposite_of_what_it_says() -> None:
    path = Path(__file__).parents[1] / "migrations" / "data" / "retail_barcodes_v1.csv.gz"
    with gzip.open(path, "rt", encoding="utf-8") as file:
        titles = sorted({row[2] or row[1] for row in csv.reader(file) if len(row) > 2})
    # `Akku-Hacke ohne Akku` is no food.
    titles = [title for title in titles if "Akku" not in title]
    seasoned = re.compile(r"\b(un)?(gesalzen|gesüßt|gezuckert|geschwefelt)", re.IGNORECASE)
    without = re.compile(r"\bohne (\w{3,25})", re.IGNORECASE)
    free_of = re.compile(r"\b(\w{2,25}?)[ -]?frei(?:e[mnrs]?)?\b(?! von)", re.IGNORECASE)
    low_fat = re.compile(r"\b(?:fettarm|entrahmt|mager)\w*\b.*milch\b", re.IGNORECASE)
    opposites: list[tuple[str, str]] = []
    for title in titles:
        # A title with both, such as a set, supports both.
        if len(said := seasoned.findall(title)) == 1:
            [(un, word)] = said
            opposites.append((title, (word if un else f"un{word}").capitalize()))
        if (thing := without.search(title)) and title.lower().count(thing[1].lower()) == 1:
            opposites.append((title, f"Mit {thing[1].capitalize()}"))
        if (thing := free_of.search(title)) and title.lower().count(thing[1].lower()) == 1:
            opposites += [(title, thing[1].capitalize()), (title, f"Mit {thing[1].capitalize()}")]
        if low_fat.search(title) and "vollmilch" not in title.lower():
            opposites += [(title, "Vollmilch"), (title, "H-Vollmilch")]

    kept = [
        (title, claim)
        for title, claim in opposites
        if not variety_faults(title, "rewe", "X", [], claim)
    ]

    assert len(opposites) > 300
    assert kept == []


def test_the_initial_of_a_store_names_no_ingredient() -> None:
    assert variety_faults("K.SALAMI", "kaufland", "Salami", [], "Käse")
    assert not variety_faults("R.-HACKFLEISCH", "kaufland", "Hackfleisch", [], "Rind")


@pytest.mark.parametrize(
    ("line", "food"),
    [
        ("LEBERWURST SOJA", "veggie_spread"),
        ("AUFSCHNITT TYP HAEHNCHEN", "veggie_slices"),
        ("ZQX NO MILK 3,5%", None),
        ("LIKE HACK", "veggie_mince"),
        ("LIKE MILK 3,5%", "oat_milk"),
        ("TEEWURST AUS LINSEN", "veggie_sausage"),
        ("AUFSCHNITT OHNE FLEISCH", "veggie_slices"),
        ("ERBSEN-HACK", "veggie_mince"),
        ("GOUDA TASTE", "plant_cheese"),
        ("TRUTHAHN-SALAMI MIT PFLANZLICHEM FETT", "salami"),
        ("WEIZENMEHL TYPE 550", "flour"),
        ("GESCHNETZELTES TYP HUEHNCHEN", "veggie_pieces"),
        ("KEINE MILCH VOLL", None),
        ("TRUTHAHN-SALAMI MIT REIN PFLANZLICHEM FETT", "salami"),
        ("SALAMI MIT 100% PFLANZLICHEM FETT", "salami"),
        ("LACHSFILET MIT REIN PFLANZLICHER SAUCE", "salmon"),
        ("FRISCHKAESE MIT REIN PFLANZLICHEM FETT", "cream_cheese"),
        ("LACHS MIT SOJA SAUCE", "salmon"),
    ],
)
def test_a_substitute_is_not_the_food_it_imitates(line: str, food: str | None) -> None:
    match = receipt_match(line)

    assert match is not None
    assert match.preferred == (food and built_in_food_id(food))


@pytest.mark.parametrize(
    ("line", "answer"),
    [
        ("AUFSCHNITT TYP LYONER", "lyoner"),
        ("AUFSCHNITT TYP PAPRIKA-LYONER", "lyoner|Paprika"),
        ("ZQX NO MILK 3,5%", "milk|3,5 %"),
    ],
)
async def test_a_model_cannot_turn_a_substitute_into_what_it_imitates(
    db: AsyncSession, line: str, answer: str
) -> None:
    [item] = (await match(db, [line], FakeModel({line: answer}))).items

    food_ids = item.match.food_ids if isinstance(item.match, Suggested) else []
    assert built_in_food_id(answer.split("|")[0]) not in food_ids


async def test_an_invented_claim_reaches_no_household(db: AsyncSession) -> None:
    line = "H-MILCH OHNE LAKTOSE MIT MILCHEIWEISS"
    model = FakeModel({line: "uht_milk|Ohne Laktose & Milcheiweiß"})

    for _ in range(2):
        [item] = (await match(db, [line], model)).items
        assert isinstance(item.match, Suggested)
        assert (item.match.food_ids[0], item.match.variant) == (built_in_food_id("uht_milk"), None)
    assert len(model.asked) == 1


async def test_a_new_food_comes_with_its_variety(db: AsyncSession) -> None:
    line = "ZAUBERWURZ ROT"
    model = FakeModel({line: "new|vegetables|Zauberwurz|Rot"})

    [item] = (await match(db, [line], model)).items

    assert item.match == Unknown(None, "vegetables", "Zauberwurz", "Rot")


@pytest.mark.parametrize(
    ("printed", "food", "variety", "fault"),
    [
        ("TRAUB.DUN.KERNL.", "grapes", "Dunkel kernlos", None),
        ("TRAUB.DUN.KERNL.", "grapes", "Rot", "does not say"),
        ("MA.GAT RINDFLEISCH", "soup", "Maggi Guten Appetit Rindfleisch", None),
        ("SCHLAGSAH. LF 32%", "cream", "Laktosefrei 32 %", "does not say"),
        ("MILCH", "milk", "", None),
        ("DR.OETK.VANILLE", "pudding", "Dr. Oetker Vanille", None),
        ("TRAUB.DUN.KERNL.", "grapes", "TRAUB.DUN.KERNL.", "till text"),
        ("TRAUB.DUN.KERNL.", "grapes", "Dun. kernlos", "till text"),
        ("SCHMAND LF 24%", "schmand", "Fettreduziert", "does not say"),
        ("TRAUBEN 500G KERNLOS", "grapes", "Kernlos 500 g", "size"),
        ("BUTTER", "butter", "Butter", "repeats"),
        ("KAESE", "gouda", "K" + "a" * 60, "longer"),
        ("BIO WEIZENMEHL 405", "flour", "Bio glutenfrei", "does not say"),
        ("WEIZENMEHL 500G", "flour", "Glutenfrei", "does not say"),
        ("WEIZENMEHL 550", "flour", "405", "not the one"),
        ("H-MILCH 1.5%", "uht_milk", "1,5 %", None),
        ("JOGHURT ERDBEERE", "yogurt", "Kirsche", "does not say"),
        ("YOPRO BLAUBEERE", "protein_yogurt", "Heidelbeere", None),
        ("RITTER SP.HALBBITTER", "chocolate", "Zartbitter", None),
        ("TRAUB.DUN.KERNL.", "grapes", "Dunkel\0 kernlos", "control"),
        ("OETK.V.KNUS.SCHOKO", "muesli", "Dr. Oetker Vitalis Knusper Schoko", None),
        ("RITTER VOLL-NUSS", "chocolate", "Ritter Sport Voll-Nuss", None),
        ("SCHAFKAESEWUERFE", "feta", "Würfel", "does not say"),
        ("WEIZENMEHL ZUCKER", "flour", "Ohne Zucker", "does not say"),
        ("SPITZPAPRIKA MIX", "bell_pepper", "Spitzpaprika Gemischt", None),
        ("REWE Bio Weizenmehl Type 550 1kg", "flour", "Bio 550", None),
        ("H-MILCH LF 1,5", "uht_milk", "Laktosefrei 3,5 %", "not the one"),
        ("BIO JOGHURT ERDBEERE", "yogurt", "Bio Kirsche", "does not say"),
        ("G&G WEIZENMEHL", "flour", "Glutenfrei", "does not say"),
        ("GUT&GUENSTIG WEIZENMEHL", "flour", "Glutenfrei", "does not say"),
        ("EI NUDELN", "pasta", "Glutenfrei", "does not say"),
        ("MEHL GLUTENFR.", "flour", "Glutenfrei", None),
        ("WEIZENM. GLUT.FR", "flour", "Glutenfrei", None),
        ("LAKT.FREIE MILCH", "milk", "Laktosefrei", None),
        ("H-MILCH", "uht_milk", "Ohne Milch", "does not say"),
        ("BOHNEN", "green_beans", "Ohne Salz", "does not say"),
        ("KETCHUP O.ZUCKER", "ketchup", "Ohne Zucker", "does not say"),
        ("KETCHUP ZUCKER", "ketchup", "Zuckerfrei", "does not say"),
        ("H-MILCH 1,5L", "uht_milk", "1,5 %", "not the one"),
        ("H-MILCH 1,5% 1L", "uht_milk", "1,5 %", None),
        ("VEG. SCHNITZEL", "veggie_schnitzel", "Vegan", "does not say"),
        ("VEGAN. SCHNITZEL", "veggie_schnitzel", "Vegane", None),
        ("COLA MIT ZUCKER OHNE KOFFEIN", "cola", "Ohne Zucker", "does not say"),
        ("COLA MIT ZUCKER OHNE KOFFEIN", "cola", "Ohne Koffein", "does not say"),
        ("COLA OHNE KOFFEIN", "cola", "Koffeinfrei", "does not say"),
        ("COLA ZUCKERFREI", "cola", "Frei von Zucker", "does not say"),
        ("COLA OHNE ZUCKERZUSATZ", "cola", "Ohne Zucker", "does not say"),
        ("O-SAFT MIT ZUCKER", "orange_juice", "Ohne Zucker", "does not say"),
        ("O-SAFT MIT ZUCKER", "orange_juice", "Mit Zucker, ohne", "does not say"),
        ("H-MILCH LAKTOSEFREI", "uht_milk", "Frei von Milch", "does not say"),
        ("H-MILCH LAKTOSEFREI", "uht_milk", "Laktose frei", "does not say"),
        ("H-MILCH 1L", "uht_milk", "Laktosefrei/H-Milch", "does not say"),
        ("WEIZENMEHL", "flour", "Glutenfrei-Weizenmehl", "does not say"),
        ("G&G WEIZENMEHL 405", "flour", "Glutenfrei/Bio", "does not say"),
        ("G&F WEIZENMEHL", "flour", "Glutenfrei", "does not say"),
        ("MILCH", "milk", "Biomilch", "does not say"),
        ("FARM MILCH", "milk", "Fettarm", "does not say"),
        ("WASSER KOHLENSAEUREFREI", "water", "Säurefrei", "does not say"),
        ("BIO MILCH", "milk", "Bio-Haselnuss", "does not say"),
        ("BIOL.R-HACKFLEISCH", "minced_meat", "Bioland Rind", "does not say"),
        ("BIO JOGHURT", "yogurt", "Biomilch", "does not say"),
        ("COCA COLA ZUCKERFREI MIT KOFFEIN", "cola", "Ohne Zucker & Koffein", "does not say"),
        ("COCA COLA ZUCKERFREI MIT KOFFEIN", "cola", "Ohne Zucker Koffein", "does not say"),
        ("APFELSAFT OHNE ZUCKER-ZUSATZ", "apple_juice", "Zuckerfrei", "does not say"),
        ("APFELSAFT OHNE ZUCKER ZUSATZ", "apple_juice", "Zuckerfrei", "does not say"),
        ("JOGHURT OHNE MILCH-ZUCKER", "yogurt", "Milchfrei", "does not say"),
        ("JOGHURT OHNE MILCH ZUCKER", "yogurt", "Milchfrei", "does not say"),
        (
            "H-MILCH OHNE LAKTOSE MIT MILCHEIWEISS",
            "uht_milk",
            "Ohne Laktose & Milcheiweiß",
            "does not say",
        ),
        (
            "H-MILCH OHNE LAKTOSE MIT MILCHEIWEISS",
            "uht_milk",
            "Ohne Laktose und Milcheiweiß",
            "does not say",
        ),
        ("JOGHURT LAKTOSEFREI MIT GLUTEN", "yogurt", "Gluten- und laktosefrei", "does not say"),
        ("SCHOKOLADE MIT NUSS LAKTOSEFREI", "chocolate", "Nuss- und laktosefrei", "does not say"),
        ("MUESLI OHNE NUESSE MIT GLUTEN", "muesli", "Ohne Nüsse & Gluten", "does not say"),
        ("H-MILCH LF", "uht_milk", "Lupinenfrei", "does not say"),
        ("WEIZENMEHL GF", "flour", "Glutamatfrei", "does not say"),
        ("G&G WEIZENMEHL", "flour", "Gluten-Free", "does not say"),
        ("O-SAFT MIT ZUCKER", "orange_juice", "Zuckerlos", "does not say"),
        ("REISWAFFELN MIT GLUTEN", "rice_cakes", "Glutenlos", "does not say"),
        ("VEGGIE SCHNITZEL NICHT VEGAN", "veggie_schnitzel", "Vegan", "does not say"),
        ("COLA Z", "cola", "Zero", "does not say"),
        ("G&G L.F.H-MILCH 1L", "uht_milk", "Laktosefrei", None),
        ("SKYR-ALTERNATIVE OHNE ZUCKER VEGAN 400G", "skyr", "Ohne Zucker vegan", "does not say"),
        ("COCA COLA OHNE ZUCKER UND KOFFEIN", "cola", "Ohne Zucker und Koffein", "does not say"),
        ("BIO MILCH FREI VON LAKTOSE", "milk", "Bio frei von Laktose", "does not say"),
        ("JOGHURT OHNE ZUCKER ERDBEERE", "yogurt", "Ohne Zucker Erdbeere", "does not say"),
        ("H-MILCH FETTARM 1,5%", "uht_milk", "Fettarm 1,5 %", None),
        ("BROT GLUTEN- UND LAKTOSEFREI", "bread", "Gluten- und laktosefrei", "does not say"),
        ("COLA ZERO", "cola", "Zero", None),
        ("0% SUGAR ADDED DARK CHOCOLATE", "chocolate", "Zuckerfrei", "does not say"),
        ("FLEISCHSALAT, UNTER 15% FETT", "milk", "15 % Fett", "does not say"),
        ("LAKTOSEFREI VEGAN", "milk", "Laktosefrei", "leaves out"),
        ("H-MILCH 1,5% FETTARM", "uht_milk", "Fettarm 1,5 %", None),
        ("VOLLMILCH 3,5% LAKTOSEFREI", "milk", "Laktosefrei 3,5 %", None),
        ("COLA ZERO KOFFEINFREI", "cola", "Koffeinfrei", None),
        ("MACADAMIA OHNE OEL GESALZEN", "milk", "Gesalzen", "does not say"),
        ("OLIVEN OHNE STEIN IN LAKE", "olives", "Mit Stein", "does not say"),
        ("FILETS OHNE HAUT UND OHNE GRAETEN", "fish_fillet", "Mit Gräten", "does not say"),
        ("FILETS OHNE HAUT UND OHNE GRAETEN", "fish_fillet", "Ohne Gräten", "does not say"),
        ("COLA ZF 0,33L", "cola", "Zuckerfrei", None),
        ("WASSER O.KOHLENS.", "water", "Ohne Kohlensäure", "does not say"),
        ("BIER ALK.FREI", "beer", "Alkoholfrei", None),
        ("GERIFFELTE CHIPS GESALZEN", "milk", "Geriffelt, ungesalzen", "does not say"),
        ("KAERGARDEN UNGESALZEN", "butter", "Kaergarden gesalzen", "does not say"),
        ("CRANBERRIES GESUESST", "milk", "Ungesüßt", "does not say"),
        ("MANDELDRINK UNGESUESST BIO", "almond_milk", "Bio gesüßt", "does not say"),
        ("APRIKOSEN GETROCKNET GESCHW.", "dried_apricots", "Ungeschwefelt", "does not say"),
        ("ANANAS LEICHT GEZUCKERT", "pineapple", "Ungezuckert", "does not say"),
        ("ERDNUESSE UNGES.", "peanuts", "Ungesalzen", "does not say"),
        ("SKYR OHNE ZUCKER VEGAN", "skyr", "Vegan mit Zucker", "does not say"),
        ("EISTEE OHNE KOFFEIN PFIRSICH", "iced_tea", "Pfirsich mit Koffein", "does not say"),
        ("KAFFEE ENTKOFFEINIERT", "coffee", "Mit Koffein", "does not say"),
        ("WEIZENMEHL OHNE GLUTEN", "flour", "Mit Gluten", "does not say"),
        ("APFELMUS O.ZUCK.ZUS.", "applesauce", "Zuckerfrei", "does not say"),
        ("APFELSAFT OHNE ZUCKER ZUS.", "apple_juice", "Zuckerfrei", "does not say"),
        ("WAFFELN MIT GLUTEN LAKTOSEFREI", "waffles", "Gluten & Laktosefrei", "does not say"),
        ("SUPPE NICHT-VEGAN", "soup", "Vegan", "does not say"),
        ("VEGETA WUERZMISCHUNG", "milk", "Vegetarisch", "does not say"),
        ("BIOTIN GUMMIBAEREN", "gummy_bears", "Bio", "does not say"),
        ("COLA 0% ZUCKER", "cola", "Mit Zucker", "does not say"),
        ("HERZ.LFR H-MILCH", "uht_milk", "Laktosefrei", None),
        ("H-MILCH OHNE LAKTOSE 1,5%", "uht_milk", "Laktosefrei 1,5 %", "does not say"),
        ("H-MILCH LAKTOSEFREI 1.5% FETT", "uht_milk", "Laktosefrei 1,5 %", None),
        ("BONBONS OHNE ZUCKER, SALBEI", "milk", "Ohne Zucker Salbei", "does not say"),
        ("APFELMUS O.ZUCK.ZUS.", "applesauce", "Ohne Zuckerzusatz", "does not say"),
        ("KAERGARDEN UNGESALZEN", "butter", "Ungesalzen", None),
        ("APRIKOSEN GESCHW.", "dried_apricots", "Geschwefelt", "does not say"),
        ("KAFFEE ENTKOFF.", "coffee", "Entkoffeiniert", None),
        ("COLA 0% ZUCKER", "cola", "Zuckerfrei", "does not say"),
        ("JOGURT MILD MIT 12% FRUCHT", "milk", "Mild 12 % Fett", "does not say"),
        ("JOGURT MILD MIT 12% FRUCHT", "milk", "Mild 12 %", "does not say"),
        ("ERDBEERE JOGHURT 15% FRUCHTANTEIL", "milk", "Erdbeere 15 % Fett", "does not say"),
        ("BALANCE 30% WENIGER FETT", "milk", "Balance 30 % Fett", "does not say"),
        ("ALMIGHURT -30% ZUCKER ERDBEERE", "milk", "Erdbeere 30 % Zucker", "does not say"),
        ("KEKS (-30% ZUCKER)", "milk", "30 % Zucker", "does not say"),
        ("COLA ZERO SUGAR ZERO KOFFEIN", "milk", "Zero Sugar mit Koffein", "does not say"),
        ("COLA ZERO SUGAR ZERO KOFFEIN", "milk", "Zuckerfrei mit Koffein", "does not say"),
        ("MUFFINS FREE FROM GLUTEN", "milk", "Mit Gluten", "does not say"),
        ("MAIS OHNE ZUSATZ VON SALZ", "milk", "Mit Salz", "does not say"),
        ("BIO PNL SALAMI", "milk", "Bio Pflanzlich", "does not say"),
        ("SAN FABIO ARRABBIATA", "milk", "Bio Arrabbiata", "does not say"),
        ("SCHLAGSAHNE 32%", "milk", "32 % Zucker", "does not say"),
        ("BALANCE 30% WENIGER FETT", "milk", "30 % weniger Fett", "does not say"),
        ("SCHOKOLADE 85% KAKAO", "milk", "85 % Kakao", "does not say"),
        ("SCHMAND 24% FETT", "milk", "24 %", "does not say"),
        ("SCHMAND 24% FETT", "milk", "24 % Fett", "does not say"),
        ("COLA ZERO SUGAR ZERO KOFFEIN", "milk", "Zero Zucker", "does not say"),
        ("JOGHURT 3,5% ERDBEERE", "milk", "Erdbeere 3,5 %", "does not say"),
        ("LAKTOSEFREI MIT PROTEIN", "milk", "Laktosefrei mit Protein", "does not say"),
        ("H-MILCH 2x1L", "uht_milk", "2 %", "not the one"),
        ("H-MILCH 6 X 1L 1.5%", "uht_milk", "1,5 %", None),
        ("VEGANE TORTELLONI FLEISCHALTERNATIVE", "tortellini", "Mit Fleisch", "leaves out"),
        ("VEGANE TORTELLONI FLEISCHALTERNATIVE", "tortellini", "Vegan mit Fleisch", "leaves out"),
        (
            "VEGANES FILET SPINAT & KAESE-ALTERNATIVE",
            "veggie_pieces",
            "Filet mit Spinat und Käse",
            "leaves out",
        ),
        ("TORTELLONI KAESE ERSATZ", "tortellini", "Käse", "leaves out"),
        ("PIZZA VEGANE SALAMI", "frozen_pizza", "Salami", "leaves out"),
        ("VEG. SALAMI PIZZA", "frozen_pizza", "Salami", "leaves out"),
        ("RAPSOEL MIT BUTTERGESCHMACK", "rapeseed_oil", "Mit Butter", "leaves out"),
        ("PUDDING HASELNUSS GESCHMACK", "pudding", "Mit Haselnuss", "leaves out"),
        ("OETK.V.KNUS.SCHOKO", "muesli", "Dr. Oetker Vitalis Knusper Schoko-Nuss", "does not say"),
        ("VEGANE TORTELLONI FLEISCHALTERNATIVE", "tortellini", "Vegane Fleischalternative", None),
        (
            "VEGANES FILET SPINAT & KAESE-ALTERNATIVE",
            "veggie_pieces",
            "Vegane Spinat Käse-Alternative",
            None,
        ),
        ("PUDDING HASELNUSS GESCHMACK", "pudding", "Haselnuss-Geschmack", None),
        ("H-MILCH 1L", "uht_milk", "Hafer", "does not say"),
        ("AUFSTRICH TYP LEBERWURST", "veggie_spread", "Leberwurst", "leaves out"),
        ("LEBERWURST SOJA", "veggie_spread", "Leberwurst", "leaves out"),
        ("LACHSFILET PRAKTISCH GRAETENFREI", "salmon", "Grätenfrei", "does not say"),
        ("LACHSFILET GRAETENFREI", "salmon", "Grätenfrei", None),
        ("FEIGE MIT FEINER SENFNOTE", "jam", "Feige mit Senf", "leaves out"),
        ("WEIZENMEHL TYPE 550", "flour", "550", None),
        ("SOJADRINK VANILLE", "soy_milk", "Vanille", None),
        ("SCHNITZEL WIENER ART", "ham", "Wiener", "leaves out"),
        ("R.-HACKFLEISCH", "minced_meat", "Rind", None),
        ("ERDMANDELMEHL", "flour", "Mandelmehl", "does not say"),
        ("BUCHWEIZENMEHL VOLLKORN", "flour", "Weizen Vollkorn", "does not say"),
        ("BUCHWEIZENVOLLKORNMEHL", "flour", "Weizenvollkornmehl", "does not say"),
        ("BIO BUCHWEIZEN MEHL", "flour", "Bio Weizenmehl", "does not say"),
        (
            "PORRIDGE MIT BUCHWEIZEN & ERDMANDELN",
            "muesli",
            "Mit Buchweizen und Mandeln",
            "does not say",
        ),
        ("VEGANE HELLE MIT HASELNUSS", "chocolate", "Vollmilch Haselnuss", "does not say"),
        ("RICE CHOCO VEGANE HELLE", "chocolate", "Vollmilch", "does not say"),
        ("VEGGIE M22S FLEISCHFREISALAT", "soup", "Mit Fleisch", "does not say"),
        ("VEGGIE/VEGAN WURST", "veggie_schnitzel", "Vegan", "does not say"),
        ("JOGHURT 500G", "yogurt", "Kirsche", "does not say"),
        ("MILKA ALPENMILCH", "chocolate", "Vollmilch", "does not say"),
        ("ERDMANDELMEHL", "flour", "Erdmandel", None),
        ("WEIZENMEHL", "flour", "Weizen", None),
        ("PORRIDGE MIT BUCHWEIZEN & ERDMANDELN", "muesli", "Buchweizen und Erdmandeln", None),
        ("MILKA VOLLMILCHSCHOKOLADE", "chocolate", "Vollmilch", None),
        ("PAPRIKA MIX 500G", "bell_pepper", "Gemischt", None),
        ("LAKFR H-MILCH 1.5%", "uht_milk", "Laktosefreie Vollmilch", "does not say"),
        ("H-MILCH 1,5%", "uht_milk", "H-Vollmilch", "does not say"),
        ("MINUSL H-MILCH 1,5", "uht_milk", "MinusL Vollmilch", "does not say"),
        ("WEIH.H-MILCH 1,5", "uht_milk", "Weihenstephan Vollmilch", "does not say"),
        ("FETTARME H-MILCH LAKTOSEFREI", "uht_milk", "Laktosefreie Vollmilch", "does not say"),
        ("BIO FRISCHE FETTARME MILCH", "milk", "Bio frische Vollmilch", "does not say"),
        ("ENTRAHMTE H-MILCH", "uht_milk", "H-Vollmilch", "does not say"),
        ("H-MILCH 1,5%", "uht_milk", "Magermilch", "does not say"),
        ("HMILCH 1,5", "uht_milk", "H-Vollmilch", "does not say"),
        ("EIFREI SALAT SANDWICH", "sandwich", "Eiersalat", "does not say"),
        ("EIFREI SALAT SANDWICH", "sandwich", "Mit Eiersalat", "does not say"),
        ("VEGANER EIFREI SALAT", "sandwich", "Eiersalat", "does not say"),
        ("GEMUESEBRUEHE HEFEFREI", "broth", "Mit Hefe", "does not say"),
        ("LINSENEINTOPF HEFEFREI", "soup", "Mit Hefe", "does not say"),
        ("FLEISCHFREISALAT", "soup", "Mit Fleisch", "does not say"),
        ("GEMUESEBRUEHE GLUTAMATFREI", "broth", "Glutenfrei", "does not say"),
        ("GEMUESEBRUEHE GLUTAMATFR.", "broth", "Glutenfrei", "does not say"),
        ("PENNE GLUTEN FREE", "pasta", "Gluten", "does not say"),
        ("PENNE GLUTEN-FREI", "pasta", "Mit Gluten", "does not say"),
        ("SUPPE MIT KOKOSMILCH", "soup", "Mit Milch", "does not say"),
        ("WEIZENMEHL PFB", "flour", "Pflanzenbasiert", "does not say"),
        ("O-SAFT VITR", "orange_juice", "Vitaminreich", "does not say"),
        ("VOLLMILCH LAKTOSEFREI", "milk", "Laktosefreie Vollmilch", None),
        ("MILKA VOLLM.", "chocolate", "Vollmilch", None),
        ("SCHAFSJOGURT", "yogurt", "Schaf", None),
    ],
)
def test_variety_faults(printed: str, food: str, variety: str, fault: str | None) -> None:
    [found] = [row for row in load_catalog().foods if row.key == food]

    faults = variety_faults(printed, "rewe", found.name.de, found.variants, variety)

    assert (fault is None and not faults) or (fault is not None and fault in "; ".join(faults))
