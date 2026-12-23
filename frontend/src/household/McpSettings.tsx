import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useMcpTokens, useMe } from "../data/queries";
import type { ApiMcpToken, ApiMcpTokenCreated } from "../data/speis";
import { Icon } from "../ui/Icon";
import { useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { AssistantGuides } from "./AssistantGuides";
import { HouseholdChoice } from "./HouseholdChoice";
import { HINT_TEXT, IconButton, SMALL_BUTTON, useCopy, useServerChange } from "./parts";

const SHEET_BUTTON =
  "pressable min-h-[52px] w-full break-words rounded-2xl px-4 py-2 text-base font-extrabold disabled:opacity-60";

function formatDate(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(iso));
}

/** "„Zuhause“ und „Ferienhaus“" */
function quotedNames(names: string[], language: string): string {
  const quoted = names.map((name) => (language === "de" ? `„${name}“` : `“${name}”`));
  return new Intl.ListFormat(language).format(quoted);
}

/** Connect this household to Claude, ChatGPT or another AI assistant. */
export function McpSettings({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const copy = useCopy();
  const toast = useToast();
  const change = useServerChange();
  const me = useMe().data;
  const households = me?.households ?? [];
  const here = households.find((h) => h.id === householdId)?.name ?? "";
  const { mcpUrl, tokens, create, setHouseholds, revoke } = useMcpTokens(householdId);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ApiMcpTokenCreated | null>(null);
  const [chosen, setChosen] = useState([householdId]);
  const [editing, setEditing] = useState<{ token: ApiMcpToken; chosen: string[] } | null>(null);
  const [removing, setRemoving] = useState<ApiMcpToken | null>(null);

  const fallbackUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "/api/mcp";
  const endpointUrl = mcpUrl ?? fallbackUrl;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const label = name.trim() || t("household.mcp.defaultName");
    let next: ApiMcpTokenCreated | undefined;
    const ok = await change(async () => {
      next = await create.mutateAsync({ name: label, householdIds: chosen });
    });
    if (ok && next) {
      setCreated(next);
      setName("");
      setChosen([householdId]);
    }
  };

  const remove = async (token: ApiMcpToken, everywhere: boolean) => {
    if (revoke.isPending) return;
    const ends = everywhere || (token.created_by === me?.id && token.households.length === 1);
    const ok = await change(() => revoke.mutateAsync({ tokenId: token.id, everywhere }));
    setRemoving(null);
    if (!ok) return;
    if (ends && created?.id === token.id) setCreated(null);
    toast({
      message: ends
        ? t("household.mcp.revoked", { name: token.name })
        : t("household.mcp.removed", { name: token.name, household: here }),
    });
  };

  const saveHouseholds = async () => {
    if (!editing || setHouseholds.isPending) return;
    const { token, chosen: householdIds } = editing;
    const ok = await change(() => setHouseholds.mutateAsync({ tokenId: token.id, householdIds }));
    if (!ok) return;
    setEditing(null);
    const names = households.filter((h) => householdIds.includes(h.id)).map((h) => h.name);
    toast({
      message: t("household.mcp.householdsSaved", {
        name: token.name,
        households: quotedNames(names, language),
      }),
    });
  };

  return (
    <section className="flex flex-col gap-3">
      <AssistantGuides endpointUrl={endpointUrl} />

      <div className="overflow-hidden rounded-2xl border border-line bg-card">
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <p className="m-0 text-sm font-extrabold">{t("household.mcp.tokensTitle")}</p>
          {tokens.length === 0 ? (
            <p className={HINT_TEXT}>{t("household.mcp.empty")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {tokens.map((token) => {
                const mine = token.created_by === me?.id;
                const several = token.households.length > 1;
                return (
                  <li key={token.id} className="flex min-h-12 items-start gap-2 py-1">
                    <span className="min-w-0 flex-1 pt-0.5">
                      <span className="block truncate text-sm font-extrabold">{token.name}</span>
                      <span className="block truncate text-xs font-semibold text-ink-2">
                        {token.last_used_at
                          ? t("household.mcp.lastUsed", {
                              date: formatDate(token.last_used_at, language),
                            })
                          : t("household.mcp.neverUsed")}
                      </span>
                      {several && (
                        <span className="block break-words text-xs font-semibold text-ink-2">
                          {token.households.map((h) => h.name).join(" · ")}
                        </span>
                      )}
                      {mine && households.length > 1 && (
                        <button
                          type="button"
                          aria-label={t("household.mcp.changeHouseholdsFor", { name: token.name })}
                          onClick={() =>
                            setEditing({ token, chosen: token.households.map((h) => h.id) })
                          }
                          className="pressable block min-h-11 text-sm font-extrabold text-brand-ink"
                        >
                          {t("household.mcp.changeHouseholds")}
                        </button>
                      )}
                    </span>
                    <IconButton
                      icon="bin"
                      label={
                        mine
                          ? t("household.mcp.revoke", { name: token.name })
                          : t("household.mcp.removeHere", { name: token.name, household: here })
                      }
                      disabled={revoke.isPending}
                      onClick={() =>
                        mine && several ? setRemoving(token) : void remove(token, false)
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <details open={created !== null} className="border-divider border-t">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-bold text-ink-2">
            <span>{t("household.mcp.manualTitle")}</span>
            <Icon name="chevronDown" size={18} className="text-ink-2" />
          </summary>

          <div className="flex flex-col gap-3 px-4 pb-4">
            <p className={HINT_TEXT}>{t("household.mcp.manualHint")}</p>

            {created && (
              <div className="flex flex-col gap-2 rounded-xl bg-brand-soft/40 p-3">
                <p className="m-0 text-sm font-extrabold text-brand-ink">
                  {t("household.mcp.createdTitle", { name: created.name })}
                </p>
                <p className={HINT_TEXT}>{t("household.mcp.createdOnce")}</p>
                <code className="block break-all rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-xs font-bold text-ink">
                  {created.token}
                </code>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void copy(created.token, t("household.mcp.tokenCopied"))}
                    className={SMALL_BUTTON}
                  >
                    <Icon name="copy" size={16} />
                    {t("household.mcp.copyToken")}
                  </button>
                  <button type="button" onClick={() => setCreated(null)} className={SMALL_BUTTON}>
                    {t("common.done")}
                  </button>
                </div>
              </div>
            )}

            <form
              onSubmit={(event) => void submit(event)}
              className="flex flex-wrap items-end gap-2"
            >
              <label className="flex min-w-0 grow basis-52 flex-col gap-1">
                <span className="text-sm font-bold">{t("household.mcp.nameLabel")}</span>
                <input
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("household.mcp.namePlaceholder")}
                  enterKeyHint="done"
                  maxLength={60}
                  className="h-11 min-w-0 rounded-xl border border-line bg-canvas px-3 text-sm font-semibold text-ink outline-none placeholder:text-ink-2 focus:border-brand"
                />
              </label>
              {households.length > 1 && (
                <div className="basis-full">
                  <HouseholdChoice
                    legend={t("oauth.chooseHouseholds")}
                    households={households}
                    chosen={chosen}
                    onChange={setChosen}
                  />
                </div>
              )}
              <button
                type="submit"
                disabled={create.isPending || chosen.length === 0}
                className={SMALL_BUTTON}
              >
                <Icon name="plus" size={16} />
                {t("household.mcp.createButton")}
              </button>
            </form>
          </div>
        </details>
      </div>

      {editing && (
        <Sheet
          label={t("household.mcp.changeHouseholdsFor", { name: editing.token.name })}
          surface="card"
          onClose={() => setEditing(null)}
        >
          <h2 className="m-0 break-words font-display text-xl font-bold">
            {t("household.mcp.changeTitle", { name: editing.token.name })}
          </h2>
          <HouseholdChoice
            legend={t("oauth.chooseHouseholds")}
            households={households}
            chosen={editing.chosen}
            onChange={(next) => setEditing({ ...editing, chosen: next })}
          />
          <button
            type="button"
            disabled={setHouseholds.isPending || editing.chosen.length === 0}
            onClick={() => void saveHouseholds()}
            className={`${SHEET_BUTTON} bg-brand text-white`}
          >
            {t("common.save")}
          </button>
        </Sheet>
      )}

      {removing && (
        <Sheet
          label={t("household.mcp.removeTitle", { name: removing.name })}
          surface="card"
          onClose={() => setRemoving(null)}
        >
          <h2 className="m-0 break-words font-display text-xl font-bold">
            {t("household.mcp.removeTitle", { name: removing.name })}
          </h2>
          <p className="m-0 break-words text-sm font-semibold text-ink-2">
            {t("household.mcp.removeBody", {
              name: removing.name,
              household: here,
              others: quotedNames(
                removing.households.filter((h) => h.id !== householdId).map((h) => h.name),
                language,
              ),
            })}
          </p>
          <div className="mt-2 flex flex-col gap-2">
            <button
              type="button"
              disabled={revoke.isPending}
              onClick={() => void remove(removing, false)}
              className={`${SHEET_BUTTON} bg-brand text-white`}
            >
              {t("household.mcp.removeOnlyHere", { household: here })}
            </button>
            <button
              type="button"
              disabled={revoke.isPending}
              onClick={() => void remove(removing, true)}
              className={`${SHEET_BUTTON} border-[1.5px] border-line bg-card text-danger-ink`}
            >
              {t("household.mcp.removeEverywhere")}
            </button>
            <button
              type="button"
              disabled={revoke.isPending}
              onClick={() => setRemoving(null)}
              className={`${SHEET_BUTTON} text-ink-2`}
            >
              {t("common.cancel")}
            </button>
          </div>
        </Sheet>
      )}
    </section>
  );
}
