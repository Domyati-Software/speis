import { useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CameraBlocked } from "../../../add/CameraBlocked";
import { DraftForm, useExpiryLine, VariantMissing } from "../../../add/DraftForm";
import {
  FoodGrid,
  FoodGridSkeleton,
  FoodSearch,
  FoodSearchPanel,
  InlineFoodSearch,
  Sheet,
} from "../../../add/FoodSearch";
import { primeAudio, scanFeedback } from "../../../add/feedback";
import { NewProduct, type NewProductAdd } from "../../../add/NewProduct";
import { shrinkPhotos } from "../../../add/photo";
import { QuickAdd, type QuickPick } from "../../../add/QuickAdd";
import { ReceiptList } from "../../../add/ReceiptList";
import { ReceiptScanner } from "../../../add/ReceiptScanner";
import { PHOTO_STORES, RECEIPT_STORES, ReceiptStores, storeList } from "../../../add/ReceiptStores";
import {
  commitReceipt,
  type ReceiptEvent,
  type ReceiptReview,
  receipt,
  receiptReview,
} from "../../../add/receipt";
import {
  addedCount,
  initialUnpack,
  isRepeat,
  type SessionEntry,
  type UnpackContext,
  type UnpackEvent,
  unpack,
  variantMissing,
} from "../../../add/unpack";
import { type CameraStatus, useCamera } from "../../../add/useCamera";
import { WaitingReceipts } from "../../../add/WaitingReceipts";
import { ApiError } from "../../../data/api";
import { creationCommands, newId, nowIso } from "../../../data/commands";
import { codeTail } from "../../../data/map";
import {
  keys,
  type ReceiptUpload,
  useCommands,
  useFoods,
  useHousehold,
  useReadReceipt,
  useResolveBarcode,
  useShopping,
  useThrowAwayReceipt,
  useTrips,
  useWaitingReceipts,
} from "../../../data/queries";
import { Icon } from "../../../ui/Icon";
import type { Category, DateKind, FoodChoice, IsoDate, ShoppingItem } from "../../../ui/model";
import {
  PrimaryButton,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useName,
  useToday,
} from "../../../ui/parts";
import { SetDateSheet } from "../../../ui/SetDateSheet";
import { useToast } from "../../../ui/toast";

// Keep camera shortcuts in navigation state so opening a shared URL never requests the camera.
declare module "@tanstack/react-router" {
  interface HistoryState {
    addMode?: "photo" | "barcode" | "search";
  }
}

/** `receipt` opens a receipt that arrived by email; `basket` pre-loads checked shopping items. */
type AddSearch = { receipt?: string; basket?: boolean };

export const Route = createFileRoute("/h/$householdId/add")({
  component: Unpack,
  validateSearch: (search: Record<string, unknown>): AddSearch => ({
    ...(typeof search.receipt === "string" ? { receipt: search.receipt } : {}),
    ...(search.basket === true || search.basket === "true" || search.basket === "1"
      ? { basket: true }
      : {}),
  }),
});

/** The largest receipt PDF the server reads, as `MAX_BYTES` in receipts/routes.py. */
const MAX_RECEIPT_BYTES = 2 * 1024 * 1024;

const RECEIPT_ERRORS = [
  "unsupported_receipt",
  "scanned_receipt",
  "not_a_pdf",
  "not_an_image",
] as const;

function receiptError(error: unknown, kind: ReceiptUpload["kind"]) {
  if (!(error instanceof ApiError)) return "offline";
  if (error.status === 413) return "receipt_too_large";
  const known = RECEIPT_ERRORS.find((detail) => detail === error.detail) ?? "failed";
  return known === "unsupported_receipt" && kind === "photo" ? "unsupported_photo" : known;
}

/** A receipt the user picks as a file. */

/** What the status line says is being read. */
type Importing = { kind: ReceiptUpload["kind"]; count: number };

type Search = {
  query: string;
  shoppingItem?: ShoppingItem;
  title: "type" | "notThis" | "unknown";
};

type Page =
  | {
      kind: "new";
      barcode: string | null;
      name: string;
      units: number;
      category?: Category | null;
      variant?: string | null;
      shoppingItem?: ShoppingItem;
    }
  | { kind: "quick" };

/** What covers the scanner. One at a time: opening one closes the one before. */
type Overlay =
  | Page
  | { kind: "review"; review: ReceiptReview; waitingId?: string }
  | { kind: "scan" }
  | ({ kind: "search" } & Search)
  | { kind: "session" }
  | { kind: "date" }
  /** "Nicht das?" on a row a remembered code added. */
  | { kind: "notThis"; id: string }
  /** Creating a new food from "Nicht das?" on a remembered scan. */
  | { kind: "fixNew"; id: string; name: string };

