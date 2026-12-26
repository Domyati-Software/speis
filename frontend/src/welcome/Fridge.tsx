import { useTranslation } from "react-i18next";
import { Groceries } from "./Groceries";

function Podium() {
  return (
    <>
      <defs>
        <linearGradient id="plinth">
          <stop stopColor="#bbe5d7" />
          <stop offset=".24" stopColor="#e0f6ee" />
          <stop offset=".75" stopColor="#cceee4" />
          <stop offset="1" stopColor="#a5dccc" />
        </linearGradient>
        <radialGradient id="ground">
          <stop stopColor="#13654f" stopOpacity=".24" />
          <stop offset="1" stopColor="#13654f" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="371" cy="658" rx="253" ry="47" fill="url(#ground)" />
      <path d="M142 590v45a218 48 0 0 0 436 0v-45" fill="url(#plinth)" />
      <ellipse cx="360" cy="590" rx="218" ry="48" fill="#fff" />
      <path d="M175 525v55a185 44 0 0 0 370 0v-55" fill="url(#plinth)" />
      <ellipse cx="360" cy="525" rx="185" ry="44" fill="#fff" />
      <ellipse cx="340" cy="520" rx="142" ry="27" fill="url(#ground)" />
    </>
  );
}

function Cabinet() {
  return (
    <>
      <defs>
        <linearGradient id="enamel" x2="0.35" y2="1">
          <stop stopColor="#abf4cf" />
          <stop offset=".42" stopColor="#5ee2a6" />
          <stop offset="1" stopColor="#20bc87" />
        </linearGradient>
        <linearGradient id="fridge-side" x2="0" y2="1">
          <stop stopColor="#58d7a4" />
          <stop offset="1" stopColor="#078363" />
        </linearGradient>
        <linearGradient id="chrome">
          <stop stopColor="#c1dfdf" />
          <stop offset=".45" stopColor="#fff" />
          <stop offset="1" stopColor="#c0d8d8" />
        </linearGradient>
      </defs>
      <rect x="248" y="489" width="31" height="34" rx="8" fill="#177055" />
      <rect x="371" y="489" width="30" height="34" rx="8" fill="#177055" />
      <rect x="229" y="177" width="221" height="332" rx="35" fill="url(#fridge-side)" />
      <rect x="222" y="177" width="192" height="337" rx="32" fill="#139771" />
      <rect x="231" y="186" width="174" height="319" rx="25" fill="#eafff6" />
      <rect x="240" y="196" width="156" height="298" rx="18" fill="#b3e8da" />
      <rect x="251" y="208" width="145" height="286" rx="16" fill="#d2f6ec" />
      {[306, 404].map((y) => (
        <g key={y}>
          <rect x="240" y={y} width="156" height="12" rx="4" fill="#91d2c8" />
          <rect x="238" y={y} width="160" height="7" rx="3" fill="white" />
        </g>
      ))}
      <g className="fridge-door">
        <g className="door-front">
          <rect x="222" y="177" width="192" height="337" rx="32" fill="url(#enamel)" />
          <path
            d="M233 243V211Q233 188 258 188H338"
            stroke="#dcffeb"
            strokeWidth="7"
            strokeLinecap="round"
            fill="none"
          />
          <path d="M222 283H414" stroke="#15946e" strokeWidth="8" />
          <path d="M223 288H413" stroke="#b3fada" strokeWidth="4" />
          <g transform="rotate(-10 282 235)">
            <path fill="#119666" d="M281 258C213 215 274 198 281 221C295 194 347 219 281 258" />
            <path fill="#ff685c" d="M281 253C222 213 270 198 281 217C295 193 337 215 281 253" />
            <path
              d="M263 220Q264 215 270 215"
              stroke="#ffb5a5"
              strokeWidth="4"
              strokeLinecap="round"
              fill="none"
            />
          </g>
          <g transform="rotate(10 296 352)">
            <path fill="#13906e" opacity=".35" d="M263 319h69v75h-69z" />
            <path fill="#fff6b8" d="M260 316h69v60l-16 13h-53z" />
            <path fill="#ffda74" d="M313 389v-13h16z" />
            <path
              d="M272 338h40m-40 12h45m-45 12h26"
              stroke="#e8b24b"
              strokeWidth="5"
              strokeLinecap="round"
            />
            <circle cx="296" cy="316" r="10" fill="#366cf1" />
            <circle cx="293" cy="313" r="3" fill="#addbff" />
          </g>
          {[218, 307].map((y, i) => (
            <g key={y}>
              <rect x="375" y={y + 4} width="20" height={i ? 83 : 50} rx="10" fill="#199f79" />
              <rect x="372" y={y} width="18" height={i ? 83 : 50} rx="9" fill="url(#chrome)" />
            </g>
          ))}
        </g>
        <g className="door-inside" visibility="hidden">
          <rect x="222" y="177" width="192" height="337" rx="32" fill="#32c48c" />
          <rect x="235" y="189" width="166" height="309" rx="25" fill="#e1fff4" />
          {[268, 366, 461].map((y) => (
            <g key={y}>
              <rect x="250" y={y - 54} width="138" height="66" rx="10" fill="#a0e3cf" />
              <rect x="236" y={y - 16} width="164" height="30" rx="10" fill="#75ceba" />
            </g>
          ))}
        </g>
      </g>
    </>
  );
}

