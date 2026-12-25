import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shutdownAnalytics } from "../analytics/posthog";
import { useSpeis } from "../data/queries";
import { applyAppBadge } from "../pwa/badge";
import { signOff } from "../pwa/push";
import { useEndToast, useToast } from "./toast";

/** A connection can also stay open and never answer. */
const GIVE_UP_MS = 10_000;

/**
 * Signs out, and answers whether it did. What a toast still offers to undo is saved first, because
 * that needs the session. If that fails, or signing out does, the person stays signed in and reads
 * why, and nothing tries again later.
 */
export function useSignOut() {
  const { data, sync, close } = useSpeis();
  const { t } = useTranslation();
  const toast = useToast();
  const endToast = useEndToast();
  const underway = useRef(false);
  const [leaving, setLeaving] = useState(false);

  const endSession = async (gaveUp: AbortSignal) => {
    if (!(await endToast())) return "unsaved";
    // Without this, signing off would turn off this phone's reminders and then fail to sign out.
    if (!navigator.onLine) return "offline";
    gaveUp.throwIfAborted();
    await signOff(data).catch(() => undefined);
    gaveUp.throwIfAborted();
    await data.signOut(gaveUp);
    return "out";
  };

  const signOut = async () => {
    if (underway.current) return false;
    underway.current = true;
    const stay = () => {
      underway.current = false;
      setLeaving(false);
      return false;
    };
    if ((await sync.hasUnsent()) && !window.confirm(t("household.discardPending"))) return stay();
    setLeaving(true);
    const waiting = new AbortController();
    const timer = setTimeout(() => waiting.abort(), GIVE_UP_MS);
    const silence = new Promise<"offline">((resolve) => {
      waiting.signal.addEventListener("abort", () => resolve("offline"));
    });
    const end = await Promise.race([
      silence,
      endSession(waiting.signal).catch(() => "failed" as const),
    ]);
    clearTimeout(timer);
    if (end !== "out") {
      const offline = end === "offline" || !navigator.onLine;
      const why = t(offline ? "household.signOutOffline" : "household.signOutFailed");
      const unsaved = end === "unsaved" ? ` ${t("household.changeNotSaved")}` : "";
      toast({ tone: "error", message: why + unsaved });
      return stay();
    }
    await applyAppBadge(navigator, 0);
    shutdownAnalytics();
    await close();
    return true;
  };
  return { signOut, leaving };
}
