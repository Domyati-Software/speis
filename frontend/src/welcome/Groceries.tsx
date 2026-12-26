/** The same seven groceries circle the fridge, then land on its shelves. Each is
 * drawn around its own origin so it can turn upright on the way in. */
export function Groceries() {
  return (
    <defs>
      <g id="shop-milk">
        <path fill="#4095ed" d="M-32-37 -13-63H31L44-36V51L24 62H-32Z" />
        <path fill="#a2d9ff" d="M-32-37 -15-60H28L20-37Z" />
        <path fill="#fff" d="M-32-37H20V61H-32Z" />
        <path fill="#d2e8ff" d="M20-37 44-36V51L20 61Z" />
        <path fill="#2684e2" d="M-32-28H20V49H-32Z" />
        <path fill="#246bcc" d="M20-28 44-29V41L20 49Z" />
        <rect x="-16" y="-68" width="48" height="10" rx="3" fill="#5aafff" />
        <path d="M-6-13C-12-3-21 6-21 16a15 15 0 0 0 30 0C9 6 0-3-6-13" fill="#fff" />
        <path
          d="M-11 24q-6-3-5-9"
          fill="none"
          stroke="#abdfff"
          strokeWidth="4"
          strokeLinecap="round"
        />
        <ellipse cx="-8" cy="-49" rx="10" ry="6" fill="#fff" />
      </g>
      <g id="shop-bread">
        <rect x="-32" y="-77" width="64" height="154" rx="32" fill="#db853c" />
        <rect x="-32" y="-79" width="56" height="149" rx="28" fill="#ffb453" />
        <path
          d="M-27-50Q-14-31 16-40Q-11-46-27-50M-30-13Q-16 7 15-3Q-9-6-30-13M-30 23Q-16 44 14 33Q-9 30-30 23"
          fill="#db8037"
        />
        <path
          d="M-27-50Q-12-55 16-40Q-8-37-27-50M-30-13Q-11-17 15-3Q-9-1-30-13M-30 23Q-11 19 14 33Q-9 36-30 23"
          fill="#ffe1a3"
        />
        <path
          d="M-19-60Q-13-69-3-70"
          stroke="#ffdc96"
          strokeWidth="6"
          strokeLinecap="round"
          fill="none"
        />
      </g>
      <g id="shop-tomato">
        <path d="M0-32C-59-58-79 29-19 48C56 70 77-18 33-33Q16-40 0-32" fill="#e43f2f" />
        <ellipse cx="-5" cy="3" rx="49" ry="42" fill="#ff5944" />
        <path
          d="M-38-3Q-37-11-28-15"
          stroke="#ffb19a"
          strokeWidth="8"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M0-33Q-20-45-37-36L-13-28Q-24-24-26-12Q-10-22-2-22L9-8L13-24L34-21L16-33L26-44L5-39L3-57L-6-55Z"
          fill="#138752"
        />
      </g>
      <g id="shop-avocado">
        <path
          d="M-27-38C-46 6-61 20-40 48C-14 80 46 62 47 21C48 2 36-27 21-48C6-69-16-65-27-38"
          fill="#167843"
        />
        <path
          d="M-24-36C-39 1-56 26-35 47C-15 69 36 58 36 22C36 5 23-26 15-43C6-60-15-58-24-36"
          fill="#9fd95c"
        />
        <path
          d="M-21-26C-36 13-44 21-31 40C-16 61 30 49 29 22C28 4 20-9 11-32Q-5-59-21-26"
          fill="#e6f690"
        />
        <circle cx="-4" cy="20" r="25" fill="#884129" />
        <circle cx="-8" cy="16" r="21" fill="#ae623a" />
        <path
          d="M-20 13Q-18 7-12 5"
          stroke="#e19c63"
          strokeWidth="5"
          strokeLinecap="round"
          fill="none"
        />
      </g>
      <g id="shop-cheese">
        <path fill="#ffb61e" d="M-57-14 9-45Q39-42 57-21V28L-57 43Z" />
        <path fill="#ffe581" d="M-57-14 9-45Q39-42 57-21L-57 1Z" />
        <path fill="#ffce39" d="M-57-14 41-19V34L-57 43Z" />
        <g fill="#ee9315">
          <circle cx="-3" cy="4" r="11" />
          <circle cx="-35" cy="24" r="8" />
          <circle cx="23" cy="21" r="6" />
          <ellipse cx="9" cy="-31" rx="11" ry="4" />
        </g>
      </g>
      <g id="shop-carrot">
        <path
          d="M-5-24Q-45-51-28-65Q-17-74-7-51Q-20-89 1-88Q15-86 7-54Q24-82 32-64Q39-51 8-24"
          fill="#28b761"
        />
        <path
          d="M-30-28Q-32-44 0-43Q34-42 30-26Q27 14 5 70Q0 80-6 69Q-27 21-30-28"
          fill="#ea691e"
        />
        <path d="M-30-28Q-32-44 0-43Q23-42 20-22L-2 73Q-27 21-30-28" fill="#ff9335" />
        <path
          d="M-29-16H-8M-20 18H-8M7 2H25"
          stroke="#e56c20"
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path d="M-18-29H-4" stroke="#ffc370" strokeWidth="6" strokeLinecap="round" />
      </g>
      <g id="shop-berry">
        <path fill="#e73054" d="M-39-27C-22-51 44-46 45-16C47 8 13 56 1 54C-14 52-56-5-39-27" />
        <path fill="#ff5871" d="M-40-26C-22-51 32-40 32-15C32 9 9 46-1 48C-16 44-56-6-40-26" />
        <path
          fill="#168950"
          d="M0-31Q-24-57-36-48L-19-34L-40-20L-10-24L2-10L10-28L36-25L19-39L26-54Z"
        />
        <path
          d="M-26-10v4M-11 4v4M-3 24v4M18-13v4M7 5v4M26 2v3M-7-12v3"
          fill="none"
          stroke="#ffe2a8"
          strokeWidth="5"
          strokeLinecap="round"
        />
      </g>
    </defs>
  );
}
