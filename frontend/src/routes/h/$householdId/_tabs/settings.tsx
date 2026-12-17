import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useHousehold,
  useHouseholdAdmin,
  useHouseholdShelfLives,
  useRememberedLinks,
  useSetLanguage,
  useSignOut,
} from "../../../../data/queries";
import { Households, Leave } from "../../../../household/Households";
import { InstallRow } from "../../../../household/InstallRow";
import { Locations } from "../../../../household/Locations";
import { Members } from "../../../../household/Members";
import { useServerChange } from "../../../../household/parts";
import { ReceiptMail } from "../../../../household/ReceiptMail";
import { Reminder } from "../../../../household/Reminder";
import { GuessMark } from "../../../../ui/FixSheet";
import { BackHome } from "../../../../ui/HomeLinks";
import { Icon } from "../../../../ui/Icon";
import { formatMoney } from "../../../../ui/impactFormat";
import { type Household, type Language, parseInviteCode } from "../../../../ui/model";
import { NameForm } from "../../../../ui/NameForm";
import { PageTitle, SectionTitle, Segmented, useLanguage } from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/settings")({
  component: HouseholdSettings,
});

function HouseholdSettings() {
  const { t, i18n } = useTranslation();
  const { householdId } = Route.useParams();
  const household = useHousehold(householdId).data;
  const language = useLanguage();
  const setLanguage = useSetLanguage();
  const change = useServerChange();
  const signOutAndForget = useSignOut();
  const navigate = useNavigate();

  const changeLanguage = (next: Language) => {
    const previous = language;
    void i18n.changeLanguage(next);
    void change(() => setLanguage.mutateAsync(next)).then((ok) => {
      if (!ok) void i18n.changeLanguage(previous);
    });
  };

  const signOut = async () => {
    await signOutAndForget();
    await navigate({ to: "/login" });
  };

  const stats = household?.thisMonth;
  const impact = household?.impactThisMonth;
  const total = stats ? stats.eaten + stats.frozen + stats.discarded : 0;

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2.5">
        <BackHome householdId={householdId} />
        {household ? (
          <Title household={household} />
        ) : (
          <PageTitle>{t("household.title")}</PageTitle>
        )}
      </div>

      {stats && (total > 0 || (impact?.savedCents ?? 0) > 0) && (
        <Link
          to="/h/$householdId/waste"
          params={{ householdId }}
          className="pressable flex flex-col gap-2.5 rounded-[20px] bg-[#1f4d36] p-4 text-white no-underline"
        >
          <span className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-[#cfe3d5]">
            {t("household.thisMonth")}
          </span>
          {impact && impact.savedCents > 0 && (
            <span className="text-[22px] font-extrabold leading-[1.2] tabular-nums">
              {t("flows.impact.settingsSummary", {
                money: formatMoney(impact.savedCents, impact.currency, language, true),
              })}
            </span>
          )}
          {total > 0 && (
            <>
              <span
                className={
                  impact && impact.savedCents > 0
                    ? "text-sm font-bold text-[#e2ece3]"
                    : "text-[22px] font-extrabold leading-[1.2]"
                }
              >
                {t("household.stats", {
                  eaten: stats.eaten,
                  frozen: stats.frozen,
                  discarded: stats.discarded,
                })}
              </span>
              <div aria-hidden="true" className="flex h-2.5 gap-[3px]">
                <span className="rounded-[5px] bg-[#9fd3b4]" style={{ flex: stats.eaten }} />
                <span className="rounded-[5px] bg-[#a9c9e6]" style={{ flex: stats.frozen }} />
                <span className="rounded-[5px] bg-[#e8a99f]" style={{ flex: stats.discarded }} />
              </div>
            </>
          )}
          {household.lastMonthDiscarded > stats.discarded && (
            <span className="text-sm font-semibold text-[#e2ece3]">
              {t("household.fewerThrown", {
                count: household.lastMonthDiscarded - stats.discarded,
              })}
            </span>
          )}
        </Link>
      )}

      <Link
        to="/h/$householdId/waste"
        params={{ householdId }}
        className="pressable flex min-h-[56px] items-center gap-3 rounded-2xl bg-card px-4 text-base font-extrabold text-ink no-underline"
      >
        <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
          <Icon name="chart" />
        </span>
        <span className="flex-1">{t("flows.impact.settingsLink")}</span>
        <Icon name="chevronRight" className="text-ink-2" />
      </Link>

      <RemembersRow householdId={householdId} />

      {household && (
        <>
          <Members household={household} />
          <Locations household={household} />
          <ReceiptMail householdId={household.id} />
          <Households current={household} />
        </>
      )}

      <JoinWithCode />

      <InstallRow />

      <Reminder householdId={householdId} />

      <section className="flex flex-col gap-1.5">
        <SectionTitle>{t("household.language")}</SectionTitle>
        <Segmented
          label={t("household.language")}
          value={language}
          onChange={changeLanguage}
          options={[
            { value: "de", label: "Deutsch" },
            { value: "en", label: "English" },
          ]}
        />
      </section>

      {household && <Leave household={household} />}

      <button
        type="button"
        onClick={() => void signOut()}
        className="pressable flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-ink"
      >
        <Icon name="logout" />
        {t("household.signOut")}
      </button>
    </div>
  );
}

