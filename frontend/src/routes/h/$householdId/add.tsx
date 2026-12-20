import {
  createFileRoute,
  useBlocker,
  useCanGoBack,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { LeaveSheet } from "../../../add/AddPage";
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
import { ListChips, SessionList, UnpackList } from "../../../add/UnpackLists";
import {
  addedCount,
  initialUnpack,
  isRepeat,
  type SessionEntry,
  type UnpackContext,
  type UnpackEvent,
  unpack,
} from "../../../add/unpack";
import { useCamera } from "../../../add/useCamera";
import { useReceiptImport } from "../../../add/useReceiptImport";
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
import { PrimaryButton, Spinner, useLotName, useName, useToday } from "../../../ui/parts";
import { SetDateSheet } from "../../../ui/SetDateSheet";
import { useLearnedMessage, useToast } from "../../../ui/toast";

// Keep camera shortcuts in navigation state so opening a shared URL never requests the camera.
type AddMode = "photo" | "barcode" | "search";
declare module "@tanstack/react-router" {
  interface HistoryState {
    addMode?: AddMode;
  }
}

/** `receipt` opens a receipt that arrived by email; `basket` pre-loads checked shopping items. */
type AddSearch = { receipt?: string; basket?: boolean };

export const Route = createFileRoute("/h/$householdId/add")({
  component: AddRoute,
  validateSearch: (search: Record<string, unknown>): AddSearch => ({
    ...(typeof search.receipt === "string" ? { receipt: search.receipt } : {}),
    ...(search.basket === true || search.basket === "true" || search.basket === "1"
      ? { basket: true }
      : {}),
  }),
});

/** Only mount the add tools once the entry is safe for reload and overlay history. */
function AddRoute() {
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

  return mode === null ? null : <Unpack mode={mode} />;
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

function Unpack({ mode }: { mode: AddMode | "default" }) {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { receipt: receiptToOpen, basket } = Route.useSearch();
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
  useLayoutEffect(() => {
    if (mode === "search") searchInput.current?.focus();
  }, [mode]);
  const stagedBasket = useRef(false);
  const [flash, setFlash] = useState(0);
  const [bump, setBump] = useState(0);
  const dragDepth = useRef(0);
  const [draggingFile, setDraggingFile] = useState(false);
  const [importingFile, setImportingFile] = useState<string | null>(null);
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
  const blocker = useBlocker({
    disabled: !hasReceiptRows && !hasStaged(),
    withResolver: true,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname,
  });
  const modalOpen =
    blocker.status === "blocked" || overlay !== null || state.sheet.kind === "unknown";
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

  const finishUnpack = () => {
    const checkedNonFoodItems = basket
      ? (shopping ?? []).filter((item) => item.checked && item.foodId === null)
      : [];
    if (hasStaged() || checkedNonFoodItems.length > 0) {
      step({ type: "commit_staged", clearItems: checkedNonFoodItems });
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
    parking,
    importReceipt,
    parkPhoto,
    parkReview,
  } = useReceiptImport(householdId, (read, waitingId) => {
    if (context) setOverlay({ kind: "review", review: receiptReview(read, context), waitingId });
  });

  const handleReceiptFiles = useEffectEvent((files: File[]) => {
    const picked = classifyReceiptFiles(files);
    if (!picked) return;
    if (picked.kind === "pdf") {
      setImportingFile(picked.file.name);
      void importReceipt({ kind: "pdf", file: picked.file });
    } else if (picked.kind === "photo") {
      setImportingFile(picked.file.name);
      setOverlay({ kind: "scan", initialFile: picked.file });
    } else if (picked.kind === "photos") {
      setImportingFile(picked.files[0]?.name ?? null);
      void importReceipt({ kind: "gallery", files: picked.files });
    } else {
      toast({ tone: "error", message: t("add.receipt.errors.unsupported_file") });
    }
  });

  useEffect(() => {
    const active = () => !modalRef.current && !importing;
    const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
    const onDragEnter = (event: DragEvent) => {
      if (!active() || !hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current += 1;
      setDraggingFile(true);
    };
    const onDragOver = (event: DragEvent) => {
      if (!active() || !hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };
    const onDragLeave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDraggingFile(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDraggingFile(false);
      if (!active()) return;
      handleReceiptFiles([...(event.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [importing]);

  const openWaiting = (id: string) => importReceipt({ kind: "waiting", id });
  const openFromMail = useEffectEvent(openWaiting);
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!receiptToOpen || !context || opened.current === receiptToOpen) return;
    opened.current = receiptToOpen;
    void openFromMail(receiptToOpen);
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
    const { captureId } = overlay.review;
    if (captureId) reviewCapture(captureId, reviewedLines(overlay.review));
    step({ type: "added", entries });
    setOverlay(null);
    toastAdded(t("add.receipt.added", { count: addedCount(entries) }), since);
  };

  const parkAndClose = async () => {
    if (overlay?.kind !== "review" || overlay.waitingId) return false;
    const ok = await parkReview(overlay.review);
    if (ok) setOverlay(null);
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

  const canParkReview = hasReceiptRows && !overlay.waitingId;
  const onPark = canParkReview
    ? () =>
        void parkAndClose().then((ok) => {
          if (ok && blocker.status === "blocked") blocker.proceed();
        })
    : undefined;
  const prompt =
    blocker.status === "blocked"
      ? { receipt: hasReceiptRows, onKeep: blocker.reset, onDiscard: blocker.proceed }
      : reviewing && overlay.confirmingDiscard
        ? {
            receipt: true,
            onKeep: () => setOverlay({ ...overlay, confirmingDiscard: false }),
            onDiscard: () => setOverlay(null),
          }
        : null;
  const leaveSheet = prompt && <LeaveSheet {...prompt} onPark={onPark} parking={parking} />;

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
          onChange={changeReceipt}
          onAdd={addReceipt}
          onPark={canParkReview ? () => void parkAndClose() : undefined}
          parking={parking}
          onClose={() => {
            if (prompt) {
              prompt.onKeep();
              return false;
            }
            if (hasReceiptRows) {
              setOverlay({ ...overlay, confirmingDiscard: true });
              return false;
            }
            setOverlay(null);
            return true;
          }}
        />
        {leaveSheet}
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
      {waiting.length > 0 && !draft && (
        <div className="max-h-[40dvh] shrink-0 overflow-y-auto px-4 pt-[max(12px,env(safe-area-inset-top))] pb-3 lg:border-b lg:border-line lg:px-6 lg:pt-4">
          <WaitingReceipts
            householdId={householdId}
            onReview={(receipt) => void openWaiting(receipt.id)}
          />
        </div>
      )}
      <div
        className={`relative shrink-0 pt-[env(safe-area-inset-top)] transition-[height] duration-200 ${!scanning ? "h-[calc(84px+env(safe-area-inset-top))] lg:h-[72px] lg:border-b lg:border-line lg:bg-card" : draft ? "h-[min(350px,44dvh)]" : "h-[min(290px,38dvh)]"}`}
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

        <div
          className={`absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex items-center justify-between gap-2 lg:inset-x-6 ${
            !scanning ? "lg:top-1/2 lg:-translate-y-1/2" : ""
          }`}
        >
          <button
            type="button"
            onClick={() => (hasStaged() ? navigateAway() : saveAndLeave())}
            aria-label={t("add.close")}
            className={`pressable flex size-11 items-center justify-center rounded-full ${
              scanning ? "bg-black/40" : "bg-black/40 lg:bg-chip lg:text-ink"
            }`}
          >
            <Icon name="close" size={22} />
          </button>
          {!scanning && (
            <h1
              className={`app-display pointer-events-none absolute inset-x-14 text-center text-2xl lg:text-brand-ink ${
                state.session.length > 0 ? "hidden lg:block" : ""
              }`}
            >
              {t("tabs.unpack")}
            </h1>
          )}
          <button
            type="button"
            onClick={() => setOverlay({ kind: "session" })}
            disabled={state.session.length === 0}
            aria-live="polite"
            className={`pressable inline-flex h-9 max-w-[55%] min-w-0 items-center gap-1.5 rounded-full bg-[#e2ece3] px-3.5 text-sm font-extrabold tabular-nums text-[#1f4d36] transition-opacity duration-150 ${state.session.length === 0 ? "invisible opacity-0" : "opacity-100"}`}
          >
            <Icon name="check" size={16} />
            <span key={pill} className="min-w-0 truncate animate-[fade-in_180ms_ease-out]">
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
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] lg:mx-auto lg:w-full lg:max-w-xl lg:py-6">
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
              importStatus={importStatus}
              importFileName={importing ? importingFile : null}
              onScanning={setScanning}
              onFiles={handleReceiptFiles}
              onPhoto={() => setOverlay({ kind: "scan" })}
            />
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] lg:p-6">
              <p
                role="status"
                className="mx-0 -my-2 flex flex-col items-end empty:hidden lg:hidden"
              >
                {importStatus && (
                  <span className="mt-2 inline-flex items-center gap-2 rounded-xl bg-chip px-3 py-2 text-sm font-extrabold text-brand-ink">
                    <Spinner />
                    {importStatus}
                  </span>
                )}
              </p>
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
      {scanningReceipt && (
        <ReceiptScanner
          initialFile={overlay.initialFile}
          onPhoto={(photo) => {
            setOverlay(null);
            void importReceipt({ kind: "photo", files: [photo] });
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
            receiptInput.current?.focus();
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
