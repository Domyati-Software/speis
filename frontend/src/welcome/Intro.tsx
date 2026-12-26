import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { STORES, StoreLogo } from "../add/ReceiptStores";
import { LanguagePicker } from "../household/parts";
import { Icon, StrokeSvg } from "../ui/Icon";
import type { Me } from "../ui/model";
import { FoodIcon, PrimaryButton, useLanguage } from "../ui/parts";
import { ThemeContext } from "../ui/theme";
import { givenName } from "./householdName";
import "./Intro.css";
import { ReceiptEdge } from "./ReceiptEdge";
import { Heading, Page, type Progress } from "./WelcomePage";

const previewItems = [
  { icon: "milk", names: { en: "Fresh milk", de: "Milch" }, price: 1.49 },
  { icon: "tomato", names: { en: "Tomatoes", de: "Tomaten" }, price: 2.29 },
  { icon: "yogurt", names: { en: "Yogurt", de: "Joghurt" }, price: 1.19 },
] as const;

const ITEM_COUNT = 42;

function ScanPreview() {
  const { t } = useTranslation();
  const language = useLanguage();
  const price = new Intl.NumberFormat(language, { minimumFractionDigits: 2 });
  return (
    <div
      role="img"
      aria-label={t("flows.welcome.scanPreview", { count: ITEM_COUNT })}
      className="intro-scan grid grid-cols-[1fr_auto_1fr] items-center gap-1 overflow-hidden rounded-3xl bg-brand-soft px-3 py-4 [@media(max-height:700px)]:py-2.5"
    >
      <div aria-hidden="true" className="relative mx-auto w-full max-w-36">
        <div className="-rotate-3 drop-shadow-[0_4px_5px_rgba(27,56,39,.14)]">
          <ReceiptEdge />
          <div className="bg-receipt px-2 py-2 font-mono text-[clamp(9px,2.7vw,11px)] text-receipt-ink">
            <div className="text-center font-bold uppercase tracking-widest">
              {t("flows.welcome.receipt")}
            </div>
            <div className="my-2 space-y-1 border-y border-dashed border-receipt-line py-2">
              {previewItems.map(({ icon, names, price: amount }) => (
                <div key={icon} className="flex justify-between uppercase">
                  <span>{names[language]}</span>
                  <span>{price.format(amount)}</span>
                </div>
              ))}
              <div className="tracking-widest">···</div>
            </div>
            <div className="text-center font-bold">
              {t("flows.welcome.receiptCount", { count: ITEM_COUNT })}
            </div>
            <div className="mx-auto mt-2 h-4 w-4/5 [@media(max-height:700px)]:hidden bg-[repeating-linear-gradient(90deg,#26342a_0_2px,transparent_2px_4px,#26342a_4px_5px,transparent_5px_7px,#26342a_7px_10px,transparent_10px_11px)]" />
          </div>
          <ReceiptEdge flip />
        </div>
        <span className="intro-beam receipt-beam absolute -inset-x-1 inset-y-1" />
      </div>
      <StrokeSvg size={30} className="text-brand-ink">
        <path d="M2 12h19m-7-7 7 7-7 7" />
      </StrokeSvg>
      <div aria-hidden="true" className="flex flex-col items-center gap-2 text-brand-ink">
        <div className="relative aspect-square w-full max-w-36 [@media(max-height:700px)]:max-w-28">
          {previewItems.map(({ icon }, index) => (
            <span
              key={icon}
              className={`intro-food intro-${icon}`}
              style={{ animationDelay: `${index * 430}ms` }}
            >
              <FoodIcon name={icon} />
            </span>
          ))}
        </div>
        <div className="intro-total flex items-center gap-1.5 font-extrabold max-[15rem]:flex-wrap max-[15rem]:text-sm">
          <span className="grid size-5 place-items-center rounded-full bg-brand text-white">
            <Icon name="check" size={15} strokeWidth={3} />
          </span>
          {t("flows.welcome.receiptCount", { count: ITEM_COUNT })}
        </div>
      </div>
    </div>
  );
}

