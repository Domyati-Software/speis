import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from advanced_alchemy.extensions.litestar import SQLAlchemyAsyncConfig, SQLAlchemyPlugin
from litestar import Litestar, Router, get
from litestar.datastructures import State
from litestar.di import NamedDependency, Provide
from litestar.openapi import OpenAPIConfig
from litestar.status_codes import HTTP_500_INTERNAL_SERVER_ERROR
from litestar.types import BeforeMessageSendHookHandler, Message, Scope
from msgspec import Struct
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from speis.access_log import log_access
from speis.analytics import Analytics, AnalyticsSession, analytics_for, request_analytics
from speis.analytics.routes import analytics_config
from speis.auth.origin import OriginCheck
from speis.auth.routes import AuthController, dev_login
from speis.auth.sessions import refresh_session_cookie, session_guard
from speis.barcodes.routes import BarcodesController
from speis.cli import SpeisCLIPlugin
from speis.config import Settings, load_settings
from speis.db.session import committing_session
from speis.foods.routes import FoodsController
from speis.foods.sync import leave_retired_categories_regularly
from speis.households.check_reminder import CheckReminderController
from speis.households.first_check import FirstCheckController
from speis.households.guards import membership_guard, provide_membership
from speis.households.routes import (
    HouseholdController,
    accept_invite,
    delete_me,
    invite_preview,
    me,
    new_household,
    update_me,
)
from speis.logs import log_server_error, logging_config
from speis.mcp.oauth import (
    PrivateOAuthController,
    PublicOAuthController,
    forget_old_oauth_hourly,
    well_known_router,
)
from speis.mcp.routes import McpController
from speis.mcp.tokens import McpTokensController
from speis.notifications.push import PushSender, WebPush
from speis.notifications.routes import PushSubscriptionController, push_key
from speis.notifications.schedule import send_every_quarter_hour
from speis.receipts.automatic import ImportsController
from speis.receipts.collect import Collector, collector_for
from speis.receipts.identifying import Identifier, identifier_for
from speis.receipts.inbound import (
    ForwardingConfirmationController,
    ReceiptAddressController,
    ReceiptMailboxController,
    ReceiptShortcutController,
    forget_old_receipts_hourly,
    inbound_receipts,
    inbound_shortcut_receipt,
)
from speis.receipts.routes import ReceiptsController
from speis.recipes.routes import RecipesController
from speis.stock.routes import StockController
from speis.stock.trips import ShoppingTripController
from speis.web import frontend_router


class Health(Struct):
    status: str


@get("/health")
async def health(db_session: NamedDependency[AsyncSession]) -> Health:
    await db_session.execute(text("select 1"))
    return Health(status="ok")


def _security_headers(https: bool) -> BeforeMessageSendHookHandler:
    headers: list[tuple[bytes, bytes]] = [
        (b"x-content-type-options", b"nosniff"),
        (b"x-frame-options", b"DENY"),
        (b"referrer-policy", b"strict-origin-when-cross-origin"),
    ]
    if https:
        headers.append((b"strict-transport-security", b"max-age=31536000; includeSubDomains"))

    async def apply(message: Message, _: Scope) -> None:
        if message["type"] != "http.response.start":
            return
        existing = {name.lower() for name, _ in message["headers"]}
        added = [pair for pair in headers if pair[0] not in existing]
        if added:
            message["headers"] = [*message["headers"], *added]

    return apply


