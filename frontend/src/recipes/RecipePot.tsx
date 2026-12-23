import { FoodIcon } from "../ui/parts";

/** A steaming enamel pot for the blank recipe, before it has ingredient artwork. */
export function RecipePot() {
  return (
    <span
      aria-hidden="true"
      className="relative ml-auto block aspect-[156/104] w-[30%] max-w-32 shrink-0 sm:max-w-40"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 156 104"
        className="block w-full"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <ellipse cx="78" cy="92" rx="72" ry="7" fill="currentColor" opacity=".12" />
        <g stroke="currentColor" strokeWidth="3" opacity=".52">
          <path d="M66 31C54 21 75 18 65 6M81 30c-9-9 8-11 0-20M52 32c-7-6 4-9 0-14" />
        </g>
        <g stroke="#203e30" strokeWidth="2.5">
          <path fill="#579469" d="M41 49H22c-7 0-6 9 2 10l17 3m71-13h20c7 0 6 9-2 10l-18 3" />
          <path fill="#519465" d="M34 45l3 32q1 14 39 15t41-15l3-32Z" />
          <path
            fill="#337858"
            stroke="none"
            d="M99 52q-2 28-17 32-14 3-37 0c17 10 69 9 71-7l3-29Z"
          />
          <path stroke="#bce3a0" strokeWidth="4" d="M45 59l1 11q0 5 5 6" />
          <ellipse cx="77" cy="45" rx="46" ry="12" fill="#fcf1cf" />
          <ellipse cx="77" cy="46" rx="40" ry="8" stroke="none" fill="#f3a043" />
          <path fill="#ce824c" stroke="#653b28" d="M84 48l41-42c6-6 15 3 8 9L93 49Z" />
          <path stroke="#fcce84" d="M124 12l-12 12" />
          <path stroke="#ab4b27" strokeWidth="4" d="M61 44l6 1m5 5h4m23-4h3" />
          <path stroke="#498448" strokeWidth="4" d="M73 42l4-1m-21 7 3 1" />
          <path
            fill="#81b84d"
            d="M127 76q-17-21-3-39 15 15 3 39Zm3-3q-1-21 21-26c0 12-5 21-21 26Z"
          />
          <path d="M126 84q1-12 16-27" />
        </g>
      </svg>
      <span className="absolute -bottom-[1%] -left-[5%] grid w-[43%] rotate-[-12deg] place-items-center">
        <FoodIcon name="tomato" />
      </span>
      <span className="absolute -right-[1%] -bottom-[3%] grid w-[38%] rotate-12 place-items-center">
        <FoodIcon name="garlic-outline" />
      </span>
    </span>
  );
}
