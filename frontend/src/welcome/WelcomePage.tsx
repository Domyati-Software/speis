import { createContext, type ReactNode, useContext } from "react";
import { useTranslation } from "react-i18next";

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
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-canvas px-5 pt-[max(36px,env(safe-area-inset-top))] pb-[max(34px,env(safe-area-inset-bottom))] text-ink">
      {(onBack || headerAction) && (
        <div className="-mt-2 flex items-center justify-end gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="pressable mr-auto min-h-11 rounded-full bg-track px-4 text-sm font-extrabold text-brand-ink"
            >
              {t("common.back")}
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
            className="flex justify-center gap-1.5 pt-1"
          >
            {Array.from({ length: progress.of }, (_, i) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: the dots are positions
                key={i}
                className={`h-2 rounded-full ${i + 1 === progress.step ? "w-[22px] rounded-[4px] bg-brand" : "w-2 bg-line"}`}
              />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

export function Heading({ title, body, icon }: { title: string; body: string; icon?: ReactNode }) {
  const paragraphs = body.split("\n");
  return (
    <div>
      <div className="flex items-center gap-3.5">
        {icon}
        <h1 className="m-0 min-w-0 flex-1 whitespace-pre-line text-balance text-[26px] font-extrabold leading-[1.15]">
          {title}
        </h1>
      </div>
      {paragraphs.map((line, i) => (
        <p
          // biome-ignore lint/suspicious/noArrayIndexKey: static translated paragraphs
          key={i}
          className={`${i === 0 ? "mt-2.5" : "mt-2"} mb-0 text-[15px] leading-snug text-ink-2`}
        >
          {line}
        </p>
      ))}
    </div>
  );
}

export function Quiet({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-11 items-center self-center px-2 text-sm font-extrabold text-brand-ink"
    >
      {children}
    </button>
  );
}
