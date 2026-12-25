import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { shutdownAnalytics } from "../analytics/posthog";
import { outcomeOf } from "../data/outcome";
import { useSpeis } from "../data/queries";
import { keys } from "../data/sync";
import { applyAppBadge } from "../pwa/badge";
import { signOff } from "../pwa/push";
import { givenUp, type Line } from "./changes";
import { useToasts } from "./toast";

/** A connection can also stay open and never answer. */
const GIVE_UP_MS = 10_000;

async function patiently<T>(wait: (gaveUp: AbortSignal) => Promise<T>): Promise<T> {
  const patience = new AbortController();
  const timer = setTimeout(() => patience.abort(), GIVE_UP_MS);
  try {
    return await wait(patience.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Why the person is still signed in, or null where they said so themselves. */
type Stay = { message: string; lines?: readonly Line[] } | null;

/**
 * Signs out, and answers whether it did. It happens once for the whole app, so `leaving` is true on
 * every screen until it ends. Every change is saved first, because that needs the session. If that
 * fails, or signing out does, the person stays signed in and reads why, and nothing tries to sign
 * out again later.
 */
export function useSignOut() {
  const { data, sync, close } = useSpeis();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const toasts = useToasts();
  const leaving = useSyncExternalStore(toasts.subscribe, toasts.signingOut, toasts.signingOut);
  const stay = (why: "offline" | "silent" | "refused" | "change", lines: readonly Line[] = []) => ({
    message: t(`household.stillSignedIn.${why}`),
    lines,
  });

  const endSession = async (): Promise<Stay | "signed out"> => {
    const { lines, failed, open } = await patiently((gaveUp) => toasts.settle(gaveUp, sync.flush));
    // From here on a change that starts is turned down: it would need the session.
    toasts.setSigningOut("ending");
    if (!navigator.onLine || lines.some(({ state }) => state.kind === "not_sent"))
      return stay("offline", lines);
    if (open) return stay("silent", lines);
    if (lines.length > 0 || failed) return stay("change", lines);
    const discard = await sync.hasUnsent();
    if (discard && !window.confirm(t("household.discardPending"))) return null;

    const session = await patiently(async (gaveUp) => {
      // It ends this phone's reminders. Nobody who stays may lose them, so it comes last.
      await Promise.race([givenUp(gaveUp), signOff(data).catch(() => undefined)]);
      return gaveUp.aborted ? null : outcomeOf(() => data.signOut(gaveUp));
    });
    switch (session?.kind) {
      case undefined:
        return stay("silent");
      case "not_sent":
        return stay("offline");
      case "refused":
        return stay("refused");
      case "unknown":
        // Only the server knows. If the session is over, its answer leads to the sign-in page.
        void queryClient.invalidateQueries({ queryKey: keys.me });
        return { message: t("household.signOutUnknown") };
      case "saved":
        await applyAppBadge(navigator, 0);
        shutdownAnalytics();
        // Food booked since that question waits here for this person's next sign-in.
        await close(!discard && (await sync.hasUnsent()) ? "retain" : "discard");
        return "signed out";
    }
  };

  const signOut = async () => {
    if (toasts.signingOut()) return false;
    toasts.setSigningOut("saving");
    try {
      const end = await endSession();
      if (end === "signed out") return true;
      if (end) toasts.stay(end);
      return false;
    } finally {
      toasts.setSigningOut(null);
    }
  };
  return { signOut, leaving: leaving !== null };
}
