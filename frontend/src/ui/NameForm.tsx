import { type FormEvent, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";

/** One text field with save and cancel, for naming a household, a place or a food. */
export function NameForm({
  label,
  initial = "",
  maxLength = 60,
  placeholder,
  submitLabel,
  validate,
  onSubmit,
  onCancel,
  children,
}: {
  label: string;
  initial?: string;
  maxLength?: number;
  placeholder?: string;
  submitLabel: string;
  validate?: (name: string) => string | undefined;
  onSubmit: (name: string) => Promise<unknown>;
  onCancel?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const error = validate?.(name.trim());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || error || busy) return;
    setBusy(true);
    try {
      await onSubmit(trimmed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex min-w-0 flex-1 flex-col gap-2.5 py-3"
    >
      <label className="field bg-canvas">
        <span className="sr-only">{label}</span>
        <input
          value={name}
          aria-invalid={Boolean(error)}
          onChange={(event) => setName(event.target.value)}
          placeholder={placeholder}
          maxLength={maxLength}
          // biome-ignore lint/a11y/noAutofocus: the field opens because the person asked to type
          autoFocus
          enterKeyHint="done"
        />
      </label>
      {error && (
        <p role="alert" className="m-0 mx-1 text-note font-semibold text-danger-ink">
          {error}
        </p>
      )}
      {children}
      <div className="flex gap-2 max-[15rem]:flex-wrap">
        <button
          type="submit"
          disabled={!name.trim() || Boolean(error) || busy}
          className="pressable action-primary action-inline flex-1 max-[15rem]:basis-full"
        >
          <Icon name="check" size={18} />
          {submitLabel}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            data-tone="quiet"
            className="pressable action-text"
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}
