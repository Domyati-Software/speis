import { queryOptions, useQuery } from "@tanstack/react-query";
import { useHydrated, useRouterState } from "@tanstack/react-router";
import type { PostHogConfig } from "posthog-js";
import { useEffect, useMemo, useRef } from "react";
import { meQuery, useData } from "../data/queries";
import type { ApiAnalyticsConfig, SpeisData } from "../data/speis";
import { isAnalyticsOptedOut, useAnalyticsOptOut } from "./preference";

const POSTHOG_UI_HOST = "https://eu.posthog.com";
const DEFAULT_API_HOST = "https://eu.i.posthog.com";
const MAX_PENDING_EVENTS = 25;

export type AnalyticsConfig =
  | { enabled: true; apiKey: string; apiHost: string }
  | { enabled: false };

export function toAnalyticsConfig(raw: ApiAnalyticsConfig | null | undefined): AnalyticsConfig {
  if (!raw?.enabled) return { enabled: false };
  const apiKey = raw.api_key?.trim();
  if (!apiKey) return { enabled: false };
  const apiHost = raw.api_host?.trim() || DEFAULT_API_HOST;
  return { enabled: true, apiKey, apiHost };
}

export interface PostHogClient {
  init(token: string, config: Partial<PostHogConfig>): void;
  identify(distinctId: string, properties?: Record<string, unknown>): void;
  get_distinct_id(): string;
  capture(eventName: string, properties?: Record<string, unknown>): void;
  opt_out_capturing(): void;
  opt_in_capturing(): void;
  reset(): void;
}

export type SyncAnalyticsInput = {
  config: AnalyticsConfig;
  userId: string | null;
  email?: string | null;
  optedOut: boolean;
  isTestUser?: boolean;
};

export interface AnalyticsController {
  sync(input: SyncAnalyticsInput): Promise<void>;
  capturePageview(url: string): void;
  captureEvent(event: string, properties?: Record<string, unknown>): void;
}

export function createAnalyticsController(
  loadPostHog: () => Promise<PostHogClient> = () => import("posthog-js").then((m) => m.default),
): AnalyticsController {
  let client: PostHogClient | null = null;
  let loading: Promise<PostHogClient> | null = null;
  let initialized = false;
  let activeUserId: string | null = null;
  let optedOut = false;
  let disabled = false;
  let pendingEvents: Array<{ event: string; properties?: Record<string, unknown> }> = [];
  let generation = 0;

  return {
    async sync({ config, userId, email = null, optedOut: nextOptedOut, isTestUser = false }) {
      const gen = ++generation;

      if (!config.enabled) {
        disabled = true;
        pendingEvents = [];
        if (client && initialized && activeUserId !== null) {
          client.reset();
          activeUserId = null;
        }
        return;
      }

      if (!userId) {
        pendingEvents = [];
        if (client && initialized && activeUserId !== null) {
          client.reset();
          activeUserId = null;
        }
        return;
      }

      if (nextOptedOut) {
        optedOut = true;
        pendingEvents = [];
        if (client && initialized) {
          client.opt_out_capturing();
          client.reset();
          activeUserId = null;
        }
        return;
      }

      disabled = false;

      if (!client) {
        loading ??= loadPostHog();
        const loaded = await loading;
        if (gen !== generation) return;
        client = loaded;
      }

      if (!initialized) {
        const hostname = typeof window !== "undefined" ? window.location.hostname : "";
        client.init(config.apiKey, {
          defaults: "2026-08-30",
          api_host: config.apiHost,
          ui_host: POSTHOG_UI_HOST,
          capture_pageview: false,
          capture_pageleave: true,
          capture_exceptions: true,
          persistence: "localStorage+cookie",
          person_profiles: "identified_only",
          autocapture: true,
          ...(hostname ? { tracing_headers: [hostname] } : {}),
          session_recording: {
            maskAllInputs: true,
            maskTextSelector: "*",
          },
        });
        initialized = true;
      }

      if (optedOut) {
        client.opt_in_capturing();
        optedOut = false;
      }

      if (activeUserId !== null && activeUserId !== userId) {
        client.reset();
      }

      if (activeUserId !== userId) {
        const alreadyIdentified = client.get_distinct_id() === userId;
        if (!alreadyIdentified) {
          const personProps: Record<string, unknown> = {};
          if (email) personProps.email = email;
          if (isTestUser) personProps.$internal_or_test_user = true;
          if (Object.keys(personProps).length > 0) {
            client.identify(userId, personProps);
          } else {
            client.identify(userId);
          }
        }
        activeUserId = userId;
      }

      if (pendingEvents.length > 0) {
        const queued = pendingEvents;
        pendingEvents = [];
        for (const item of queued) {
          client.capture(item.event, item.properties);
        }
      }
    },

    capturePageview(url: string) {
      if (!client || !initialized || activeUserId === null || optedOut) return;
      client.capture("$pageview", { $current_url: url });
    },

    captureEvent(event: string, properties?: Record<string, unknown>) {
      if (optedOut || disabled) return;
      if (client && initialized && activeUserId !== null) {
        client.capture(event, properties);
        return;
      }
      if (pendingEvents.length < MAX_PENDING_EVENTS) {
        pendingEvents.push(properties ? { event, properties } : { event });
      }
    },
  };
}

const controller = createAnalyticsController();

export function captureAnalyticsEvent(event: string, properties?: Record<string, unknown>): void {
  if (isAnalyticsOptedOut()) return;
  controller.captureEvent(event, properties);
}

export const analyticsConfigQuery = (data: SpeisData) =>
  queryOptions({
    queryKey: ["analyticsConfig"] as const,
    queryFn: () => data.analyticsConfig(),
    staleTime: Number.POSITIVE_INFINITY,
  });

export function useSignedInAnalytics({ isPublic }: { isPublic: boolean }): void {
  const hydrated = useHydrated();
  const data = useData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const href = useRouterState({ select: (state) => state.location.href });
  const isLogin = pathname.replace(/\/$/, "") === "/login";
  const trackableRoute = hydrated && !isPublic && !isLogin;

  const me = useQuery({
    ...meQuery(data),
    enabled: trackableRoute,
  });
  const userId = trackableRoute ? (me.data?.id ?? null) : null;
  const email = trackableRoute ? (me.data?.email ?? null) : null;

  const configQuery = useQuery({
    ...analyticsConfigQuery(data),
    enabled: trackableRoute && userId !== null,
  });
  const config = useMemo(() => toAnalyticsConfig(configQuery.data), [configQuery.data]);
  const [optedOut] = useAnalyticsOptOut();

  const lastCapturedHref = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (
      trackableRoute &&
      !optedOut &&
      (me.isPending || (userId !== null && configQuery.isPending))
    ) {
      return;
    }
    let cancelled = false;
    const shouldCapture = trackableRoute && config.enabled && userId !== null && !optedOut;
    if (!shouldCapture) {
      lastCapturedHref.current = null;
    }

    const isTestUser =
      typeof window !== "undefined" &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");

    void controller
      .sync({ config, userId, email, optedOut, isTestUser })
      .then(() => {
        if (cancelled || !shouldCapture) return;
        if (lastCapturedHref.current === href) return;
        lastCapturedHref.current = href;
        const url =
          typeof window !== "undefined" ? new URL(href, window.location.origin).href : href;
        controller.capturePageview(url);
      })
      .catch(() => {
        // Analytics must never break the app.
      });

    return () => {
      cancelled = true;
    };
  }, [
    hydrated,
    trackableRoute,
    config,
    userId,
    email,
    optedOut,
    href,
    me.isPending,
    configQuery.isPending,
  ]);
}
