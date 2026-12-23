import { queryOptions, useQuery } from "@tanstack/react-query";
import { useHydrated, useRouterState } from "@tanstack/react-router";
import type { CaptureResult, PostHogConfig } from "posthog-js";
import { useEffect, useRef } from "react";
import { meQuery, useData } from "../data/queries";
import type { ApiAnalyticsConfig, SpeisData } from "../data/speis";
import { isAnalyticsOptedOut, useAnalyticsOptOut } from "./preference";

const POSTHOG_UI_HOST = "https://eu.posthog.com";
const MAX_PENDING_EVENTS = 25;
const EXCLUDED_ROUTES = new Set(["/login", "/invite/$code", "/oauth/authorize"]);
const URL_META_KEYS = [
  "$referrer",
  "$referring_domain",
  "$session_entry_referrer",
  "$session_entry_referring_domain",
  "$session_entry_url",
  "$session_entry_pathname",
  "$initial_current_url",
  "$initial_pathname",
  "$initial_referrer",
  "$initial_referring_domain",
] as const;

const PERSON_URL_KEYS = ["$current_url", "$pathname", ...URL_META_KEYS] as const;

export type EnabledAnalyticsConfig = { enabled: true; api_key: string; api_host: string };

export function isAnalyticsEnabled(
  raw: ApiAnalyticsConfig | null | undefined,
): raw is EnabledAnalyticsConfig {
  if (raw?.enabled !== true) return false;
  return Boolean(raw.api_key.trim() && raw.api_host.trim());
}

function scrubKeys(target: unknown, keys: readonly string[]): unknown {
  if (!target || typeof target !== "object") return target;
  const record = { ...(target as Record<string, unknown>) };
  for (const key of keys) {
    delete record[key];
  }
  return record;
}

export function sanitizeBrowserEvent(event: CaptureResult, routeTemplate: string): CaptureResult {
  const pathname = routeTemplate.startsWith("/") ? routeTemplate : `/${routeTemplate || ""}`;
  const currentUrl =
    typeof window !== "undefined" ? new URL(pathname, window.location.origin).href : pathname;
  const props = scrubKeys(event.properties ?? {}, URL_META_KEYS) as Record<string, unknown>;
  props.$current_url = currentUrl;
  props.$pathname = pathname;
  if (props.$set) props.$set = scrubKeys(props.$set, PERSON_URL_KEYS);
  if (props.$set_once) props.$set_once = scrubKeys(props.$set_once, PERSON_URL_KEYS);

  if (Array.isArray(props.$exception_list)) {
    props.$exception_list = props.$exception_list.map((entry: unknown) => {
      if (!entry || typeof entry !== "object") return entry;
      const item = entry as Record<string, unknown>;
      return {
        ...item,
        value: typeof item.type === "string" && item.type ? item.type : "Exception",
      };
    });
  }
  const clean: CaptureResult = { ...event, properties: props };
  if ("$set" in event && event.$set) {
    clean.$set = scrubKeys(event.$set, PERSON_URL_KEYS) as CaptureResult["$set"];
  }
  if ("$set_once" in event && event.$set_once) {
    clean.$set_once = scrubKeys(event.$set_once, PERSON_URL_KEYS) as CaptureResult["$set_once"];
  }
  return clean;
}

export interface PostHogClient {
  init(token: string, config: Partial<PostHogConfig>): void;
  identify(distinctId: string, properties?: Record<string, unknown>): void;
  get_distinct_id(): string;
  get_session_id(): string;
  capture(eventName: string, properties?: Record<string, unknown>): void;
  opt_out_capturing(): void;
  opt_in_capturing(options?: { captureEventName?: string | false }): void;
  stopSessionRecording?(): void;
  set_config?(config: Partial<PostHogConfig>): void;
  reset(): void;
}

export type SyncAnalyticsInput = {
  config: ApiAnalyticsConfig | null | undefined;
  userId: string | null;
  email?: string | null;
  optedOut: boolean;
  isTestUser?: boolean;
};

type PendingEvent = {
  event: string;
  properties?: Record<string, unknown>;
  userId?: string | null;
};

export interface AnalyticsController {
  sync(input: SyncAnalyticsInput): Promise<void>;
  capturePageview(routeTemplate: string): void;
  captureEvent(event: string, properties?: Record<string, unknown>, userId?: string | null): void;
  setRouteTemplate(routeTemplate: string): void;
  getSessionId(userId: string): string | null;
  shutdown(): void;
}

function turnOff(client: PostHogClient): void {
  client.stopSessionRecording?.();
  client.reset();
  // Keep opt_out_capturing() last because reset() clears stored consent.
  client.opt_out_capturing();
}

