import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

export type Progress = { step: number; of: number };

export function Page({
  children,
  footer,
  progress,
  onBack,
}: {
  children: ReactNode;
  footer?: ReactNode;
  progress: Progress;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-4 bg-canvas px-5 pt-[max(36px,env(safe-area-inset-top))] pb-[max(34px,env(safe-area-inset-bottom))] text-ink">
      {onBack && (
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={onBack}
          className="pressable -mt-2 flex size-11 shrink-0 items-center justify-center self-start rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
      )}
      {children}
      <div className="mt-auto flex flex-col gap-2.5 pt-2">
        {footer}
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

export function Tip({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 flex items-start gap-2.5 rounded-[14px] bg-track px-3 py-2.5 text-[13px] font-semibold text-ink-3">
      <Icon name="question" size={18} className="shrink-0" />
      <span>{children}</span>
    </p>
  );
}
