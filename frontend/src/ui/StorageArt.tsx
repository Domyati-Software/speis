import type { LocationKind } from "./model";

type Storage = LocationKind | "all" | "outOfStock";

function Crate({ full }: { full: boolean }) {
  return (
    <g stroke="#623f28">
      <path d="M7 37l10-7h48l8 7-5 24H13Z" fill="#ad653d" />
      {full && (
        <>
          <g transform="rotate(-23 26 33)">
            <rect x="17" y="5" width="17" height="46" rx="8.5" fill="#f3ae54" />
            <path d="M19 11q6-8 12-1" stroke="#ffe2a0" />
            <path d="m18 18 7-3m-7 11 8-4m-7 12 7-4" stroke="#a4632b" strokeWidth="3" />
          </g>
          <g stroke="#315131">
            <path
              d="M35 37C23 20 24 11 31 12c-1-11 13-11 14 0 7-6 14 2 6 13L41 40Z"
              fill="#77ac50"
            />
            <path d="m39 34-2-19m1 9 7-7m-7 12-6-4" fill="none" />
            <path d="M48 38c-3-15 5-28 12-21 7-9 13-2 8 6 9 1 4 11-2 14Z" fill="#40845b" />
            <path d="m53 36 10-13" />
          </g>
          <circle cx="47" cy="33" r="13" fill="#ed5e41" />
          <path
            d="m41 22 5-1 3-5 1 5 5 2-7 1-3 3v-4Z"
            fill="#41834a"
            stroke="#315131"
            strokeWidth="1.5"
          />
          <path d="M39 32q0-3 3-4" fill="none" stroke="#ffb693" />
        </>
      )}
      <path d="m8 39 5 23h54l5-23" fill="#db8950" />
      <path d="M8 37h64v9H8zm3 14h58v9H11z" fill="#f3b86e" />
      <path d="M14 37h7v25h-7zm45 0h7v25h-7z" fill="#ffcf89" />
      <path d="M27 41h14m-9 14h17" stroke="#d28b4e" strokeWidth="1.6" />
    </g>
  );
}

function Fridge() {
  return (
    <g stroke="#244b40">
      <path d="M25 57v6h6v-6m19 0v6h6v-6" fill="#355d4d" />
      <rect x="20" y="5" width="40" height="55" rx="7" fill="#6db499" />
      <rect x="20" y="5" width="34" height="55" rx="6" fill="#abe0b9" />
      <path d="M20 26h40" strokeWidth="3" />
      <path d="M25 13q0-4 5-4h13M24 33v18" stroke="#e0f8d7" strokeWidth="2.8" fill="none" />
      <path d="M28 16v5m0 12v10" strokeWidth="3.5" />
      <g transform="rotate(10 45 34)">
        <path d="M39 31h11v12H39Z" fill="#fff5c3" strokeWidth="1.6" />
        <path d="M42 36h5m-5 3h3" stroke="#db9647" strokeWidth="1.4" />
        <circle cx="44.5" cy="31" r="2.5" fill="#ed7251" stroke="#8f472a" strokeWidth="1.3" />
      </g>
      <circle cx="47" cy="14" r="2.2" fill="#fdf2d1" strokeWidth="1.5" />
    </g>
  );
}

function Freezer() {
  return (
    <g stroke="#284961">
      <path d="M15 56v6h7v-6m36 0v6h7v-6" fill="#477b9d" />
      <rect x="11" y="21" width="58" height="38" rx="5" fill="#71a7cc" />
      <rect x="11" y="21" width="50" height="38" rx="5" fill="#afd8f6" />
      <path d="M9 23v-5l5-8h51l6 8v5Z" fill="#e1f3fc" />
      <path d="M10 18h60" />
      <rect x="27" y="15" width="19" height="6" rx="2" fill="#7dafd5" />
      <path d="M15 28v21" stroke="#def5ff" strokeWidth="3" />
      <g stroke="#32638b" fill="none">
        {[0, 60, 120].map((turn) => (
          <path
            key={turn}
            transform={`rotate(${turn} 36 41)`}
            d="M36 29v24m-3-22 3 3 3-3m-6 20 3-3 3 3"
          />
        ))}
      </g>
      <circle cx="54" cy="52" r="2" fill="#7ccc92" strokeWidth="1.5" />
    </g>
  );
}

function Pantry() {
  return (
    <g stroke="#684329">
      <path d="M12 61V11q0-5 5-5h46q5 0 5 5v50Z" fill="#cb8350" />
      <path d="M18 12h44v42H18Z" fill="#f5d399" />
      <path d="M22 30V20l3-3h9l3 3v10Z" fill="#e97350" />
      <path d="M24 15h11v4H24Z" fill="#f8be5a" />
      <path d="M26 25h7" stroke="#fff1d2" strokeWidth="4" />
      <rect x="42" y="17" width="15" height="14" rx="3" fill="#f9f0cf" />
      <path d="M42 15h15v4H42Z" fill="#70a984" />
      <path d="M46 23v4m5-4v4" stroke="#d59d57" />
      <path d="M23 56V37h11v19" fill="#f4b545" />
      <path d="M23 41h11m-11 10h11" />
      <path d="M40 55V44l3-3v-5h6v5l3 3v11" fill="#629877" />
      <path d="M43 48h6" stroke="#ffefb6" strokeWidth="4" />
      <path d="M9 29h62v5H9zm1 25h60v6H10Z" fill="#eeb074" />
    </g>
  );
}

/** Small, fixed-palette drawings to recognise storage locations across themes. */
export function StorageArt({ kind }: { kind: Storage }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 80 68"
      fill="none"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <ellipse
        cx="40"
        cy="61"
        rx={kind === "fridge" ? 25 : 34}
        ry="4"
        fill="#132918"
        opacity=".14"
      />
      {kind === "fridge" ? (
        <Fridge />
      ) : kind === "freezer" ? (
        <Freezer />
      ) : kind === "pantry" ? (
        <Pantry />
      ) : (
        <Crate full={kind === "all"} />
      )}
    </svg>
  );
}
