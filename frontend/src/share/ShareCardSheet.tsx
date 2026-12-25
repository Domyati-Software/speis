import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { SheetToast, useToast } from "../ui/toast";
import { CARD_HEIGHT, CARD_WIDTH, cardText, messageWith, type ShareCard } from "./cards";
import { canShareFile, copyFile, saveFile, shareFile } from "./deliver";

type Picture =
  | { state: "drawing" }
  | { state: "failed" }
  | { state: "ready"; file: File; src: string };

/**
 * Shows a card as it will be sent, with the ways to send it. The picture is drawn when the sheet
 * opens, not on the tap that shares it: Safari lets a page share only right after a tap.
 */
export function ShareCardSheet({
  card,
  title,
  subtitle,
  onClose,
}: {
  /** Keep the same object while the sheet is open: a new one is drawn again. */
  card: ShareCard;
  title: string;
  subtitle?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const [picture, setPicture] = useState<Picture>({ state: "drawing" });

  useEffect(() => {
    let src: string | undefined;
    let closed = false;
    setPicture({ state: "drawing" });
    import("./drawCard")
      .then(({ drawCard }) => drawCard(card, { t, language }))
      .then(
        (file) => {
          if (closed) return;
          src = URL.createObjectURL(file);
          setPicture({ state: "ready", file, src });
        },
        () => {
          if (!closed) setPicture({ state: "failed" });
        },
      );
    return () => {
      closed = true;
      if (src) URL.revokeObjectURL(src);
    };
  }, [card, t, language]);

  const words = { t, language };
  const file = picture.state === "ready" ? picture.file : null;
  const shares = file !== null && canShareFile(file);
  const share = async () => {
    if (file && (await shareFile(file, messageWith(card, words))) === "failed")
      toast({ message: t("shareCard.shareFailed"), tone: "error" });
  };
  const copy = async () => {
    if (!file) return;
    const copied = await copyFile(file, cardText(card, words));
    if (copied === "failed") toast({ message: t("household.copyFailed"), tone: "error" });
    else
      toast({ message: t(copied === "image" ? "shareCard.imageCopied" : "shareCard.textCopied") });
  };
  const save = () => file && saveFile(file);

  return (
    <Sheet
      title={title}
      subtitle={subtitle}
      surface="card"
      onClose={onClose}
      above={<SheetToast />}
    >
      {picture.state === "failed" ? (
        <p role="alert" className="m-0 py-8 text-center text-base font-semibold text-ink-2">
          {t("shareCard.failed")}
        </p>
      ) : (
        <>
          <div
            aria-busy={picture.state === "drawing"}
            className="mx-auto shrink-0 overflow-hidden rounded-2xl"
            style={{
              aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}`,
              // As tall as leaves room for the heading and the buttons on a short phone.
              width: `min(100%, 54dvh * ${CARD_WIDTH / CARD_HEIGHT})`,
            }}
          >
            {picture.state === "ready" ? (
              <img
                src={picture.src}
                alt={cardText(card, words)}
                width={CARD_WIDTH}
                height={CARD_HEIGHT}
                className="block size-full"
              />
            ) : (
              <span className="block size-full animate-skeleton bg-chip" />
            )}
          </div>
          {shares ? (
            <PrimaryButton icon="share" onClick={() => void share()}>
              {t("shareCard.share")}
            </PrimaryButton>
          ) : (
            <PrimaryButton icon="down" disabled={!file} onClick={save}>
              {t("shareCard.save")}
            </PrimaryButton>
          )}
          <div className="flex flex-wrap justify-center gap-x-2">
            {shares && (
              <button type="button" onClick={save} className="pressable action-text">
                <Icon name="down" size={18} />
                {t("shareCard.save")}
              </button>
            )}
            <button
              type="button"
              disabled={!file}
              onClick={() => void copy()}
              className="pressable action-text"
            >
              <Icon name="copy" size={18} />
              {t("shareCard.copy")}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
