import type { ReactNode } from "react";

const PATHS = {
  desktop: "M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M12 17v3M8 20h8",
  moon: "M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  leaf: "M5 19c0-8 6-14 14-14 0 8-6 14-14 14zM5 19l7-7",
  box: "M4 7a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3zM4 12h16M10 8h4M10 16h4",
  pack: "M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM12 12l8-4.5M12 12v9M12 12L4 7.5",
  scan: "M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M8 12h8",
  basket: "M5 9h14l-1.5 10h-11zM9 9l3-5 3 5",
  home: "M4 11l8-7 8 7v9H4zM10 20v-5h4v5",
  people:
    "M9 4a3.5 3.5 0 1 1 0 7a3.5 3.5 0 0 1 0-7zM3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M16 4.5a3.5 3.5 0 0 1 0 6.5M21 20v-1a5 5 0 0 0-3.5-4.8",
  check: "M5 12l5 5 9-10",
  utensils: "M5.5 3v5.5a2.5 2.5 0 0 0 5 0V3M8 3v18M18.5 3v18M18.5 3c-2.5 0-3.5 2.2-3.5 6v4h3.5",
  drink: "M6 4h12l-1.5 15.2a2 2 0 0 1-2 1.8h-5a2 2 0 0 1-2-1.8L6 4zM7 10h10",
  drinkPack:
    "M3 12h18v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7zM9 16.5h6M6 12V7.5L7 5V3M12 12V7.5L12 3M18 12V7.5L17 5V3M6 3h2M11 3h2M16 3h2",
  bin: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  snow: "M12 2v20M4 6l16 12M20 6L4 18",
  opened: "M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM12 3v18",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6z",
  warn: "M12 3l9 16H3zM12 10v4M12 17h.01",
  close: "M6 6l12 12M18 6L6 18",
  plus: "M12 5v14M5 12h14",
  plusMinus: "M12 3v12M6 9h12M6 20h12",
  split: "M12 21v-6a6 6 0 0 0-6-6H3m0 0 4-4M3 9l4 4m5 2a6 6 0 0 1 6-6h3m0 0-4-4m4 4-4 4",
  minus: "M5 12h14",
  calendar:
    "M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 10h16M9 3v4M15 3v4",
  clock: "M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM12 7v5l3 2",
  filter:
    "M3 7h3m6 0h9M3 17h9m6 0h3M12 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0m6 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  search: "M11 4a7 7 0 1 1 0 14a7 7 0 0 1 0-14zM20 20l-4-4",
  back: "M15 6l-6 6 6 6",
  chevronRight: "M9 6l6 6-6 6",
  chevronDown: "M6 9l6 6 6-6",
  chevronUp: "M6 15l6-6 6 6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  copy: "M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3",
  share: "M12 3v12M7 8l5-5 5 5M5 14v5h14v-5",
  fridgeCheck:
    "M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 12l2 2 4-4",
  question:
    "M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01",
  camera:
    "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 10a3.5 3.5 0 1 1 0 7a3.5 3.5 0 0 1 0-7z",
  list: "M4 6h16M4 12h16M4 18h16",
  grid: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01",
  cameraOff: "M3 3l18 18M9 5h6l2 3h3a1 1 0 0 1 1 1v9M18 20H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1h3",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  mail: "M3 6a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 7l9 6 9-6",
  receipt: "M6 3h12v18l-2-1.5-2 1.5-2-1.5-2 1.5-2-1.5-2 1.5zM9 8h6M9 12h6M9 16h3",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM20 14v2M18 18h2v2M14 20h.01",
  barcode: "M4 5v14M8 5v14M12 5v14M17 5v14M20 5v14M14.5 5v14",
  ban: "M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM5.7 5.7l12.6 12.6",
  down: "M12 5v14M6 13l6 6 6-6",
  sealed: "M7 4h10a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z",
  play: "M7 4v16l13-8z",
  pause: "M9 5v14M15 5v14",
  globe: "M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  logout: "M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13 7l4 4",
  pot: "M5 10h14v6a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3zM3 10h18M9 6c0-1 1-1 1-2M14 6c0-1 1-1 1-2",
  wifiOff:
    "M3 3l18 18M5 12.5a10 10 0 0 1 4-2.6M19 12.5a10 10 0 0 0-5-3M8.5 16a5 5 0 0 1 7 0M12 20h.01",
  bell: "M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  chart: "M4 20V10M10 20V4M16 20v-7M3 20h18",
  cloudUp:
    "M7 19a4 4 0 0 1-.6-8A6 6 0 0 1 18 10a4.5 4.5 0 0 1-.5 9zM12 16v-5M9.5 13.5L12 11l2.5 2.5",
  book: "M6 4h11a1 1 0 0 1 1 1v15H7a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1zM5 18a2 2 0 0 1 2-2h11M9 8h6M9 11h4",
  gear: "M12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z",
  flame:
    "M12 3c.4 3.2 5 5.2 5 10.2a5 5 0 0 1-10 0c0-1.9.8-3.4 2.1-4.5.1 1.5.8 2.4 1.8 2.7C10.800 8.300 10.700 5.400 12 3z",
  sparkle:
    "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z",
} as const;

export type IconName = keyof typeof PATHS;

/** The 24×24 round-cap line drawing every icon in the app shares, in the current text colour. */
export function StrokeSvg({
  size,
  className,
  strokeWidth = 2,
  children,
}: {
  size?: number;
  className?: string;
  strokeWidth?: number;
  children: ReactNode;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      {children}
    </svg>
  );
}

export function Icon({
  name,
  size = 20,
  className,
  strokeWidth = 2,
}: {
  name: IconName;
  size?: number;
  className?: string;
  strokeWidth?: number;
}) {
  return (
    <StrokeSvg size={size} strokeWidth={strokeWidth} className={`shrink-0 ${className ?? ""}`}>
      <path d={PATHS[name]} />
    </StrokeSvg>
  );
}
