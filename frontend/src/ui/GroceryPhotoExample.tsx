import { useTranslation } from "react-i18next";
import { FoodIcon } from "./parts";

const ITEMS = [
  { name: "milk", position: "left-[18%] top-[15%] -rotate-12" },
  { name: "bread-loaf", position: "left-[49%] top-[12%] rotate-12" },
  { name: "banana", position: "left-[33%] top-[22%] -rotate-12" },
  { name: "yogurt", position: "left-[62%] top-[29%] rotate-6" },
  { name: "tomato", position: "left-[22%] top-[38%] -rotate-6" },
  { name: "apple", position: "left-[45%] top-[38%] rotate-6" },
] as const;

export function GroceryPhotoExample() {
  const { t } = useTranslation();
  return (
    <div
      role="img"
      aria-label={t("assistantPage.purchasePhoto.illustrationLabel")}
      className="mt-auto rounded-xl bg-canvas px-3 py-2"
    >
      <div className="relative mx-auto aspect-[5/3] w-full max-w-[300px]">
        <svg aria-hidden="true" viewBox="0 0 300 180" className="absolute inset-0 size-full">
          <ellipse cx="150" cy="166" rx="103" ry="9" fill="currentColor" opacity="0.08" />
          <path d="M94 110V64C94 8 206 8 206 64V110" fill="none" stroke="#a56b36" strokeWidth="9" />
          <path d="M48 106Q150 90 252 106L236 160H64Z" fill="#bd8549" />
        </svg>
        {ITEMS.map(({ name, position }) => (
          <span
            key={name}
            className={`absolute flex aspect-square w-[25%] items-center justify-center ${position}`}
          >
            <FoodIcon name={name} />
          </span>
        ))}
        <svg
          aria-hidden="true"
          viewBox="0 0 300 180"
          className="absolute inset-0 size-full"
          stroke="#80532f"
          strokeWidth="2.5"
          strokeLinejoin="round"
        >
          <path d="M48 110Q150 123 252 110L237 159Q150 176 63 159Z" fill="#dfad68" />
          <path
            d="M58 129Q150 143 242 129M61 145Q150 160 239 145M81 116L91 165M114 119L119 169M150 120V171M186 119L181 169M219 116L209 165"
            fill="none"
            stroke="#bc874a"
          />
          <path
            d="M47 108Q150 122 253 108"
            fill="none"
            stroke="#80532f"
            strokeWidth="9"
            strokeLinecap="round"
          />
          <path
            d="M47 107Q150 121 253 107"
            fill="none"
            stroke="#efc58a"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
}
