import { useCanGoBack, useRouter } from "@tanstack/react-router";
import { type ReactNode, type RefObject, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { AppHeader } from "./AppHeader";
import { Icon } from "./Icon";
import { listMotion } from "./motion";

/** How wide a page is from a tablet up. `wide` fills the frame the header has, for a page of
 * several columns. `narrow` is the width one column reads at. */
type Width = "wide" | "narrow";

/** A page under the tabs. Its blocks arrive one after the other, and when a block or a row with
 * `data-motion` comes or goes later, the others glide to their new place. */
export function TabPage({
  width,
  className = "",
  ref,
  children,
}: {
  width: Width;
  className?: string;
  ref?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  // One function for the life of the page, so the motion keeps what it measured between renders.
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      if (ref) ref.current = node;
      const stop = listMotion(node);
      return () => {
        if (ref) ref.current = null;
        stop?.();
      };
    },
    [ref],
  );
  return (
    <div ref={attach} className={`tab-page ${className}`} data-width={width}>
      {children}
    </div>
  );
}

/** A page behind the tabs, about one food or one recipe. On a phone it stands alone with its Back
 * button; on a wide screen it keeps the header. A `wide` page lays its children out in two
 * columns from 1024 px, a `narrow` one stays one column. */
export function DetailPage({
  householdId,
  width,
  back,
  actions,
  className = "",
  children,
}: {
  householdId: string;
  width: Width;
  back: ReactNode;
  /** Beside the Back button, at the other end of its row. */
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <>
      <AppHeader householdId={householdId} wideOnly />
      <main className={`detail-page ${className}`} data-width={width}>
        <div className="flex items-center justify-between gap-2">
          {back}
          {actions}
        </div>
        <div ref={listMotion} className="page-enter detail-blocks">
          {children}
        </div>
      </main>
    </>
  );
}

/** The round Back button. It goes back where the person came from, and to `to` where they came
 * from nowhere, on a link opened in a new tab. */
export function Back({
  householdId,
  to,
  label,
}: {
  householdId: string;
  to:
    | "/h/$householdId"
    | "/h/$householdId/inventory"
    | "/h/$householdId/recipes"
    | "/h/$householdId/settings"
    | "/h/$householdId/intelligence";
  label?: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  return (
    <button
      type="button"
      aria-label={label ?? t("common.back")}
      onClick={() =>
        canGoBack ? router.history.back() : void router.navigate({ to, params: { householdId } })
      }
      className="pressable nav-button"
    >
      <Icon name="back" size={20} />
    </button>
  );
}
