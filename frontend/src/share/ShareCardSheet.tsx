import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { RescuedFoodList } from "../ui/RescuedMosaic";
import { Sheet } from "../ui/Sheet";
import { SheetToast, useToast } from "../ui/toast";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type CardWords,
  cardText,
  messageWith,
  type ShareCard,
} from "./cards";
import { canSharePictures, copyFile, saveFile, shareFile } from "./deliver";

type Picture =
  | { state: "drawing" }
  | { state: "failed" }
  | { state: "ready"; file: File; src: string };

/** Draws the card, again when the card or the language changes. */
function usePicture(card: ShareCard, { t, language }: CardWords): Picture {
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
  return picture;
}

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
  const words = { t, language };
  const picture = usePicture(card, words);
  const file = picture.state === "ready" ? picture.file : null;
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
      focus="close"
      onClose={onClose}
      above={<SheetToast />}
    >
      {picture.state === "failed" ? (
        <p role="alert" className="m-0 py-8 text-center text-base font-semibold text-ink-2">
          {t("shareCard.failed")}
        </p>
      ) : (
        <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-1">
          <div
            aria-busy={picture.state === "drawing"}
            className="relative mx-auto shrink-0 overflow-hidden rounded-2xl"
            style={{
              aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}`,
              // What the heading and the buttons leave of the sheet. A code much smaller than this is
              // hard to scan, so on the shortest phones the sheet scrolls instead.
              width: `min(100%, max(200px, (92dvh - 310px) * ${CARD_WIDTH / CARD_HEIGHT}))`,
            }}
          >
            {picture.state === "ready" ? (
              <>
                <img
                  src={picture.src}
                  alt={cardText(card, words)}
                  width={CARD_WIDTH}
                  height={CARD_HEIGHT}
                  className="block size-full"
                />
                {card.kind === "monthly" && <RescuedFoodList foods={card.rescued.foods} />}
              </>
            ) : (
              <span className="block size-full animate-skeleton bg-chip" />
            )}
          </div>
          {canSharePictures() ? (
            <div className="menu-list shrink-0">
              {(
                [
                  ["share", "shareCard.share", () => void share()],
                  ["down", "shareCard.save", save],
                  ["copy", "shareCard.copy", () => void copy()],
                ] as const
              ).map(([icon, label, act]) => (
                <button
                  type="button"
                  key={icon}
                  disabled={!file}
                  onClick={act}
                  className="pressable menu-row disabled:text-ink-2"
                >
                  <Icon name={icon} size={20} />
                  {t(label)}
                </button>
              ))}
            </div>
          ) : (
            <>
              <PrimaryButton icon="down" disabled={!file} onClick={save}>
                {t("shareCard.save")}
              </PrimaryButton>
              <button
                type="button"
                disabled={!file}
                onClick={() => void copy()}
                className="pressable action-text self-center"
              >
                <Icon name="copy" size={18} />
                {t("shareCard.copy")}
              </button>
            </>
          )}
        </div>
      )}
    </Sheet>
  );
}
