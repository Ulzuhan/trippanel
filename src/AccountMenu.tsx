import { tr } from "./i18n";
import { Action } from "./ui";

export interface AccountState {
  trips: { id: string; title: string }[];
  selected?: string;
  list: boolean;
  accountMode: boolean;
  accountUrl: string;
  signedIn: boolean;
  compact: boolean;
  selectTrip: (id: string) => void;
}

export function AccountMenu({
  trips,
  selected,
  list,
  accountMode,
  accountUrl,
  signedIn,
  compact,
  selectTrip,
}: AccountState) {
  const actions = (
    <>
      {selected && <Action action="new-trip" label={tr("Crear viaje")} />}
      {!!trips.length && !selected && !list && <Action action="flight-history" label={tr("Mis vuelos")} />}
      {(!accountMode || signedIn) && (
        <Action action={selected ? "assistant" : "assistants"} label={tr("Asistentes")} />
      )}
      {accountMode &&
        (signedIn ? (
          <>
            {accountUrl && (
              <a className="button" href={accountUrl} rel="noreferrer">
                {tr("Mi cuenta")}
              </a>
            )}
            <Action action="logout" label={tr("Cerrar sesión")} />
          </>
        ) : (
          <Action action="login" label={tr("Entrar con Account")} />
        ))}
    </>
  );
  return (
    <>
      {!!trips.length && (
        <select
          id="trip-select"
          aria-label={tr("Mis viajes")}
          value={selected ?? ""}
          onChange={(event) => selectTrip(event.currentTarget.value)}
        >
          <option value="">{tr("Mis viajes")}</option>
          {trips.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title}
            </option>
          ))}
        </select>
      )}
      {trips.length && compact ? (
        <details
          className="trip-menu"
          onKeyDown={(event) => {
            if (event.key === "Escape" && event.currentTarget.open) {
              event.preventDefault();
              event.currentTarget.open = false;
              event.currentTarget.querySelector("summary")?.focus();
            }
          }}
          onClickCapture={(event) => {
            if (event.target instanceof Element && event.target.closest("button,a")) {
              event.currentTarget.querySelector("summary")?.focus();
              event.currentTarget.open = false;
            }
          }}
        >
          <summary id="trip-menu-trigger">{tr("Menú")}</summary>
          <div className="trip-menu-items">{actions}</div>
        </details>
      ) : (
        actions
      )}
    </>
  );
}