function Title({ household }: { household: Household }) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const change = useServerChange();
  const [renaming, setRenaming] = useState(false);
  if (renaming) {
    return (
      <NameForm
        label={t("household.nameLabel")}
        initial={household.name}
        submitLabel={t("common.save")}
        onCancel={() => setRenaming(false)}
        onSubmit={async (name) => {
          if (await change(() => admin.rename(name))) setRenaming(false);
        }}
      />
    );
  }
  return (
    <div className="mx-1 flex items-center gap-2">
      <PageTitle>{household.name}</PageTitle>
      {household.role === "owner" && (
        <button
          type="button"
          onClick={() => setRenaming(true)}
          aria-label={t("household.renameLabel")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full text-ink-2"
        >
          <Icon name="pencil" size={20} />
        </button>
      )}
    </div>
  );
}

/**
 * The way to "What Speis remembers": how many links and learned shelf lives, and how many links
 * are Speis's unchecked guesses.
 */
function RemembersRow({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const links = useRememberedLinks(householdId);
  const shelfLives = useHouseholdShelfLives(householdId);
  const remembered = (links?.length ?? 0) + (shelfLives?.length ?? 0);
  const guessed = links?.filter((link) => !link.picked).length ?? 0;
  return (
    <Link
      to="/h/$householdId/remembers"
      params={{ householdId }}
      className="pressable flex min-h-[64px] items-center gap-3 rounded-2xl bg-card px-4 py-2 text-base font-extrabold text-ink no-underline"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
        <Icon name="barcode" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block">{t("remembers.title")}</span>
        {remembered > 0 && (
          <span className="flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold text-ink-2">
            {t("remembers.summary", { count: remembered })}
            {guessed > 0 && (
              <>
                {" · "}
                <GuessMark />
                <span className="font-extrabold text-amber-ink">
                  {t("remembers.summaryGuessed", { count: guessed })}
                </span>
              </>
            )}
          </span>
        )}
      </span>
      <Icon name="chevronRight" className="text-ink-2" />
    </Link>
  );
}

function JoinWithCode() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseInviteCode(code);
    if (parsed) void navigate({ to: "/invite/$code", params: { code: parsed } });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      <SectionTitle>{t("invite.enterCode")}</SectionTitle>
      <div className="flex gap-2">
        <label className="flex h-[50px] min-w-0 flex-1 items-center rounded-[14px] border border-line bg-card px-3.5 focus-within:border-brand">
          <span className="sr-only">{t("invite.enterCode")}</span>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("invite.codePlaceholder")}
            autoCapitalize="characters"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-base font-semibold uppercase tracking-[0.06em] text-ink outline-none placeholder:normal-case placeholder:tracking-normal placeholder:text-ink-2"
          />
        </label>
        <button
          type="submit"
          className="pressable min-h-[50px] shrink-0 rounded-[14px] bg-brand-soft px-4 font-extrabold text-brand-ink"
        >
          {t("invite.go")}
        </button>
      </div>
    </form>
  );
}
