import {
  createFileRoute,
  useBlocker,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { LeaveSheet, UnpackHeader } from "../../../add/AddPage";
import { CameraView, SheetHandle, statusLine } from "../../../add/BarcodeCamera";
import { DraftForm } from "../../../add/DraftForm";
import {
  FoodGrid,
  FoodGridSkeleton,
  FoodSearch,
  FoodSearchPanel,
  InlineFoodSearch,
} from "../../../add/FoodSearch";
import { primeAudio, scanFeedback } from "../../../add/feedback";
import { NewProduct, type NewProductAdd } from "../../../add/NewProduct";
import { DesktopReceiptPanel, ReceiptDock } from "../../../add/ReceiptDock";
import { ReceiptImportOverlay } from "../../../add/ReceiptImportOverlay";
import { ReceiptList } from "../../../add/ReceiptList";
import { ReceiptScanner } from "../../../add/ReceiptScanner";
import {
  commitReceipt,
  type ReceiptEvent,
  type ReceiptReview,
  receipt,
  receiptReview,
  reviewedLines,
} from "../../../add/receipt";
import { classifyReceiptFiles } from "../../../add/receiptFiles";
import { SharedReceiptIntake } from "../../../add/SharedReceiptIntake";
import { ListChips, SessionList, UnpackList } from "../../../add/UnpackLists";
import {
  addedCount,
  initialUnpack,
  isRepeat,
  type SessionEntry,
  type UnpackContext,
  type UnpackEvent,
  unpack,
  unpackProgress,
} from "../../../add/unpack";
import { useCamera } from "../../../add/useCamera";
import { useFileDrop } from "../../../add/useFileDrop";
import { useReceiptImport } from "../../../add/useReceiptImport";
import { type PreviousReview, useReceiptMoves } from "../../../add/useReceiptMoves";
import { WaitingReceipts } from "../../../add/WaitingReceipts";
import { creationCommands, newId, nowIso } from "../../../data/commands";
import { codeTail } from "../../../data/map";
import {
  useCommands,
  useFoods,
  useHousehold,
  useResolveBarcode,
  useReviewCapture,
  useShopping,
  useThrowAwayReceipt,
  useTrips,
  useWaitingReceipts,
} from "../../../data/queries";
import type { Command } from "../../../data/speis";
import { clearShare, type ShareSearch, saveShare, shareSearch } from "../../../pwa/sharedReceipt";
import { Icon } from "../../../ui/Icon";
import {
  type Category,
  type DateKind,
  type FoodChoice,
  type IsoDate,
  predictionAt,
  type ShoppingItem,
  UNEXPLAINED,
} from "../../../ui/model";
import { PrimaryButton, useLotName, useName, useToday } from "../../../ui/parts";
import { SetDateSheet } from "../../../ui/SetDateSheet";
import { SyncStatus } from "../../../ui/SyncStatus";
import { useLearnedMessage, useToast } from "../../../ui/toast";

// Keep camera shortcuts in navigation state so opening a shared URL never requests the camera.
type AddMode = "photo" | "barcode" | "search";
declare module "@tanstack/react-router" {
  interface HistoryState {
    addMode?: AddMode;
    confirmedShare?: { shareId: string; householdId: string };
  }
}

/** `receipt` opens a receipt that arrived by email; `basket` pre-loads checked shopping items; `shared` consumes files handed off by the PWA share target. */
type AddSearch = ShareSearch & { receipt?: string; basket?: boolean };

const isFlag = (value: unknown) => value === true || value === "true" || value === "1";

export const Route = createFileRoute("/h/$householdId/add")({
  component: AddRoute,
  validateSearch: (search: Record<string, unknown>): AddSearch => ({
    ...(typeof search.receipt === "string" ? { receipt: search.receipt } : {}),
    ...(isFlag(search.basket) ? { basket: true } : {}),
    ...shareSearch(search),
  }),
});

/** Only mount the add tools once the entry is safe for reload and overlay history. */
function AddRoute() {
  const { householdId } = Route.useParams();
  const previousReview = useRef<PreviousReview | null>(null);
  const shortcut = useLocation({ select: (location) => location.state.addMode });
  const [mode, setMode] = useState<AddMode | "default" | null>(shortcut ? null : "default");

  useLayoutEffect(() => {
    if (mode !== null) return;
    try {
      const next = { ...window.history.state };
      delete next.addMode;
      window.history.replaceState(next, "");
      setMode(shortcut ?? "default");
    } catch {
      // If the browser disallows history writes, leave the camera off.
      setMode("default");
    }
  }, [mode, shortcut]);

  return mode === null ? null : (
    <Unpack key={householdId} mode={mode} previousReview={previousReview} />
  );
}

type Search = {
  query: string;
  shoppingItem?: ShoppingItem;
  title: "type" | "notThis" | "unknown";
};

/** What covers the scanner. One at a time: opening one closes the one before. */
type Overlay =
  | {
      kind: "new";
      barcode: string | null;
      name: string;
      units: number;
      category?: Category | null;
      variant?: string | null;
      shoppingItem?: ShoppingItem;
    }
  | { kind: "review"; review: ReceiptReview; waitingId?: string; confirmingDiscard?: boolean }
  | { kind: "scan"; initialFile?: File }
  | ({ kind: "search" } & Search)
  | { kind: "session" }
  | { kind: "date" }
  /** "Nicht das?" on a row a remembered code added. */
  | { kind: "notThis"; id: string }
  /** Creating a new food from "Nicht das?" on a remembered scan. */
  | { kind: "fixNew"; id: string; name: string };

function Unpack({
  mode,
  previousReview,
}: {
  mode: AddMode | "default";
  previousReview: RefObject<PreviousReview | null>;
}) {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { receipt: receiptToOpen, basket, shared, shareId = "" } = Route.useSearch();
  const confirmedShare = useLocation({ select: (location) => location.state.confirmedShare });
  const navigate = useNavigate({ from: Route.fullPath });
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const toast = useToast();
  const learned = useLearnedMessage(householdId);
  const name = useName();
  const lotName = useLotName();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const foods = useFoods(householdId).data;
  const shopping = useShopping(householdId).data;
  const trip = useTrips(householdId);
  const { send, undo: undoCommand } = useCommands(householdId);
  const resolve = useResolveBarcode(householdId);
  const waiting = useWaitingReceipts(householdId).data ?? [];
  const throwAwayReceipt = useThrowAwayReceipt(householdId);
  const reviewCapture = useReviewCapture(householdId);

  const [state, setState] = useState(initialUnpack);
  const stateRef = useRef(initialUnpack);
  const [overlay, setOverlay] = useState<Overlay | null>(
    mode === "photo" ? { kind: "scan" } : null,
  );
  // The camera stays off until someone asks to scan: most adds come from the grid or a receipt.
  const [scanning, setScanning] = useState(mode === "barcode");
  // What is typed in the search field on the empty sheet, which searches in place.
  const [searching, setSearching] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const receiptInput = useRef<HTMLInputElement>(null);
  const desktopReceiptInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (mode === "search") searchInput.current?.focus();
  }, [mode]);
  const stagedBasket = useRef(false);
  const leavingReceipt = useRef(false);
  const [flash, setFlash] = useState(0);
  const [bump, setBump] = useState(0);
  const listedFoodIds = useMemo(
    () => new Set((shopping ?? []).flatMap((item) => (item.foodId ? [item.foodId] : []))),
    [shopping],
  );
  const video = useRef<HTMLVideoElement>(null);
  const reviewing = overlay?.kind === "review";
  const hasReceiptRows = reviewing && overlay.review.rows.length > 0;
  const search = overlay?.kind === "search" ? overlay : null;
  const dating = overlay?.kind === "date";
  /** A receipt list or the receipt scanner in place of the camera: it pauses and nothing reads. */
  const scanningReceipt = overlay?.kind === "scan";
  const covered = reviewing || scanningReceipt;
  const hasStaged = () => stateRef.current.session.some((entry) => entry.staged && !entry.undone);
  const forgetShare = () => {
    if (shared && shareId) void clearShare(shareId).catch(() => undefined);
  };
  const moves = useReceiptMoves(
    householdId,
    previousReview,
    () => {
      forgetShare();
      if (hasStaged()) {
        setOverlay(null);
        if (shared) void navigate({ search: {}, replace: true });
      }
    },
    hasStaged(),
  );
  const blocker = useBlocker({
    disabled: !hasReceiptRows && !hasStaged(),
    withResolver: true,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
  });
  const modalOpen =
    !!moves.sheet ||
    blocker.status === "blocked" ||
    overlay !== null ||
    state.sheet.kind === "unknown";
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
      undo: () => step({ type: entry.staged ? "restore_entry" : "re_add", entry }),
    });
  };

  const commitDraft = () => {
    const open = stateRef.current.sheet;
    if (open.kind !== "draft") return null;
    if (open.editing && !open.editing.staged) undoEntry(open.editing);
    return step({ type: "commit" });
  };

  const learnedByAdding = (sent: readonly Command[] = []) =>
    learned(sent.find((command) => command.type === "add"));

  const addLabel = (barcode: string | null) => t(barcode ? "add.addNext" : "common.add");

  const addDraft = () => {
    const message = learnedByAdding(commitDraft()?.send);
    if (message) toast({ message });
  };

  const navigateAway = (options?: { ignoreBlocker: boolean }) => {
    if (canGoBack) router.history.back(options);
    else void router.navigate({ to: "/h/$householdId", params: { householdId }, ...options });
  };

  const saveAndLeave = () => {
    document.documentElement.style.removeProperty("--toast-offset");
    const open = stateRef.current.sheet;
    if (open.kind === "draft") {
      const committed = commitDraft();
      const added = stateRef.current.session.at(-1);
      const sentIds = committed?.send.map((c) => c.id) ?? [];
      if (added && !added.staged && sentIds.length > 0) {
        toast({
          message:
            learnedByAdding(committed?.send) ??
            t("add.addedOnClose", { name: lotName(open.draft.food, added.variant) }),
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
    navigateAway({ ignoreBlocker: true });
  };

  const { live, committedSession, stagedUnits, checkedNonFood, fromYourList, stillOnList } =
    unpackProgress(state.session, shopping ?? [], basket);
  const finishUnpack = () => {
    if (hasStaged() || checkedNonFood.length > 0) {
      step({ type: "commit_staged", clearItems: checkedNonFood });
    }
    saveAndLeave();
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

  const {
    busy: importing,
    status: importStatus,
    fileName: importingFile,
    parking,
    importReceipt,
    parkPhoto,
    parkReview,
  } = useReceiptImport(householdId, (read, waitingId) => {
    if (context) {
      const original = moves.onRead(waitingId);
      const review = receiptReview(read, context);
      setOverlay({
        kind: "review",
        waitingId,
        review: original
          ? { ...original, linked: review.linked, captureId: review.captureId }
          : review,
      });
    }
  });

  const handleReceiptFiles = (files: File[]) => {
    const picked = classifyReceiptFiles(files);
    if (!picked) return;
    if (picked.kind === "pdf") {
      void importReceipt({ kind: "pdf", file: picked.file });
    } else if (picked.kind === "photo") {
      setOverlay({ kind: "scan", initialFile: picked.file });
    } else if (picked.kind === "photos") {
      void importReceipt({ kind: "gallery", files: picked.files });
    } else {
      toast({ tone: "error", message: t("add.receipt.errors.unsupported_file") });
    }
  };

  const draggingFile = useFileDrop(!modalOpen && !importing, handleReceiptFiles);

  const focusReceiptInput = () => {
    const desktop = desktopReceiptInput.current;
    if (desktop?.closest("aside")?.offsetParent) desktop.focus();
    else receiptInput.current?.focus();
  };

  const openWaiting = (id: string) => importReceipt({ kind: "waiting", id });
  const openFromMail = useEffectEvent(openWaiting);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (shared || !receiptToOpen || !context || opened.current === receiptToOpen) return;
    opened.current = receiptToOpen;
    void openFromMail(receiptToOpen);
    void navigate({ search: {}, replace: true });
  }, [shared, receiptToOpen, context, navigate]);

  const closeShare = () => {
    forgetShare();
    if (shared) void navigate({ search: {}, replace: true });
  };
  const discardReview = () => {
    moves.clearUndo();
    closeShare();
    setOverlay(null);
  };

  const changeReceipt = (event: ReceiptEvent) => {
    if (!context) return;
    setOverlay((current) =>
      current?.kind === "review"
        ? { ...current, review: receipt(current.review, event, context) }
        : current,
    );
  };

  const addReceipt = () => {
    if (overlay?.kind !== "review" || !context || leavingReceipt.current) return;
    const since = stateRef.current.session.length;
    const { entries, send: commands } = commitReceipt(overlay.review, context);
    send(...commands);
    moves.clearUndo();
    forgetShare();
    if (hasStaged() && shared) void navigate({ search: {}, replace: true });
    if (overlay.waitingId) void throwAwayReceipt(overlay.waitingId).catch(() => undefined);
    const { captureId } = overlay.review;
    if (captureId) reviewCapture(captureId, reviewedLines(overlay.review));
    step({ type: "added", entries });
    setOverlay(null);
    if (!hasStaged()) {
      leavingReceipt.current = true;
      saveAndLeave();
    }
    toastAdded(t("add.receipt.added", { count: addedCount(entries) }), since);
  };

  const parkAndClose = async () => {
    if (overlay?.kind !== "review" || overlay.waitingId) return false;
    const ok = await parkReview(overlay.review);
    if (ok) discardReview();
    return ok;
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

  const saveDate = (expiresOn: IsoDate, dateKind: DateKind) => {
    step({ type: "set_expiry", expiresOn, dateKind });
    setOverlay(null);
  };

  const pill =
    fromYourList > 0
      ? t("flows.add.fromList", {
          count: fromYourList,
          total: fromYourList + stillOnList.length,
        })
      : t("add.added", { count: addedCount(state.session) });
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

  const canParkReview = hasReceiptRows && !overlay.waitingId;
  const onPark = canParkReview
    ? () =>
        void parkAndClose().then((ok) => {
          if (ok && blocker.status === "blocked") blocker.proceed();
        })
    : undefined;
  const prompt =
    blocker.status === "blocked"
      ? {
          receipt: hasReceiptRows,
          onKeep: blocker.reset,
          onDiscard: () => {
            forgetShare();
            blocker.proceed();
          },
        }
      : reviewing && overlay.confirmingDiscard
        ? {
            receipt: true,
            onKeep: () => setOverlay({ ...overlay, confirmingDiscard: false }),
            onDiscard: discardReview,
          }
        : null;
  const leaveSheet = prompt && <LeaveSheet {...prompt} onPark={onPark} parking={parking} />;

  if (shared && !reviewing && context) {
    return (
      <SharedReceiptIntake
        key={shareId + householdId}
        id={shareId}
        householdId={householdId}
        context={context}
        // Location state can change before the new household loader finishes.
        confirmed={
          confirmedShare?.shareId === shareId && confirmedShare.householdId === householdId
        }
        choose={(id) =>
          void navigate({
            params: { householdId: id },
            search: { shared: true, shareId },
            state: { confirmedShare: { shareId, householdId: id } },
            replace: true,
          })
        }
        show={(review) => setOverlay({ kind: "review", review })}
        park={parkReview}
        saving={parking}
        close={closeShare}
        replace={(files) =>
          void saveShare(files)
            .then((id) => {
              forgetShare();
              void navigate({ search: { shared: true, shareId: id }, replace: true });
            })
            .catch(() => toast({ tone: "error", message: t("add.receipt.shared.unavailable") }))
        }
      />
    );
  }

  if (reviewing && household) {
    const { review } = overlay;
    return (
      <>
        <ReceiptList
          rows={review.rows}
          pendingCreates={review.pendingCreates}
          missing={review.missing}
          householdId={householdId}
          locations={household.locations}
          resolveBarcode={(code) => {
            // Don't scan the same package again when the receipt closes.
            setScanning(false);
            return resolve(code);
          }}
          onMove={
            moves.home && hasReceiptRows
              ? {
                  name: moves.home.name,
                  open: () => moves.open({ id: overlay.waitingId, review }),
                }
              : undefined
          }
          onChange={changeReceipt}
          onAdd={addReceipt}
          onPark={canParkReview ? () => void parkAndClose() : undefined}
          parking={parking || moves.busy}
          onClose={() => {
            if (prompt) {
              prompt.onKeep();
              return false;
            }
            if (hasReceiptRows) {
              setOverlay({ ...overlay, confirmingDiscard: true });
              return false;
            }
            discardReview();
            return true;
          }}
        />
        {leaveSheet}
        {moves.sheet}
      </>
    );
  }

  return (
    <div
      className={`unpack-page overflow-hidden lg:inset-x-4 lg:max-w-5xl ${
        scanning
          ? "bg-cam text-white"
          : "bg-cam text-white lg:border lg:border-line lg:bg-canvas lg:text-ink"
      }`}
    >
      {leaveSheet}
      {moves.sheet}
      <SyncStatus inline />
      {waiting.length > 0 && !draft && (
        <div className="max-h-[40dvh] shrink-0 overflow-y-auto px-4 pt-[max(12px,env(safe-area-inset-top))] pb-3 lg:border-b lg:border-line lg:px-6 lg:pt-4">
          <WaitingReceipts
            householdId={householdId}
            onMove={moves.home ? (id) => moves.open({ id }) : undefined}
            onReview={(receipt) => void openWaiting(receipt.id)}
          />
        </div>
      )}
      <UnpackHeader
        scanning={scanning}
        hasDraft={!!draft}
        hasSession={state.session.length > 0}
        pill={pill}
        onClose={() => (hasStaged() ? navigateAway() : saveAndLeave())}
        onOpenSession={() => setOverlay({ kind: "session" })}
        camera={
          scanning && (
            <CameraView
              videoRef={video}
              status={camera.status}
              flash={flash}
              compact={!draft}
              onWake={camera.wake}
            />
          )
        }
        statusText={
          scanning && (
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
          )
        }
      />

      <section
        aria-label={draft ? t("add.sheetLabel") : t("flows.add.scanned")}
        className={`relative -mt-2 flex min-h-0 flex-1 flex-col rounded-t-[28px] bg-canvas text-ink ${
          scanning ? "" : "lg:mt-0 lg:rounded-none"
        }`}
      >
        <SheetHandle scanning={scanning} onScanning={setScanning} />
        {search ? (
          <section
            aria-label={t(`add.searchTitle.${search.title}`)}
            className="flex min-h-0 flex-1 flex-col gap-3 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] lg:mx-auto lg:w-full lg:max-w-xl lg:py-6"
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
        ) : draft || state.sheet.kind === "resolving" ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 px-4 pt-3 lg:mx-auto lg:w-full lg:max-w-xl lg:pt-6">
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
                  <div className="flex gap-2 pb-[max(16px,env(safe-area-inset-bottom))] lg:pb-[max(24px,env(safe-area-inset-bottom))]">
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
                    <PrimaryButton size="lg" icon={editing ? "check" : "plus"} onClick={addDraft}>
                      {editing ? t("common.save") : addLabel(draft.barcode)}
                    </PrimaryButton>
                  </div>
                }
              />
            ) : (
              <Resolving />
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[minmax(320px,388px)_minmax(0,1fr)]">
            <DesktopReceiptPanel
              householdId={householdId}
              mailPrompt={household?.getsReceiptMail === false && waiting.length === 0}
              scanning={scanning}
              busy={importing}
              dragging={draggingFile}
              receiptInput={desktopReceiptInput}
              onScanning={setScanning}
              onFiles={handleReceiptFiles}
              onPhoto={() => setOverlay({ kind: "scan" })}
            />
            <div className="flex min-h-0 flex-1 flex-col">
              <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] lg:p-6">
                {live.length === 0 && (
                  <>
                    <p className="m-0 text-[15px] font-semibold text-ink-2 lg:hidden [@media(max-height:36rem)]:hidden">
                      {t("add.emptyHint")}
                    </p>
                    <h2 className="m-0 hidden text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3 lg:block">
                      {t("add.receipt.manualTitle")}
                    </h2>
                  </>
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
                </InlineFoodSearch>
              </div>
              {!searching && (live.length > 0 || checkedNonFood.length > 0) && (
                <div className="shrink-0 bg-canvas px-4 py-3 lg:px-6 lg:pb-[max(24px,env(safe-area-inset-bottom))]">
                  <PrimaryButton icon="check" onClick={finishUnpack}>
                    {stagedUnits > 0
                      ? t("flows.add.addStaged", { count: stagedUnits })
                      : t("flows.add.doneUnpacking")}
                  </PrimaryButton>
                </div>
              )}
            </div>
          </div>
        )}
        {!draft && !search && state.sheet.kind !== "resolving" && (
          // Slides down while the search field is in use, so the matches get the room.
          <div
            className={`grid transition-[grid-template-rows] duration-200 ease-out lg:hidden ${searching ? "grid-rows-[0fr]" : "grid-rows-[1fr]"}`}
            inert={searching}
          >
            <div className="min-h-0 overflow-hidden">
              <ReceiptDock
                receiptInput={receiptInput}
                householdId={householdId}
                mailPrompt={household?.getsReceiptMail === false && waiting.length === 0}
                hasItems={live.length > 0}
                scanning={scanning}
                busy={importing}
                onScanning={setScanning}
                onFiles={handleReceiptFiles}
              />
            </div>
          </div>
        )}
      </section>

      {importStatus && <ReceiptImportOverlay status={importStatus} fileName={importingFile} />}
      {household && newProduct && (
        <NewProduct
          key={newProduct.barcode ?? newProduct.name}
          householdId={householdId}
          barcode={newProduct.barcode}
          submitLabel={addLabel(newProduct.barcode)}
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
      {overlay?.kind === "scan" && (
        <ReceiptScanner
          initialFile={overlay.initialFile}
          onPhoto={(photo) => {
            const fileName = overlay.initialFile?.name;
            setOverlay(null);
            void importReceipt({ kind: "photo", files: [photo], fileName });
          }}
          onPark={(photo) => {
            setOverlay(null);
            void parkPhoto([photo]);
          }}
          onFiles={(files) => {
            setOverlay(null);
            void importReceipt({ kind: "gallery", files });
          }}
          onClose={() => {
            setOverlay(null);
            focusReceiptInput();
          }}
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
          estimate={
            dated.estimated ? (predictionAt(dated.food, dated.location) ?? UNEXPLAINED) : null
          }
          onSave={(choice) => saveDate(choice.expiresOn, choice.dateKind)}
          onClose={() => setOverlay(null)}
        />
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
