import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useRemoveMcpConnection, useSetMcpHouseholds } from "../data/mcpConnections";
import { useMe } from "../data/queries";
import type { ApiMcpToken } from "../data/speis";
import { mayBeSaved } from "../ui/changes";
import { nameIn } from "../ui/messageName";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { useToast } from "../ui/toast";
import { HouseholdChoice } from "./HouseholdChoice";
import { HINT_TEXT, IconButton, useServerChange } from "./parts";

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
  const household = households.find((h) => h.id === householdId)?.name ?? "";

  const remove = async (from: "here" | "everywhere") => {
    if (removal.isPending) return;
    const { kind } = await change(
      (t) => t("ended.change.disconnect", { name: nameIn(name) }),
      () => removal.mutateAsync(from),
    );
    if (kind !== "saved") return;
    if (from === "everywhere" || households.length === 1) onDisconnected();
    toast({
      message:
        from === "everywhere"
          ? t("household.mcp.revoked", { name: nameIn(name) })
          : t("household.mcp.removed", { name: nameIn(name), household: nameIn(household) }),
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
  const [ticked, setTicked] = useState(() => connected.map((h) => h.id));
  // Only what the sheet shows: the connection may still list a household the member just left.
  const chosen = households.filter((h) => ticked.includes(h.id));

  const submit = async () => {
    const ids = chosen.map((h) => h.id);
    if (save.isPending) return;
    const state = await change(
      (t) => t("ended.change.access", { name: nameIn(name) }),
      () => save.mutateAsync(ids),
    );
    if (mayBeSaved(state)) onClose();
    if (state.kind !== "saved") return;
    toast({
      message: t("household.mcp.householdsSaved", {
        name: nameIn(name),
        households: quotedNames(
          chosen.map((h) => ({ name: nameIn(h.name) })),
          language,
        ),
      }),
    });
  };

  return (
    <Sheet title={t("household.mcp.changeTitle", { name })} surface="card" onClose={onClose} toasts>
      <HouseholdChoice
        households={households}
        chosen={chosen.map((h) => h.id)}
        onChange={setTicked}
      />
      <PrimaryButton disabled={save.isPending || chosen.length === 0} onClick={() => void submit()}>
        {t("common.save")}
      </PrimaryButton>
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
    <Sheet title={t("household.mcp.removeTitle", { name })} surface="card" onClose={onClose} toasts>
      <p className="m-0 break-words text-sm font-semibold text-ink-2">
        {t("household.mcp.removeBody", { name, others: quotedNames(others, language) })}
      </p>
      <div className="mt-2 flex flex-col gap-2">
        <PrimaryButton disabled={pending} onClick={() => onRemove("here")}>
          {t("household.mcp.removeOnlyHere")}
        </PrimaryButton>
        <button
          type="button"
          disabled={pending}
          onClick={() => onRemove("everywhere")}
          data-tone="danger"
          className="pressable action-outline"
        >
          {t("household.mcp.removeEverywhere")}
        </button>
        <button type="button" onClick={onClose} className="pressable action-outline">
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
