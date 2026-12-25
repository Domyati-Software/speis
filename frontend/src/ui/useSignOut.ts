import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shutdownAnalytics } from "../analytics/posthog";
import { outcomeOf } from "../data/outcome";
import { useSpeis } from "../data/queries";
import { keys } from "../data/sync";
import { applyAppBadge } from "../pwa/badge";
import { signOff } from "../pwa/push";
import { endedWords } from "./changeWords";
import { useLanguage } from "./parts";
import { useEndToast, useToast } from "./toast";

/** A connection can also stay open and never answer. */
const GIVE_UP_MS = 10_000;

/**
 * Signs out, and answers whether it did. What a toast still offers to undo is saved first, because
 * that needs the session. If that fails, or signing out does, the person stays signed in and reads
 * why, and nothing tries to sign out again later.
 */
export function useSignOut() {
  const { data, sync, close } = useSpeis();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const endToast = useEndToast();
  const underway = useRef(false);
  const [leaving, setLeaving] = useState(false);

  /** Answers why the person is still signed in, or null once they are not. */
  const endSession = async (gaveUp: AbortSignal): Promise<string | null> => {
    const stay = (why: "offline" | "silent" | "refused" | "change") =>
      t(`household.stillSignedIn.${why}`);
    const ended = await endToast(gaveUp);
    const offline = !navigator.onLine || ended.some(({ outcome }) => outcome.kind === "not_sent");
    if (ended.length > 0) {
      const why = stay(offline ? "offline" : gaveUp.aborted ? "silent" : "change");
      return `${why} ${endedWords(ended, t, language)}`;
    }
    // Signing off ends this phone's reminders. Nobody who stays may lose them.
    if (offline) return stay("offline");
    const silence = new Promise<void>((resolve) => {
      gaveUp.addEventListener("abort", () => resolve());
    });
    await Promise.race([silence, signOff(data).catch(() => undefined)]);
    if (gaveUp.aborted) return stay("silent");
    const session = await outcomeOf(() => data.signOut(gaveUp));
    switch (session.kind) {
      case "saved":
        return null;
      case "not_sent":
        return stay("offline");
      case "refused":
        return stay("refused");
      case "unknown":
        // Only the server knows. If the session is over, its answer leads to the sign-in page.
        void queryClient.invalidateQueries({ queryKey: keys.me });
        return t("household.signOutUnknown");
    }
  };

  const signOut = async () => {
    if (underway.current) return false;
    underway.current = true;
    if ((await sync.hasUnsent()) && !window.confirm(t("household.discardPending"))) {
      underway.current = false;
      return false;
    }
    setLeaving(true);
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), GIVE_UP_MS);
    const message = await endSession(waiting.signal);
    clearTimeout(timer);
    if (message !== null) {
      toast({ tone: "error", message });
      underway.current = false;
      setLeaving(false);
      return false;
    }
    await applyAppBadge(navigator, 0);
    shutdownAnalytics();
    await close();
    return true;
  };
  return { signOut, leaving };
}
