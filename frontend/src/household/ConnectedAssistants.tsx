import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useRemoveMcpConnection, useSetMcpHouseholds } from "../data/mcpConnections";
import { useMe } from "../data/queries";
import type { ApiMcpToken } from "../data/speis";
import { useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { HouseholdChoice } from "./HouseholdChoice";
import { HINT_TEXT, IconButton, useServerChange } from "./parts";

const SHEET_BUTTON =
  "pressable min-h-[52px] w-full break-words rounded-2xl px-4 py-2 text-base font-extrabold disabled:opacity-60";
const SHEET_TITLE = "m-0 break-words font-display text-xl font-bold";

function formatDate(iso: string, language: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: "medium" }).format(new Date(iso));
}

/** "„Zuhause“ und „Ferienhaus“" */
function quotedNames(households: readonly { name: string }[], language: string): string {
  const quoted = households.map(({ name }) => (language === "de" ? `„${name}“` : `“${name}”`));
  return new Intl.ListFormat(language).format(quoted);
}

export function ConnectedAssistants({
  householdId,
  connections,
  onDisconnected,
}: {
  householdId: string;
  connections: readonly ApiMcpToken[];
  onDisconnected: (connectionId: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 px-4 py-3.5">
      <p className="m-0 text-sm font-extrabold">{t("household.mcp.tokensTitle")}</p>
      {connections.length === 0 ? (
        <p className={HINT_TEXT}>{t("household.mcp.empty")}</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {connections.map((connection) => (
            <Connection
              key={connection.id}
              householdId={householdId}
              connection={connection}
              onDisconnected={() => onDisconnected(connection.id)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

type ConnectionProps = {
  householdId: string;
  connection: ApiMcpToken;
  onDisconnected: () => void;
};

/** One connection. Whoever connected it sees and changes all its households, others only take
 * their shared household off. */
function Connection({ householdId, connection, onDisconnected }: ConnectionProps) {
  const { t } = useTranslation();
  const language = useLanguage();
  const me = useMe().data;
  const { pending, remove } = useRemoval({ householdId, connection, onDisconnected });
  const [sheet, setSheet] = useState<"households" | "removal" | null>(null);
  const { name, last_used_at: lastUsed, households } = connection;
  const mine = connection.created_by === me?.id;
  const several = households.length > 1;
  const close = () => setSheet(null);

  return (
    <li className="flex min-h-12 items-start gap-2 py-1">
      <div className="min-w-0 flex-1 pt-0.5">
        <span className="block truncate text-sm font-extrabold">{name}</span>
        <span className="block truncate text-xs font-semibold text-ink-2">
          {lastUsed
            ? t("household.mcp.lastUsed", { date: formatDate(lastUsed, language) })
            : t("household.mcp.neverUsed")}
        </span>
        {several && (
          <span className="block break-words text-xs font-semibold text-ink-2">
            {households.map((h) => h.name).join(" · ")}
          </span>
        )}
        {mine && me.households.length > 1 && (
          <button
            type="button"
            aria-label={t("household.mcp.changeHouseholdsFor", { name })}
            onClick={() => setSheet("households")}
            className="pressable block min-h-11 text-sm font-extrabold text-brand-ink"
          >
            {t("household.mcp.changeHouseholds")}
          </button>
        )}
      </div>
      <IconButton
        icon="bin"
        label={t(mine ? "household.mcp.revoke" : "household.mcp.removeHere", { name })}
        disabled={pending}
        onClick={() => (mine && several ? setSheet("removal") : void remove("here"))}
      />
      {sheet === "households" && (
        <HouseholdsSheet householdId={householdId} connection={connection} onClose={close} />
      )}
      {sheet === "removal" && several && (
        <RemovalSheet
          householdId={householdId}
          connection={connection}
          pending={pending}
          onRemove={(from) => void remove(from).then(close)}
          onClose={close}
        />
      )}
    </li>
  );
}

function useRemoval({ householdId, connection, onDisconnected }: ConnectionProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const change = useServerChange();
  const removal = useRemoveMcpConnection(householdId, connection.id);
  const { name, households } = connection;
  const household = households.find((h) => h.id === householdId)?.name;

  const remove = async (from: "here" | "everywhere") => {
    if (removal.isPending || !(await change(() => removal.mutateAsync(from)))) return;
    if (from === "everywhere" || households.length === 1) onDisconnected();
    toast({
      message:
        from === "everywhere"
          ? t("household.mcp.revoked", { name })
          : t("household.mcp.removed", { name, household }),
    });
  };
  return { pending: removal.isPending, remove };
}

function HouseholdsSheet({
  householdId,
  connection: { id, name, households: connected },
  onClose,
}: {
  householdId: string;
  connection: ApiMcpToken;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const change = useServerChange();
  const households = useMe().data?.households ?? [];
  const save = useSetMcpHouseholds(householdId, id);
  const [chosen, setChosen] = useState(() => connected.map((h) => h.id));

  const submit = async () => {
    if (save.isPending || !(await change(() => save.mutateAsync(chosen)))) return;
    onClose();
    const now = households.filter((h) => chosen.includes(h.id));
    toast({
      message: t("household.mcp.householdsSaved", { name, households: quotedNames(now, language) }),
    });
  };

  return (
    <Sheet
      label={t("household.mcp.changeHouseholdsFor", { name })}
      surface="card"
      onClose={onClose}
    >
      <h2 className={SHEET_TITLE}>{t("household.mcp.changeTitle", { name })}</h2>
      <HouseholdChoice households={households} chosen={chosen} onChange={setChosen} />
      <button
        type="button"
        disabled={save.isPending || chosen.length === 0}
        onClick={() => void submit()}
        className={`${SHEET_BUTTON} bg-brand text-white`}
      >
        {t("common.save")}
      </button>
    </Sheet>
  );
}

function RemovalSheet({
  householdId,
  connection: { name, households },
  pending,
  onRemove,
  onClose,
}: {
  householdId: string;
  connection: ApiMcpToken;
  pending: boolean;
  onRemove: (from: "here" | "everywhere") => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const others = households.filter((h) => h.id !== householdId);
  return (
    <Sheet label={t("household.mcp.removeTitle", { name })} surface="card" onClose={onClose}>
      <h2 className={SHEET_TITLE}>{t("household.mcp.removeTitle", { name })}</h2>
      <p className="m-0 break-words text-sm font-semibold text-ink-2">
        {t("household.mcp.removeBody", { name, others: quotedNames(others, language) })}
      </p>
      <div className="mt-2 flex flex-col gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() => onRemove("here")}
          className={`${SHEET_BUTTON} bg-brand text-white`}
        >
          {t("household.mcp.removeOnlyHere")}
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => onRemove("everywhere")}
          className={`${SHEET_BUTTON} border-[1.5px] border-line bg-card text-danger-ink`}
        >
          {t("household.mcp.removeEverywhere")}
        </button>
        <button type="button" onClick={onClose} className={`${SHEET_BUTTON} text-ink-2`}>
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
