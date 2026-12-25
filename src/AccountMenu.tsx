import { currentTrip, workspace, me } from "./workspace";
import { useNavigation } from "./suite/ToolHeader";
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
}: AccountState) {
  const {lang, text} = useNavigation();
  const [create,flights,assistants,login,logout] = {
    es:["Crear viaje","Mis vuelos","Asistentes","Entrar con Account","Cerrar sesión"],
    en:["Create trip","My flights","Assistants","Sign in with Account","Sign out"],
    fr:["Créer un voyage","Mes vols","Assistants","Se connecter avec Account","Se déconnecter"],
    de:["Reise erstellen","Meine Flüge","Assistenten","Mit Account anmelden","Abmelden"],
  }[lang];
  const actions = (
    <>
      {selected && <Action action="new-trip" label={create} />}
      {!!trips.length && !selected && !list && <Action action="flight-history" label={flights} />}
      {(!accountMode || signedIn) && (
        <Action action={selected ? "assistant" : "assistants"} label={assistants} name={assistants} className={!trips.length ? "kn-login" : undefined} symbol={!trips.length ? "users" : undefined} />
      )}
      {accountMode &&
        (signedIn ? (
          <>
            {accountUrl && (
              <a className="button" href={accountUrl} rel="noreferrer">
                {text("myAccount")}
              </a>
            )}
            <Action action="logout" label={logout} />
          </>
        ) : (
          <Action action="login" label={text("loginLabel")} symbol="users" name={login} className="kn-login" />
        ))}
    </>
  );
  return (
    <>
      {(trips.length || (accountMode && signedIn)) && compact ? (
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
          <summary id="trip-menu-trigger" aria-label={text("navigation")}>
            {selected && workspace.trip && currentTrip().id === selected && me()?.name ? (
              <span className="tp-avatar" aria-hidden="true">
                {me()
                  .name.trim()
                  .split(/\s+/)
                  .slice(0, 2)
                  .map((s) => Array.from(s)[0])
                  .join("")
                  .toLocaleUpperCase()}
              </span>
            ) : (
              <svg className="kn-icon" aria-hidden="true">
                <use href="/kc/icons-v1.svg#user" />
              </svg>
            )}
          </summary>
          <div className="trip-menu-items kn-pop">{actions}</div>
        </details>
      ) : (
        actions
      )}
    </>
  );
}
