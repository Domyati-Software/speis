export const ASSISTANT_PROVIDERS = [
  { id: "gemini", name: "Gemini" },
  { id: "chatgpt", name: "ChatGPT" },
  { id: "claude", name: "Claude" },
] as const;

export function AssistantProviders() {
  return (
    <ul className="m-0 flex list-none flex-wrap items-center justify-between gap-x-4 gap-y-2 p-0 text-xs font-bold text-ink">
      {ASSISTANT_PROVIDERS.map(({ id, name }) => (
        <li key={id} className="inline-flex items-center gap-1.5">
          <img
            src={`/assistant-icons/${id}.svg`}
            alt=""
            width={19}
            height={19}
            className={id === "chatgpt" ? "dark:invert" : undefined}
          />
          {name}
        </li>
      ))}
    </ul>
  );
}
