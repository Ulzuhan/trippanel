import { activateAction } from "./actions";
import { useContext, createContext } from "react";
import type { ReactNode, InputHTMLAttributes } from "react";
import { Icon } from "./Icon";
export { Icon };

interface ActionProps {
  action: string;
  label: string;
  id?: string;
  name?: string;
  symbol?: string;
  className?: string;
  description?: string;
  pressed?: boolean;
}

export function Action({ action, label, id = "", name, symbol, className, description, pressed }: ActionProps) {
  return (
    <button
      type="button"
      data-action={action}
      onClick={activateAction}
      data-id={id}
      className={className}
      aria-describedby={description}
      aria-label={name}
      aria-pressed={pressed}
    >
      {symbol ? (
        <>
          <Icon name={symbol} />
          <span>{label}</span>
        </>
      ) : (
        label
      )}
    </button>
  );
}

export const icon = (name: string) => <Icon name={name} />;
export function button(action: string, label: string, className = "", id = "", props: Partial<ActionProps> = {}) {
  return <Action {...{ action, label, className, id }} {...props} />;
}
export const LegFields = createContext(false);
function Input({ name, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return useContext(LegFields) ? <input {...props} data-leg-field={name} /> : <input {...props} name={name} />;
}
export function control(
  name: string,
  label: string,
  type = "text",
  value: string | number = "",
  required = false,
  extra: InputHTMLAttributes<HTMLInputElement> = {}
) {
  return (
    <label>
      {label}
      <Input {...{ type, name, required }} defaultValue={value} {...extra} />
    </label>
  );
}
export function form(id: string, content: ReactNode, submit: string, disabled = false) {
  return (
    <form data-form={id}>
      <div className="form-grid">{content}</div>
      <div className="actions-end">
        <button className="primary" disabled={disabled}>
          {submit}
        </button>
      </div>
    </form>
  );
}
