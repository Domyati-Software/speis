import createClient from "openapi-fetch";
import { getAnalyticsSessionId } from "../analytics/posthog";
import type { paths } from "../api/schema";
import type { Language } from "../ui/model";
import type { Command, SpeisData } from "./speis";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string | null,
  ) {
    super(`API answered ${status}${detail ? `: ${detail}` : ""}`);
  }
}

function detailOf(error: unknown): string | null {
  if (error && typeof error === "object" && "detail" in error) return String(error.detail);
  return null;
}

/** The person may not have what they asked for, for example after they left the household. */
export const isRefusal = (status: number) => [401, 403, 404].includes(status);

async function ok<T>(call: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await call;
  if (!response.ok) throw new ApiError(response.status, detailOf(error));
  return data as T;
}

/** A change that a toast offers to undo is sent when the page goes at the latest. A page that
 * reloads drops its requests, but not one that has this. */
const OUTLIVES_PAGE = { keepalive: true };

/** Every file in one `file` field, in order. */
function upload(files: Blob[], name: string): FormData {
  const form = new FormData();
  for (const file of files) form.append("file", file, name);
  return form;
}

/** The Speis API on openapi-fetch. Answers come back in the API's own shapes. */
export function createApiData(
  baseUrl = "",
  session?: {
    userId: string;
    answered: () => void;
    expired: () => void;
    active: () => boolean;
  },
): SpeisData {
  const api = createClient<paths>({ baseUrl });
  if (session)
    api.use({
      onRequest({ request }) {
        if (!session.active()) throw new ApiError(401, null);
        request.headers.set("X-Speis-User", session.userId);
        const analyticsSessionId = getAnalyticsSessionId(session.userId);
        if (analyticsSessionId) {
          request.headers.set("X-POSTHOG-SESSION-ID", analyticsSessionId);
        }
      },
      onResponse({ response }) {
        if (!session.active()) throw new ApiError(401, null);
        if (response.ok || isRefusal(response.status)) session.answered();
        if (response.status === 401) session.expired();
      },
    });
  const household = (id: string) => ({ params: { path: { household_id: id } } });

  return {
    async me() {
      const { data, response } = await api.GET("/api/me");
      if (response.status === 401) return null;
      if (!data) throw new ApiError(response.status, null);
      return data;
    },
    async analyticsConfig() {
      const { data, error, response } = await api.GET("/api/analytics/config");
      if (response.status === 401) return null;
      if (!response.ok || !data) throw new ApiError(response.status, detailOf(error));
      return data;
    },
    household: (id) => ok(api.GET("/api/households/{household_id}", household(id))),
    stats: (id) => ok(api.GET("/api/households/{household_id}/stats", household(id))),
    stock: (id) => ok(api.GET("/api/households/{household_id}/stock", household(id))),
    waste: (id, month) =>
      ok(
        api.GET("/api/households/{household_id}/waste", {
          params: { path: { household_id: id }, query: { month } },
        }),
      ),
    impact: (id, range, month) =>
      ok(
        api.GET("/api/households/{household_id}/impact", {
          params: { path: { household_id: id }, query: { range, month } },
        }),
      ),
    foods: (id) => ok(api.GET("/api/households/{household_id}/foods", household(id))),
    barcodes: (id) => ok(api.GET("/api/households/{household_id}/barcodes", household(id))),
    receiptLinks: (id) =>
      ok(api.GET("/api/households/{household_id}/receipts/links", household(id))),
    recipes: (id) => ok(api.GET("/api/households/{household_id}/recipes", household(id))),
    events: (id, foodId) =>
      ok(
        api.GET("/api/households/{household_id}/events", {
          params: { path: { household_id: id }, query: { food_id: foodId, limit: 50 } },
        }),
      ),
    resolveBarcode: (id, code) =>
      ok(
        api.GET("/api/households/{household_id}/barcodes/{code}/resolve", {
          params: { path: { household_id: id, code } },
        }),
      ),
    readReceipt: (id, pdf) =>
      ok(
        api.POST("/api/households/{household_id}/receipts", {
          params: { path: { household_id: id }, query: { save: true } },
          body: { file: "receipt.pdf" },
          bodySerializer: () => upload([pdf], "receipt.pdf"),
        }),
      ),
    readReceiptPhoto: (id, images) =>
      ok(
        api.POST("/api/households/{household_id}/receipts/photo", {
          params: { path: { household_id: id }, query: { save: true } },
          body: { file: ["receipt.jpg"] },
          bodySerializer: () => upload(images, "receipt.jpg"),
        }),
      ),
    autoAdd: (id, enabled) =>
      ok(
        api.PATCH("/api/households/{household_id}/auto-add-ebons", {
          ...household(id),
          body: { auto_add_ebons: enabled },
        }),
      ),
    imports: (id) => ok(api.GET("/api/households/{household_id}/ebon-imports", household(id))),
    reviewImport: (id, batch) =>
      ok(
        api.GET("/api/households/{household_id}/ebon-imports/{import_id}/review", {
          params: { path: { household_id: id, import_id: batch } },
        }),
      ),
    correctImport: async (id, batch, commands) => {
      if (
        !commands.every(
          (command) =>
            command.type === "add" ||
            command.type === "link_receipt_text" ||
            command.type === "link_barcode" ||
            command.type === "create_food" ||
            command.type === "create_category",
        )
      )
        throw new Error("Unexpected receipt correction command");
      await ok(
        api.POST("/api/households/{household_id}/ebon-imports/{import_id}/correct", {
          params: { path: { household_id: id, import_id: batch } },
          body: { commands },
        }),
      );
    },
    changeImport: async (id, batch, action) => {
      await ok(
        api.POST(`/api/households/{household_id}/ebon-imports/{import_id}/${action}`, {
          params: { path: { household_id: id, import_id: batch } },
        }),
      );
    },
    async receiptAddress(id) {
      const { data, response } = await api.GET(
        "/api/households/{household_id}/receipt-address",
        household(id),
      );
      if (response.status === 404) return null;
      if (!data) throw new ApiError(response.status, null);
      return data.address;
    },
    newReceiptAddress: async (id) =>
      (
        await ok(
          api.POST("/api/households/{household_id}/receipt-address", {
            ...OUTLIVES_PAGE,
            ...household(id),
          }),
        )
      ).address,
    receiptShortcut: (id) =>
      ok(api.GET("/api/households/{household_id}/receipt-shortcut", household(id))),
    newReceiptShortcut: (id) =>
      ok(
        api.POST("/api/households/{household_id}/receipt-shortcut", {
          ...OUTLIVES_PAGE,
          ...household(id),
        }),
      ),
    forwardingRequests: (id) =>
      ok(api.GET("/api/households/{household_id}/forwarding-confirmations", household(id))),
    forwardingDone: async (id, requestId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/forwarding-confirmations/{confirmation_id}", {
          params: { path: { household_id: id, confirmation_id: requestId } },
        }),
      );
    },
    receiptMailboxes: (id) =>
      ok(api.GET("/api/households/{household_id}/receipt-mailboxes", household(id))),
    addReceiptMailbox: (id, address) =>
      ok(
        api.POST("/api/households/{household_id}/receipt-mailboxes", {
          ...household(id),
          body: { address },
        }),
      ),
    removeReceiptMailbox: (id, address) =>
      ok(
        api.DELETE("/api/households/{household_id}/receipt-mailboxes/{address}", {
          ...OUTLIVES_PAGE,
          params: { path: { household_id: id, address } },
        }),
      ),
    mcpTokens: (id) => ok(api.GET("/api/households/{household_id}/mcp-tokens", household(id))),
    createMcpToken: (id, name, householdIds) =>
      ok(
        api.POST("/api/households/{household_id}/mcp-tokens", {
          ...household(id),
          body: { name, household_ids: householdIds },
        }),
      ),
    setMcpTokenHouseholds: async (id, tokenId, householdIds) => {
      await ok(
        api.PUT("/api/households/{household_id}/mcp-tokens/{token_id}/households", {
          params: { path: { household_id: id, token_id: tokenId } },
          body: { household_ids: householdIds },
        }),
      );
    },
    removeMcpToken: async (id, tokenId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/mcp-tokens/{token_id}", {
          params: { path: { household_id: id, token_id: tokenId } },
        }),
      );
    },
    disconnectMcpToken: async (id, tokenId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/mcp-tokens/{token_id}/households", {
          params: { path: { household_id: id, token_id: tokenId } },
        }),
      );
    },
    previewOAuthClient: (clientId, redirectUri) =>
      ok(
        api.GET("/api/oauth/clients/{client_id}", {
          params: { path: { client_id: clientId }, query: { redirect_uri: redirectUri } },
        }),
      ),
    approveOAuth: (body) => ok(api.POST("/api/oauth/authorize", { body })),
    mailFailures: (id) =>
      ok(api.GET("/api/households/{household_id}/receipts/failures", household(id))),
    dismissFailure: async (id, failureId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/receipts/failures/{failure_id}", {
          params: { path: { household_id: id, failure_id: failureId } },
        }),
      );
    },
    waitingReceipts: (id) =>
      ok(api.GET("/api/households/{household_id}/receipts/waiting", household(id))),
    moveWaitingReceipt: (id, receiptId, destinationId, review) =>
      ok(
        api.POST("/api/households/{household_id}/receipts/waiting/{receipt_id}/move", {
          params: { path: { household_id: id, receipt_id: receiptId } },
          body: { destination_id: destinationId, ...review },
        }),
      ),
    openWaitingReceipt: (id, receiptId) =>
      ok(
        api.GET("/api/households/{household_id}/receipts/waiting/{receipt_id}", {
          params: { path: { household_id: id, receipt_id: receiptId } },
        }),
      ),
    receiptPhoto: (id, receiptId, photoId) =>
      ok(
        api.GET("/api/households/{household_id}/receipts/waiting/{receipt_id}/photos/{photo_id}", {
          params: { path: { household_id: id, receipt_id: receiptId, photo_id: photoId } },
          parseAs: "blob",
        }),
      ),
    throwAwayReceipt: async (id, receiptId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/receipts/waiting/{receipt_id}", {
          ...OUTLIVES_PAGE,
          params: { path: { household_id: id, receipt_id: receiptId } },
        }),
      );
    },
    reviewCapture: async (id, captureId, lines) => {
      await ok(
        api.PUT("/api/households/{household_id}/receipts/captures/{capture_id}/review", {
          params: { path: { household_id: id, capture_id: captureId } },
          body: { lines },
        }),
      );
    },
    send: (id, commands: Command[], signal) =>
      ok(
        api.POST("/api/households/{household_id}/commands", {
          ...household(id),
          body: commands,
          signal,
        }),
      ),
    startTrip: async (id) => {
      await ok(api.PUT("/api/households/{household_id}/shopping/trip", household(id)));
    },
    endTrip: async (id) => {
      await ok(api.DELETE("/api/households/{household_id}/shopping/trip", household(id)));
    },
    updateMembership: (id, changes) =>
      ok(
        api.PATCH("/api/households/{household_id}/membership", {
          ...household(id),
          body: changes,
        }),
      ),
    firstCheck: (id) => ok(api.GET("/api/households/{household_id}/first-check", household(id))),
    bookFirstCheck: (id, booking) =>
      ok(
        api.PUT("/api/households/{household_id}/first-check", { ...household(id), body: booking }),
      ),
    cancelFirstCheck: (id) =>
      ok(api.DELETE("/api/households/{household_id}/first-check", household(id))),
    bookCheckReminder: (id, when) =>
      ok(
        api.POST("/api/households/{household_id}/check-reminder", {
          ...household(id),
          body: when,
        }),
      ),
    cancelCheckReminder: (id) =>
      ok(api.DELETE("/api/households/{household_id}/check-reminder", household(id))),
    landFirstCheck: async (id, nudgeId) =>
      (
        await ok(
          api.POST("/api/households/{household_id}/first-check/landed", {
            ...household(id),
            body: { nudge_id: nudgeId },
          }),
        )
      ).lot,
    createInvite: (id) => ok(api.POST("/api/households/{household_id}/invites", household(id))),
    previewInvite: (code) => ok(api.GET("/api/invites/{code}", { params: { path: { code } } })),
    acceptInvite: (code) =>
      ok(api.POST("/api/invites/{code}/accept", { params: { path: { code } } })),
    setLanguage: async (language: Language) => {
      await ok(api.PUT("/api/me", { body: { locale: language } }));
    },
    setMainHousehold: (id) => ok(api.PUT("/api/me", { body: { main_household_id: id } })),
    updateMe: (changes) => ok(api.PUT("/api/me", { body: changes })),
    createHousehold: (name, icon) =>
      ok(api.POST("/api/households", { body: icon ? { name, icon } : { name } })),
    renameHousehold: (id, name) =>
      ok(api.PATCH("/api/households/{household_id}", { ...household(id), body: { name } })),
    setMemberRole: (id, userId, role) =>
      ok(
        api.PATCH("/api/households/{household_id}/members/{user_id}", {
          params: { path: { household_id: id, user_id: userId } },
          body: { role },
        }),
      ),
    removeMember: async (id, userId) => {
      await ok(
        api.DELETE("/api/households/{household_id}/members/{user_id}", {
          ...OUTLIVES_PAGE,
          params: { path: { household_id: id, user_id: userId } },
        }),
      );
    },
    addLocation: (id, name, kind) =>
      ok(
        api.POST("/api/households/{household_id}/locations", {
          ...household(id),
          body: { name, kind },
        }),
      ),
    renameLocation: (id, locationId, name) =>
      ok(
        api.PATCH("/api/households/{household_id}/locations/{location_id}", {
          params: { path: { household_id: id, location_id: locationId } },
          body: { name },
        }),
      ),
    orderLocations: (id, locationIds) =>
      ok(
        api.PUT("/api/households/{household_id}/locations/order", {
          ...household(id),
          body: { location_ids: locationIds },
        }),
      ),
    deleteLocation: (id, locationId) =>
      ok(
        api.DELETE("/api/households/{household_id}/locations/{location_id}", {
          ...OUTLIVES_PAGE,
          params: { path: { household_id: id, location_id: locationId } },
        }),
      ),
    async pushKey() {
      const { data, response } = await api.GET("/api/push/key");
      if (response.status === 404) return null;
      if (!data) throw new ApiError(response.status, null);
      return data.key;
    },
    signUpForPush: async (subscription) => {
      await ok(api.PUT("/api/me/push-subscriptions", { body: subscription }));
    },
    signOffPush: async (endpoint) => {
      await ok(api.DELETE("/api/me/push-subscriptions", { body: { endpoint } }));
    },
    signOut: async (gaveUp) => {
      await ok(api.POST("/api/auth/logout", { signal: gaveUp }));
    },
    deleteAccount: async () => {
      await ok(api.DELETE("/api/me"));
    },
  };
}