function Unpack() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { receipt: receiptToOpen, basket } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const queryClient = useQueryClient();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const toast = useToast();
  const name = useName();
  const lotName = useLotName();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const foods = useFoods(householdId).data;
  const shopping = useShopping(householdId).data;
  const trip = useTrips(householdId);
  const { send, undo: undoCommand } = useCommands(householdId);
  const resolve = useResolveBarcode(householdId);
  const readReceipt = useReadReceipt(householdId);
  const waiting = useWaitingReceipts(householdId).data ?? [];
  const throwAwayReceipt = useThrowAwayReceipt(householdId);
  const language = useLanguage();

  const [state, setState] = useState(initialUnpack);
  const stateRef = useRef(initialUnpack);
  const mode = useLocation({ select: (location) => location.state.addMode });
  const [overlay, setOverlay] = useState<Overlay | null>(
    mode === "photo" ? { kind: "scan" } : null,
  );
  /** The receipt being read, so the page says it is busy: OCR of a photo takes seconds. */
  const [importing, setImporting] = useState<Importing | null>(null);
  // The camera stays off until someone asks to scan: most adds come from the grid or a receipt.
  const [scanning, setScanning] = useState(mode === "barcode");
  // What is typed in the search field on the empty sheet, which searches in place.
  const [searching, setSearching] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  // Consume the shortcut before useOverlay copies the history entry. Reloads and
  // forward navigation must not request the camera a second time.
  useLayoutEffect(() => {
    if (!mode) return;
    const next = { ...window.history.state };
    delete next.addMode;
    window.history.replaceState(next, "");
    if (mode === "search") searchInput.current?.focus();
  }, [mode]);
  const latestImport = useRef(0);
  const stagedBasket = useRef(false);
  const [flash, setFlash] = useState(0);
  const [bump, setBump] = useState(0);
  const listedFoodIds = useMemo(
    () => new Set((shopping ?? []).flatMap((item) => (item.foodId ? [item.foodId] : []))),
    [shopping],
  );
  const video = useRef<HTMLVideoElement>(null);
  const review = overlay?.kind === "review" ? overlay.review : null;
  const search = overlay?.kind === "search" ? overlay : null;
  const dating = overlay?.kind === "date";
  /** A receipt list or the receipt scanner in place of the camera: it pauses and nothing reads. */
  const scanningReceipt = overlay?.kind === "scan";
  const covered = review !== null || scanningReceipt;
  const modalOpen = overlay !== null || state.sheet.kind === "unknown";
  const newProduct =
    state.sheet.kind === "unknown"
      ? {
          barcode: state.sheet.barcode,
          name: state.sheet.suggestedName ?? state.sheet.productName ?? "",
          units: 1,
          category: state.sheet.suggestedCategory ?? null,
          variant: state.sheet.suggestedVariant ?? null,
        }
      : overlay?.kind === "new"
        ? overlay
        : null;
  const modalRef = useRef(modalOpen);
  modalRef.current = modalOpen;

  const context = useMemo<UnpackContext | null>(
    () =>
      household
        ? { locations: household.locations, today, newId, now: nowIso, listedFoodIds }
        : null,
    [household, today, listedFoodIds],
  );

  const step = useCallback(
    (event: UnpackEvent) => {
      if (!context) return null;
      const result = unpack(stateRef.current, event, context);
      stateRef.current = result.state;
      setState(result.state);
      if (result.send.length > 0) send(...result.send);
      if (result.bumped) setBump((n) => n + 1);
      return result;
    },
    [context, send],
  );

  const onRead = useCallback(
    (barcode: string) => {
      if (modalRef.current || !household) return;
      scanFeedback();
      setFlash((n) => n + 1);
      const repeat = isRepeat(stateRef.current, barcode);
      step({ type: "read", barcode });
      if (repeat) return;
      void resolve(barcode).then((result) => step({ type: "resolved", result }));
    },
    [household, step, resolve],
  );

  const camera = useCamera(video, {
    onRead,
    armed: !modalOpen && state.sheet.kind === "empty",
    paused: covered || !scanning,
  });

  useEffect(() => {
    primeAudio();
    window.addEventListener("pointerdown", primeAudio, { once: true });
    document.documentElement.style.setProperty("--toast-offset", "92px");
    return () => {
      window.removeEventListener("pointerdown", primeAudio);
      document.documentElement.style.removeProperty("--toast-offset");
    };
  }, []);

  const undoCommands = (entry: SessionEntry) => {
    for (const id of [...entry.commands].reverse()) undoCommand(id);
  };

  useEffect(() => {
    if (!basket || stagedBasket.current || !context || !foods || !shopping) return;
    stagedBasket.current = true;
    const checkedFoods = shopping.flatMap((item) => {
      if (!item.checked || !item.foodId) return [];
      const food = foods.find((f) => f.id === item.foodId);
      return food ? [{ food, shoppingItem: item }] : [];
    });
    if (checkedFoods.length > 0) step({ type: "stage_basket", items: checkedFoods });
  }, [basket, context, foods, shopping, step]);

  const undoEntry = (entry: SessionEntry) => {
    undoCommands(entry);
    step({ type: "undo", entryId: entry.id });
  };

  const removeEntry = (entry: SessionEntry) => {
    undoEntry(entry);
    toast({
      message: t("flows.add.removed", { name: lotName(entry.food, entry.variant) }),
      undo: () => {
        if (entry.staged) {
          step({ type: "restore_entry", entry });
        } else {
          step({
            type: "add_now",
            food: entry.food,
            units: entry.units,
            location: entry.location,
            ...(entry.barcode ? { barcode: entry.barcode } : {}),
            variant: entry.variant,
            packSize: entry.packSize,
            expiry: {
              expiresOn: entry.expiresOn,
              dateKind: entry.dateKind,
              estimated: entry.estimated,
            },
          });
        }
      },
    });
  };

  const commitDraft = () => {
    const open = stateRef.current.sheet;
    if (open.kind !== "draft") return null;
    if (open.editing && !open.editing.staged) undoEntry(open.editing);
    return step({ type: "commit" });
  };

  const close = () => {
    const open = stateRef.current.sheet;
    if (open.kind === "draft") {
      const committed = commitDraft();
      const added = stateRef.current.session.at(-1);
      const sentIds = committed?.send.map((c) => c.id) ?? [];
      if (added && !added.staged && sentIds.length > 0) {
        toast({
          message: t("add.addedOnClose", { name: lotName(open.draft.food, added.variant) }),
          undo: () => {
            for (const id of [...sentIds].reverse()) undoCommand(id);
            step({
              type: "revert",
              entryId: added.id,
              commandIds: sentIds,
              units: open.draft.units,
            });
          },
        });
      }
    }
    if (trip.mine && stateRef.current.session.some((e) => !e.undone && !e.staged)) {
      void trip.end().catch(() => undefined);
    }
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/h/$householdId", params: { householdId } });
  };

  const finishUnpack = () => {
    const checkedNonFoodItems = basket
      ? (shopping ?? []).filter((item) => item.checked && item.foodId === null)
      : [];
    const hasStaged = stateRef.current.session.some((e) => !e.undone && e.staged);
    if (hasStaged || checkedNonFoodItems.length > 0) {
      step({ type: "commit_staged", clearItems: checkedNonFoodItems });
    }
    close();
  };

  // Typing instead of scanning puts the camera away, so closing search lands on the screen Add
  // opened with.
  const typeIt = () => {
    setScanning(false);
    if (searchInput.current) searchInput.current.focus();
    else setOverlay({ kind: "search", query: "", title: "type" });
  };

  const pick = (food: FoodChoice) => {
    step({ type: "pick", food, shoppingItem: search?.shoppingItem });
    setOverlay(null);
  };

  const fromList = (item: ShoppingItem) => {
    const food = item.foodId ? foods?.find((f) => f.id === item.foodId) : undefined;
    if (!food) {
      setOverlay({ kind: "search", query: item.name, shoppingItem: item, title: "type" });
      return;
    }
    const result = step({ type: "quick_add", food, shoppingItem: item });
    const added = stateRef.current.session.at(-1);
    const sentIds = result?.send.map((c) => c.id) ?? [];
    toast({
      message: t("add.addedFromList", { name: lotName(food, item.variant) }),
      undo:
        added && sentIds.length > 0
          ? () => {
              for (const id of [...sentIds].reverse()) undoCommand(id);
              step({ type: "revert", entryId: added.id, commandIds: sentIds, units: item.units });
            }
          : undefined,
    });
  };

  const toastAdded = (message: string, since: number) => {
    const added = stateRef.current.session.slice(since);
    if (added.length === 0) return;
    toast({
      message,
      undo: () => {
        for (const entry of [...added].reverse()) undoEntry(entry);
      },
    });
  };

  /** Reads a receipt and opens its review. `upload` runs inside, so a photo that fails to
   * shrink gets the same toast as one that fails to read. */
  const readAndReview = async (status: Importing, upload: () => Promise<ReceiptUpload>) => {
    const ticket = ++latestImport.current;
    setImporting(status);
    const { kind } = status;
    try {
      const source = await upload();
      const read = await readReceipt(source);
      if (ticket !== latestImport.current) return;
      if (read.items.length === 0) toast({ message: t("add.receipt.empty") });
      else if (context) {
        const waitingId = source.kind === "waiting" ? source.id : undefined;
        setOverlay({ kind: "review", review: receiptReview(read, context), waitingId });
      }
    } catch (error) {
      if (ticket !== latestImport.current) return;
      if (kind === "waiting" && error instanceof ApiError && error.status === 404) {
        toast({ message: t("add.waiting.gone") });
        void queryClient.invalidateQueries({ queryKey: keys.waitingReceipts(householdId) });
        return;
      }
      toast({
        message: t(`add.receipt.errors.${receiptError(error, kind)}`, {
          stores: storeList(
            language,
            (kind === "photo" ? PHOTO_STORES : RECEIPT_STORES).map((store) => store.name),
          ),
        }),
      });
    } finally {
      if (ticket === latestImport.current) setImporting(null);
    }
  };

  const importPdf = (files: File[]) => {
    const file = files[0] as File;
    // The server refuses it too, but only once the upload is through, and a proxy may turn that
    // early answer into a dropped connection.
    if (file.size > MAX_RECEIPT_BYTES) {
      toast({ message: t("add.receipt.errors.receipt_too_large") });
      return;
    }
    return readAndReview({ kind: "pdf", count: 1 }, async () => ({ kind: "pdf", file }));
  };

  const importImages = (files: File[]) => {
    setOverlay(null);
    void readAndReview({ kind: "photo", count: files.length }, async () => ({
      kind: "photo",
      files: await shrinkPhotos(files),
    }));
  };
  const importScan = (photo: Blob) => {
    setOverlay(null);
    void readAndReview({ kind: "photo", count: 1 }, async () => ({
      kind: "photo",
      files: [photo],
    }));
  };

  const openWaiting = (id: string) =>
    readAndReview({ kind: "waiting", count: 1 }, async () => ({ kind: "waiting", id }));

  const openLatest = useRef(openWaiting);
  openLatest.current = openWaiting;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!receiptToOpen || !context || opened.current === receiptToOpen) return;
    opened.current = receiptToOpen;
    void openLatest.current(receiptToOpen);
    void navigate({ search: {}, replace: true });
  }, [receiptToOpen, context, navigate]);

  const changeReceipt = (event: ReceiptEvent) => {
    if (!context) return;
    setOverlay((current) =>
      current?.kind === "review"
        ? { ...current, review: receipt(current.review, event, context) }
        : current,
    );
  };

  const addReceipt = () => {
    if (overlay?.kind !== "review" || !context) return;
    const since = stateRef.current.session.length;
    const { entries, send: commands } = commitReceipt(overlay.review, context);
    send(...commands);
    if (overlay.waitingId) void throwAwayReceipt(overlay.waitingId).catch(() => undefined);
    step({ type: "added", entries });
    setOverlay(null);
    toastAdded(t("flows.quick.added", { count: addedCount(entries) }), since);
  };

  const addNewProduct = (product: NewProductAdd) => {
    const { food, location, expiry } = product;
    const barcode = newProduct?.barcode;
    const variant = newProduct?.variant;
    const shoppingItem =
      newProduct && "shoppingItem" in newProduct ? newProduct.shoppingItem : undefined;
    const open = stateRef.current.sheet;
    if (open.kind === "draft" && !open.draft.barcode) step({ type: "discard" });
    step({
      type: "add_now",
      food,
      units: newProduct?.units ?? 1,
      location,
      ...(barcode ? { barcode } : {}),
      ...(variant ? { variant } : {}),
      ...(expiry ? { expiry: { ...expiry, estimated: false } } : {}),
      ...(shoppingItem ? { shoppingItem } : {}),
      before: creationCommands(product),
    });
    setOverlay(null);
  };

  const pickExisting = (food: FoodChoice) => {
    const page = overlay?.kind === "new" ? overlay : null;
    step({
      type: "pick",
      food,
      ...(page?.shoppingItem ? { shoppingItem: page.shoppingItem } : {}),
    });
    setOverlay(null);
  };

  const addQuick = (picks: QuickPick[]) => {
    const deltas: { entryId: string; commandIds: string[]; units: number }[] = [];
    for (const { food, units } of picks) {
      const result = step({ type: "add_now", food, units });
      const entry = stateRef.current.session.at(-1);
      const commandIds = result?.send.map((c) => c.id) ?? [];
      if (entry && commandIds.length > 0) deltas.push({ entryId: entry.id, commandIds, units });
    }
    setOverlay(null);
    if (deltas.length > 0) {
      toast({
        message: t("flows.quick.added", { count: picks.reduce((sum, p) => sum + p.units, 0) }),
        undo: () => {
          for (const delta of [...deltas].reverse()) {
            for (const id of [...delta.commandIds].reverse()) undoCommand(id);
            step({ type: "revert", ...delta });
          }
        },
      });
    }
  };

  const saveDate = (expiresOn: IsoDate, dateKind: DateKind) => {
    step({ type: "set_expiry", expiresOn, dateKind });
    setOverlay(null);
  };

  const live = state.session.filter((e) => !e.undone);
  const committedSession = state.session.filter((e) => !e.staged);
  const stagedUnits = live.reduce((sum, e) => sum + (e.staged ? e.units : 0), 0);
  const checkedNonFood = basket
    ? (shopping ?? []).filter((item) => item.checked && item.foodId === null)
    : [];
  const count = addedCount(state.session);
  const fromYourList = live.filter((e) => e.fromList).length;
  const stillOnList = (shopping ?? []).filter(
    (item) =>
      !(basket && item.checked && item.foodId === null) &&
      !live.some(
        (e) =>
          e.shoppingItems?.some((listed) => listed.id === item.id) ||
          (item.foodId !== null &&
            e.food.id === item.foodId &&
            (e.variant ?? null) === (item.variant ?? null)),
      ),
  );
  const pill =
    fromYourList > 0
      ? t("flows.add.fromList", {
          count: fromYourList,
          total: fromYourList + stillOnList.length,
        })
      : t("add.added", { count });
  const draft = state.sheet.kind === "draft" ? state.sheet.draft : null;
  const editing = state.sheet.kind === "draft" ? (state.sheet.editing ?? null) : null;
  const dated = dating && draft ? { ...draft, estimated: !draft.expiryTouched } : null;
  const fixing =
    overlay?.kind === "notThis" ? state.session.find((e) => e.id === overlay.id) : undefined;
  const fixingNew =
    overlay?.kind === "fixNew"
      ? {
          entry: state.session.find((e) => e.id === overlay.id),
          name: overlay.name,
        }
      : null;
  const fixingTarget = fixing ?? fixingNew?.entry;
  const fixingName = fixingTarget
    ? (fixingTarget.variant ?? codeTail(fixingTarget.barcode ?? ""))
    : "";
  /** Moves the row's lot to `food` and links its code there, with undo in the toast. */
  const fixEntry = (entry: SessionEntry, food: FoodChoice) => {
    setOverlay(null);
    if (food.id === entry.food.id) return;
    step({ type: "set_entry_food", entryId: entry.id, food });
    const command = stateRef.current.session.find((e) => e.id === entry.id)?.commands.at(-1);
    toast({
      message: t("fix.moved", { name: fixingName, food: name(food.names) }),
      undo: () => {
        if (command) undoCommand(command);
        step({ type: "restore_entry", entry });
      },
    });
  };
  const onList = (food: FoodChoice) =>
    (draft?.shoppingItem !== null && draft?.food.id === food.id) ||
    (shopping ?? []).some((item) => item.foodId === food.id && !item.checked);

  if (review && household) {
    return (
      <ReceiptList
        rows={review.rows}
        pendingCreates={review.pendingCreates}
        missing={review.missing}
        householdId={householdId}
        locations={household.locations}
        onChange={changeReceipt}
        onAdd={addReceipt}
        onClose={() => setOverlay(null)}
      />
    );
  }

  return (
    <div className="unpack-page overflow-hidden bg-cam text-white">
      {waiting.length > 0 && !draft && (
        <div
          inert={scanningReceipt}
          className="max-h-[40dvh] shrink-0 overflow-y-auto px-4 pt-[max(12px,env(safe-area-inset-top))] pb-3"
        >
          <WaitingReceipts
            householdId={householdId}
            onReview={(receipt) => void openWaiting(receipt.id)}
          />
        </div>
      )}
      <div
        inert={scanningReceipt}
        className={`relative shrink-0 pt-[env(safe-area-inset-top)] transition-[height] duration-200 ${!scanning ? "h-[calc(84px+env(safe-area-inset-top))]" : draft ? "h-[min(350px,44dvh)]" : "h-[min(290px,38dvh)]"}`}
      >
        {scanning && (
          <CameraView
            videoRef={video}
            status={camera.status}
            flash={flash}
            compact={!draft}
            onWake={camera.wake}
          />
        )}

        <div className="absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={close}
            aria-label={t("add.close")}
            className="pressable flex size-11 items-center justify-center rounded-full bg-black/40"
          >
            <Icon name="close" size={22} />
          </button>
          {!scanning && state.session.length === 0 && (
            <h1 className="app-display absolute inset-x-14 text-center text-2xl">
              {t("tabs.unpack")}
            </h1>
          )}
          <button
            type="button"
            onClick={() => setOverlay({ kind: "session" })}
            disabled={state.session.length === 0}
            aria-live="polite"
            className={`pressable inline-flex h-9 items-center gap-1.5 rounded-full bg-[#e2ece3] px-3.5 text-sm font-extrabold text-[#1f4d36] transition-opacity duration-150 ${state.session.length === 0 ? "invisible opacity-0" : "opacity-100"}`}
          >
            <Icon name="check" size={16} />
            <span key={pill} className="motion-safe:animate-[fade-in_180ms_ease-out]">
              {pill}
            </span>
          </button>
        </div>

        {scanning && (
          <p className="absolute inset-x-4 bottom-[30px] m-0 text-center text-sm font-semibold text-[#e8ece8]">
            {camera.struggling ? (
              <button
                type="button"
                onClick={typeIt}
                className="inline-flex min-h-8 items-center gap-1 rounded-full bg-black/45 px-3 font-bold"
              >
                {t("add.struggling")}
                <Icon name="chevronRight" size={16} />
              </button>
            ) : camera.status === "live" && live.length > 0 && !draft ? (
              t("flows.add.keepScanning")
            ) : (
              statusLine(camera.status, t)
            )}
          </p>
        )}
      </div>

      <section
        inert={scanningReceipt}
        aria-label={draft ? t("add.sheetLabel") : t("flows.add.scanned")}
        className="relative -mt-2 flex min-h-0 flex-1 flex-col rounded-t-[28px] bg-canvas text-ink"
      >
        <SheetHandle scanning={scanning} onScanning={setScanning} />
        {search ? (
          <section
            aria-label={t(`add.searchTitle.${search.title}`)}
            className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]"
          >
            <FoodSearchPanel
              householdId={householdId}
              initialQuery={search.query}
              title={t(`add.searchTitle.${search.title}`)}
              onPick={pick}
              newName={search.title === "notThis" ? (draft?.productName ?? undefined) : undefined}
              onCreate={(text) => {
                setOverlay({
                  kind: "new",
                  barcode: draft?.barcode ?? null,
                  name: text,
                  units: draft?.units ?? search.shoppingItem?.units ?? 1,
                  shoppingItem: search.shoppingItem,
                });
              }}
              onClose={() => setOverlay(null)}
            />
          </section>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
            <p role="status" className="mx-0 -my-2 flex flex-col items-end empty:hidden">
              {importing && (
                <span className="mt-2 inline-flex items-center gap-2 rounded-xl bg-chip px-3 py-2 text-sm font-extrabold text-brand-ink">
                  <span
                    aria-hidden="true"
                    className="size-4 shrink-0 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin"
                  />
                  {importing.kind === "photo"
                    ? t("add.receipt.readingPhotos", { count: importing.count })
                    : t("add.receipt.reading")}
                </span>
              )}
            </p>
            {draft ? (
              <DraftForm
                householdId={householdId}
                draft={draft}
                locations={household?.locations ?? []}
                bump={bump}
                onList={onList(draft.food)}
                onEdit={step}
                onNotThis={() => setOverlay({ kind: "search", query: "", title: "notThis" })}
                onSetDate={() => setOverlay({ kind: "date" })}
                actions={
                  <div className="flex gap-2">
                    <button
                      type="button"
                      aria-label={editing ? t("common.cancel") : t("add.discard")}
                      onClick={() => step({ type: "discard" })}
                      className="pressable flex size-[58px] shrink-0 items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card text-ink-3"
                    >
                      <Icon name="close" size={22} />
                    </button>
                    {editing && (
                      <button
                        type="button"
                        aria-label={t("add.discard")}
                        onClick={() => {
                          undoEntry(editing);
                          step({ type: "discard" });
                        }}
                        className="pressable flex size-[58px] shrink-0 items-center justify-center rounded-[18px] border-[1.5px] border-line bg-card text-danger"
                      >
                        <Icon name="bin" size={22} />
                      </button>
                    )}
                    <PrimaryButton
                      size="lg"
                      icon={editing ? "check" : "plus"}
                      onClick={commitDraft}
                    >
                      {editing ? t("common.save") : t("add.addNext")}
                    </PrimaryButton>
                  </div>
                }
              />
            ) : state.sheet.kind === "resolving" ? (
              <Resolving />
            ) : (
              <>
                {live.length === 0 && (
                  <p className="m-0 text-[15px] font-semibold text-ink-2 [@media(max-height:36rem)]:hidden">
                    {t("add.emptyHint")}
                  </p>
                )}
                <InlineFoodSearch
                  householdId={householdId}
                  inputRef={searchInput}
                  onSearching={setSearching}
                  onFocus={() => setScanning(false)}
                  onPick={(food) => step({ type: "pick", food })}
                  onCreate={(text) =>
                    setOverlay({ kind: "new", barcode: null, name: text, units: 1 })
                  }
                >
                  {live.length > 0 && (
                    <UnpackList
                      entries={state.session}
                      onEdit={(entry) => step({ type: "edit_entry", entryId: entry.id })}
                      onNotThis={(entry) => setOverlay({ kind: "notThis", id: entry.id })}
                      onRemove={removeEntry}
                    />
                  )}
                  {stillOnList.length > 0 && (
                    <ListChips
                      title={t(live.length > 0 ? "flows.add.stillOnList" : "flows.add.yourList")}
                      items={stillOnList}
                      onPick={fromList}
                    />
                  )}
                  <fieldset aria-label={t("add.frequent")} className="m-0 min-w-0 border-0 p-0">
                    <h2 className="mx-1 mt-0 mb-2 text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
                      {t("add.frequent")}
                    </h2>
                    {foods ? (
                      <FoodGrid
                        foods={foods}
                        limit={12}
                        onPick={(food) => step({ type: "pick", food })}
                      />
                    ) : (
                      <FoodGridSkeleton />
                    )}
                  </fieldset>
                  <button
                    type="button"
                    onClick={() => setOverlay({ kind: "quick" })}
                    className="pressable flex min-h-12 items-center justify-center gap-2 rounded-[14px] border-[1.5px] border-line bg-card text-[15px] font-extrabold text-brand-ink"
                  >
                    <Icon name="plus" size={18} />
                    {t("flows.add.quickAdd")}
                  </button>
                  {(live.length > 0 || checkedNonFood.length > 0) && (
                    <div className="sticky bottom-0 mt-auto shrink-0">
                      <PrimaryButton icon="check" onClick={finishUnpack}>
                        {stagedUnits > 0
                          ? t("flows.add.addStaged", { count: stagedUnits })
                          : t("flows.add.doneUnpacking")}
                      </PrimaryButton>
                    </div>
                  )}
                </InlineFoodSearch>
              </>
            )}
          </div>
        )}
        {!draft && !search && state.sheet.kind !== "resolving" && (
          // Slides down while the search field is in use, so the matches get the room.
          <div
            className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${searching ? "grid-rows-[0fr]" : "grid-rows-[1fr]"}`}
            inert={searching}
          >
            <div className="min-h-0 overflow-hidden">
              <ReceiptDock
                householdId={householdId}
                mailPrompt={household?.getsReceiptMail === false && waiting.length === 0}
                hasItems={live.length > 0}
                scanning={scanning}
                busy={importing !== null}
                onScanning={setScanning}
                onPdf={importPdf}
                onPhoto={() => setOverlay({ kind: "scan" })}
              />
            </div>
          </div>
        )}
      </section>

      {household && newProduct && (
        <NewProduct
          key={newProduct.barcode ?? newProduct.name}
          householdId={householdId}
          barcode={newProduct.barcode}
          initialName={newProduct.name}
          initialCategory={newProduct.category ?? null}
          locations={household.locations}
          onBack={() => {
            if (stateRef.current.sheet.kind === "unknown") step({ type: "discard" });
            setOverlay(null);
          }}
          onPickExisting={pickExisting}
          onAdd={addNewProduct}
        />
      )}
      {household && overlay?.kind === "quick" && (
        <QuickAdd
          householdId={householdId}
          locations={household.locations}
          onBack={() => setOverlay(null)}
          onAdd={addQuick}
          onCreate={(name) => setOverlay({ kind: "new", barcode: null, name, units: 1 })}
        />
      )}
      {scanningReceipt && (
        <ReceiptScanner
          onPhoto={importScan}
          onFiles={importImages}
          onClose={() => setOverlay(null)}
        />
      )}
      {overlay?.kind === "session" && (
        <SessionList
          entries={committedSession}
          onUndo={undoEntry}
          onClose={() => setOverlay(null)}
        />
      )}
      {fixing && (
        <FoodSearch
          householdId={householdId}
          initialQuery=""
          title={t("fix.title", { name: fixingName })}
          onPick={(food) => fixEntry(fixing, food)}
          onCreate={(text) => setOverlay({ kind: "fixNew", id: fixing.id, name: text })}
          onClose={() => setOverlay(null)}
        />
      )}
      {household && fixingNew?.entry && (
        <NewProduct
          householdId={householdId}
          barcode={null}
          initialName={fixingNew.name}
          locations={household.locations}
          backLabel={t("common.back")}
          submitLabel={t("flows.manual.createAndUse")}
          showDate={false}
          onBack={() => setOverlay({ kind: "notThis", id: fixingNew.entry?.id ?? "" })}
          onPickExisting={(food) => fixingNew.entry && fixEntry(fixingNew.entry, food)}
          onAdd={(product) => {
            if (!fixingNew.entry) return;
            send(...creationCommands(product));
            fixEntry(fixingNew.entry, product.food);
          }}
        />
      )}
      {dated && (
        <SetDateSheet
          name={lotName(dated.food, dated.variant)}
          current={{ expiresOn: dated.expiresOn, dateKind: dated.dateKind }}
          estimated={dated.estimated}
          onSave={(choice) => saveDate(choice.expiresOn, choice.dateKind)}
          onClose={() => setOverlay(null)}
        />
      )}
    </div>
  );
}

function statusLine(status: CameraStatus, t: TFunction): string {
  if (status === "live") return t("add.camera.live");
  if (status === "starting") return t("add.camera.starting");
  return "";
}

/**
 * The grab bar on top of the sheet: dragged up it hides the camera, dragged down it shows it, and a
 * tap or Enter switches between the two.
 */
function SheetHandle({
  scanning,
  onScanning,
}: {
  scanning: boolean;
  onScanning: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const from = useRef<number | null>(null);
  const dragged = useRef(false);
  return (
    <button
      type="button"
      aria-label={t(scanning ? "add.hideCamera" : "add.showCamera")}
      onPointerDown={(event) => {
        from.current = event.clientY;
        dragged.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={(event) => {
        if (from.current === null) return;
        const dy = event.clientY - from.current;
        from.current = null;
        if (Math.abs(dy) < DRAG_PX) return;
        dragged.current = true;
        onScanning(dy > 0);
      }}
      onClick={() => {
        if (dragged.current) dragged.current = false;
        else onScanning(!scanning);
      }}
      className="flex h-6 w-full shrink-0 touch-none items-end justify-center"
    >
      <span className="h-[5px] w-10 rounded-[3px] bg-bar-off" />
    </button>
  );
}

// How far the grab bar has to move to count as a drag and not a tap.
const DRAG_PX = 24;

function CameraView({
  videoRef,
  status,
  flash,
  compact,
  onWake,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: CameraStatus;
  flash: number;
  compact: boolean;
  onWake: () => void;
}) {
  const { t } = useTranslation();
  const [green, setGreen] = useState(false);
  useEffect(() => {
    if (flash === 0) return;
    setGreen(true);
    const timer = setTimeout(() => setGreen(false), 650);
    return () => clearTimeout(timer);
  }, [flash]);
  const live = status === "live";
  const blocked = status === "denied" || status === "unavailable" || status === "failed";
  const corner = `absolute size-7 border-4 transition-colors duration-150 ${green ? "border-[#7fe0a6]" : "border-white"}`;

  return (
    <div className="absolute inset-0 overflow-hidden bg-cam-2">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_35%,#3a403a_0%,#2a302b_70%)]"
      />
      <video
        ref={videoRef}
        muted
        playsInline
        className={`absolute inset-0 size-full object-cover transition-opacity duration-200 ${live ? "opacity-100" : "opacity-0"}`}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,.45),transparent_30%,transparent_55%,rgba(0,0,0,.6))]"
      />
      {blocked ? (
        <CameraBlocked status={status} onRetry={onWake} />
      ) : status === "asleep" ? (
        <div className="absolute inset-x-6 top-[72px] flex flex-col items-center gap-3 text-center">
          <Icon name="pause" size={28} />
          <p className="m-0 text-sm font-semibold">{t("add.camera.asleep")}</p>
          <button
            type="button"
            onClick={onWake}
            className="pressable min-h-11 rounded-full bg-white px-4 font-extrabold text-[#1f4d36]"
          >
            {t("add.camera.wake")}
          </button>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className={`absolute top-[calc(env(safe-area-inset-top)+76px)] left-1/2 -translate-x-1/2 rounded-2xl transition-[height,width,box-shadow] duration-150 ${compact ? "h-[84px] w-[210px]" : "h-[118px] w-[240px]"} ${green ? "shadow-[0_0_0_9999px_rgba(46,106,76,.18),0_0_28px_rgba(127,224,166,.55)]" : ""}`}
        >
          <span className={`${corner} top-0 left-0 rounded-tl-[14px] border-r-0 border-b-0`} />
          <span className={`${corner} top-0 right-0 rounded-tr-[14px] border-b-0 border-l-0`} />
          <span className={`${corner} bottom-0 left-0 rounded-bl-[14px] border-t-0 border-r-0`} />
          <span className={`${corner} right-0 bottom-0 rounded-br-[14px] border-t-0 border-l-0`} />
          <span
            className={`absolute inset-x-[18px] top-1/2 h-0.5 -translate-y-1/2 rounded-sm transition-colors duration-150 ${green ? "bg-[#7fe0a6]" : live ? "bg-[#9fd3b4]" : "bg-white/30"}`}
          />
        </div>
      )}
    </div>
  );
}

function Resolving() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4" aria-busy="true">
      <div className="flex animate-skeleton items-center gap-3.5">
        <span className="size-14 rounded-[14px] bg-chip" />
        <span className="flex flex-1 flex-col gap-2">
          <span className="h-5 w-1/2 rounded bg-chip" />
          <span className="h-3.5 w-2/3 rounded bg-chip" />
        </span>
      </div>
      <p className="m-0 text-sm font-semibold text-ink-2">{t("add.resolving")}</p>
    </div>
  );
}

function ListChips({
  title,
  items,
  onPick,
}: {
  title: string;
  items: readonly ShoppingItem[];
  onPick: (item: ShoppingItem) => void;
}) {
  return (
    <fieldset aria-label={title} className="m-0 min-w-0 border-0 p-0">
      <div className="mx-1 mb-2 flex justify-between text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
        <span>{title}</span>
        <span>{items.length}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onPick(item)}
            className="pressable inline-flex min-h-9 items-center gap-1 whitespace-nowrap rounded-full border-[1.5px] border-line border-dashed bg-card px-3.5 text-sm font-bold text-ink-3"
          >
            {item.name}
            {item.units > 1 && ` ×${item.units}`}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function UnpackList({
  entries,
  onEdit,
  onNotThis,
  onRemove,
}: {
  entries: readonly SessionEntry[];
  onEdit: (entry: SessionEntry) => void;
  /** The newest row, when a remembered code added it unseen, offers "Nicht das?". */
  onNotThis: (entry: SessionEntry) => void;
  onRemove: (entry: SessionEntry) => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const lotKind = useLotKind();
  const line = useExpiryLine();
  const live = [...entries].filter((e) => !e.undone).reverse();
  const allStaged = live.length > 0 && live.every((e) => e.staged);
  const latest = live[0]?.staged ? undefined : live[0]?.id;

  return (
    <div className="flex flex-col gap-1.5">
      <h2 className="mx-1 mt-0 mb-0.5 flex justify-between text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
        <span>{t(allStaged ? "flows.add.fromBasket" : "flows.add.scanned")}</span>
        <span>{live.length}</span>
      </h2>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {live.map((entry) => {
          const foodName = lotName(entry.food, entry.variant);
          const meta = [lotKind(entry.food, entry.variant), ...line(entry), entry.location.name]
            .filter(Boolean)
            .join(" · ");
          const isLatest = entry.id === latest;
          const unnamed = variantMissing(entry.food, entry.variant);
          const fixable = isLatest && entry.remembered && !unnamed;
          return (
            <li
              key={entry.id}
              className={`flex min-h-14 items-center gap-1 rounded-[14px] border-[1.5px] bg-card pr-1.5 ${isLatest ? "border-brand" : "border-transparent"}`}
            >
              <button
                type="button"
                onClick={() => onEdit(entry)}
                className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-3 py-1.5 pr-1 pl-3 text-left"
              >
                <Tile
                  short={entry.food.short}
                  icon={entry.food.icon}
                  tile={entry.food.tile}
                  size="md"
                  homemade={entry.food.homemade}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1 font-extrabold">
                    <span className="truncate">{foodName}</span>
                    {entry.units > 1 && (
                      <span className="text-sm text-brand-ink">×{entry.units}</span>
                    )}
                  </span>
                  <span className="mt-0.5 flex min-w-0 gap-1 text-xs font-semibold text-ink-2">
                    <span className="min-w-0 truncate">{meta}</span>
                    {/* Read after the details, as on the other rows; shown first, so it fits. */}
                    {isLatest && !unnamed && (
                      <span className="order-first inline-flex shrink-0 items-center gap-0.5 font-extrabold text-brand-ink">
                        <Icon name="check" size={12} />
                        {t("flows.add.justNow")} ·
                      </span>
                    )}
                  </span>
                </span>
                {unnamed ? (
                  <VariantMissing />
                ) : !isLatest && entry.estimated ? (
                  <span className="inline-flex min-h-11 shrink-0 items-center text-[13px] font-extrabold text-brand-ink">
                    {t("flows.setDate.setDate")}
                  </span>
                ) : null}
              </button>
              {fixable && (
                <button
                  type="button"
                  onClick={() => onNotThis(entry)}
                  aria-label={t("fix.notThis", { food: lotName(entry.food, null) })}
                  className="pressable inline-flex min-h-11 shrink-0 items-center rounded-xl bg-brand-soft px-3 text-[13px] font-extrabold text-brand-ink"
                >
                  {t("add.notThis")}
                </button>
              )}
              <button
                type="button"
                onClick={() => onRemove(entry)}
                aria-label={t("flows.add.removeEntry", { name: foodName })}
                className="pressable flex size-11 shrink-0 items-center justify-center rounded-xl text-ink-3 hover:text-danger-ink"
              >
                <Icon name="bin" size={18} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function SessionList({
  entries,
  onUndo,
  onClose,
}: {
  entries: readonly SessionEntry[];
  onUndo: (entry: SessionEntry) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const line = useExpiryLine();
  return (
    <Sheet label={t("flows.add.scanned")} onClose={onClose}>
      <div className="flex items-center justify-between">
        <h2 className="m-0 text-xl font-extrabold">{t("flows.add.scanned")}</h2>
        <button
          type="button"
          onClick={onClose}
          className="min-h-11 rounded-xl px-2 font-extrabold text-brand-ink"
        >
          {t("common.done")}
        </button>
      </div>
      <ul className="m-0 flex list-none flex-col overflow-y-auto rounded-2xl bg-card p-0">
        {[...entries].reverse().map((entry) => (
          <li
            key={entry.id}
            className="flex min-h-14 items-center gap-3 border-divider border-t px-3.5 first:border-t-0"
          >
            <Tile
              short={entry.food.short}
              icon={entry.food.icon}
              tile={entry.food.tile}
              size="md"
              homemade={entry.food.homemade}
              count={entry.units}
            />
            <span className={`min-w-0 flex-1 ${entry.undone ? "text-ink-2 line-through" : ""}`}>
              <span className="block line-clamp-2 break-words hyphens-auto font-bold leading-snug">
                {lotName(entry.food, entry.variant)}
              </span>
              <span className="block truncate text-xs font-semibold text-ink-2">
                {[...line(entry), entry.location.name].join(" · ")}
              </span>
            </span>
            {entry.undone ? (
              <span className="text-xs font-bold text-ink-2">{t("add.undone")}</span>
            ) : (
              <button
                type="button"
                onClick={() => onUndo(entry)}
                className="pressable inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-sm font-extrabold text-brand-ink"
              >
                <Icon name="undo" size={16} />
                {t("common.undo")}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

const DOCK_PRIMARY =
  "pressable flex cursor-pointer items-center justify-center gap-2 rounded-[18px] bg-brand font-extrabold text-white has-[:disabled]:cursor-default has-[:disabled]:opacity-50 has-[:focus-visible]:outline-2";
const DOCK_QUIET =
  "pressable flex items-center justify-center gap-2 rounded-2xl bg-card font-extrabold text-ink disabled:opacity-50 aria-pressed:bg-brand-soft aria-pressed:text-brand-ink";

/**
 * The ways in, in the thumb zone. Until a member's mail has arrived, a row asks to set up eBons
 * by mail, which need no tap at all. Then the eBon PDF, which adds a whole shop at once. Once
 * something is added or the camera is on, the dock shrinks to one row so the list keeps the room.
 */
function ReceiptDock({
  householdId,
  mailPrompt,
  hasItems,
  scanning,
  busy,
  onScanning,
  onPdf,
  onPhoto,
}: {
  householdId: string;
  /** Asks to set up eBons by mail, until a member's mail has arrived. */
  mailPrompt: boolean;
  hasItems: boolean;
  scanning: boolean;
  busy: boolean;
  onScanning: (on: boolean) => void;
  onPdf: (files: File[]) => void;
  onPhoto: () => void;
}) {
  const { t } = useTranslation();
  const hint = useId();
  const compact = scanning || hasItems;
  const pdf = (className: string, label: string) => (
    <PdfInput label={label} hint={hint} disabled={busy} onFile={onPdf} className={className} />
  );
  const barcode = (className: string) => (
    <button
      type="button"
      aria-pressed={scanning}
      onClick={() => onScanning(!scanning)}
      className={className}
    >
      <Icon name="scan" size={20} />
      {t("add.scanBarcode")}
    </button>
  );
  const photo = (className: string) => (
    <button
      type="button"
      aria-describedby={hint}
      disabled={busy}
      onClick={onPhoto}
      className={className}
    >
      <Icon name="camera" size={20} />
      {t("add.receipt.photo")}
    </button>
  );
  return (
    <div className="shrink-0 border-line border-t bg-canvas px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
      <p id={hint} className="sr-only">
        {t("add.receipt.hint")}
      </p>
      {compact ? (
        <div className="grid grid-cols-[1fr_1.3fr_1fr] gap-2">
          {barcode(`${DOCK_QUIET} min-h-14 flex-col gap-0.5 text-[13px]`)}
          {pdf(
            `${DOCK_PRIMARY} min-h-14 flex-col gap-0.5 text-[13px]`,
            t("add.receipt.importShort"),
          )}
          {photo(`${DOCK_QUIET} min-h-14 flex-col gap-0.5 text-[13px]`)}
        </div>
      ) : (
        <div className="receipt-options flex flex-col gap-2">
          {mailPrompt && (
            <Link
              to="/h/$householdId/settings"
              params={{ householdId }}
              className="pressable flex min-h-12 items-center gap-2.5 rounded-2xl border border-brand bg-brand-soft px-3.5 text-brand-ink"
            >
              <Icon name="mail" size={20} />
              <span className="flex-1 text-[15px] font-extrabold">
                {t("add.receipt.mailTitle")}
              </span>
              <span className="text-[13px] font-bold">{t("add.receipt.mailSetUp")}</span>
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
          {pdf(`${DOCK_PRIMARY} min-h-14 text-[17px]`, t("add.receipt.import"))}
          <div className="flex justify-center py-1 [@media(max-height:36rem)]:hidden">
            <ReceiptStores />
          </div>
          <div className="grid grid-cols-2 gap-2">
            {barcode(`${DOCK_QUIET} min-h-14 text-[15px]`)}
            {photo(`${DOCK_QUIET} min-h-14 text-[15px]`)}
          </div>
        </div>
      )}
    </div>
  );
}

/** A button that opens a file picker for a receipt PDF. */
function PdfInput({
  label,
  hint,
  disabled,
  onFile,
  className,
}: {
  label: string;
  hint: string;
  disabled: boolean;
  onFile: (files: File[]) => void;
  className: string;
}) {
  const { t } = useTranslation();
  return (
    <label className={className}>
      <Icon name="receipt" size={20} />
      {label}
      <input
        type="file"
        accept="application/pdf"
        aria-label={t("add.receipt.import")}
        aria-describedby={hint}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) onFile(files);
        }}
      />
    </label>
  );
}
