import { activateAction } from "./actions";
import { useContext, createContext } from "react";
import type { ReactNode, InputHTMLAttributes } from "react";
const symbols: Record<string, string> = {
  close: "M6 6l12 12M6 18L18 6",
  more: "M4 12h.1M12 12h.1M20 12h.1M5 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0M13 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0M21 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0",
  bag: "M6 6h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM9 6V3h6v3M8 9v8m8-8v8M7 20v1m10-1v1",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
  arrow: "M4 12h16M14 6l6 6-6 6",
  upRight: "M5 19 18 6M6 6h12v12",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  info: "M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M12 7v5m0 4v.1",
  undo: "M3 9h11a6 6 0 0 1 0 12H9M8 4 3 9l5 5",
  list: "M4 6h1m3 0h12M4 12h1m3 0h12M4 18h1m3 0h12",
  minus: "M5 12h14",
  pin: "M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0ZM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  sun: "M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0",
  route:
    "M7 5h9a3.5 3.5 0 1 1 0 7H8a3.5 3.5 0 1 0 0 7h9M7 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0M21 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  bell: "M4 17h16l-2-3V9a6 6 0 0 0-12 0v5zM10 20q2 3 4 0M12 2v1",
  envelope: "M3 5h18v14H3zM3 6l9 7 9-7",
  copy: "M9 9h12v12H9zM5 15H3V3h12v2",
  inbox: "M3 13l3-9h12l3 9v7H3zM3 13h5l2 3h4l2-3h5",
  plus: "M5 12h14M12 5v14",
  share: "M12 3v12m-5-7 5-5 5 5M4 12v9h16v-9",
  settings: "M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
  ticket: "M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 6v2m0 3v2m0 3v2",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  calendar: "M4 5h16v16H4zM4 10h16M8 3v4m8-4v4",
  users: "M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 20v-2c0-5 14-5 14 0v2m0-16a4 4 0 0 1 0 8m2 3q3 1 3 5",
  check: "M4 12l5 5L20 6",
  alert: "M12 3 2 20h20zM12 9v4m0 3v.3",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  edit: "m4 16 12-12 4 4L8 20H4zM14 6l4 4",
  map: "m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3zM9 3v15m6-12v15",
  chevron: "m9 5 7 7-7 7",
  notes: "M4 3h16v13l-5 5H4zM8 8h8m-8 4h6m1 9v-5h5",
  ideas: "M9 17c0-3-4-3-4-8a7 7 0 0 1 14 0c0 5-4 5-4 8zM10 21h4",
  costs: "M4 7h16v13H4V5l13-3v5m3 4h-6v5h6",
  checklist: "m3 6 2 2 3-4M12 6h9M3 13l2 2 3-4m4 2h9M3 20h5m4 0h9",
  flight: "m3 13 7-4V5q2-6 4 0v4l7 4v3l-7-2v4l2 2v1l-4-1-4 1v-1l2-2v-4l-7 2z",
  ferry: "M3 12l9-3 9 3-3 6H6zM6 11V6h12v5m-8-5V3h4v3M4 21h16",
  train: "M5 5q0-2 2-2h10q2 0 2 2v10q0 2-2 2H7q-2 0-2-2zM5 10h14M9 17l-4 4m10-4 4 4M9 14h.1m5.9 0h.1",
  car: "M4 11l3-7h10l3 7v7H4zM4 11h16M6 18v2m12-2v2M8 14h.1m7.9 0h.1",
  stay: "M3 5v15m0-5h18v5m-6-5V9h4l2 2v4M6 9h6v6H6z",
  restaurant: "M4 3v6q3 4 6 0V3M7 3v18M19 3q-5 2-5 10h5m0-10v18",
  activity: "M3 19 10 5l4 7 3-4 5 11z",
};
function symbolPath(name: string) {
  const key = name === "transfer" ? "car" : name === "cruise" ? "ferry" : name;
  return Object.hasOwn(symbols, key) ? symbols[key] : symbols.route;
}

export function Icon({ name }: { name: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={symbolPath(name)} />
    </svg>
  );
}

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