export function createAnalyticsController(
  loadPostHog: () => Promise<PostHogClient> = () => import("posthog-js").then((m) => m.default),
): AnalyticsController {
  let client: PostHogClient | null = null;
  let loading: Promise<PostHogClient> | null = null;
  let activeUserId: string | null = null;
  let activeApiKey: string | null = null;
  let activeApiHost: string | null = null;
  let currentRouteTemplate = "/";
  let state: "pending" | "active" | "off" = "pending";
  let pendingEvents: PendingEvent[] = [];
  let generation = 0;

  return {
    async sync({ config, userId, email = null, optedOut, isTestUser = false }) {
      const gen = ++generation;

      if (optedOut || (config !== undefined && !isAnalyticsEnabled(config))) {
        state = "off";
        pendingEvents = [];
        if (client) {
          turnOff(client);
          activeUserId = null;
        }
        return;
      }

      if (!userId) {
        pendingEvents = [];
        if (client) {
          turnOff(client);
          activeUserId = null;
        }
        state = "pending";
        return;
      }

      if (config === undefined || !isAnalyticsEnabled(config)) {
        state = "pending";
        return;
      }

      const apiKey = config.api_key.trim();
      const apiHost = config.api_host.trim();

      if (!client) {
        loading ??= loadPostHog().catch((err) => {
          loading = null;
          throw err;
        });
        const loaded = await loading;
        if (gen !== generation) return;
        loaded.init(apiKey, {
          defaults: "2026-08-30",
          api_host: apiHost,
          ui_host: POSTHOG_UI_HOST,
          opt_out_capturing_by_default: true,
          persistence: "memory",
          person_profiles: "identified_only",
          capture_pageview: false,
          capture_pageleave: false,
          capture_exceptions: false,
          autocapture: false,
          capture_dead_clicks: false,
          capture_heatmaps: false,
          disable_session_recording: true,
          before_send: (event) =>
            event ? sanitizeBrowserEvent(event, currentRouteTemplate) : event,
        });
        client = loaded;
        activeApiKey = apiKey;
        activeApiHost = apiHost;
      } else if (activeApiKey !== apiKey) {
        state = "off";
        pendingEvents = [];
        turnOff(client);
        activeUserId = null;
        return;
      } else if (activeApiHost !== apiHost) {
        client.set_config?.({ api_host: apiHost });
        activeApiHost = apiHost;
      }

      const needsIdentify = activeUserId !== userId || client.get_distinct_id() !== userId;
      if (needsIdentify) {
        client.reset();
      }
      // Always opt in before identify() so posthog-js does not drop $identify or email.
      client.opt_in_capturing({ captureEventName: false });
      if (needsIdentify) {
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
      state = "active";

      if (pendingEvents.length > 0) {
        const queued = pendingEvents;
        pendingEvents = [];
        for (const item of queued) {
          if (item.userId != null && item.userId !== activeUserId) continue;
          client.capture(item.event, item.properties);
        }
      }
    },

    capturePageview(routeTemplate: string) {
      if (!client || activeUserId === null || state !== "active") return;
      currentRouteTemplate = routeTemplate;
      const pathname = routeTemplate.startsWith("/") ? routeTemplate : `/${routeTemplate || ""}`;
      const currentUrl =
        typeof window !== "undefined" ? new URL(pathname, window.location.origin).href : pathname;
      client.capture("$pageview", { $current_url: currentUrl, $pathname: pathname });
    },

    captureEvent(event: string, properties?: Record<string, unknown>, userId?: string | null) {
      if (state === "off") return;
      if (client && activeUserId !== null && state === "active") {
        if (userId != null && userId !== activeUserId) return;
        client.capture(event, properties);
        return;
      }
      if (pendingEvents.length < MAX_PENDING_EVENTS) {
        pendingEvents.push({
          event,
          ...(properties ? { properties } : {}),
          ...(userId !== undefined ? { userId } : {}),
        });
      }
    },

    setRouteTemplate(routeTemplate: string) {
      currentRouteTemplate = routeTemplate;
    },

    getSessionId(userId: string) {
      if (!client || state !== "active" || activeUserId !== userId) return null;
      const id = client.get_session_id();
      return id || null;
    },

    shutdown() {
      generation += 1;
      state = "pending";
      pendingEvents = [];
      if (client) {
        turnOff(client);
        activeUserId = null;
      }
    },
  };
}

const controller = createAnalyticsController();

export function captureAnalyticsEvent(
  event: string,
  properties?: Record<string, unknown>,
  userId?: string | null,
): void {
  if (isAnalyticsOptedOut()) return;
  controller.captureEvent(event, properties, userId);
}

export function shutdownAnalytics(): void {
  controller.shutdown();
}

export function getAnalyticsSessionId(userId: string): string | null {
  if (isAnalyticsOptedOut()) return null;
  return controller.getSessionId(userId);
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
  const routeId = useRouterState({
    select: (state) => state.matches.at(-1)?.routeId ?? state.location.pathname,
  });
  const trackableRoute = hydrated && !isPublic && !EXCLUDED_ROUTES.has(routeId);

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
  const config = configQuery.data;
  const [optedOut] = useAnalyticsOptOut();

  const lastCapturedRouteId = useRef<string | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    controller.setRouteTemplate(routeId);
    if (
      trackableRoute &&
      !optedOut &&
      (me.isPending || (userId !== null && configQuery.isPending))
    ) {
      return;
    }
    let cancelled = false;
    const shouldCapture =
      trackableRoute && isAnalyticsEnabled(config) && userId !== null && !optedOut;
    if (!shouldCapture) {
      lastCapturedRouteId.current = null;
    }

    const isTestUser =
      window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";

    void controller
      .sync({ config, userId, email, optedOut, isTestUser })
      .then(() => {
        if (cancelled || !shouldCapture) return;
        if (lastCapturedRouteId.current === routeId) return;
        lastCapturedRouteId.current = routeId;
        controller.capturePageview(routeId);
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
    routeId,
    me.isPending,
    configQuery.isPending,
  ]);
}