def create_app(
    settings: Settings | None = None,
    push: PushSender | None = None,
    collector: Collector | None = None,
    analytics: Analytics | None = None,
    identifier: Identifier | None = None,
) -> Litestar:
    """`push` replaces the real push sender, and `collector` and `identifier` the receipt
    collector and the models that the settings ask for, for tests. With push off nothing is
    sent."""
    settings = settings or load_settings(os.environ)
    alchemy = SQLAlchemyAsyncConfig(
        connection_string=settings.database_url,
        # Commits what a guard wrote for a handler that takes no `db_session`.
        before_send_handler="autocommit_include_redirects",
        session_dependency_key="alchemy_session",
        create_all=False,
    )
    sender = None
    if settings.vapid_private_key is not None:
        sender = push or WebPush(settings.vapid_private_key, settings.public_url)
    sessions = alchemy.create_session_maker()
    reminders = [send_every_quarter_hour(sessions, sender)] if sender else []

    @asynccontextmanager
    async def collecting(app: Litestar) -> AsyncIterator[None]:
        async with collector_for(settings, collector) as active:
            app.state.collector = active
            yield

    def provide_collector(state: State) -> Collector | None:
        return state.collector

    @asynccontextmanager
    async def identifying(app: Litestar) -> AsyncIterator[None]:
        async with identifier_for(settings, identifier) as active:
            app.state.identifier = active
            yield

    def provide_identifier(state: State) -> Identifier | None:
        return state.identifier

    @asynccontextmanager
    async def tracking(app: Litestar) -> AsyncIterator[None]:
        async with analytics_for(settings, analytics) as active:
            app.state.analytics = active
            yield

    def provide_analytics(state: State, scope: Scope) -> Analytics:
        return request_analytics(state, scope)

    public_handlers = [
        health,
        AuthController,
        inbound_receipts,
        inbound_shortcut_receipt,
        McpController,
        PublicOAuthController,
        *([dev_login] if settings.dev_login else []),
    ]
    public_api = Router(path="/api", route_handlers=public_handlers)
    household_api = Router(
        path="/households/{household_id:uuid}",
        route_handlers=[
            HouseholdController,
            FirstCheckController,
            CheckReminderController,
            FoodsController,
            StockController,
            ShoppingTripController,
            BarcodesController,
            ReceiptsController,
            ImportsController,
            ReceiptAddressController,
            ReceiptShortcutController,
            ForwardingConfirmationController,
            ReceiptMailboxController,
            McpTokensController,
            RecipesController,
        ],
        guards=[membership_guard(alchemy)],
        dependencies={"membership": Provide(provide_membership, sync_to_thread=False)},
    )
    private_api = Router(
        path="/api",
        route_handlers=[
            me,
            update_me,
            delete_me,
            new_household,
            invite_preview,
            accept_invite,
            PrivateOAuthController,
            PushSubscriptionController,
            *([push_key] if settings.push_on else []),
            analytics_config,
            household_api,
        ],
        guards=[session_guard(alchemy)],
    )
    return Litestar(
        route_handlers=[well_known_router(), public_api, private_api, frontend_router()],
        middleware=[
            OriginCheck(settings.public_url),
            *([AnalyticsSession()] if settings.analytics_on else []),
        ],
        logging_config=logging_config(settings.log_format),
        exception_handlers={HTTP_500_INTERNAL_SERVER_ERROR: log_server_error},
        before_send=[
            _security_headers(settings.public_url.startswith("https://")),
            refresh_session_cookie,
            log_access,
        ],
        lifespan=[
            forget_old_receipts_hourly(alchemy),
            forget_old_oauth_hourly(alchemy),
            leave_retired_categories_regularly(alchemy),
            *reminders,
            collecting,
            identifying,
            tracking,
        ],
        plugins=[SQLAlchemyPlugin(config=alchemy), SpeisCLIPlugin()],
        dependencies={
            "settings": Provide(lambda: settings, sync_to_thread=False),
            "db_session": Provide(committing_session(alchemy)),
            "push": Provide(lambda: sender, sync_to_thread=False),
            "collector": Provide(provide_collector, sync_to_thread=False),
            "identifier": Provide(provide_identifier, sync_to_thread=False),
            "analytics": Provide(provide_analytics, sync_to_thread=False),
            "sessions": Provide(lambda: sessions, sync_to_thread=False),
        },
        openapi_config=OpenAPIConfig(title="Speis", version="0.1.0", path="/api/schema"),
    )
