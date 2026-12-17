import { Navigate } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { EMAIL_STORES, StoreLogo } from "../add/ReceiptStores";
import {
  useForwardingRequests,
  useMe,
  useReceiptAddress,
  useReceiptMailboxes,
} from "../data/queries";
import type { ApiForwardingRequest } from "../data/speis";
import { Icon } from "../ui/Icon";
import { useToast } from "../ui/toast";
import { IconButton, SMALL_BUTTON, useCopy, useServerChange } from "./parts";

// The names of the mail services the server knows, by their key.
const SERVICES: Record<string, string> = { gmail: "Gmail", yahoo: "Yahoo" };

// The mail services Speis walks a member through, by the domain of the address they sign in
// with.
type Guide = "gmail";
const GUIDES: Record<string, Guide> = { "gmail.com": "gmail", "googlemail.com": "gmail" };

function guideFor(email: string): Guide | undefined {
  return GUIDES[email.slice(email.lastIndexOf("@") + 1).toLowerCase()];
}

/** A mail service asking, before a member's mailbox forwards here, for a click on the link it
 * mailed to the receipt address. */
function ForwardingRequest({
  request,
  done,
  pending,
}: {
  request: ApiForwardingRequest;
  done: () => void;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const service = SERVICES[request.service] ?? request.service;
  return (
    <>
      <p className="m-0 text-sm font-bold">
        {t("household.receiptMail.forwarding.asks", { service, email: request.requester })}
      </p>
      {request.code && (
        <p className="m-0 text-[13px] font-semibold text-ink-2">
          {t("household.receiptMail.forwarding.code", { service, code: request.code })}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <a href={request.link} target="_blank" rel="noreferrer" className={SMALL_BUTTON}>
          <Icon name="check" size={16} />
          {t("household.receiptMail.forwarding.confirm", { service })}
        </a>
        <button type="button" disabled={pending} onClick={done} className={SMALL_BUTTON}>
          {t("household.receiptMail.forwarding.done")}
        </button>
      </div>
    </>
  );
}

const TEXT = "m-0 text-[13px] font-semibold text-ink-2";

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 border-divider border-t px-3.5 py-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[13px] font-extrabold text-brand-ink">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="m-0 text-sm font-bold">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** Gmail's three steps to forward only eBons here, from a computer. The second waits for
 * Gmail's confirmation mail and then shows it. */
function GmailGuide({ email, confirmation }: { email: string; confirmation: ReactNode }) {
  const { t } = useTranslation();
  // `authuser` opens the member's own account when a browser is signed in to several.
  const gmail = `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(email)}`;
  const link = `${SMALL_BUTTON} self-start`;
  return (
    <ol className="m-0 list-none p-0" aria-label={t("household.receiptMail.gmail.title")}>
      <Step n={1} title={t("household.receiptMail.gmail.add")}>
        <p className={TEXT}>{t("household.receiptMail.gmail.addHow")}</p>
        <a href={`${gmail}#settings/fwdandpop`} target="_blank" rel="noreferrer" className={link}>
          <Icon name="gear" size={16} />
          {t("household.receiptMail.gmail.openSettings")}
        </a>
      </Step>
      <Step n={2} title={t("household.receiptMail.gmail.confirm")}>
        {confirmation ?? <p className={TEXT}>{t("household.receiptMail.gmail.waiting")}</p>}
        <p className={TEXT}>{t("household.receiptMail.gmail.keepDisabled")}</p>
      </Step>
      <Step n={3} title={t("household.receiptMail.gmail.filter")}>
        <p className={TEXT}>{t("household.receiptMail.gmail.filterHow")}</p>
        <a href={`${gmail}#search/eBon`} target="_blank" rel="noreferrer" className={link}>
          <Icon name="search" size={16} />
          {t("household.receiptMail.gmail.findEbon")}
        </a>
      </Step>
    </ol>
  );
}

/** The member's other mailboxes, such as one at web.de, whose mail counts as theirs here. A
 * member signs in with Google, and their eBons may arrive somewhere else. */
function OtherMailboxes({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const change = useServerChange();
  const { mailboxes, add, remove } = useReceiptMailboxes(householdId);
  const [address, setAddress] = useState("");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const visible = mailboxes.filter((mailbox) => !hidden.has(mailbox));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = address.trim();
    if (!trimmed || add.isPending) return;
    if (await change(() => add.mutateAsync(trimmed))) setAddress("");
  };
  const drop = (mailbox: string) => {
    setHidden((current) => new Set(current).add(mailbox));
    const restore = () =>
      setHidden((current) => {
        const next = new Set(current);
        next.delete(mailbox);
        return next;
      });
    toast({
      message: t("household.receiptMail.mailboxes.removed", { email: mailbox }),
      undo: restore,
      commit: () => {
        void change(() => remove.mutateAsync(mailbox)).then((ok) => {
          if (!ok) restore();
        });
      },
    });
  };
  return (
    <div className="flex flex-col gap-2 border-divider border-t px-3.5 py-3">
      <p className="m-0 text-sm font-bold">{t("household.receiptMail.mailboxes.title")}</p>
      <p className={TEXT}>{t("household.receiptMail.mailboxes.hint")}</p>
      {visible.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {visible.map((mailbox) => (
            <li key={mailbox} className="flex min-h-11 items-center gap-2">
              <span className="min-w-0 flex-1 break-all text-sm font-semibold">{mailbox}</span>
              <IconButton
                icon="bin"
                label={t("household.receiptMail.mailboxes.remove", { email: mailbox })}
                disabled={remove.isPending}
                onClick={() => drop(mailbox)}
              />
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(event) => void submit(event)} className="flex gap-2">
        <label className="flex h-11 min-w-0 flex-1 items-center rounded-xl border border-line bg-canvas px-3 focus-within:border-brand">
          <span className="sr-only">{t("household.receiptMail.mailboxes.label")}</span>
          <input
            type="email"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder={t("household.receiptMail.mailboxes.placeholder")}
            autoComplete="email"
            enterKeyHint="done"
            maxLength={254}
            className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-ink outline-none placeholder:text-ink-2"
          />
        </label>
        <button type="submit" disabled={!address.trim() || add.isPending} className={SMALL_BUTTON}>
          <Icon name="plus" size={16} />
          {t("household.receiptMail.mailboxes.add")}
        </button>
      </form>
    </div>
  );
}

/** Gmail's steps for a Gmail member, and the confirmations mail services sent. */
function Forwarding({
  householdId,
  email,
  guide,
}: {
  householdId: string;
  email: string;
  guide: Guide | undefined;
}) {
  const change = useServerChange();
  const { requests, done } = useForwardingRequests(householdId);
  const own =
    guide &&
    requests.find(
      (request) =>
        request.service === guide && request.requester.toLowerCase() === email.toLowerCase(),
    );
  const card = (request: ApiForwardingRequest) => (
    <ForwardingRequest
      request={request}
      done={() => void change(() => done.mutateAsync(request.id))}
      pending={done.isPending}
    />
  );
  return (
    <>
      {guide === "gmail" && <GmailGuide email={email} confirmation={own ? card(own) : null} />}
      {requests
        .filter((request) => request !== own)
        .map((request) => (
          <div
            key={request.id}
            className="flex flex-col gap-2 border-divider border-t bg-brand-soft/40 px-3.5 py-3"
          >
            {card(request)}
          </div>
        ))}
    </>
  );
}

/** The household's receipt address and the member's own, while this server takes receipts by
 * email. Null when it does not, undefined until that is known. */
export function useOfferedReceiptMail(householdId: string) {
  const me = useMe().data;
  const { address } = useReceiptAddress(householdId);
  if (address === undefined || me === undefined) return undefined;
  return address && me?.email ? { address, email: me.email } : null;
}

/** The household's receipt address, and how to forward an eBon there. Leads back to the
 * household screen while the server has receipts by email turned off. */
export function ReceiptMail({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const change = useServerChange();
  const copy = useCopy();
  const mail = useOfferedReceiptMail(householdId);
  const { replace } = useReceiptAddress(householdId);
  const [replacing, setReplacing] = useState(false);
  if (mail === null) {
    return <Navigate to="/h/$householdId/settings" params={{ householdId }} replace />;
  }
  if (!mail) return null;
  const { address, email } = mail;
  const guide = guideFor(email);

  const renew = () => {
    setReplacing(true);
    toast({
      message: t("household.receiptMail.replaced"),
      undo: () => setReplacing(false),
      commit: () => {
        void change(() => replace.mutateAsync()).finally(() => setReplacing(false));
      },
    });
  };

  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-2xl bg-card">
        <div className="flex flex-col gap-2.5 px-3.5 py-3">
          <span>
            <span className="block text-[13px] font-bold text-ink-2">
              {t("household.receiptMail.address")}
            </span>
            <span className="block break-all text-lg font-extrabold">{address}</span>
          </span>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void copy(address, t("household.receiptMail.copied"))}
              className={SMALL_BUTTON}
            >
              <Icon name="copy" size={16} />
              {t("household.copy")}
            </button>
            <button
              type="button"
              disabled={replace.isPending || replacing}
              onClick={renew}
              className={SMALL_BUTTON}
            >
              <Icon name="undo" size={16} />
              {t("household.receiptMail.newAddress")}
            </button>
          </div>
          <p className={TEXT}>
            {t(guide ? `household.receiptMail.${guide}.intro` : "household.receiptMail.hint", {
              email,
            })}
          </p>
        </div>
        <OtherMailboxes householdId={householdId} />
        <Forwarding householdId={householdId} email={email} guide={guide} />
        <ul className="m-0 list-none p-0">
          {EMAIL_STORES.map((store) => (
            <li
              key={store.key}
              className="flex items-start gap-3 border-divider border-t px-3.5 py-3"
            >
              <span className="mt-0.5 flex shrink-0">
                <StoreLogo store={store} />
              </span>
              <span className="min-w-0 flex-1 text-[13px] font-semibold">
                {t(`household.receiptMail.guide.${store.key}`)}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
