import { useId, type InputHTMLAttributes, type ReactNode } from "react";

type TextFieldProps = InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string };

export function TextField({ label, hint, error, ...input }: TextFieldProps) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-semibold">{label}</label>
      <input id={id} className="field" aria-invalid={error ? true : undefined} aria-describedby={note ? `${id}-note` : undefined} {...input} />
      {note && <p id={`${id}-note`} className={`mt-1 text-sm ${error ? "text-mirch" : "text-steel-600"}`}>{note}</p>}
    </div>
  );
}

type ChoiceProps = { type: "radio" | "checkbox"; name: string; checked: boolean; onChange: () => void; children: ReactNode };

export function Choice({ children, ...input }: ChoiceProps) {
  return (
    <label className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-steel-400 bg-white px-3 font-semibold has-checked:border-leaf-800 has-checked:bg-leaf-800 has-checked:text-white has-focus-visible:outline-3 has-focus-visible:outline-offset-2 has-focus-visible:outline-leaf-600">
      <input {...input} className="size-4 accent-haldi outline-none" />
      {children}
    </label>
  );
}

/** Call after setting errors. Waits for them to be drawn, then moves to the first field at fault. */
export const focusFirstError = (form: HTMLFormElement) =>
  requestAnimationFrame(() => form.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());

export const FormError = ({ children }: { children: ReactNode }) =>
  children ? <p role="alert" className="rounded-lg bg-mirch-100 p-3 text-mirch">{children}</p> : null;
