import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateMcpKey } from "../data/mcpConnections";
import { useMe } from "../data/queries";
import type { ApiMcpTokenCreated } from "../data/speis";
import { Icon } from "../ui/Icon";
import { nameIn } from "../ui/messageName";
import { HouseholdChoice } from "./HouseholdChoice";
import { HINT_TEXT, SMALL_BUTTON, useCopy, useServerChange } from "./parts";

/** For apps that ask for a key instead of signing in. The new key is shown once. */
export function AssistantKey({
  householdId,
  created,
  onCreated,
}: {
  householdId: string;
  created: ApiMcpTokenCreated | null;
  onCreated: (created: ApiMcpTokenCreated | null) => void;
}) {
  const { t } = useTranslation();
  const copy = useCopy();
  const change = useServerChange();
  const households = useMe().data?.households ?? [];
  const create = useCreateMcpKey(householdId);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState([householdId]);
  /** The name of a key that may exist, although its answer, and so the key itself, is lost. */
  const [unsure, setUnsure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    const label = name.trim() || t("household.mcp.defaultName");
    const { kind } = await change(
      (t) => t("ended.change.key", { name: nameIn(label) }),
      async () => {
        onCreated(await create.mutateAsync({ name: label, chosen }));
        setName("");
        setChosen([householdId]);
      },
    );
    if (kind === "unknown") setUnsure(label);
  };

  return (
    <details open={created !== null} className="border-divider border-t">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-bold text-ink-2">
        <span>{t("household.mcp.manualTitle")}</span>
        <Icon name="chevronDown" size={18} className="text-ink-2" />
      </summary>

      <div className="flex flex-col gap-3 px-4 pb-4">
        <p className={HINT_TEXT}>{t("household.mcp.manualHint")}</p>

        {created && (
          <div className="surface-inset flex flex-col gap-2 bg-brand-soft/40 p-3">
            <p className="m-0 text-sm font-extrabold text-brand-ink">
              {t("household.mcp.createdTitle", { name: created.name })}
            </p>
            <p className={HINT_TEXT}>{t("household.mcp.createdOnce")}</p>
            <code className="block break-all rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs font-bold text-ink">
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
              <button type="button" onClick={() => onCreated(null)} className={SMALL_BUTTON}>
                {t("common.done")}
              </button>
            </div>
          </div>
        )}

        {unsure !== null ? (
          <div className="surface-inset flex flex-col items-start gap-2 border border-line p-3">
            <p className="m-0 text-sm font-extrabold [overflow-wrap:anywhere]">
              {t("household.mcp.unsureTitle", { name: unsure })}
            </p>
            <p className={`${HINT_TEXT} [overflow-wrap:anywhere]`}>
              {t("household.mcp.unsureBody", { name: unsure })}
            </p>
            <button type="button" onClick={() => setUnsure(null)} className={SMALL_BUTTON}>
              <Icon name="plus" size={16} />
              {t("household.mcp.another")}
            </button>
          </div>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 grow basis-52 flex-col gap-1">
              <span className="text-sm font-bold">{t("household.mcp.nameLabel")}</span>
              <input
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("household.mcp.namePlaceholder")}
                enterKeyHint="done"
                maxLength={60}
                className="h-11 min-w-0 rounded-xl border border-line bg-canvas px-3 text-sm font-semibold text-ink outline-none placeholder:text-ink-2 focus:border-focus"
              />
            </label>
            {households.length > 1 && (
              <div className="basis-full">
                <HouseholdChoice households={households} chosen={chosen} onChange={setChosen} />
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
        )}
      </div>
    </details>
  );
}
