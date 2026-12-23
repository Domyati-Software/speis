from litestar.di import NamedDependency
from litestar.params import SkipValidation

from speis.analytics.client import (
    Analytics,
    AnalyticsSession,
    NoopAnalytics,
    PostHogAnalytics,
    RequestAnalytics,
    analytics_for,
    request_analytics,
)
from speis.analytics.events import capture_receipt_imported, capture_sign_in

AnalyticsDep = NamedDependency[SkipValidation[Analytics]]

__all__ = [
    "Analytics",
    "AnalyticsDep",
    "AnalyticsSession",
    "NoopAnalytics",
    "PostHogAnalytics",
    "RequestAnalytics",
    "analytics_for",
    "capture_receipt_imported",
    "capture_sign_in",
    "request_analytics",
]
