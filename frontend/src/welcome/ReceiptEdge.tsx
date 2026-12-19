export function ReceiptEdge({ flip = false }: { flip?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 8"
      preserveAspectRatio="none"
      className={`block h-2 w-full text-[#f8f4ea] ${flip ? "rotate-180" : ""}`}
    >
      <path
        fill="currentColor"
        d="M0 8 L6 1 L12 8 L18 1 L24 8 L30 1 L36 8 L42 1 L48 8 L54 1 L60 8 L66 1 L72 8 L78 1 L84 8 L90 1 L96 8 L102 1 L108 8 L114 1 L120 8 L126 1 L132 8 L138 1 L144 8 L150 1 L156 8 L162 1 L168 8 L174 1 L180 8 L186 1 L192 8 L198 1 L204 8 L210 1 L216 8 L222 1 L228 8 L234 1 L240 8 Z"
      />
    </svg>
  );
}
