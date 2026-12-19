import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { type PointerEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useHousehold, useMe, useMyHouseholds, useUpdateMembership } from "../data/queries";
import { ROW, SMALL_BUTTON, useServerChange } from "../household/parts";
import { Icon } from "./Icon";
import { HOME_ICONS, type HomeIcon } from "./model";
import { NameForm } from "./NameForm";
import { AvatarStack } from "./parts";

const SWIPE_THRESHOLD_PX = 24;
const BUBBLE_SIZE_PX = 36;
const TAB_ROUTE = /^\/h\/[^/]+\/(inventory|recipes|shopping|settings)\/?$/;

export function nextHouseholdId(
  households: readonly { id: string }[],
  currentId: string,
  direction: "next" | "prev",
): string | null {
  if (households.length < 2) return null;
  const idx = households.findIndex((h) => h.id === currentId);
  if (idx === -1) return null;
  const offset = direction === "next" ? 1 : -1;
  return households[(idx + offset + households.length) % households.length]?.id ?? null;
}

export function targetTabPath(pathname: string, nextId: string): string {
  const match = TAB_ROUTE.exec(pathname);
  return match?.[1] ? `/h/${nextId}/${match[1]}` : `/h/${nextId}`;
}

export function firstUnusedHomeIcon(used: readonly HomeIcon[]): HomeIcon {
  const taken = new Set(used);
  return HOME_ICONS.find((icon) => !taken.has(icon)) ?? "cottage";
}

const BADGE_SIZES = {
  sm: "size-9",
  md: "size-11",
  lg: "size-14",
} as const;