function StoreStrip() {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(true);
  return (
    <div className="intro-stores relative flex items-center gap-1">
      <div className="min-w-0 flex-1 overflow-clip [mask-image:linear-gradient(to_right,transparent,black_5%,black_95%,transparent)]">
        <div
          className="flex w-max will-change-transform animate-[store-scroll_32s_linear_infinite]"
          style={{ animationPlayState: playing ? "running" : "paused" }}
        >
          {[false, true].map((copy) => (
            <ul
              key={copy ? "copy" : "original"}
              aria-hidden={copy}
              aria-label={t("add.receipt.stores")}
              className="m-0 flex list-none gap-2 p-0 pr-2"
            >
              {STORES.map((store) => (
                <li
                  key={store.key}
                  className="flex h-11 w-24 shrink-0 items-center justify-center rounded-xl bg-white px-3 [&>img]:h-6 [&>img]:max-w-24 [&>img]:object-contain"
                >
                  <StoreLogo store={store} />
                </li>
              ))}
            </ul>
          ))}
        </div>
      </div>
      <button
        type="button"
        className="flex size-11 shrink-0 items-center justify-center rounded-full bg-chip text-ink-2"
        aria-label={t(playing ? "flows.welcome.pauseStores" : "flows.welcome.resumeStores")}
        onClick={() => setPlaying(!playing)}
      >
        <Icon name={playing ? "pause" : "play"} size={18} />
      </button>
    </div>
  );
}

export function Intro({
  me,
  progress,
  onDone,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const firstName = givenName(me.name);
  const theme = useContext(ThemeContext);
  return (
    <Page
      progress={progress}
      footer={
        <div className="motion-safe:animate-[receipt-heartbeat_6s_ease-in-out_3.1s_infinite]">
          <PrimaryButton size="lg" onClick={onDone}>
            {t("flows.welcome.continue")}
          </PrimaryButton>
        </div>
      }
    >
      <div className="flex flex-col gap-3 [@media(max-height:700px)]:gap-1">
        <div className="flex items-center gap-1.5 text-brand-ink max-[20rem]:flex-wrap">
          <span className="hidden size-9 shrink-0 items-center justify-center rounded-lg bg-brand text-white min-[360px]:flex">
            <Icon name="leaf" size={21} />
          </span>
          <span className="app-display mr-auto shrink-0 whitespace-nowrap text-2xl">Speis</span>
          <div className="[&>div]:w-[clamp(136px,40vw,168px)] [&_button]:px-1 [&_button]:text-note">
            <div className="w-44 shrink-0">
              <LanguagePicker />
            </div>
          </div>
          {theme && (
            <button
              type="button"
              className="pressable grid size-11 shrink-0 place-items-center rounded-full bg-track"
              aria-label={t(theme.dark ? "landing.nav.lightMode" : "landing.nav.darkMode")}
              onClick={theme.toggle}
            >
              <Icon name={theme.dark ? "sun" : "moon"} />
            </button>
          )}
        </div>
        <p className="m-0 text-lg font-bold leading-tight text-ink-2 [overflow-wrap:anywhere]">
          {firstName
            ? t("flows.welcome.greetingNamed", { name: firstName })
            : t("flows.welcome.greeting")}
        </p>
      </div>
      <div className="my-auto flex flex-col gap-3 [@media(max-height:700px)]:gap-2 max-[380px]:[&_h1]:text-[6.6vw]">
        <ScanPreview />
        <Heading
          title={t("flows.welcome.tagline", { count: ITEM_COUNT })}
          body={t("flows.welcome.sub")}
        />
        <div className="flex flex-col gap-2 surface-group p-3 [@media(max-height:700px)]:gap-1 [@media(max-height:700px)]:p-2">
          <p className="m-0 text-sm font-bold leading-snug">{t("flows.welcome.coverage")}</p>
          <StoreStrip />
        </div>
      </div>
    </Page>
  );
}
