import { useTranslation } from "react-i18next";
import { ASSISTANT_PROVIDERS } from "../ui/AssistantProviders";
import { Icon } from "../ui/Icon";
import { guides } from "./assistantScreens";
import { HINT_TEXT, SMALL_BUTTON, Step, useCopy } from "./parts";

type Provider = (typeof ASSISTANT_PROVIDERS)[number]["id"];

const linkStyle = "font-extrabold text-brand-ink underline underline-offset-2";
const guideOrder = [...ASSISTANT_PROVIDERS.map(({ id }) => id), "other"] as const;

function SetupSteps({ provider, endpointUrl }: { provider: Provider; endpointUrl: string }) {
  const { t } = useTranslation();
  const copy = useCopy();
  const guide = guides[provider];
  const prompt = t(`${provider}Guide.prompt`);
  // Check ChatGPT account eligibility before asking the user to copy the link.
  const checkFirst = provider === "chatgpt";
  const open = (
    <Step n={checkFirst ? 1 : 2} title={t(`${provider}Guide.open`)}>
      <a
        className={`${SMALL_BUTTON} self-start no-underline`}
        href={guide.setup}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t(`${provider}Guide.openLink`)}
        <Icon name="chevronRight" size={16} />
      </a>
      <p className={HINT_TEXT}>{t(`${provider}Guide.navigation`)}</p>
      {guide.navigation}
      <details className={HINT_TEXT}>
        <summary className="cursor-pointer py-2 font-bold text-brand-ink">
          {t(`${provider}Guide.missing`)}
        </summary>
        <p className="mt-0">{t(`${provider}Guide.alternative`)}</p>
        <a className={linkStyle} href={guide.help} target="_blank" rel="noopener noreferrer">
          {t(`${provider}Guide.help`)}
        </a>
      </details>
    </Step>
  );
  return (
    <>
      {checkFirst && open}
      <CopyLink n={checkFirst ? 2 : 1} endpointUrl={endpointUrl} />
      {!checkFirst && open}
      <Step n={3} title={t(`${provider}Guide.paste`)}>
        {provider === "chatgpt" && (
          <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-xl bg-canvas p-3 text-sm">
            <dt>Name</dt>
            <dd className="m-0 font-bold">Speis</dd>
            <dt>Connection</dt>
            <dd className="m-0 font-bold">{t("chatgptGuide.url")}</dd>
            <dt>Authentication</dt>
            <dd className="m-0 font-bold">OAuth</dd>
          </dl>
        )}
        <p className={HINT_TEXT}>{t(`${provider}Guide.field`)}</p>
        {guide.form}
      </Step>
      <Step n={4} title={t("assistantGuide.allow")}>
        <p className={HINT_TEXT}>{t(`${provider}Guide.access`)}</p>
      </Step>
      <Step n={5} title={t("assistantGuide.try")}>
        <p className={HINT_TEXT}>{t(`${provider}Guide.chat`)}</p>
        {provider === "gemini" && (
          <img
            loading="lazy"
            className="h-auto w-full max-w-sm rounded-xl"
            src="/gemini-guide/menu.png"
            width="670"
            height="256"
            alt=""
          />
        )}
        <blockquote className="m-0 whitespace-pre-line [overflow-wrap:anywhere] rounded-xl bg-canvas p-3 text-sm font-bold text-ink">
          {prompt}
        </blockquote>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => void copy(prompt, t("assistantPage.copied"))}
          >
            <Icon name="copy" size={16} />
            {t("assistantGuide.copy")}
          </button>
          <a
            className={`${linkStyle} inline-flex min-h-11 items-center text-sm`}
            href={guide.chat}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t(`${provider}Guide.newChat`)}
          </a>
        </div>
        <p className={HINT_TEXT}>{t(`${provider}Guide.result`)}</p>
      </Step>
    </>
  );
}

function CopyLink({ n, endpointUrl }: { n: number; endpointUrl: string }) {
  const { t } = useTranslation();
  const copy = useCopy();
  return (
    <Step n={n} title={t("household.mcp.step1Title")}>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-canvas px-3 py-2">
        <span className="min-w-0 grow basis-52 break-all font-mono text-xs font-bold text-ink">
          {endpointUrl}
        </span>
        <button
          type="button"
          onClick={() => void copy(endpointUrl, t("household.mcp.urlCopied"))}
          className="pressable inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-extrabold text-white"
        >
          <Icon name="copy" size={14} />
          {t("household.mcp.copyUrl")}
        </button>
      </div>
    </Step>
  );
}

export function AssistantGuides({ endpointUrl }: { endpointUrl: string }) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl bg-brand-soft px-4 py-3 text-brand-ink">
        <Icon name="desktop" size={24} className="mt-0.5 shrink-0" />
        <p className="m-0 text-sm font-semibold">
          <strong className="block text-base font-extrabold">{t("assistantGuide.desktop")}</strong>
          {t("assistantGuide.desktopHint")}
        </p>
      </div>
      {guideOrder.map((provider) => (
        <details
          key={provider}
          className="group overflow-hidden rounded-2xl border border-line bg-card"
        >
          <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm font-extrabold text-brand-ink">
            {provider !== "other" ? (
              <>
                <img
                  className={provider === "chatgpt" ? "dark:invert" : undefined}
                  src={`/assistant-icons/${provider}.svg`}
                  alt=""
                  width={24}
                  height={24}
                />
                {t(`${provider}Guide.title`)}
              </>
            ) : (
              t("assistantGuide.other")
            )}
            <Icon name="chevronDown" size={18} className="ml-auto shrink-0 group-open:rotate-180" />
          </summary>
          <p className="m-0 border-divider border-t px-4 py-3 text-sm font-semibold text-ink-2">
            <strong className="block font-extrabold text-brand-ink">
              {t("assistantGuide.desktop")}
            </strong>
            {provider !== "other" && t(`${provider}Guide.intro`)}
          </p>

          <ol className="m-0 list-none p-0">
            {provider === "other" ? (
              <>
                <CopyLink n={1} endpointUrl={endpointUrl} />
                <Step n={2} title={t("household.mcp.step2Title")}>
                  <p className={HINT_TEXT}>{t("household.mcp.step2Body")}</p>
                </Step>
              </>
            ) : (
              <SetupSteps provider={provider} endpointUrl={endpointUrl} />
            )}
          </ol>
        </details>
      ))}
    </>
  );
}
