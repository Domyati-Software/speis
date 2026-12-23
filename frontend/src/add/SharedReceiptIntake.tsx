import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMe, useReadReceipt } from "../data/queries";
import {
  clearShare,
  loadShare,
  retainShare,
  saveShare,
  sharedBatch,
  sharedReviewDestination,
} from "../pwa/sharedReceipt";
import type { Receipt } from "../ui/model";
import { useToast } from "../ui/toast";
import { shrinkPhotos } from "./photo";
import { truncateFilename } from "./receiptFiles";
import { receiptError } from "./useReceiptImport";

declare module "@tanstack/react-router" {
  interface HistoryState {
    confirmedShare?: { shareId: string; householdId: string };
  }
}

type Problem = "invalid" | "unavailable" | "offline" | "unreadable";
const button =
  "pressable min-h-12 w-full rounded-2xl bg-brand-soft px-4 font-extrabold text-brand-ink";

export function SharedReceiptIntake({
  id,
  householdId,
  show,
}: {
  id: string;
  householdId: string;
  show: (review: Receipt) => void;
}) {
  const { t } = useTranslation();
  const homes = useMe().data?.households;
  const read = useReadReceipt(householdId);
  const heading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [name, setName] = useState("");
  const toast = useToast();
  const navigate = useNavigate({ from: "/h/$householdId/add" });
  const confirmation = useLocation({ select: (l) => l.state.confirmedShare });
  // Router state may change before the new household loader finishes.
  const confirmed = confirmation?.shareId === id && confirmation.householdId === householdId;
  const choose = (home: string) =>
    navigate({
      params: { householdId: home },
      search: { shared: true, shareId: id },
      state: { confirmedShare: { shareId: id, householdId: home } },
      replace: true,
    });
  const replace = async (files: File[]) => {
    try {
      const shareId = await saveShare(files);
      await navigate({ search: { shared: true, shareId }, replace: true });
      await clearShare(id).catch(() => undefined);
    } catch {
      setProblem("unavailable");
    }
  };
  const [queued, setQueued] = useState(false);
  const home = homes?.find((h) => h.id === householdId);
  const ready = !!home && (homes?.length === 1 || confirmed);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  // Replace the share URL before review pushes its Back guard. Closing review then
  // returns to the waiting list instead of reopening the consumed share.
  const close = async () => {
    await navigate({ search: {}, replace: true });
    await clearShare(id).catch(() => undefined);
  };
  const finish = useEffectEvent(async (result: Receipt) => {
    await close();
    if (sharedReviewDestination(result, queued) === "waiting") {
      toast({ message: t("add.waiting.saved") });
    } else show(result);
  });
  useEffect(() => {
    if (problem) return;
    let active = true;
    async function run() {
      if (id === "invalid") return setProblem("invalid");
      const files = id ? await loadShare(id).catch(() => undefined) : undefined;
      if (!active) return;
      if (!files) return setProblem("unavailable");
      const source = sharedBatch(files);
      if (!source) return setProblem("invalid");
      setName(files[0]?.name ?? "");
      if (!ready) return;
      try {
        if (!navigator.onLine) throw new Error();
        const upload =
          source.kind === "gallery"
            ? { kind: "photo" as const, files: await shrinkPhotos(source.files) }
            : source;
        if (!active) return;
        const result = await read(upload);
        if (!active) return;
        if (result.items.length) {
          await finish(result);
          return;
        }
        setProblem("unreadable");
      } catch (error) {
        if (!active) return;
        const reason = receiptError(error, source.kind === "pdf" ? "pdf" : "photo");
        setProblem(
          reason === "offline"
            ? "offline"
            : reason === "receipt_too_large"
              ? "invalid"
              : "unreadable",
        );
      }
      await retainShare(id, files).catch(() => undefined);
    }
    void run();
    return () => {
      active = false;
    };
  }, [id, ready, read, problem]);
  return (
    <main className="unpack-page bg-canvas text-ink">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col gap-3 overflow-y-auto px-5 pt-[max(24px,env(safe-area-inset-top))] text-center">
        <h1 ref={heading} tabIndex={-1} className="text-2xl font-extrabold">
          {t("add.receipt.shared.title")}
        </h1>
        {!ready && !problem ? (
          <>
            <p>{t("add.receipt.shared.chooseHome")}</p>
            {homes?.map((h) => (
              <button type="button" className={button} key={h.id} onClick={() => choose(h.id)}>
                {h.name}
              </button>
            ))}
          </>
        ) : (
          <p className="font-bold">{home?.name}</p>
        )}
        {name && (
          <p title={name} className="truncate text-sm text-ink-2">
            {truncateFilename(name)}
          </p>
        )}
        {problem ? (
          <>
            <p role="alert" className="font-bold text-danger-ink">
              {t(`add.receipt.shared.${problem}`)}
            </p>
            {problem === "unreadable" && (
              <button type="button" className={button} onClick={close}>
                {t("add.receipt.shared.manual")}
              </button>
            )}
            {(problem === "offline" || problem === "unreadable") && (
              <button
                type="button"
                className={button}
                onClick={() => {
                  setProblem(null);
                }}
              >
                {t("add.receipt.shared.retry")}
              </button>
            )}
            {problem !== "offline" && (
              <>
                <input
                  ref={picker}
                  type="file"
                  hidden
                  multiple
                  accept="application/pdf,.pdf,image/*"
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    event.currentTarget.value = "";
                    if (!files.length) return;
                    if (!sharedBatch(files)) setProblem("invalid");
                    else replace(files);
                  }}
                />
                <button type="button" className={button} onClick={() => picker.current?.click()}>
                  {t("add.receipt.shared.chooseFile")}
                </button>
              </>
            )}
          </>
        ) : (
          ready && (
            <p role="status" className="font-bold">
              {queued ? t("add.receipt.shared.saving") : t("add.receipt.reading")}
            </p>
          )
        )}
        <div className="sticky bottom-0 mt-auto bg-canvas pb-[max(16px,env(safe-area-inset-bottom))]">
          {ready && !problem && (
            <button
              type="button"
              className={button}
              disabled={queued}
              onClick={() => {
                setQueued(true);
              }}
            >
              {queued ? t("add.receipt.shared.queued") : t("add.receipt.later")}
            </button>
          )}
          {!queued || problem ? (
            <button type="button" className="pressable min-h-12 w-full font-bold" onClick={close}>
              {t("add.receipt.close")}
            </button>
          ) : null}
        </div>
      </div>
    </main>
  );
}