/** A little pantry jar with the green lid and label of the Speis mark. */
function Jar() {
  return (
    <g transform="translate(462 445)">
      <ellipse cy="97" rx="85" ry="16" fill="url(#ground)" />
      <g fill="#0ca36f">
        <ellipse cx="-40" cy="86" rx="23" ry="13" transform="rotate(-12 -40 86)" />
        <ellipse cx="40" cy="86" rx="23" ry="13" transform="rotate(12 40 86)" />
      </g>
      <g className="pantry-jar">
        <defs>
          <linearGradient id="jar-glass">
            <stop stopColor="#f4dbae" />
            <stop offset=".22" stopColor="#fff4d4" />
            <stop offset=".64" stopColor="#fff6dc" />
            <stop offset="1" stopColor="#efcd95" />
          </linearGradient>
          <linearGradient id="jar-lid">
            <stop stopColor="#04895b" />
            <stop offset=".32" stopColor="#16cb81" />
            <stop offset="1" stopColor="#009765" />
          </linearGradient>
        </defs>
        <ellipse className="jar-wave" cx="73" cy="26" rx="14" ry="22" fill="#10b878" />
        <path
          d="M-52-64V-44Q-72-38-72-12V40Q-72 80-32 80H32Q72 80 72 40V-12Q72-38 52-44V-64"
          fill="url(#jar-glass)"
        />
        <rect x="-60" y="-89" width="120" height="34" rx="11" fill="url(#jar-lid)" />
        <path d="M-49-79h98" stroke="#6aedb5" strokeWidth="5" strokeLinecap="round" />
        <path d="M-43-69h86" stroke="#078b57" strokeWidth="9" strokeDasharray="3 7" opacity=".45" />
        <path
          d="M-60-8Q-60-25-47-29"
          stroke="#fff"
          strokeWidth="8"
          strokeLinecap="round"
          fill="none"
        />
        <path d="M-72 41q72 10 144 0l-4 18q-68 12-136 0Z" fill="url(#jar-lid)" />
        <ellipse cx="-70" cy="39" rx="14" ry="20" transform="rotate(-28 -70 39)" fill="#0eb474" />
        <g fill="#1e3437">
          <g className="jar-eyes">
            {[-32, 22].map((x) => (
              <g key={x}>
                <ellipse cx={x} cy="3" rx="7" ry="10" />
                <circle cx={x - 2} cy="0" r="2.6" fill="white" />
              </g>
            ))}
          </g>
          <path
            d="M-15 13Q-5 28 5 13"
            fill="none"
            stroke="#1e3437"
            strokeWidth="5"
            strokeLinecap="round"
          />
          <ellipse cx="-45" cy="18" rx="10" ry="6" fill="#ffad98" />
          <ellipse cx="35" cy="18" rx="10" ry="6" fill="#ffad98" />
        </g>
      </g>
    </g>
  );
}

function Receipt() {
  return (
    <g className="shop-receipt">
      <path
        d="M-49-62H49V59L39 52L29 59L19 52L9 59L-1 52L-11 59L-21 52L-31 59L-41 52L-49 59Z"
        fill="white"
        stroke="#d7e5e3"
        strokeWidth="3"
      />
      <path
        d="M-30-41H6M-30-25H4M-30-9H0M20-41H30M20-25H30M20-9H30"
        fill="none"
        stroke="#89a2ab"
        strokeWidth="6"
        strokeLinecap="round"
      />
      <path
        d="M-31 22H30"
        stroke="#394a54"
        strokeWidth="23"
        strokeDasharray="2 3 4 3 6 2 2 2 2 4"
      />
      <circle cx="42" cy="33" r="27" fill="#0fb577" />
      <path
        d="M30 33l8 8 16-18"
        fill="none"
        stroke="#fff"
        strokeWidth="6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
  );
}

// Name, position and tilt on the orbit, then position and scale on the shelf.
export const groceries = [
  ["bread", 330, 75, 43, 360, 266, 0.49],
  ["avocado", 122, 178, 26, 274, 368, 0.55],
  ["cheese", 67, 392, -12, 348, 375, 0.61],
  ["carrot", 159, 572, 31, 275, 458, 0.46],
  ["berry", 603, 544, 14, 350, 459, 0.61],
  ["tomato", 657, 340, 12, 312, 467, 0.49],
  ["milk", 532, 125, 12, 281, 263, 0.68],
] as const;

export function Fridge() {
  const { t } = useTranslation();
  return (
    <svg viewBox="0 0 720 740" aria-hidden="true" className="fridge-scene">
      <Groceries />
      <g className="orbit">
        <ellipse cx="360" cy="360" rx="296" ry="288" stroke="#9fdfc7" strokeWidth="3" fill="none" />
        <path
          id="glint"
          fill="#ffc545"
          d="M183 82Q183 103 203 103Q183 103 183 124Q183 103 163 103Q183 103 183 82"
        />
        <use href="#glint" transform="translate(408 183) scale(.8)" />
        <use href="#glint" transform="translate(64 384) scale(.55)" />
      </g>
      <g>
        <Podium />
        <Cabinet />
        <Jar />
      </g>
      <g className="receipt-track" transform="translate(377 641) rotate(-9)">
        <Receipt />
      </g>
      {groceries.map(([name, x, y, angle], index) => (
        <g className="grocery" key={name} transform={`translate(${x} ${y}) rotate(${angle})`}>
          <use href={`#shop-${name}`} style={{ animationDelay: `-${index * 1.27}s` }} />
        </g>
      ))}
      <g className="milk-reminder" opacity="0">
        <rect x="42" y="430" width="204" height="64" rx="32" fill="#fff0d6" />
        <circle cx="77" cy="462" r="18" fill="#ff9d36" />
        <path d="M77 452v11l8 4" fill="none" stroke="#fff" strokeLinecap="round" strokeWidth="4" />
        <text x="162" y="470" fill="#864300" fontSize="24" fontWeight="650" textAnchor="middle">
          {t("landing.hero.tomorrow")}
        </text>
      </g>
    </svg>
  );
}
