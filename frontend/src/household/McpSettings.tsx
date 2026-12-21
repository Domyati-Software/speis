import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useMcpTokens } from "../data/queries";
import type { ApiMcpTokenCreated } from "../data/speis";
import { Icon } from "../ui/Icon";
import { useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { HINT_TEXT, IconButton, SMALL_BUTTON, Step, useCopy, useServerChange } from "./parts";

function formatDate(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(iso));
}

/** Connect this household to Claude, ChatGPT or another AI assistant. */
export function McpSettings({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const copy = useCopy();
  const toast = useToast();
  const change = useServerChange();
  const { mcpUrl, tokens, create, revoke } = useMcpTokens(householdId);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<ApiMcpTokenCreated | null>(null);

  const fallbackUrl =
    typeof window !== "undefined" ? `${window.location.origin}/api/mcp` : "/api/mcp";
  const endpointUrl = mcpUrl ?? fallbackUrl;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const label = name.trim() || t("household.mcp.defaultName");
    let next: ApiMcpTokenCreated | undefined;
    const ok = await change(async () => {
      next = await create.mutateAsync(label);
    });
    if (ok && next) {
      setCreated(next);
      setName("");
    }
  };

  const drop = (tokenId: string, tokenName: string) => {
    void change(() => revoke.mutateAsync(tokenId)).then((ok) => {
      if (!ok) return;
      if (created?.id === tokenId) setCreated(null);
      toast({ message: t("household.mcp.revoked", { name: tokenName }) });
    });
  };

  return (
    <section className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-2xl border border-line bg-card">
        <ol className="m-0 list-none p-0">
          <Step n={1} title={t("household.mcp.step1Title")}>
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

          <Step n={2} title={t("household.mcp.step2Title")}>
            <p className={HINT_TEXT}>{t("household.mcp.step2Body")}</p>
          </Step>
        </ol>
      </div>

      <div className="overflow-hidden rounded-2xl border border-line bg-card">
        <div className="flex flex-col gap-2 px-4 py-3.5">
          <p className="m-0 text-sm font-extrabold">{t("household.mcp.tokensTitle")}</p>
          {tokens.length === 0 ? (
            <p className={HINT_TEXT}>{t("household.mcp.empty")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              {tokens.map((token) => (
                <li key={token.id} className="flex min-h-12 items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-extrabold">{token.name}</span>
                    <span className="block truncate text-xs font-semibold text-ink-2">
                      {token.last_used_at
                        ? t("household.mcp.lastUsed", {
                            date: formatDate(token.last_used_at, language),
                          })
                        : t("household.mcp.neverUsed")}
                    </span>
                  </span>
                  <IconButton
                    icon="bin"
                    label={t("household.mcp.revoke", { name: token.name })}
                    disabled={revoke.isPending}
                    onClick={() => drop(token.id, token.name)}
                  />
                </li>
              ))}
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
              <button type="submit" disabled={create.isPending} className={SMALL_BUTTON}>
                <Icon name="plus" size={16} />
                {t("household.mcp.createButton")}
              </button>
            </form>
          </div>
        </details>
      </div>
    </section>
  );
}
