import { useId, useState } from "react";

const codeLength = 6;

function digits(value: string) {
  return value.replaceAll(/[^0-9]/g, "");
}

export function CodeInput({
  label,
  name,
  value,
  disabled,
  onBlur,
  onChange,
}: {
  label: string;
  name: string;
  value: string;
  disabled: boolean;
  onBlur: () => void;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [caret, setCaret] = useState(0);

  function enter(input: HTMLInputElement, raw: string, position: number) {
    const code = digits(raw).slice(0, codeLength);
    const nextCaret = Math.min(
      digits(raw.slice(0, position)).length,
      codeLength
    );
    input.value = code;
    input.setSelectionRange(nextCaret, nextCaret);
    setCaret(nextCaret);
    onChange(code);
    if (code.length === codeLength && code !== value) {
      input.form?.requestSubmit();
    }
  }

  return (
    <div>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <div className="group relative grid grid-cols-6 gap-1.5 sm:gap-2">
        {Array.from({ length: codeLength }, (_, index) => (
          <span
            key={index}
            aria-hidden="true"
            data-filled={index < value.length}
            data-active={index === Math.min(caret, codeLength - 1)}
            className="border-input bg-background text-foreground data-[filled=true]:border-primary/35 data-[filled=true]:bg-primary/10 group-focus-within:data-[active=true]:border-ring group-focus-within:data-[active=true]:ring-ring/40 grid h-14 place-items-center rounded-lg border font-mono text-2xl font-semibold tabular-nums group-focus-within:data-[active=true]:ring-2 sm:h-16 sm:text-3xl"
          >
            {value[index]}
          </span>
        ))}
        <input
          id={id}
          name={name}
          value={value}
          type="text"
          autoComplete="one-time-code"
          inputMode="numeric"
          pattern="[0-9]{6}"
          required
          disabled={disabled}
          className="absolute inset-0 size-full cursor-text opacity-0"
          onBlur={onBlur}
          onSelect={(event) => setCaret(event.currentTarget.selectionEnd ?? 0)}
          onClick={(event) => {
            const input = event.currentTarget;
            const bounds = input.getBoundingClientRect();
            const index = Math.floor(
              ((event.clientX - bounds.left) / bounds.width) * codeLength
            );
            const position = Math.max(0, Math.min(index, value.length));
            input.setSelectionRange(position, position);
            setCaret(position);
          }}
          onChange={(event) => {
            const input = event.currentTarget;
            enter(
              input,
              input.value,
              input.selectionStart ?? input.value.length
            );
          }}
          onPaste={(event) => {
            event.preventDefault();
            const input = event.currentTarget;
            const pasted = digits(event.clipboardData.getData("text"));
            if (pasted.length >= codeLength) {
              enter(input, pasted, codeLength);
              return;
            }
            const start = input.selectionStart ?? value.length;
            const end = input.selectionEnd ?? start;
            enter(
              input,
              value.slice(0, start) + pasted + value.slice(end),
              start + pasted.length
            );
          }}
        />
      </div>
    </div>
  );
}
