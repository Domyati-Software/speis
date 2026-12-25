import { createContext, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

export type Progress = { step: number; of: number };

export const STEP_SETTLE_MS = 220;
export const WelcomeSettlingContext = createContext(false);

export function Page({
  children,
  footer,
  headerAction,
  progress,
  onBack,
}: {
  children: ReactNode;
  footer?: ReactNode;
  headerAction?: ReactNode;
  progress: Progress;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const settling = useContext(WelcomeSettlingContext);

  return (
    <main className="mx-auto flex min-h-dvh max-w-(--frame-task) flex-col gap-4 bg-canvas px-5 pt-[max(24px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))] [@media(max-height:700px)]:gap-2 text-ink">
      {(onBack || headerAction) && (
        <div className="-mt-2 flex items-center justify-end gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t("common.back")}
              className="pressable nav-button mr-auto"
            >
              <Icon name="back" size={20} />
            </button>
          )}
          {headerAction}
        </div>
      )}
      <div className="welcome-step flex flex-1 flex-col gap-4">{children}</div>
      <div className="mt-auto flex flex-col gap-2.5 pt-2">
        <div className="flex flex-col gap-2.5" inert={settling || undefined}>
          {footer}
        </div>
        {progress.of > 1 && (
          <div
            role="img"
            aria-label={t("flows.welcome.progress", { step: progress.step, of: progress.of })}
            className="mx-auto flex w-full max-w-48 justify-center gap-1.5 pt-2"
          >
            {Array.from({ length: progress.of }, (_, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the dots are positions
                key={i}
                className={`h-1.5 flex-1 rounded-full ${i < progress.step ? "bg-brand" : "bg-line"}`}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

export function Heading({ title, body, icon }: { title: string; body?: string; icon?: ReactNode }) {
  const paragraphs = body?.split("\n") ?? [];
  return (
    <div>
      <div className="flex items-center gap-3.5">
        {icon}
        <h1 className="page-title flex-1 whitespace-pre-line [@media(max-height:700px)]:text-2xl sm:text-display-lg">
          {title}
        </h1>
      </div>
      {paragraphs.map((line, i) => (
        <p
          // biome-ignore lint/suspicious/noArrayIndexKey: static translated paragraphs
          key={i}
          className={`${i === 0 ? "mt-2.5" : "mt-2"} mb-0 text-control leading-snug text-ink-2`}
        >
          {line}
        </p>
      ))}
    </div>
  );
}

export function Quiet({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="pressable action-text self-center">
      {children}
    </button>
  );
}