export function HomeIconBadge({
  icon,
  size = "md",
  shape = "circle",
  active = false,
  className = "",
}: {
  icon: HomeIcon;
  size?: "sm" | "md" | "lg";
  shape?: "circle" | "tile";
  active?: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex shrink-0 overflow-hidden bg-chip ${BADGE_SIZES[size]} ${shape === "tile" ? "rounded-2xl" : "rounded-full"} ${active ? "ring-2 ring-brand" : "ring-1 ring-line"} ${className}`}
    >
      <img
        src={`/homes/${icon}.webp`}
        alt=""
        draggable={false}
        className="size-full select-none object-cover"
      />
    </span>
  );
}

export function HomeIconPicker({
  value,
  onChange,
  disabled = false,
  compact = false,
}: {
  value: HomeIcon;
  onChange: (icon: HomeIcon) => void;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-4 gap-2">
      {HOME_ICONS.map((icon) => {
        const selected = icon === value;
        return (
          <button
            key={icon}
            type="button"
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => onChange(icon)}
            className={`pressable flex flex-col items-center gap-1 rounded-2xl px-1.5 py-2 text-center transition-colors ${
              selected
                ? "bg-brand-soft text-brand-ink ring-2 ring-brand"
                : "bg-card text-ink-2 ring-1 ring-line hover:bg-chip"
            }`}
          >
            <HomeIconBadge icon={icon} size={compact ? "sm" : "md"} active={selected} />
            <span className="w-full truncate text-[11px] font-bold leading-tight">
              {t(`household.icons.${icon}`)}
            </span>
          </button>
        );
      })}
    </div>
  );
}

type DragState = { id: number; x: number; y: number; dragged: boolean };

export function HomeBubble({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const household = useHousehold(householdId).data;
  const router = useRouter();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [dragY, setDragY] = useState(0);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);

  const households = me?.households ?? [];
  const currentRef = households.find((h) => h.id === householdId);
  const currentIcon: HomeIcon = household?.icon ?? currentRef?.icon ?? "cottage";
  const currentName = household?.name ?? currentRef?.name ?? "";

  const incomingId =
    dragY !== 0 && households.length >= 2
      ? nextHouseholdId(households, householdId, dragY > 0 ? "next" : "prev")
      : null;
  const incomingIcon = incomingId ? households.find((h) => h.id === incomingId)?.icon : undefined;

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dragged: false };
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const start = dragRef.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    if (Math.abs(dy) > 4 && Math.abs(dy) >= Math.abs(dx)) {
      start.dragged = true;
      if (households.length >= 2) {
        setDragY(Math.max(-BUBBLE_SIZE_PX, Math.min(BUBBLE_SIZE_PX, dy)));
      } else {
        setDragY(Math.max(-10, Math.min(10, dy * 0.2)));
      }
    }
  };

  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const start = dragRef.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const wasDragged = start.dragged;
    dragRef.current = null;
    setDragY(0);

    if (
      households.length >= 2 &&
      Math.abs(dy) >= SWIPE_THRESHOLD_PX &&
      Math.abs(dy) >= Math.abs(dx)
    ) {
      const nextId = nextHouseholdId(households, householdId, dy > 0 ? "next" : "prev");
      if (nextId) {
        suppressClickRef.current = true;
        navigator.vibrate?.(10);
        void router.navigate({ to: targetTabPath(location.pathname, nextId) });
        return;
      }
    }
    if (wasDragged && (Math.abs(dy) >= 10 || Math.abs(dx) >= 10)) {
      suppressClickRef.current = true;
    }
  };

  const onPointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.id === e.pointerId) {
      dragRef.current = null;
      setDragY(0);
    }
  };

  const onClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    setOpen(true);
  };

  return (
    <>
      <button
        type="button"
        data-testid="home-bubble"
        aria-label={t("household.switchBubble", { name: currentName })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={onClick}
        className="group pressable inline-flex min-h-11 min-w-0 shrink-0 touch-none items-center gap-2 rounded-full bg-chip py-0.5 pr-0.5 pl-3 text-ink ring-1 ring-line transition-colors hover:ring-brand"
      >
        <span className="max-w-28 truncate text-sm font-extrabold">{currentName}</span>
        <span className="relative size-9 shrink-0 overflow-hidden rounded-full bg-card ring-1 ring-line transition-shadow group-hover:ring-brand">
          <img
            src={`/homes/${currentIcon}.webp`}
            alt=""
            draggable={false}
            style={{ transform: `translateY(${dragY}px)` }}
            className={`size-full select-none object-cover ${dragY === 0 ? "transition-transform duration-150 ease-out" : ""}`}
          />
          {incomingIcon && (
            <img
              src={`/homes/${incomingIcon}.webp`}
              alt=""
              draggable={false}
              style={{
                transform: `translateY(${dragY > 0 ? dragY - BUBBLE_SIZE_PX : dragY + BUBBLE_SIZE_PX}px)`,
              }}
              className="absolute inset-0 size-full select-none object-cover"
            />
          )}
        </span>
      </button>
      {open && <HomeSwitcherSheet householdId={householdId} onClose={() => setOpen(false)} />}
    </>
  );
}

export function HomeSwitcherSheet({
  householdId,
  onClose,
}: {
  householdId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const me = useMe().data;
  const household = useHousehold(householdId).data;
  const mine = useMyHouseholds();
  const updateMembership = useUpdateMembership(householdId);
  const change = useServerChange();
  const router = useRouter();
  const location = useLocation();

  const [pickingIcon, setPickingIcon] = useState(false);
  const [creating, setCreating] = useState(false);
  const households = me?.households ?? [];
  const [newIcon, setNewIcon] = useState<HomeIcon>(() =>
    firstUnusedHomeIcon(households.map((h) => h.icon)),
  );

  const currentRef = households.find((h) => h.id === householdId);
  const currentIcon: HomeIcon = household?.icon ?? currentRef?.icon ?? "cottage";
  const currentName = household?.name ?? currentRef?.name ?? "";
  const others = households.filter((h) => h.id !== householdId);

  const openCreate = () => {
    setNewIcon(firstUnusedHomeIcon(households.map((h) => h.icon)));
    setCreating(true);
    setPickingIcon(false);
  };

  return (
    <Sheet label={t("household.switch")} onClose={onClose}>
      <div className="flex max-h-[75dvh] flex-col gap-3 overflow-y-auto pb-1">
        <div className="flex flex-col gap-3 rounded-2xl bg-card p-3.5 ring-1 ring-line">
          <div className="flex items-center gap-3">
            <HomeIconBadge icon={currentIcon} size="lg" active />
            <div className="min-w-0 flex-1">
              <div className="truncate text-lg font-extrabold text-ink">{currentName}</div>
              <div className="mt-0.5 flex items-center gap-2 text-[13px] font-semibold text-ink-2">
                {household && household.members.length > 0 && (
                  <AvatarStack members={household.members.slice(0, 4)} />
                )}
                <span>
                  {t("household.people", {
                    count: household?.members.length ?? currentRef?.members ?? 1,
                  })}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setPickingIcon((v) => !v);
                setCreating(false);
              }}
              aria-expanded={pickingIcon}
              className={SMALL_BUTTON}
            >
              {t("household.changeIcon")}
            </button>
          </div>
          {pickingIcon && (
            <div className="border-divider border-t pt-3">
              <HomeIconPicker
                value={currentIcon}
                compact
                onChange={(icon) => {
                  void change(async () => {
                    await updateMembership({ icon });
                    setPickingIcon(false);
                  });
                }}
              />
            </div>
          )}
        </div>

        {others.length > 0 && (
          <div className="divide-y divide-divider overflow-hidden rounded-2xl bg-card ring-1 ring-line">
            {others.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => {
                  onClose();
                  void router.navigate({ to: targetTabPath(location.pathname, h.id) });
                }}
                className={`${ROW} w-full text-left font-extrabold text-ink`}
              >
                <HomeIconBadge icon={h.icon} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{h.name}</span>
                  <span className="block text-[13px] font-semibold text-ink-2">
                    {[
                      h.isMain ? t("household.main") : null,
                      t("household.people", { count: h.members }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <Icon name="chevronRight" className="text-ink-2" />
              </button>
            ))}
          </div>
        )}

        {households.length >= 2 && (
          <p className="m-0 px-1 text-center text-xs font-semibold text-ink-2">
            {t("household.swipeTip")}
          </p>
        )}

        {creating ? (
          <div className="flex flex-col gap-3 rounded-2xl bg-card p-3.5 ring-1 ring-line">
            <HomeIconPicker value={newIcon} onChange={setNewIcon} compact />
            <NameForm
              label={t("household.newName")}
              placeholder={t("household.newPlaceholder")}
              submitLabel={t("household.create")}
              onCancel={() => setCreating(false)}
              onSubmit={async (name) => {
                let id = "";
                const created = await change(async () => {
                  id = await mine.create(name, newIcon);
                });
                if (!created) return;
                setCreating(false);
                onClose();
                await router.navigate({ to: "/h/$householdId", params: { householdId: id } });
              }}
            />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button type="button" onClick={openCreate} className={SMALL_BUTTON}>
              <Icon name="plus" size={16} />
              {t("household.new")}
            </button>
            <Link
              to="/h/$householdId/settings"
              params={{ householdId }}
              onClick={onClose}
              className={`${SMALL_BUTTON} no-underline`}
            >
              <Icon name="gear" size={16} />
              {t("household.openSettings")}
            </Link>
          </div>
        )}
      </div>
    </Sheet>
  );
}
